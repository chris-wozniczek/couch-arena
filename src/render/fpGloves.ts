/**
 * First-person gloves driven by the tracked (and latency-predicted) arm positions. Forearms are wrapped
 * capsules from elbow to wrist; gloves orient along the forearm and roll for hooks.
 */
import * as THREE from 'three/webgpu';
import type { BodyFeatures } from '../core/body';
import type { Hand } from '../core/types';
import { trackedRoll } from './animators';
import { GLOVE_INSET, makeFirstPersonGloveLogo, makeGlove, orientGlove } from './gloves';
import { noiseNormalMap } from './textures';

const SHOULDER_OFFSET = new THREE.Vector3(0, -0.3, -0.12);
const UP = new THREE.Vector3(0, 1, 0);
const FORWARD = new THREE.Vector3(0, 0, -1);
const LOGO_OFFSET = new THREE.Vector3(0, 0, -0.105);
const logoOffsetScratch = new THREE.Vector3();

export class FirstPersonGloves {
  group = new THREE.Group();
  private gloves: Record<Hand, THREE.Mesh>;
  private logos: Record<Hand, THREE.Group | null>;
  private arms: Record<Hand, THREE.Mesh>;
  private reach = 0.66;
  visible = true;
  private roll: Record<Hand, number> = { left: 0.45, right: 0.45 };
  /** Block recoil: gloves get knocked back toward the face, then spring out. */
  private recoil = 0;
  private recoilV = 0;
  /** Last glove world positions (for impact FX). */
  world: Record<Hand, THREE.Vector3> = { left: new THREE.Vector3(), right: new THREE.Vector3() };

  constructor(camera: THREE.Camera, color = 0x1b3fa6) {
    this.gloves = { left: makeGlove(color, true), right: makeGlove(color, false) };
    this.logos = { left: makeFirstPersonGloveLogo(color), right: makeFirstPersonGloveLogo(color) };
    const skinPores = typeof document !== 'undefined' ? noiseNormalMap(128, 36, 1.8, 19) : null;
    if (skinPores) skinPores.repeat.set(4, 8);
    const armMat = new THREE.MeshPhysicalMaterial({
      color: 0x8b624b,
      roughness: 0.54,
      normalMap: skinPores,
      normalScale: new THREE.Vector2(0.32, 0.32),
      sheen: 0.14,
      sheenRoughness: 0.68,
      sheenColor: new THREE.Color(0xd2a284),
    });
    const armGeo = new THREE.CapsuleGeometry(0.038, 1, 6, 20);
    this.arms = { left: new THREE.Mesh(armGeo, armMat), right: new THREE.Mesh(armGeo, armMat) };
    for (const h of ['left', 'right'] as const) {
      this.gloves[h].castShadow = false;
      this.gloves[h].scale.multiplyScalar(0.93);
      this.group.add(this.gloves[h], this.arms[h]);
      if (this.logos[h]) this.group.add(this.logos[h]!);
    }
    camera.add(this.group);
  }

  /** Knock the gloves back (0..1) when a punch lands on the guard. */
  absorb(strength: number): void {
    this.recoilV -= 3 + strength * 5;
  }

  /** Body frame (x right, y up, z toward camera=forward for the player) → camera local (−z forward). */
  private toCam(p: { x: number; y: number; z: number }, k: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set(p.x * k, p.y * k, -p.z * k).add(SHOULDER_OFFSET);
  }

  update(f: BodyFeatures | null, dt = 1 / 60): void {
    const steps = Math.ceil(Math.min(dt, 0.25) * 240);
    const h = Math.min(dt, 0.25) / Math.max(1, steps);
    for (let i = 0; i < steps; i++) {
      this.recoilV += (-260 * this.recoil - 22 * this.recoilV) * h;
      this.recoil += this.recoilV * h;
    }
    this.group.position.set(0, this.recoil * 0.25, -this.recoil);
    this.group.visible = this.visible && !!f;
    if (!f) return;
    const k = this.reach / Math.max(0.35, f.armLength);
    const w = new THREE.Vector3();
    const e = new THREE.Vector3();
    for (const h of ['left', 'right'] as const) {
      const a = f.arms[h];
      this.toCam(a.wrist, k, w);
      this.toCam(a.elbow, k, e);
      // Keep gloves in front of the near plane and slightly below eye line at guard.
      w.z = Math.min(w.z, -0.3);
      const dir = w.clone().sub(e);
      const len = Math.max(0.05, dir.length());
      dir.normalize();
      const g = this.gloves[h];
      g.position.copy(w).addScaledVector(dir, GLOVE_INSET * 0.93);
      const lateral = Math.abs(a.wrist.x - a.shoulder.x);
      const want = trackedRoll(a.extension, lateral);
      this.roll[h] += (want - this.roll[h]) * Math.min(1, dt * 20);
      orientGlove(g.quaternion, dir, UP, FORWARD, this.roll[h], h);
      const logo = this.logos[h];
      if (logo) {
        logo.position.copy(g.position).add(logoOffsetScratch.copy(LOGO_OFFSET).applyQuaternion(g.quaternion));
        logo.position.z += 0.004;
      }
      const arm = this.arms[h];
      const forearm = Math.max(0.04, len - 0.035);
      arm.position.copy(e).addScaledVector(dir, forearm / 2);
      arm.scale.set(1, forearm, 1);
      arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      g.getWorldPosition(this.world[h]);
    }
  }
}
