/**
 * Dedicated rigged boxing referee: realistic PBR-textured human mesh with championship referee
 * attire (powder-blue collared shirt, black silk bow tie, commission badge, leather belt, dark
 * slacks, black shoes) and procedural boxing-official animation (athletic ready stance, stride
 * footwork when circling the fighters, head tracking, breathing, and impact reactions).
 */
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

export interface RefereeAsset {
  scene: THREE.Group;
}

/** Loads the meshopt-compressed rigged referee GLB (returns `null` if unavailable, e.g. in tests). */
export async function loadRefereeAsset(base: string): Promise<RefereeAsset | null> {
  try {
    const gltf = await new GLTFLoader()
      .setMeshoptDecoder(MeshoptDecoder)
      .loadAsync(`${base}models/referee.glb`);
    return { scene: gltf.scene };
  } catch {
    return null;
  }
}

interface BoneRest {
  bone: THREE.Bone;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
}

const EULER = new THREE.Euler();
const QUAT = new THREE.Quaternion();
const VEL = new THREE.Vector3();

export class Referee {
  readonly root = new THREE.Group();
  private readonly bones: Record<string, BoneRest> = {};
  private readonly lastPos = new THREE.Vector3();
  private hasLastPos = false;
  private clock = 0;
  private walkPhase = 0;
  private smoothSpeed = 0;
  private alert = 0;
  private targetHeadYaw = 0;
  private smoothHeadYaw = 0;

  constructor(asset: RefereeAsset) {
    const model = asset.scene;
    model.traverse((obj) => {
      if ((obj as THREE.Bone).isBone) {
        const bone = obj as THREE.Bone;
        this.bones[bone.name] = {
          bone,
          pos: bone.position.clone(),
          quat: bone.quaternion.clone(),
        };
      }
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        mesh.userData.referee = true;
      }
    });
    this.root.add(model);
    this.applyPose(0, 0, 0, 0);
  }

  setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  /** Big hits make the referee lean in and raise his hands in alert readiness. */
  react(strength: number): void {
    this.alert = Math.min(1, Math.max(this.alert, strength));
  }

  /** Immediately places the referee on the ring canvas (y = ring floor) and updates his stance. */
  setTransform(position: THREE.Vector3, yaw: number, dt = 0): void {
    if (dt > 0 && this.hasLastPos) {
      VEL.copy(position).sub(this.lastPos).divideScalar(dt);
      const speed = Math.hypot(VEL.x, VEL.z);
      const blend = 1 - Math.exp(-dt * 10);
      this.smoothSpeed += (Math.min(speed, 2.2) - this.smoothSpeed) * blend;
      if (this.smoothSpeed > 0.08) {
        this.walkPhase += dt * (3.2 + this.smoothSpeed * 2.4);
      }
      this.clock += dt;
      this.alert = Math.max(0, this.alert - dt * 0.75);
      // Subtle head glance between the two fighters.
      const glanceWave = Math.sin(this.clock * 0.85) * 0.14 + Math.sin(this.clock * 2.1) * 0.05;
      this.targetHeadYaw = glanceWave;
      this.smoothHeadYaw += (this.targetHeadYaw - this.smoothHeadYaw) * (1 - Math.exp(-dt * 6));
    } else if (!this.hasLastPos) {
      this.smoothSpeed = 0;
      this.smoothHeadYaw = 0.04;
    }

    this.lastPos.copy(position);
    this.hasLastPos = true;
    this.root.position.set(position.x, position.y, position.z);
    this.root.rotation.y = yaw;
    this.applyPose(this.clock, this.walkPhase, this.smoothSpeed, this.alert);
  }

  private setBoneRot(name: string, rx: number, ry: number, rz: number): void {
    const entry = this.bones[name];
    if (!entry) return;
    EULER.set(rx, ry, rz, 'XYZ');
    QUAT.setFromEuler(EULER);
    entry.bone.quaternion.copy(entry.quat).multiply(QUAT);
  }

  private applyPose(t: number, walkPhase: number, speed: number, alert: number): void {
    const breathe = Math.sin(t * 2.1);
    const sway = Math.sin(t * 0.95) * 0.018;
    const moveBlend = Math.min(1, speed / 0.85);
    const stride = Math.sin(walkPhase) * 0.34 * moveBlend;
    const strideOpp = -stride;
    const liftL = Math.max(0, Math.cos(walkPhase)) * 0.28 * moveBlend;
    const liftR = Math.max(0, -Math.cos(walkPhase)) * 0.28 * moveBlend;

    // Athletic boxing referee ready stance: slight knee bend, lowered center of gravity, forward lean.
    const pelvis = this.bones['pelvis'];
    if (pelvis) {
      const bob = Math.abs(Math.sin(walkPhase)) * 0.018 * moveBlend + breathe * 0.004;
      pelvis.bone.position.set(pelvis.pos.x + sway, pelvis.pos.y - 0.026 - alert * 0.018 + bob, pelvis.pos.z);
      this.setBoneRot('pelvis', 0.04 + alert * 0.04, Math.sin(walkPhase) * 0.06 * moveBlend, sway * 0.5);
    }

    // Upper body leans attentively toward the action.
    this.setBoneRot(
      'spine',
      0.065 + alert * 0.09 + breathe * 0.012,
      -Math.sin(walkPhase) * 0.04 * moveBlend,
      -sway * 0.4,
    );
    this.setBoneRot('chest', 0.055 + alert * 0.07 + breathe * 0.016, 0, 0);
    this.setBoneRot('neck', -0.05 - alert * 0.04, this.smoothHeadYaw * 0.45, 0);
    this.setBoneRot('head', -0.04 - alert * 0.05, this.smoothHeadYaw * 0.55, 0);

    // Arms: classic referee ready posture — elbows tucked close to ribs, forearms bent forward at waist.
    const armForward = -0.22 - alert * 0.22;
    const elbowBend = -0.78 - alert * 0.28;
    const armSwing = stride * 0.24;
    this.setBoneRot('upperArmL', armForward + armSwing, 0.08, 0.04 + alert * 0.04);
    this.setBoneRot('lowerArmL', elbowBend, -0.32, -0.08);
    this.setBoneRot('handL', -0.08, -0.1, 0.05);

    this.setBoneRot('upperArmR', armForward - armSwing, -0.08, -0.04 - alert * 0.04);
    this.setBoneRot('lowerArmR', elbowBend, 0.32, 0.08);
    this.setBoneRot('handR', -0.08, 0.1, -0.05);

    // Legs: subtle athletic flex + smooth walking stride when circling the fighters.
    const baseKnee = 0.22 + alert * 0.1;
    const baseThigh = -0.12 - alert * 0.06;
    this.setBoneRot('thighL', baseThigh + stride - liftL * 0.55, 0.06, 0.04);
    this.setBoneRot('calfL', baseKnee + liftL, 0, 0);
    this.setBoneRot('footL', -baseThigh - baseKnee * 0.5 - stride * 0.35, 0, 0);

    this.setBoneRot('thighR', baseThigh + strideOpp - liftR * 0.55, -0.06, -0.04);
    this.setBoneRot('calfR', baseKnee + liftR, 0, 0);
    this.setBoneRot('footR', -baseThigh - baseKnee * 0.5 - strideOpp * 0.35, 0, 0);
  }
}
