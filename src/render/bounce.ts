import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import { LightProbeGrid } from 'three/addons/lighting/LightProbeGrid.js';
import { LightProbeGridNode } from 'three/addons/tsl/lighting/LightProbeGridNode.js';

/**
 * Probe-grid light node that scales the baked irradiance by an RGB factor (`light.color` ×
 * `light.intensity`) instead of a scalar, so the bounce can be re-tinted every frame without a re-bake.
 */
class TintedProbeGridNode extends LightProbeGridNode {
  private readonly tint = new THREE.Color();

  constructor(light: THREE.Light | null = null) {
    super(light);
    this._intensity = uniform(new THREE.Color(1, 1, 1));
  }

  override update(frame: unknown): boolean | undefined {
    const result = super.update(frame);
    const light = this.light as LightProbeGrid;
    this._intensity.value = this.tint.copy(light.color).multiplyScalar(light.intensity);
    return result;
  }
}

/** Registers the tinted grid node; call before the first `LightProbeGrid.bake()` on this renderer. */
export function useTintedProbeGrid(renderer: THREE.WebGPURenderer): void {
  if (renderer.library.getLightNodeClass(LightProbeGrid) === null) {
    renderer.library.addLight(TintedProbeGridNode, LightProbeGrid);
  }
}

/** Hue of the LED ribbon boards (their banner text is #ff3b5c on dark red). */
const LED_HUE = new THREE.Color(1, 0.26, 0.38);
/** Camera flashes and the hit strobe are near-white. */
const FLASH_HUE = new THREE.Color(1, 0.97, 0.92);

/**
 * Runtime state of the arena's dynamic light sources and their effect on the baked bounce light:
 * the LED boards breathe and strobe on hits, camera flashes pop at a rate tied to crowd excitement,
 * and both add their colour to the probe grid's tint. At rest the tint is white (the baked look).
 */
export class ArenaBounce {
  /** LED board brightness multiplier (1 = baked level). */
  led = 1;
  /** Camera-flash energy, decaying. */
  flash = 0;
  /** Probe-grid tint for this frame. */
  readonly tint = new THREE.Color(1, 1, 1);
  private time = 0;
  private strobe = 0;
  private seed = 7;

  /** A landed punch: the boards strobe and a burst of flashes goes off. */
  hit(strength: number): void {
    const s = THREE.MathUtils.clamp(strength, 0, 1.5);
    this.strobe = Math.min(1.2, this.strobe + 0.4 + s * 0.5);
    this.flash = Math.min(1.5, this.flash + 0.25 + s * 0.45);
  }

  update(dt: number, excitement: number): void {
    this.time += dt;
    const decay = Math.exp(-dt * 7);
    this.strobe *= Math.exp(-dt * 4);
    this.flash *= decay;
    // Ambient flash popping, matching the flash sprites' rate (more when the crowd is excited).
    const rate = 1.5 + excitement * 6;
    if (this.random() < rate * dt) this.flash = Math.min(1.5, this.flash + 0.06 + this.random() * 0.1);
    this.led = 0.9 + 0.1 * Math.sin(this.time * 2.1) + excitement * 0.12 + this.strobe * 0.9;
    const l = (this.led - 1) * 0.18;
    const f = this.flash * 0.3;
    this.tint.setRGB(
      1 + LED_HUE.r * l + FLASH_HUE.r * f,
      1 + LED_HUE.g * l + FLASH_HUE.g * f,
      1 + LED_HUE.b * l + FLASH_HUE.b * f,
    );
  }

  private random(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return (this.seed - 1) / 2147483646;
  }
}
