/**
 * Renderer + post-processing stack.
 *
 * WebGPU when available (three's WebGPURenderer falls back to its WebGL2 backend automatically), one TSL
 * pipeline for both: scene MRT (color, normals, velocity) → GTAO → bloom → temporal AA (Medium and up)
 * → motion blur (fast punches, hits, replays) → optional depth of field (fight intro, KO replay)
 * → centre-weighted auto exposure → AgX tone mapping → filmic display grade (contrast curve, split
 * tone, vibrance, vignette, grain) → SMAA on the tiers without TAA.
 */
import * as THREE from 'three/webgpu';
import {
  pass,
  mrt,
  output,
  normalView,
  velocity,
  uniform,
  vec3,
  vec2,
  vec4,
  float,
  length,
  screenUV,
  sample,
  packNormalToRGB,
  unpackRGBToNormal,
  renderOutput,
  mix,
  dot,
  max,
  min,
  time,
  fract,
  sin,
} from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { motionBlur } from 'three/addons/tsl/display/MotionBlur.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { AutoExposure } from './exposure';

export type QualityTier = 'ultra' | 'high' | 'medium' | 'low';
export const TIERS: readonly QualityTier[] = ['ultra', 'high', 'medium', 'low'];
export const AUTO_TIER: QualityTier = 'medium';

/** GTAO, bloom and temporal AA: every tier except Low. */
export function hasArenaPost(tier: QualityTier): boolean {
  return tier !== 'low';
}

/** Temporal AA (replaces SMAA) on the tiers that also run GTAO and bloom. */
export function hasTemporalAA(tier: QualityTier): boolean {
  return hasArenaPost(tier);
}

export function renderPixelRatio(tier: QualityTier, dpr: number, width: number, height: number): number {
  const nativeCap = { ultra: 2, high: 1.5, medium: 1, low: 0.5 }[tier];
  const pixelCap = { ultra: 3_686_400, high: 2_073_600, medium: 1_440_000, low: 518_400 }[tier];
  return Math.min(dpr, nativeCap, Math.sqrt(pixelCap / Math.max(1, width * height)));
}

export interface EngineInfo {
  backend: 'WebGPU' | 'WebGL2';
  tier: QualityTier;
}

type GpuPass = 'scene' | 'gtao' | 'bloom' | 'traa' | 'post';
type GpuTimestampContext = {
  mrt: unknown;
  fullscreenPass: boolean;
  textures: THREE.Texture[] | null;
  renderTarget: THREE.RenderTarget | null;
};
type GpuTimestampBackend = {
  trackTimestamp: boolean;
  updateTimeStampUID(context: GpuTimestampContext): void;
  getTimestampUID(context: GpuTimestampContext): string;
  timestampQueryPool?: { render?: { timestamps: Map<string, number> } };
};

export class Engine {
  renderer: THREE.WebGPURenderer;
  pipeline!: THREE.RenderPipeline;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.03, 120);
  info: EngineInfo = { backend: 'WebGL2', tier: AUTO_TIER };
  /** Post uniforms, animated by gameplay. */
  fx = {
    blur: uniform(0),
    dofAmount: uniform(0),
    focus: uniform(1.2),
    flash: uniform(0),
    damage: uniform(0),
    saturation: uniform(1.1),
    broadcastLens: uniform(0),
    resolution: uniform(new THREE.Vector2(1920, 1080)),
    exposure: uniform(1),
    vignette: uniform(0.35),
    /** Scene-referred contrast strength around 0.18 mid-grey (0 = plain AgX). */
    contrast: uniform(0.14),
    grain: uniform(0.016),
  };
  exposure: AutoExposure | null = null;
  private dofOn = false;
  private blurOn = false;
  private nodes: { normal: THREE.Node; blurOut: THREE.Node; dofOut: THREE.Node } | null = null;
  private aoPass: ReturnType<typeof ao> | null = null;
  private bloomPass: ReturnType<typeof bloom> | null = null;
  private disposeGraph: (() => void) | undefined;
  private readonly gpuTiming: boolean;
  private readonly gpuContexts = new Map<string, GpuTimestampContext>();
  private readonly gpuSamples: Record<GpuPass, number[]> = {
    scene: [],
    gtao: [],
    bloom: [],
    traa: [],
    post: [],
  };
  private gpuFrames = 0;
  private gpuResolve: Promise<void> | null = null;

  constructor(
    readonly canvas: HTMLCanvasElement,
    opts: { forceWebGL?: boolean } = {},
  ) {
    this.gpuTiming = new URLSearchParams(location.search).has('gputime');
    this.renderer = new THREE.WebGPURenderer({
      canvas,
      antialias: false,
      forceWebGL: opts.forceWebGL ?? false,
      powerPreference: 'high-performance',
      trackTimestamp: this.gpuTiming,
    });
    if (this.gpuTiming) {
      const backend = this.renderer.backend as unknown as GpuTimestampBackend;
      const updateTimeStampUID = backend.updateTimeStampUID.bind(backend);
      backend.updateTimeStampUID = (context) => {
        updateTimeStampUID(context);
        this.gpuContexts.set(backend.getTimestampUID(context), context);
      };
    }
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
  }

  async init(): Promise<void> {
    await this.renderer.init();
    const backend = this.renderer.backend as { isWebGPUBackend?: boolean };
    this.info.backend = backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2';
    this.buildPipeline();
    this.applyTier();
    window.addEventListener('resize', () => this.resize());
  }

  setTier(tier: QualityTier): void {
    if (tier === this.info.tier) return;
    const rebuild = this.nodes && hasArenaPost(tier) !== hasArenaPost(this.info.tier);
    this.info.tier = tier;
    if (rebuild) this.buildPipeline();
    this.applyTier();
  }

  private applyTier(): void {
    const { tier } = this.info;
    if (this.aoPass) {
      this.aoPass.resolutionScale = tier === 'ultra' ? 0.5 : tier === 'high' ? 0.35 : 0.25;
    }
    this.bloomPass?.setResolutionScale(tier === 'medium' ? 0.35 : 0.5);
    this.resize();
  }

  private buildPipeline(): void {
    const { scene, camera, fx } = this;
    this.disposeGraph?.();
    const pipeline = new THREE.RenderPipeline(this.renderer);
    pipeline.outputColorTransform = false;

    const scenePass = pass(scene, camera);
    const enhanced = hasArenaPost(this.info.tier);
    scenePass.setMRT(
      mrt(enhanced ? { output, normal: packNormalToRGB(normalView), velocity } : { output, velocity }),
    );
    let aoPass: ReturnType<typeof ao> | null = null;
    if (enhanced) {
      scenePass.getTexture('normal').type = THREE.UnsignedByteType;
      const depth = scenePass.getTextureNode('depth');
      const normal = sample((uv) => unpackRGBToNormal(scenePass.getTextureNode('normal').sample(uv)));
      aoPass = ao(depth, normal, camera);
      aoPass.radius.value = 0.36;
      aoPass.distanceExponent.value = 1.25;
      aoPass.scale.value = 1.22;
    }
    this.aoPass = aoPass;

    const color = scenePass.getTextureNode('output');
    const velocityTex = scenePass.getTextureNode('velocity');
    // Threshold above skin/glove specular so only true HDR emitters (flashes, bulbs, lenses, LEDs) bloom.
    const glow = enhanced ? bloom(color, 0.19, 0.34, 2.2) : null;
    this.bloomPass = glow;
    const glowTexture = glow
      ? (glow as unknown as { getTextureNode(): THREE.TextureNode }).getTextureNode()
      : null;
    // Multi-tap horizontal anamorphic broadcast lens streak on HDR stadium lights & camera flashes.
    const streak = glowTexture
      ? sample((uv) => {
          const px = float(1).div(fx.resolution.x);
          const off1 = vec2(px.mul(18), 0);
          const off2 = vec2(px.mul(44), 0);
          const off3 = vec2(px.mul(84), 0);
          const c0 = glowTexture.sample(uv).rgb.mul(0.38);
          const c1 = glowTexture
            .sample(uv.add(off1))
            .rgb.add(glowTexture.sample(uv.sub(off1)).rgb)
            .mul(0.22);
          const c2 = glowTexture
            .sample(uv.add(off2))
            .rgb.add(glowTexture.sample(uv.sub(off2)).rgb)
            .mul(0.12);
          const c3 = glowTexture
            .sample(uv.add(off3))
            .rgb.add(glowTexture.sample(uv.sub(off3)).rgb)
            .mul(0.06);
          const tint = vec3(0.84, 0.93, 1.08);
          return vec4(c0.add(c1).add(c2).add(c3).mul(tint).mul(fx.broadcastLens.mul(0.16)), 0);
        })
      : null;
    const lit =
      aoPass && glow && streak
        ? vec4(color)
            .mul(mix(1, aoPass.getTextureNode().sample(screenUV).r, 0.72))
            .add(glow.add(streak))
        : color;
    // TRAA jitters the camera and resolves against reprojected history (also smooths GTAO noise).
    const aa = hasTemporalAA(this.info.tier)
      ? traa(lit, scenePass.getTextureNode('depth'), velocityTex, camera)
      : null;
    // The TRAA typings omit getTextureNode(); motion blur needs a sampleable texture.
    const resolved = aa ? (aa as unknown as { getTextureNode(): THREE.TextureNode }).getTextureNode() : lit;
    const resolvedTexture = resolved as THREE.TextureNode;
    const chromatic = enhanced
      ? sample((uv) => {
          const radial = uv.sub(vec2(0.5)).mul(fx.resolution);
          const distance = length(radial);
          const cornerRadius = length(fx.resolution.mul(0.5));
          const edge = distance.div(cornerRadius).clamp(0, 1).pow(2);
          const offset = radial
            .div(max(distance, float(1)))
            .mul(edge)
            .mul(0.72)
            .mul(fx.broadcastLens)
            .div(fx.resolution);
          const red = resolvedTexture.sample(uv.add(offset));
          const blue = resolvedTexture.sample(uv.sub(offset));
          return vec4(red.r, red.g.add(blue.g).mul(0.5), blue.b, red.a);
        })
      : resolved;
    const blurred = motionBlur(chromatic, velocityTex.mul(fx.blur), float(12));
    const dofNode = dof(blurred, scenePass.getViewZNode(), fx.focus, float(0.9), fx.dofAmount);

    const exposure = new AutoExposure(scenePass.getTexture('output'));
    this.exposure = exposure;
    const luma = (c: THREE.Node<'vec3'>) => dot(c, vec3(0.2126, 0.7152, 0.0722));
    // Scene-referred: exposure, damage pulse, multiplicative impact kick, gentle contrast, then AgX.
    const sceneGrade = (c: THREE.Node) => {
      const rgb = vec3(c as THREE.Node<'vec4'>).mul(fx.exposure.mul(exposure.value));
      const d = screenUV.distance(vec3(0.5, 0.5, 0).xy);
      let g = mix(rgb, rgb.mul(vec3(1.4, 0.35, 0.3)), d.mul(1.6).mul(fx.damage).clamp(0, 1));
      // Multiplicative flash keeps the dark arena black instead of veiling the frame in grey haze.
      g = g.mul(fx.flash.mul(4.5).add(1));
      // Scene-referred contrast around 0.18 mid-grey preserves highlight/shadow surface micro-texture.
      g = max(g, vec3(0)).div(0.18).pow(fx.contrast.add(1)).mul(0.18);
      return renderOutput(vec4(g, 1));
    };
    // Display-referred film look on the tone-mapped image.
    const displayGrade = (c: THREE.Node) => {
      let g = vec3(c as THREE.Node<'vec4'>).clamp(0, 1);
      const l = luma(g);
      // Subtle split tone: cool arena shadows, warm key highlights.
      const shadow = vec3(-0.008, 0.003, 0.016).mul(l.oneMinus().pow(3));
      const high = vec3(0.02, 0.007, -0.018).mul(l.pow(2));
      g = g.add(shadow).add(high).clamp(0, 1);
      // Gamut-limited vibrance: scales chroma without clipping channels or twisting skin/glove hues.
      const gl = luma(g);
      const delta = g.sub(vec3(gl));
      const sat = max(g.r, max(g.g, g.b)).sub(min(g.r, min(g.g, g.b)));
      const target = fx.saturation.add(sat.oneMinus().mul(0.1));
      const up = vec3(1)
        .sub(vec3(gl))
        .div(max(delta, vec3(1e-5)));
      const dn = vec3(gl).div(max(delta.negate(), vec3(1e-5)));
      const lim = min(min(min(up.x, up.y), up.z), min(min(dn.x, dn.y), dn.z));
      g = vec3(gl).add(delta.mul(min(target, max(lim, float(1)))));
      const d = screenUV.distance(vec3(0.5, 0.5, 0).xy);
      const v = d.remap(0.32, 0.95).clamp(0, 1).pow(1.6).mul(fx.vignette).oneMinus();
      // Sensor grain strongest in shadows, minimal in bright skin highlights.
      const grain = fract(sin(dot(screenUV.add(fract(time)), vec3(12.9898, 78.233, 0).xy)).mul(43758.5453))
        .sub(0.5)
        .mul(fx.grain)
        .mul(gl.mul(0.75).oneMinus());
      return vec4(g.mul(v).add(grain), 1);
    };

    const toOutput = (n: THREE.Node) => {
      const graded = displayGrade(sceneGrade(n));
      return aa ? graded : smaa(graded);
    };
    this.nodes = { normal: toOutput(resolved), blurOut: toOutput(blurred), dofOut: toOutput(dofNode) };
    this.pipeline = pipeline;
    this.applyOutput();
    const nodes = this.nodes;
    this.disposeGraph = () => {
      pipeline.dispose();
      nodes.normal.dispose();
      nodes.blurOut.dispose();
      nodes.dofOut.dispose();
      dofNode.dispose();
      aa?.dispose();
      glow?.dispose();
      aoPass?.dispose();
      exposure.dispose();
      scenePass.dispose();
    };
  }

  /** Camera cut: snap exposure instead of adapting across the cut. */
  cut(): void {
    if (this.exposure) this.exposure.snap.value = 1;
  }

  /** Depth of field only runs for the fight intro and KO replays (switches the graph, no cost otherwise). */
  setDof(on: boolean): void {
    if (on === this.dofOn || !this.nodes) return;
    this.dofOn = on;
    this.applyOutput();
  }

  /** The 12-tap motion blur only runs while a fast punch, hit or replay is actually blurring the frame. */
  setMotionBlur(on: boolean): void {
    if (on === this.blurOn || !this.nodes) return;
    this.blurOn = on;
    this.applyOutput();
  }

  private applyOutput(): void {
    if (!this.nodes) return;
    const n = this.nodes;
    this.pipeline.outputNode = this.dofOn ? n.dofOut : this.blurOn ? n.blurOut : n.normal;
    this.pipeline.needsUpdate = true;
  }

  resize(): void {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    const ratio = renderPixelRatio(this.info.tier, window.devicePixelRatio, w, h);
    if (ratio !== this.renderer.getPixelRatio()) this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.fx.resolution.value.copy(this.renderer.getDrawingBufferSize(new THREE.Vector2()));
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  render(): void {
    // One scene-graph update per frame: the scene pass and each shadow-casting light would otherwise
    // re-walk every node (two rigs of ~370 bones) on the CPU.
    const { scene } = this;
    scene.updateMatrixWorld();
    scene.matrixWorldAutoUpdate = false;
    try {
      this.pipeline.render();
    } finally {
      scene.matrixWorldAutoUpdate = true;
    }
    this.exposure?.update(this.renderer);
    if (this.gpuTiming && ++this.gpuFrames % 60 === 0) void this.resolveGpuTimestamps();
  }

  async resetGpuTiming(): Promise<void> {
    if (!this.gpuTiming) return;
    await this.resolveGpuTimestamps();
    for (const samples of Object.values(this.gpuSamples)) samples.length = 0;
  }

  async gpuTimingSnapshot() {
    if (!this.gpuTiming) return { available: false, reason: 'Add ?gputime to enable GPU timing.' };
    await this.resolveGpuTimestamps();
    const backend = this.renderer.backend as unknown as GpuTimestampBackend;
    const timestamps = backend.timestampQueryPool?.render?.timestamps;
    if (!backend.trackTimestamp || !timestamps) {
      return { available: false, reason: 'WebGPU timestamp-query is unavailable in this Chrome adapter.' };
    }
    const average = (values: number[]) =>
      values.length
        ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(3))
        : null;
    const passes = Object.fromEntries(
      (Object.keys(this.gpuSamples) as GpuPass[]).map((pass) => [pass, average(this.gpuSamples[pass])]),
    ) as Record<GpuPass, number | null>;
    return {
      available: true,
      lastFrameMs: Number(this.renderer.info.render.timestamp.toFixed(3)),
      meanTotalMs: Number(
        Object.values(passes)
          .filter((value): value is number => value !== null)
          .reduce((sum, value) => sum + value, 0)
          .toFixed(3),
      ),
      passes,
      frames: this.gpuSamples.scene.length,
    };
  }

  private async collectGpuTimestamps(): Promise<void> {
    const backend = this.renderer.backend as unknown as GpuTimestampBackend;
    if (!backend.trackTimestamp) return;
    await this.renderer.resolveTimestampsAsync('render');
    const timestamps = backend.timestampQueryPool?.render?.timestamps;
    if (!timestamps) return;
    const frameSamples = new Map<number, Partial<Record<GpuPass, number>>>();
    for (const [uid, duration] of timestamps) {
      const frame = Number(uid.match(/:f(\d+)$/)?.[1]);
      const context = this.gpuContexts.get(uid);
      if (!Number.isFinite(frame) || !context) continue;
      const names = context.textures?.map((texture) => texture.name).join(' ') ?? '';
      const targetName = `${names} ${context.renderTarget?.texture.name ?? ''}`;
      const pass: GpuPass = targetName.includes('GTAONode')
        ? 'gtao'
        : targetName.includes('UnrealBloomPass')
          ? 'bloom'
          : targetName.includes('TRAANode')
            ? 'traa'
            : context.mrt || !context.fullscreenPass
              ? 'scene'
              : 'post';
      const values = frameSamples.get(frame) ?? {};
      values[pass] = (values[pass] ?? 0) + duration;
      frameSamples.set(frame, values);
      this.gpuContexts.delete(uid);
    }
    for (const values of frameSamples.values()) {
      for (const pass of Object.keys(this.gpuSamples) as GpuPass[]) {
        const value = values[pass];
        if (value !== undefined) this.gpuSamples[pass].push(value);
      }
    }
    timestamps.clear();
  }

  private resolveGpuTimestamps(): Promise<void> {
    if (!this.gpuResolve) {
      this.gpuResolve = this.collectGpuTimestamps().finally(() => {
        this.gpuResolve = null;
      });
    }
    return this.gpuResolve;
  }
}
