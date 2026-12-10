/**
 * Dedicated rigged boxing referee: realistic PBR-textured human mesh with championship referee
 * attire (powder-blue collared shirt, black silk bow tie, commission badge, leather belt, dark
 * slacks, black shoes) and procedural boxing-official animation (athletic ready stance, stride
 * footwork when circling the fighters, head tracking, breathing, and impact reactions).
 */
import * as THREE from 'three/webgpu';
import { float, texture, uv, vec3 } from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

export interface RefereeAsset {
  scene: THREE.Group;
}

const REFEREE_ASSET_VERSION = 2;

/** Loads the meshopt-compressed rigged referee GLB (returns `null` if unavailable, e.g. in tests). */
export async function loadRefereeAsset(base: string): Promise<RefereeAsset | null> {
  try {
    const gltf = await new GLTFLoader()
      .setMeshoptDecoder(MeshoptDecoder)
      .loadAsync(`${base}models/referee.glb?v=${REFEREE_ASSET_VERSION}`);
    return { scene: gltf.scene };
  } catch {
    return null;
  }
}

/**
 * Upgrades the referee's standard GLB material to a physically-based TSL material matching the
 * MetaHuman boxers' lighting calibration: warm subsurface scatter on skin, soft cloth sheen on
 * shirt/slacks, and subtle satin sheen on the silk bow tie.
 */
function upgradeMaterial(src: THREE.Material): THREE.Material {
  if (!(src instanceof THREE.MeshStandardMaterial)) return src;
  if (src.name === 'RefBowtie') {
    const m = new THREE.MeshPhysicalNodeMaterial({
      color: src.color.clone(),
      roughness: 0.34,
      metalness: 0.04,
      sheen: 0.42,
      sheenRoughness: 0.42,
      sheenColor: new THREE.Color(0x3a3e4a),
    });
    m.name = src.name;
    return m;
  }
  if (src.name === 'RefCollar') {
    const m = new THREE.MeshPhysicalNodeMaterial({
      color: src.color.clone(),
      roughness: 0.86,
      metalness: 0,
      sheen: 0.24,
      sheenRoughness: 0.8,
      sheenColor: new THREE.Color(0x98b4d0),
    });
    m.name = src.name;
    return m;
  }
  if (!src.map) return src;
  const m = new THREE.MeshSSSNodeMaterial();
  m.name = src.name;
  m.map = src.map;
  m.normalMap = src.normalMap;
  m.roughnessMap = src.roughnessMap;
  m.aoMap = src.aoMap;
  m.metalnessMap = src.metalnessMap;
  m.roughness = src.roughness;
  m.metalness = src.metalness;
  m.sheen = 0.16;
  m.sheenRoughness = 0.78;
  m.sheenColor = new THREE.Color(0xb8c0cc);
  m.normalScale.copy(src.normalScale).multiplyScalar(1.15);
  // Subtle warm subsurface scattering weighted onto warm skin pixels (r > b) so ears/cheeks/hands
  // match the MetaHuman boxers' warm rim glow under the overhead ring spotlights.
  const base = texture(src.map, uv()).rgb;
  const skinWarmth = base.r.sub(base.b).sub(0.06).mul(5).clamp(0, 1);
  m.thicknessColorNode = base.mul(vec3(0.95, 0.36, 0.24)).mul(skinWarmth);
  m.thicknessDistortionNode = float(0.16);
  m.thicknessAmbientNode = float(0.008);
  m.thicknessAttenuationNode = float(0.24);
  m.thicknessPowerNode = float(2.6);
  m.thicknessScaleNode = skinWarmth.mul(0.22);
  return m;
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
        if (Array.isArray(mesh.material)) {
          mesh.material = mesh.material.map(upgradeMaterial);
        } else if (mesh.material) {
          mesh.material = upgradeMaterial(mesh.material);
        }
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

    // Athletic boxing referee ready stance: lowered center of gravity, forward attentive lean.
    const pelvis = this.bones['pelvis'];
    if (pelvis) {
      const bob = Math.abs(Math.sin(walkPhase)) * 0.018 * moveBlend + breathe * 0.004;
      pelvis.bone.position.set(pelvis.pos.x + sway, pelvis.pos.y - 0.036 - alert * 0.02 + bob, pelvis.pos.z);
      this.setBoneRot('pelvis', 0.055 + alert * 0.045, Math.sin(walkPhase) * 0.06 * moveBlend, sway * 0.5);
    }

    // Upper body leans attentively toward the exchange.
    this.setBoneRot(
      'spine',
      0.085 + alert * 0.095 + breathe * 0.012,
      -Math.sin(walkPhase) * 0.04 * moveBlend,
      -sway * 0.4,
    );
    this.setBoneRot('chest', 0.065 + alert * 0.07 + breathe * 0.016, 0, 0);
    this.setBoneRot('neck', -0.06 - alert * 0.045, this.smoothHeadYaw * 0.45, 0);
    this.setBoneRot('head', -0.05 - alert * 0.055, this.smoothHeadYaw * 0.55, 0);

    // Arms: authentic Undisputed / championship boxing referee ready posture — elbows bent ~65-80 deg,
    // tucked close to ribs with forearms angled inward so hands stay alertly in front of waist/ribs.
    const armForward = -0.26 - alert * 0.18;
    const elbowBend = -1.04 - alert * 0.24;
    const armSwing = stride * 0.2;
    this.setBoneRot('upperArmL', armForward + armSwing, 0.12, -0.1 + alert * 0.03);
    this.setBoneRot('lowerArmL', elbowBend, -0.36, -0.08);
    this.setBoneRot('handL', -0.1, -0.12, 0.06);

    this.setBoneRot('upperArmR', armForward - armSwing, -0.12, 0.1 - alert * 0.03);
    this.setBoneRot('lowerArmR', elbowBend, 0.36, 0.08);
    this.setBoneRot('handR', -0.1, 0.12, -0.06);

    // Legs: athletic referee stance flex + smooth circling stride footwork.
    const baseKnee = 0.28 + alert * 0.11;
    const baseThigh = -0.16 - alert * 0.065;
    this.setBoneRot('thighL', baseThigh + stride - liftL * 0.55, 0.09, 0.055);
    this.setBoneRot('calfL', baseKnee + liftL, 0, 0);
    this.setBoneRot('footL', -baseThigh - baseKnee * 0.5 - stride * 0.35, 0, 0);

    this.setBoneRot('thighR', baseThigh + strideOpp - liftR * 0.55, -0.09, -0.055);
    this.setBoneRot('calfR', baseKnee + liftR, 0, 0);
    this.setBoneRot('footR', -baseThigh - baseKnee * 0.5 - strideOpp * 0.35, 0, 0);
  }
}
