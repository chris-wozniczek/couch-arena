/**
 * Center-weighted auto exposure, entirely on the GPU (no readback, works on WebGPU and WebGL2).
 *
 * Every frame a single-pixel pass meters a fixed 12×7 grid of the HDR scene colour with a Gaussian
 * centre weight (the fighters fill the middle of almost every shot, so a bright crowd strip or a
 * spotlight in a corner barely moves it), takes the log-average luminance and eases the stored log2
 * exposure toward `key / average` in a 1×1 half-float ping-pong target. The grade samples that
 * texel, so the result is one texture fetch per pixel.
 */
import * as THREE from 'three/webgpu';
import {
  deltaTime,
  exp,
  float,
  Fn,
  log2,
  max,
  min,
  mix,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
  dot,
} from 'three/tsl';

const GRID_X = 12;
const GRID_Y = 7;
const LUMA = vec3(0.2126, 0.7152, 0.0722);

type RendererState = ReturnType<typeof THREE.RendererUtils.resetRendererState>;
let rendererState: RendererState | undefined;

export interface ExposureParams {
  /** Mid-grey the meter aims for. */
  key: number;
  /** 0 = fixed exposure, 1 = full compensation. Partial keeps dark scenes moody. */
  strength: number;
  /** Clamp of the log2 exposure (stops). */
  minEv: number;
  maxEv: number;
  /** Adaptation rates in 1/s (brightening is the iris closing: faster). */
  speedUp: number;
  speedDown: number;
}

export class AutoExposure {
  /** Calibrated so the standard ringside framing (log-average ≈ 2^-4.2) lands at 0 EV. */
  readonly key = uniform(0.055);
  readonly strength = uniform(0.6);
  readonly minEv = uniform(-1);
  readonly maxEv = uniform(0.8);
  readonly speedUp = uniform(3.2);
  readonly speedDown = uniform(1.6);
  /** Set to 1 for a frame to snap to the metered value (camera cuts). */
  readonly snap = uniform(1);
  private read = new THREE.RenderTarget(1, 1, { depthBuffer: false, type: THREE.HalfFloatType });
  private write = new THREE.RenderTarget(1, 1, { depthBuffer: false, type: THREE.HalfFloatType });
  private prev = texture(this.read.texture);
  /** Current linear exposure multiplier as a node (sample of the adapted texel). */
  readonly value: THREE.Node<'float'>;
  private readonly current = texture(this.write.texture);
  private material = new THREE.NodeMaterial();
  private quad = new THREE.QuadMesh(this.material);
  private source: THREE.TextureNode;

  /** `source` must be the raw HDR colour texture (not a pass node, which would re-render the scene). */
  constructor(source: THREE.Texture, params?: Partial<ExposureParams>) {
    this.source = texture(source);
    for (const [k, v] of Object.entries(params ?? {}))
      (this as unknown as Record<string, { value: number }>)[k]!.value = v;
    this.material.name = 'AutoExposure';
    this.material.fragmentNode = this.meter();
    this.value = exp(this.current.sample(vec2(0.5, 0.5)).r.mul(Math.LN2));
  }

  private meter(): THREE.Node<'vec4'> {
    return Fn(() => {
      let sumW = 0;
      let acc: THREE.Node<'float'> = float(0);
      for (let y = 0; y < GRID_Y; y++) {
        for (let x = 0; x < GRID_X; x++) {
          const u = (x + 0.5) / GRID_X;
          const v = (y + 0.5) / GRID_Y;
          const w = Math.exp(-(((u - 0.5) / 0.28) ** 2) - ((v - 0.52) / 0.32) ** 2);
          sumW += w;
          const c = this.source.sample(vec2(u, v)).rgb;
          // Clamp so specular glints and bulbs do not dominate the meter.
          const l = min(max(dot(c, LUMA), 1e-4), 6);
          acc = acc.add(log2(l).mul(w));
        }
      }
      const avgLog = acc.div(sumW);
      const target = log2(this.key).sub(avgLog).mul(this.strength).clamp(this.minEv, this.maxEv);
      const prev = this.prev.sample(vec2(0.5, 0.5)).r;
      const rate = target.lessThan(prev).select(this.speedUp, this.speedDown);
      const k = max(float(1).sub(exp(deltaTime.min(0.25).mul(rate).negate())), this.snap);
      return vec4(mix(prev, target, k), avgLog, 0, 1);
    })() as THREE.Node<'vec4'>;
  }

  /** Runs the meter; call once per frame before the post pipeline. */
  update(renderer: THREE.WebGPURenderer): void {
    rendererState = THREE.RendererUtils.resetRendererState(renderer, rendererState as RendererState);
    [this.read, this.write] = [this.write, this.read];
    this.prev.value = this.read.texture;
    this.current.value = this.write.texture;
    renderer.setRenderTarget(this.write);
    this.quad.render(renderer);
    THREE.RendererUtils.restoreRendererState(renderer, rendererState);
    this.snap.value = 0;
  }

  /** Debug/tests: reads back the adapted log2 exposure and the metered log2 luminance. */
  async readback(renderer: THREE.WebGPURenderer): Promise<{ ev: number; avgLog: number }> {
    const px = (await renderer.readRenderTargetPixelsAsync(this.write, 0, 0, 1, 1)) as ArrayLike<number>;
    const half = (v: number) => (px instanceof Uint16Array ? THREE.DataUtils.fromHalfFloat(v) : v);
    return { ev: half(px[0]!), avgLog: half(px[1]!) };
  }

  dispose(): void {
    this.read.dispose();
    this.write.dispose();
    this.material.dispose();
  }
}
