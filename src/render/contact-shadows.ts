/**
 * Contact shadows: soft dark footprints under each fighter's feet plus a wide occlusion blob under the
 * body, evaluated analytically in the canvas shader (a few ellipses, no extra draw or render target).
 * The 2048² key-light shadow maps are too coarse to ground the feet; footprints fade out as a foot
 * lifts off the canvas. Darkening the albedo dims both direct and bounced light, like real occlusion.
 */
import * as THREE from 'three/webgpu';
import { float, positionWorld, smoothstep, uniform, uniformArray, vec2 } from 'three/tsl';

export interface ContactCaster {
  root: THREE.Object3D;
  footWorld(side: 'l' | 'r', ankle: THREE.Vector3, ball: THREE.Vector3): void;
  pelvisWorld(out?: THREE.Vector3): THREE.Vector3;
}

/** Fighters that can stand in the ring; per fighter: left foot, right foot, body. */
const MAX_CASTERS = 2;
const PER_CASTER = 3;
const FOOT_DARKNESS = 0.55;
const BODY_DARKNESS = 0.28;

export class ContactShadows {
  casters: readonly ContactCaster[] = [];
  /** Global strength (0 turns the effect off, e.g. on Low). */
  readonly strength = uniform(1);
  /** Per ellipse: centre x, centre z, cos(yaw), sin(yaw). */
  readonly xform: THREE.Vector4[];
  /** Per ellipse: half length, half width, darkness, unused. */
  readonly shape: THREE.Vector4[];
  private readonly xformNode;
  private readonly shapeNode;
  private readonly ankle = new THREE.Vector3();
  private readonly ball = new THREE.Vector3();

  constructor(private readonly floorY: number) {
    const n = MAX_CASTERS * PER_CASTER;
    this.xform = Array.from({ length: n }, () => new THREE.Vector4(0, 0, 1, 0));
    this.shape = Array.from({ length: n }, () => new THREE.Vector4(1, 1, 0, 0));
    this.xformNode = uniformArray(this.xform, 'vec4');
    this.shapeNode = uniformArray(this.shape, 'vec4');
  }

  /** Light that reaches a canvas point (1 = unoccluded), for multiplying into the canvas albedo. */
  visibility(): THREE.Node<'float'> {
    let occlusion: THREE.Node<'float'> = float(0);
    for (let i = 0; i < this.xform.length; i++) {
      const xf = this.xformNode.element(i) as unknown as THREE.Node<'vec4'>;
      const sh = this.shapeNode.element(i) as unknown as THREE.Node<'vec4'>;
      const d = positionWorld.xz.sub(xf.xy);
      // Rotate into the ellipse frame (x along the foot), normalise by its half axes.
      const local = vec2(d.x.mul(xf.z).add(d.y.mul(xf.w)), d.y.mul(xf.z).sub(d.x.mul(xf.w))).div(sh.xy);
      const falloff = smoothstep(0.1, 1, local.length()).oneMinus();
      occlusion = occlusion.add(falloff.mul(falloff).mul(sh.z));
    }
    return occlusion.mul(this.strength).clamp(0, 0.8).oneMinus();
  }

  update(): void {
    const { ankle, ball } = this;
    for (let ci = 0; ci < MAX_CASTERS; ci++) {
      const caster = this.casters[ci];
      const visible = !!caster?.root.visible && this.strength.value > 0;
      const base = ci * PER_CASTER;
      if (!caster || !visible) {
        for (let k = 0; k < PER_CASTER; k++) this.shape[base + k]!.z = 0;
        continue;
      }
      (['l', 'r'] as const).forEach((side, k) => {
        caster.footWorld(side, ankle, ball);
        const dx = ball.x - ankle.x;
        const dz = ball.z - ankle.z;
        const len = Math.hypot(dx, dz);
        // Heel to toe, centred a little ahead of the ankle along the ankle→ball line.
        this.xform[base + k]!.set(
          ankle.x + dx * 0.55,
          ankle.z + dz * 0.55,
          len > 1e-4 ? dx / len : 1,
          len > 1e-4 ? dz / len : 0,
        );
        const lift = Math.min(ball.y, ankle.y - 0.06) - this.floorY;
        this.shape[base + k]!.set(
          len * 0.5 + 0.11,
          0.075,
          FOOT_DARKNESS * (1 - THREE.MathUtils.smoothstep(lift, 0.03, 0.2)),
          0,
        );
      });
      const pelvis = caster.pelvisWorld(ankle);
      this.xform[base + 2]!.set(pelvis.x, pelvis.z, 1, 0);
      const height = pelvis.y - this.floorY;
      // Wider and darker as the body nears the canvas (crouch, knockdown).
      const near = 1 - THREE.MathUtils.smoothstep(height, 0.3, 1.3);
      this.shape[base + 2]!.set(
        0.42 + near * 0.35,
        0.42 + near * 0.35,
        BODY_DARKNESS * (0.7 + near * 0.6),
        0,
      );
    }
  }
}
