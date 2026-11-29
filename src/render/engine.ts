/**
 * Renderer + post-processing stack.
 *
 * WebGPU when available (three's WebGPURenderer falls back to its WebGL2 backend automatically), one TSL
 * pipeline for both: scene MRT (color, normals, velocity) → GTAO → bloom → hit motion blur → optional
 * depth of field (KO replay) → color grade + vignette + grain → AgX tone mapping → SMAA.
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
  vec4,
  float,
  screenUV,
  sample,
  packNormalToRGB,
  unpackRGBToNormal,
  renderOutput,
  mix,
  dot,
  time,
  fract,
  sin,
} from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { motionBlur } from 'three/addons/tsl/display/MotionBlur.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';

export type QualityTier = 'ultra' | 'high' | 'medium' | 'low';
export const TIERS: readonly QualityTier[] = ['ultra', 'high', 'medium', 'low'];
export const AUTO_TIER: QualityTier = 'medium';

export function hasArenaPost(tier: QualityTier): boolean {
  return tier === 'medium' || tier === 'high';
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
    saturation: uniform(1.05),
    exposure: uniform(1),
    vignette: uniform(0.35),
  };
  private dofOn = false;
  private blurOn = false;
  private nodes: { normal: THREE.Node; blurOut: THREE.Node; dofOut: THREE.Node } | null = null;
  private aoPass: ReturnType<typeof ao> | null = null;
  private bloomPass: ReturnType<typeof bloom> | null = null;
  private disposeGraph: (() => void) | undefined;

  constructor(
    readonly canvas: HTMLCanvasElement,
    opts: { forceWebGL?: boolean } = {},
  ) {
    this.renderer = new THREE.WebGPURenderer({
      canvas,
      antialias: false,
      forceWebGL: opts.forceWebGL ?? false,
      powerPreference: 'high-performance',
    });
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
    if (this.aoPass) this.aoPass.resolutionScale = tier === 'medium' ? 0.35 : 0.55;
    this.bloomPass?.setResolutionScale(tier === 'medium' ? 0.3 : 0.5);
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
      aoPass.radius.value = 0.32;
      aoPass.distanceExponent.value = 1.2;
      aoPass.scale.value = 1.1;
    }
    this.aoPass = aoPass;

    const color = scenePass.getTextureNode('output');
    const vel = scenePass.getTextureNode('velocity').mul(fx.blur);
    const blurred = motionBlur(color, vel, float(12));
    const glow = enhanced ? bloom(color, 0.19, 0.22, 1.5) : null;
    this.bloomPass = glow;
    const composite = (base: THREE.Node) =>
      aoPass && glow
        ? vec4(base as THREE.Node<'vec4'>)
            .mul(mix(1, aoPass.getTextureNode().sample(screenUV).r, 0.64))
            .add(glow)
        : base;
    const lit = composite(color);
    const litBlurred = composite(blurred);

    const dofNode = dof(litBlurred, scenePass.getViewZNode(), fx.focus, float(0.9), fx.dofAmount);

    const grade = (c: THREE.Node) => {
      const rgb = vec3(c as THREE.Node<'vec4'>).mul(fx.exposure);
      const luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
      // Saturation, cool shadows / warm highlights split-tone.
      let g = mix(vec3(luma), rgb, fx.saturation);
      g = g.mul(mix(vec3(0.94, 0.98, 1.06), vec3(1.05, 1.0, 0.94), luma.clamp(0, 1)));
      // Damage red pulse + white impact flash.
      const d = screenUV.distance(vec3(0.5, 0.5, 0).xy);
      g = mix(g, g.mul(vec3(1.4, 0.35, 0.3)), d.mul(1.6).mul(fx.damage).clamp(0, 1));
      g = g.add(vec3(fx.flash));
      const v = d.remap(0.35, 0.95).clamp(0, 1).mul(fx.vignette).oneMinus();
      const grain = fract(sin(dot(screenUV.add(fract(time)), vec3(12.9898, 78.233, 0).xy)).mul(43758.5453))
        .sub(0.5)
        .mul(0.018);
      return vec4(g.mul(v).add(grain), 1);
    };

    const toOutput = (n: THREE.Node) => smaa(renderOutput(grade(n)));
    this.nodes = { normal: toOutput(lit), blurOut: toOutput(litBlurred), dofOut: toOutput(dofNode) };
    this.pipeline = pipeline;
    this.applyOutput();
    const nodes = this.nodes;
    this.disposeGraph = () => {
      pipeline.dispose();
      nodes.normal.dispose();
      nodes.blurOut.dispose();
      nodes.dofOut.dispose();
      dofNode.dispose();
      glow?.dispose();
      aoPass?.dispose();
      scenePass.dispose();
    };
  }

  /** Depth of field is only enabled during KO replays (switches the graph, no cost otherwise). */
  setDof(on: boolean): void {
    if (on === this.dofOn || !this.nodes) return;
    this.dofOn = on;
    this.applyOutput();
  }

  /** The 12-tap motion blur only runs while a hit is actually blurring the frame. */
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
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  render(): void {
    this.pipeline.render();
  }
}
