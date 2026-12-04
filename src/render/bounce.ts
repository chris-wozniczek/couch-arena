import * as THREE from 'three/webgpu';
import { normalWorld, uniform } from 'three/tsl';
import { LightProbeGrid } from 'three/addons/lighting/LightProbeGrid.js';
import { LightProbeGridNode } from 'three/addons/tsl/lighting/LightProbeGridNode.js';

const LED_DIRECTIONS = [
  new THREE.Vector3(0, 0, 1),
  new THREE.Vector3(1, 0, 0),
  new THREE.Vector3(0, 0, -1),
  new THREE.Vector3(-1, 0, 0),
];

class TintedProbeGridNode extends LightProbeGridNode {
  private readonly fallbackBounce = new ArenaBounce();
  private readonly base = uniform(new THREE.Vector3(1, 1, 1));
  private readonly intensity = uniform(1);
  private readonly ledColors = Array.from({ length: 4 }, () => uniform(new THREE.Vector3()));
  private readonly ledDirections = LED_DIRECTIONS.map((direction) => uniform(direction.clone()));
  private readonly flashColor = uniform(new THREE.Vector3());
  private readonly flashDirection = uniform(new THREE.Vector3(0, 1, 0));

  constructor(light: THREE.Light | null = null) {
    super(light);
    let directional = this.base.mul(1);
    for (let side = 0; side < 4; side++) {
      directional = directional.add(
        this.ledColors[side]!.mul(normalWorld.dot(this.ledDirections[side]!).clamp(0, 1)),
      );
    }
    directional = directional.add(this.flashColor.mul(normalWorld.dot(this.flashDirection).clamp(0, 1)));
    this._intensity = directional.mul(this.intensity);
  }

  override update(_frame: unknown): boolean | undefined {
    const light = this.light as LightProbeGrid;
    const bounce = (light.userData.arenaBounce as ArenaBounce | undefined) ?? this.fallbackBounce;
    const uniforms = this as unknown as {
      _min: { value: THREE.Vector3 };
      _max: { value: THREE.Vector3 };
      _resolution: { value: THREE.Vector3 };
      _falloff: { value: number };
    };
    uniforms._min.value.copy(light.boundingBox.min);
    uniforms._max.value.copy(light.boundingBox.max);
    uniforms._resolution.value.copy(light.resolution);
    uniforms._falloff.value = light.falloff;
    this.intensity.value = light.intensity;
    this.base.value.copy(bounce.base);
    for (let side = 0; side < 4; side++) {
      this.ledColors[side]!.value.copy(bounce.ledColors[side]!);
      this.ledDirections[side]!.value.copy(bounce.ledDirections[side]!);
    }
    this.flashColor.value.copy(bounce.flashColor);
    this.flashDirection.value.copy(bounce.flashDir);
    return undefined;
  }
}

/** Registers the tinted grid node; call before the first `LightProbeGrid.bake()` on this renderer. */
export function useTintedProbeGrid(renderer: THREE.WebGPURenderer): void {
  if (renderer.library.getLightNodeClass(LightProbeGrid) === null) {
    renderer.library.addLight(TintedProbeGridNode, LightProbeGrid);
  }
}

/** Hue of the LED ribbon boards (their banner text is #ff3b5c on dark red). */
const LED_HUE = new THREE.Vector3(1, 0.26, 0.38);
/** Camera flashes and the hit strobe are near-white. */
const FLASH_HUE = new THREE.Vector3(1, 0.97, 0.92);
const LED_PHASES = [0, Math.PI / 2, Math.PI, (Math.PI * 3) / 2];

/**
 * Runtime state of the arena's dynamic light sources and their effect on the baked bounce light:
 * the LED boards breathe out of phase and strobe on hits, while camera flashes pop at a rate tied to
 * crowd excitement. Their per-side colours and directions feed the probe-grid light node.
 */
export class ArenaBounce {
  readonly base = new THREE.Vector3(1, 1, 1);
  readonly ledDirections = LED_DIRECTIONS.map((direction) => direction.clone());
  readonly ledColors = Array.from({ length: 4 }, () => new THREE.Vector3());
  readonly ledBrightness = [1, 1, 1, 1];
  /** Camera-flash energy, decaying. */
  flash = 0;
  readonly flashColor = new THREE.Vector3();
  readonly flashDir = new THREE.Vector3(0, 1, 0);
  private time = 0;
  private strobe = 0;
  private seed = 7;

  /** A landed punch: the boards strobe and a burst of flashes goes off. */
  hit(strength: number): void {
    const s = THREE.MathUtils.clamp(strength, 0, 1.5);
    this.strobe = Math.min(1.2, this.strobe + 0.4 + s * 0.5);
    this.flash = Math.min(1.5, this.flash + 0.25 + s * 0.45);
    this.chooseFlashDirection();
  }

  update(dt: number, excitement: number): void {
    this.time += dt;
    const decay = Math.exp(-dt * 7);
    this.strobe *= Math.exp(-dt * 4);
    this.flash *= decay;
    // Ambient flash popping, matching the flash sprites' rate (more when the crowd is excited).
    const rate = 1.5 + excitement * 6;
    if (this.random() < rate * dt) {
      this.flash = Math.min(1.5, this.flash + 0.06 + this.random() * 0.1);
      this.chooseFlashDirection();
    }
    for (let side = 0; side < 4; side++) {
      const breathe = Math.sin(this.time * 2.1 + LED_PHASES[side]!) * 0.1;
      this.ledBrightness[side] = 0.9 + breathe + excitement * 0.12 + this.strobe * 0.9;
      this.ledColors[side]!.copy(LED_HUE).multiplyScalar(this.strobe * this.ledBrightness[side]! * 0.16);
    }
    this.flashColor.copy(FLASH_HUE).multiplyScalar(this.flash * 0.3);
  }

  private chooseFlashDirection(): void {
    const direction = this.ledDirections[Math.floor(this.random() * this.ledDirections.length)]!;
    const upwardTilt = 0.25 + this.random() * 0.55;
    this.flashDir.set(direction.x, upwardTilt, direction.z).normalize();
  }

  private random(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return (this.seed - 1) / 2147483646;
  }
}
