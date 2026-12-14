/**
 * Rigged 3D boxer: a MetaHuman driven by a Quaternius control skeleton, extended with a
 * procedural layer on top of the mixer (aim-based two-bone arm IK for guard/jab/cross/hook/uppercut,
 * spine lean for slips/ducks, spring-damped hit reactions) and a clip-driven KO/celebration layer.
 *
 * Fighter frame (used by every driver): origin at the shoulder midpoint, x = fighter's right,
 * y = up, z = toward the opponent — the same convention as `core/body` features, so tracked players
 * and network snapshots drive the rig directly.
 */
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import {
  exp,
  cameraPosition,
  float,
  materialColor,
  mix,
  mx_noise_float,
  normalLocal,
  normalMap,
  normalWorld,
  positionGeometry,
  positionLocal,
  positionWorld,
  sin,
  smoothstep as tslSmoothstep,
  uniform,
  texture,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { solveElbow } from '../core/synthetic';
import type { Hand, PunchType, Target, Vec3 } from '../core/types';
import { RING_HALF } from './arena';
import {
  type BoxingReaction,
  HIPS_Y,
  IDLE_DURATION,
  LEFT_ANKLE,
  MOTION_CHANNELS,
  RIGHT_ANKLE,
  boxingReactionDuration,
  sampleBoxingMotion,
  sampleBoxingReaction,
} from './boxing-mocap';
import { stanceFoot } from './footwork';
import { GLOVE_INSET, makeGlove, orientGlove } from './gloves';
import { loadMetaHuman, MetaHumanRig } from './metahuman';
import type { QualityTier } from './engine';
import { addBoxingKit } from './boxer-kit';
import { noiseNormalMap } from './textures';

let poreMap: THREE.CanvasTexture | undefined;
const SPRAY_COUNT = 56;
const sprayGeometry = new THREE.IcosahedronGeometry(1, 0);
const sprayMaterial = new THREE.MeshBasicMaterial({ color: 0xc9e4ff });
const sprayOrigin = new THREE.Vector3();
const sprayTransform = new THREE.Matrix4();

interface Assets {
  controls: ControlJoint;
  fighters: readonly [GLTF, GLTF];
  clips: Map<string, THREE.AnimationClip>;
}

interface ControlJoint {
  name: string;
  p: [number, number, number];
  q: [number, number, number, number];
  children: ControlJoint[];
}

function controlBone(joint: ControlJoint, bones: Record<string, THREE.Bone>): THREE.Bone {
  const bone = new THREE.Bone();
  bone.name = joint.name;
  bone.position.fromArray(joint.p);
  bone.quaternion.fromArray(joint.q);
  bones[joint.name] = bone;
  for (const child of joint.children) bone.add(controlBone(child, bones));
  return bone;
}

export async function loadBoxerAssets(base: string, quality: QualityTier): Promise<Assets> {
  const loader = new GLTFLoader();
  const [controls, anims, heavyweight, compact] = await Promise.all([
    fetch(`${base}models/boxer-controls.json`).then((response) => {
      if (!response.ok) throw new Error('Could not load boxer controls');
      return response.json() as Promise<ControlJoint>;
    }),
    loader.loadAsync(`${base}models/boxer-motion.glb`),
    loadMetaHuman(base, 'BoxerA', quality),
    loadMetaHuman(base, 'BoxerB', quality),
  ]);
  const clips = new Map(anims.animations.map((c) => [c.name, c]));
  return { controls, clips, fighters: [heavyweight, compact] };
}

export interface ArmPose {
  wrist: Vec3;
  /** Direction the elbow should bend toward (fighter frame). */
  pole: Vec3;
  /** Glove roll (radians) — palm down for hooks. */
  roll: number;
}

export interface BoxerPose {
  left: ArmPose;
  right: ArmPose;
  /** Head/torso lateral offset (m, +right) and duck (m, down). */
  lean: number;
  duck: number;
  /** Torso yaw (radians, + turns right shoulder forward). */
  twist: number;
  /** Forward lunge (m). */
  lunge: number;
}

/** Glove roll at guard: knuckles up, palms angled toward the face. */
export const GUARD_ROLL = 0.45;

export const GUARD_POSE = (stance: 'orthodox' | 'southpaw' = 'orthodox'): BoxerPose => {
  const leadRight = stance === 'southpaw';
  // Lead hand slightly forward at eye level, rear hand on the cheek; elbows down over the ribs.
  return {
    left: {
      wrist: { x: -0.105, y: leadRight ? 0.1 : 0.09, z: leadRight ? 0.21 : 0.3 },
      pole: { x: -0.35, y: -1, z: 0.05 },
      roll: GUARD_ROLL,
    },
    right: {
      wrist: { x: 0.105, y: leadRight ? 0.09 : 0.1, z: leadRight ? 0.3 : 0.21 },
      pole: { x: 0.35, y: -1, z: 0.05 },
      roll: GUARD_ROLL,
    },
    lean: 0,
    duck: 0,
    twist: 0,
    lunge: 0,
  };
};

/** A resolved punch landing on this boxer, as seen by the renderer. */
export interface HitSpec {
  type: PunchType;
  /** Attacker's punching hand. */
  hand: Hand;
  target: Target;
  /** 0..1 visual strength. */
  strength: number;
  blocked: boolean;
  broadcast?: boolean;
}

/**
 * Bruise sites in the character's bind pose (meters, model faces +z, +x = boxer's left):
 * eyes, cheekbones, mouth/chin, and ribs.
 */
const BRUISE_SITES = {
  eyeL: [0.036, 1.684, 0.078, 0.022],
  eyeR: [-0.036, 1.684, 0.078, 0.022],
  cheekL: [0.052, 1.668, 0.07, 0.028],
  cheekR: [-0.052, 1.668, 0.07, 0.028],
  mouth: [0, 1.622, 0.088, 0.026],
  ribsL: [0.13, 1.24, 0.08, 0.075],
  ribsR: [-0.13, 1.24, 0.08, 0.075],
} as const;
export type BruiseSite = keyof typeof BRUISE_SITES;
const floatUniform = () => uniform(0);
type FloatUniform = ReturnType<typeof floatUniform>;

class Spring {
  x = 0;
  v = 0;
  constructor(
    private k = 120,
    private c = 14,
  ) {}
  kick(v: number): void {
    this.v += v;
  }
  update(dt: number, target = 0): number {
    // Semi-implicit Euler is only stable for small steps with stiff springs.
    const n = Math.ceil(dt / (1 / 120));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v += (-this.k * (this.x - target) - this.c * this.v) * h;
      this.x += this.v * h;
    }
    return this.x;
  }
}

const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpC = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const tmpQ2 = new THREE.Quaternion();
const tmpM = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);
const FORWARD = new THREE.Vector3(0, 0, 1);

interface Leg {
  thigh: THREE.Bone;
  calf: THREE.Bone;
  foot: THREE.Bone;
  rest: THREE.Vector3;
  flat: THREE.Quaternion;
  upper: number;
  lower: number;
}

/** Rotate `bone` (in world space) so that its child at `childWorld` points at `targetWorld`. */
function aimBone(
  bone: THREE.Object3D,
  childWorld: THREE.Vector3,
  targetWorld: THREE.Vector3,
  weight = 1,
): void {
  bone.getWorldPosition(tmpA);
  const cur = tmpB.copy(childWorld).sub(tmpA).normalize();
  const des = tmpC.copy(targetWorld).sub(tmpA).normalize();
  const delta = tmpQ.setFromUnitVectors(cur, des);
  if (weight < 1) delta.slerp(tmpQ2.identity(), 1 - weight);
  const world = bone.getWorldQuaternion(new THREE.Quaternion());
  const parentWorld = bone.parent!.getWorldQuaternion(new THREE.Quaternion());
  const next = delta.multiply(world);
  bone.quaternion.copy(parentWorld.invert().multiply(next));
  bone.updateMatrixWorld(true);
}

export class Boxer {
  root = new THREE.Group();
  model: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  pose: BoxerPose;
  stance: 'orthodox' | 'southpaw' = 'orthodox';
  /** 0 = pure animation clip (KO), 1 = full procedural boxing layer. */
  proceduralWeight = 1;
  private procTarget = 1;
  /** Knockdown state: standing, on the canvas, or in the staged get-up. */
  private downState: 'up' | 'down' | 'rising' = 'up';
  private riseT = 0;
  private collapseT = 0;
  private staggerT = 0;
  private staggerStrength = 0;
  private staggerSide = 1;
  private capturedReaction: BoxingReaction | null = null;
  private reactionTime = 0;
  private reactionStrength = 0;
  private readonly motionOrigin = new THREE.Vector3();
  private readonly motionDelta = new THREE.Vector3();
  private stride = 0;
  private advance = 0;
  private gait = 0;
  private readonly idleMotion = new Float32Array(MOTION_CHANNELS);
  private readonly stepMotion = new Float32Array(MOTION_CHANNELS);
  private readonly legs: Leg[] = [];
  private readonly joint = new THREE.Vector3();
  private readonly footTarget = new THREE.Vector3();
  private readonly kneeTarget = new THREE.Vector3();
  private readonly legForward = new THREE.Vector3();
  private readonly flatFoot = new THREE.Quaternion();
  private readonly legRotation = new THREE.Quaternion();
  private readonly rig: MetaHumanRig;
  private readonly gloveInset: number;
  private bruise = {} as Record<BruiseSite, FloatUniform>;
  private sweat = floatUniform();
  private bones: Record<string, THREE.Bone> = {};
  private actions = new Map<string, THREE.AnimationAction>();
  private current: THREE.AnimationAction | null = null;
  private headSpringX = new Spring(160, 12);
  private headSpringY = new Spring(160, 12);
  private bodySpring = new Spring(90, 11);
  private shake = new Spring(200, 10);
  /** Head snap (yaw from hooks, pitch from straights/uppercuts, roll), torso twist/fold, arm drop. */
  private headYaw = new Spring(110, 9);
  private headPitch = new Spring(120, 10);
  private headRoll = new Spring(120, 10);
  private torsoTwist = new Spring(70, 9);
  private torsoFold = new Spring(55, 8);
  private armDrop = new Spring(40, 9);
  /** Gloves knocked back into the face when a punch lands on the guard. */
  private guardKnock = new Spring(260, 20);
  private knock = 0;
  private shoulderLocal = new THREE.Vector3();
  /** How far the torso (dip, lean, lunge) has carried the shoulders from their calibrated rest point. */
  private shoulderShift = new THREE.Vector3();
  private upperLen = 0.25;
  private foreLen = 0.245;
  readonly gloveL: THREE.Mesh;
  readonly gloveR: THREE.Mesh;
  private readonly gloveClipLeft = uniform(new THREE.Vector3(0, -1000, 0));
  private readonly gloveClipRight = uniform(new THREE.Vector3(0, -1000, 0));
  private target = new THREE.Vector3(0, 1.6, 1);
  private breathe = Math.random() * 10;
  private readonly spray = new THREE.InstancedMesh(sprayGeometry, sprayMaterial, SPRAY_COUNT);
  private readonly sprayStart = new THREE.Vector3();
  private sprayAge = 1;
  private spraySide = 1;
  private sprayStrength = 0;
  /** Current arm-drop amount from body shots (0 = full guard). */
  private drop = 0;
  /** Visual state for hit flash. */
  hurtGlow = 0;
  private materials: Array<THREE.Material & { emissive?: THREE.Color }> = [];

  constructor(assets: Assets, opts: { fighter: 0 | 1; gloveColor: number; trunkTint: number }) {
    this.model = new THREE.Group();
    this.model.add(controlBone(assets.controls, this.bones));
    this.model.visible = false;
    const fighter = cloneSkinned(assets.fighters[opts.fighter].scene);
    this.root.add(this.model, fighter);
    this.root.updateMatrixWorld(true);
    this.rig = new MetaHumanRig(fighter, this.root, this.bones);
    const head = this.rig.bones['head']!.getWorldPosition(new THREE.Vector3());
    const pelvis = this.rig.bones['pelvis']!.getWorldPosition(new THREE.Vector3());
    for (const k of Object.keys(BRUISE_SITES) as BruiseSite[]) this.bruise[k] = floatUniform();
    let body: THREE.SkinnedMesh | undefined;
    fighter.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.castShadow = true;
        m.receiveShadow = true;
        m.frustumCulled = false;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        m.material = mats.map((mm) => {
          const src = mm as THREE.MeshStandardMaterial;
          const skinned = m as THREE.SkinnedMesh;
          if (skinned.isSkinnedMesh && src.name === 'body') body = skinned;
          const c =
            skinned.isSkinnedMesh && /^(head|body)$/.test(src.name)
              ? this.skinMaterial(
                  src,
                  skinned.skeleton.bones[0]!.matrixWorld.clone().multiply(skinned.skeleton.boneInverses[0]!),
                  head,
                  pelvis,
                  opts.fighter,
                )
              : src.name === 'eyes'
                ? this.eyeMaterial(src)
                : src.name === 'teeth'
                  ? new THREE.MeshPhysicalMaterial({
                      map: src.map,
                      normalMap: src.normalMap,
                      color: new THREE.Color(0xeae3da),
                      roughness: 0.26,
                      clearcoat: 0.65,
                      clearcoatRoughness: 0.14,
                    })
                  : /hair|fade|cards/i.test(src.name)
                    ? this.hairMaterial(src)
                    : src.clone();
          c.envMapIntensity = src.name === 'eyes' ? 1.45 : 1.0;
          this.materials.push(c);
          return c;
        }) as unknown as THREE.Material;
        if (mats.length === 1) m.material = (m.material as unknown as THREE.Material[])[0]!;
      }
    });
    if (!body) throw new Error('MetaHuman body mesh is missing');
    addBoxingKit(fighter, this.rig.bones, opts.trunkTint, body, opts.fighter === 0 ? 'VOLKOV' : 'REYES');
    this.mixer = new THREE.AnimationMixer(this.model);
    for (const [name, clip] of assets.clips) this.actions.set(name, this.mixer.clipAction(clip));
    const idle = this.actions.get('Idle_Loop');
    idle?.play();
    this.current = idle ?? null;
    for (const n of ['Death01', 'Fixing_Kneeling']) {
      const a = this.actions.get(n);
      if (a) {
        a.setLoop(THREE.LoopOnce, 1);
        a.clampWhenFinished = true;
      }
    }
    this.pose = GUARD_POSE();
    this.gloveL = makeGlove(opts.gloveColor, true);
    this.gloveR = makeGlove(opts.gloveColor, false);
    const wrist = this.rig.bones['hand_l']!.getWorldPosition(new THREE.Vector3());
    const knuckle = this.rig.bones['middle_01_l']!.getWorldPosition(new THREE.Vector3());
    const handScale = THREE.MathUtils.clamp(wrist.distanceTo(knuckle) / 0.1, 0.95, 1.14);
    this.gloveL.scale.setScalar(handScale);
    this.gloveR.scale.multiplyScalar(handScale);
    this.gloveInset = GLOVE_INSET * handScale;
    this.root.add(this.gloveL, this.gloveR);
    this.spray.visible = false;
    this.spray.frustumCulled = false;
    this.spray.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.root.add(this.spray);
    this.measure();
    this.update(0);
  }

  setBrandingVisible(visible: boolean): void {
    this.root.traverse((object) => {
      if (object.name === 'KESTREL glove logo' || object.name.endsWith('waistband lettering')) {
        object.visible = visible;
      }
    });
  }

  /**
   * Wet, lifelike eye shader: lifts murky sclera, deepens the limbal ring, adds upper-eyelid
   * ambient-occlusion shadow so eyes never look bug-eyed, and gives the cornea a razor-sharp
   * arena-light catchlight.
   */
  private eyeMaterial(src: THREE.MeshStandardMaterial): THREE.MeshPhysicalNodeMaterial {
    const m = new THREE.MeshPhysicalNodeMaterial({
      map: src.map,
      normalMap: src.normalMap,
      roughness: 0.035,
      metalness: 0,
      ior: 1.42,
      clearcoat: 1.0,
      clearcoatRoughness: 0.014,
      specularIntensity: 1.0,
    });
    const st = uv();
    const d = st.sub(vec2(0.5, 0.5));
    const r = d.length();
    const isIris = float(1).sub(tslSmoothstep(0.145, 0.172, r));
    const isPupil = float(1).sub(tslSmoothstep(0.048, 0.068, r));
    const limbal = tslSmoothstep(0.128, 0.152, r).mul(float(1).sub(tslSmoothstep(0.152, 0.178, r)));
    // Slight warm caustic brightening in the lower iris (light entering through the cornea from overhead rig).
    const lowerIris = isIris.mul(tslSmoothstep(0.51, 0.4, st.y));
    // Upper eyelid & orbital socket shadow across the top and outer perimeter of the eyeball.
    const lidShadow = tslSmoothstep(0.45, 0.7, st.y).mul(0.54);
    const socketAO = tslSmoothstep(0.25, 0.45, r).mul(0.28);
    // Subtle vascular warmth at the far corners of the sclera.
    const cornerTint = tslSmoothstep(0.24, 0.42, r).mul(0.12);
    const base = materialColor.rgb;
    const scleraLifted = base
      .mul(vec3(1.42, 1.38, 1.35))
      .min(vec3(0.94, 0.91, 0.88))
      .mul(vec3(1, float(1).sub(cornerTint), float(1).sub(cornerTint.mul(1.15))));
    // Rich natural dark-hazel/brown iris with crisp dark pupil and limbal ring.
    const irisRich = base
      .mul(vec3(0.58, 0.5, 0.42))
      .mul(lowerIris.mul(0.42).add(1))
      .mul(float(1).sub(isPupil.mul(0.84)));
    const tinted = mix(scleraLifted, irisRich, isIris).mul(float(1).sub(limbal.mul(0.55)));
    m.colorNode = tinted.mul(float(1).sub(lidShadow).sub(socketAO).clamp(0.32, 1));
    m.roughnessNode = mix(float(0.07), float(0.015), isIris);
    // Crisp twin overhead-rig corneal catchlights (primary + soft fill), naturally occluded by upper lid.
    const glint1 = float(1).sub(tslSmoothstep(0.01, 0.026, st.sub(vec2(0.545, 0.552)).length()));
    const glint2 = float(1)
      .sub(tslSmoothstep(0.008, 0.022, st.sub(vec2(0.462, 0.535)).length()))
      .mul(0.42);
    const catchlight = glint1.add(glint2).mul(float(1).sub(lidShadow)).mul(1.35);
    m.emissiveNode = vec3(1, 0.98, 0.94).mul(catchlight);
    return m;
  }

  /**
   * Hair cards shader: fuller alpha threshold so curly fade strands don't look bald/sparse,
   * rich dark-brown/black natural pigment, and restrained matte-natural sheen.
   */
  private hairMaterial(src: THREE.MeshStandardMaterial): THREE.MeshPhysicalNodeMaterial {
    const m = new THREE.MeshPhysicalNodeMaterial({
      map: src.map,
      color: new THREE.Color(0xffffff),
      roughness: 0.82,
      metalness: 0,
      sheen: 0.05,
      sheenRoughness: 0.78,
      sheenColor: new THREE.Color(0x1f1611),
      specularIntensity: 0.12,
      alphaTest: 0.25,
      side: THREE.DoubleSide,
    });
    const strandTone = mx_noise_float(positionGeometry.mul(160)).mul(0.24).add(0.82);
    m.colorNode = materialColor.rgb.mul(vec3(0.24, 0.2, 0.17)).mul(strandTone);
    if (src.map) m.opacityNode = texture(src.map).a;
    return m;
  }

  /**
   * Skin: physically-based subsurface skin with micro-pores, subtle anatomical blood-flow warmth,
   * progressive sweat film + glistening micro-beads + drip trails, and organic mottled bruising/swelling
   * painted in bind-pose space so it sticks to the rig.
   */
  private skinMaterial(
    src: THREE.MeshStandardMaterial,
    bind: THREE.Matrix4,
    head: THREE.Vector3,
    pelvis: THREE.Vector3,
    fighter: 0 | 1,
  ): THREE.MeshSSSNodeMaterial {
    const m = new THREE.MeshSSSNodeMaterial();
    m.name = src.name;
    m.map = src.map;
    m.normalMap = src.normalMap;
    m.normalScale.copy(src.normalScale);
    m.roughnessMap = src.roughnessMap;
    m.metalnessMap = src.metalnessMap;
    m.roughness = src.roughness;
    m.metalness = src.metalness;
    m.color.set(0xffffff);
    m.sheen = 0.08;
    m.sheenRoughness = 0.72;
    m.sheenColor = new THREE.Color(0xd8b8a4);
    const bodySkin = src.name === 'body';
    if (bodySkin) {
      // Clip strictly inside the padded fist ball (hand triangles are already stripped in pack-metahuman-fighters)
      // so wrists and forearms below the tape cuff are never carved out.
      const gloveClipAlpha = tslSmoothstep(0.068, 0.076, positionWorld.sub(this.gloveClipLeft).length()).mul(
        tslSmoothstep(0.068, 0.076, positionWorld.sub(this.gloveClipRight).length()),
      );
      m.opacityNode = gloveClipAlpha;
      m.maskNode = gloveClipAlpha.greaterThan(0.5);
      m.alphaTest = 0;
    }
    if (src.normalMap) poreMap ??= noiseNormalMap(256, 48, 2.2, 21);
    const p = uniform(bind.clone()).mul(vec4(positionGeometry, 1)).xyz;
    const grain = mx_noise_float(p.mul(64)).mul(0.38).add(0.72);
    const wet = mx_noise_float(p.mul(vec3(54, 16, 54)))
      .mul(0.5)
      .add(0.5);
    const beadFine = mx_noise_float(p.mul(260)).mul(0.5).add(0.5);
    const beadCoarse = mx_noise_float(p.mul(145)).mul(0.5).add(0.5);
    const beads = tslSmoothstep(0.74, 0.89, beadCoarse)
      .mul(0.65)
      .add(tslSmoothstep(0.76, 0.91, beadFine).mul(0.55))
      .clamp(0, 1);
    const faceY = p.y.sub(head.y);
    const torsoY = p.y.sub(pelvis.y);
    const absX = p.x.sub(pelvis.x).abs();
    const front = tslSmoothstep(
      (bodySkin ? pelvis.z : head.z) + 0.035,
      (bodySkin ? pelvis.z : head.z) + 0.105,
      p.z,
    );
    const chestHair = tslSmoothstep(pelvis.y + 0.22, pelvis.y + 0.34, p.y)
      .mul(float(1).sub(tslSmoothstep(pelvis.y + 0.63, pelvis.y + 0.76, p.y)))
      .mul(float(1).sub(tslSmoothstep(0.09, 0.14, absX)));
    const bellyHair = tslSmoothstep(pelvis.y + 0.04, pelvis.y + 0.11, p.y)
      .mul(float(1).sub(tslSmoothstep(pelvis.y + 0.26, pelvis.y + 0.34, p.y)))
      .mul(float(1).sub(tslSmoothstep(0.07, 0.12, absX)));
    const forearmHair = tslSmoothstep(pelvis.y + 0.56, pelvis.y + 0.66, p.y)
      .mul(float(1).sub(tslSmoothstep(pelvis.y + 1.03, pelvis.y + 1.14, p.y)))
      .mul(float(1).sub(tslSmoothstep(0.045, 0.095, absX.sub(0.26).abs())));
    const shinHair = tslSmoothstep(pelvis.y - 0.72, pelvis.y - 0.62, p.y)
      .mul(float(1).sub(tslSmoothstep(pelvis.y - 0.34, pelvis.y - 0.24, p.y)))
      .mul(float(1).sub(tslSmoothstep(0.035, 0.08, absX.sub(0.095).abs())));
    const hairRegion = bodySkin
      ? chestHair.add(bellyHair).add(forearmHair).add(shinHair).clamp(0, 1).mul(front)
      : float(0);
    const hairLines = sin(
      p.x
        .mul(760)
        .add(p.z.mul(320))
        .add(mx_noise_float(p.mul(30)).mul(3.4)),
    )
      .mul(0.5)
      .add(0.5);
    const bodyHair = tslSmoothstep(0.9, 0.98, hairLines).mul(hairRegion);
    const shoulderBand = tslSmoothstep(pelvis.y + 0.56, pelvis.y + 0.68, p.y)
      .mul(float(1).sub(tslSmoothstep(pelvis.y + 0.9, pelvis.y + 1.0, p.y)))
      .mul(tslSmoothstep(0.11, 0.17, absX))
      .mul(float(1).sub(tslSmoothstep(0.28, 0.35, absX)));
    const freckles = tslSmoothstep(0.9, 0.98, beadFine)
      .mul(shoulderBand)
      .mul(bodySkin ? 1 : 0);
    const forearmRegion = tslSmoothstep(pelvis.y + 0.58, pelvis.y + 0.69, p.y)
      .mul(float(1).sub(tslSmoothstep(pelvis.y + 1.02, pelvis.y + 1.14, p.y)))
      .mul(float(1).sub(tslSmoothstep(0.07, 0.13, absX.sub(0.26).abs())));
    const bicepRegion = tslSmoothstep(pelvis.y + 0.84, pelvis.y + 0.96, p.y)
      .mul(float(1).sub(tslSmoothstep(pelvis.y + 1.24, pelvis.y + 1.34, p.y)))
      .mul(float(1).sub(tslSmoothstep(0.06, 0.12, absX.sub(0.2).abs())));
    const templeRegion = tslSmoothstep(0.04, 0.07, faceY)
      .mul(float(1).sub(tslSmoothstep(0.13, 0.17, faceY)))
      .mul(tslSmoothstep(0.045, 0.065, p.x.sub(head.x).abs()))
      .mul(float(1).sub(tslSmoothstep(0.11, 0.14, p.x.sub(head.x).abs())))
      .mul(front);
    const veinRegion = bodySkin ? forearmRegion.add(bicepRegion).clamp(0, 1) : templeRegion;
    const veinWave = sin(
      p.y
        .mul(68)
        .add(sin(p.x.mul(25)).mul(2.4))
        .add(sin(p.z.mul(31)).mul(1.5)),
    )
      .mul(0.5)
      .add(0.5);
    const veins = tslSmoothstep(0.91, 0.985, veinWave).mul(veinRegion).mul(this.sweat.mul(0.68).add(0.28));
    // BoxerA: realistic shaved-head buzz-cut follicle shadow across the scalp dome.
    const scalpRegion = float(fighter === 0 && !bodySkin ? 1 : 0).mul(tslSmoothstep(0.065, 0.125, faceY));
    const follicleNoise = mx_noise_float(p.mul(520)).mul(0.5).add(0.5);
    const scalpStubble = tslSmoothstep(0.48, 0.82, follicleNoise).mul(scalpRegion);
    const bumpNoise = vec2(
      mx_noise_float(p.mul(220).add(vec3(4.7, 1.3, 2.9))).sub(0.5),
      mx_noise_float(p.mul(220).add(vec3(1.8, 6.2, 3.7))).sub(0.5),
    );
    const beadBumps = bumpNoise.mul(beads).mul(this.sweat).mul(0.22);
    const detailBumps = bumpNoise.mul(
      hairRegion.mul(0.028).add(scalpStubble.mul(0.042)).add(veins.mul(0.048)),
    );
    if (src.normalMap) {
      const baked = texture(src.normalMap).rgb;
      const pores = texture(poreMap!, uv().mul(bodySkin ? 38 : 26))
        .rg.sub(0.5)
        .mul(bodySkin ? 0.26 : 0.3);
      const scale = bodySkin ? 1.24 : 1.02;
      m.normalNode = normalMap(
        vec3(baked.rg.add(pores).add(beadBumps).add(detailBumps).clamp(0, 1), baked.b),
        vec2(src.normalScale.x * scale, src.normalScale.y * scale),
      );
    }
    let redness: THREE.Node<'float'> = float(0);
    let purple: THREE.Node<'float'> = float(0);
    let abrasion: THREE.Node<'float'> = float(0);
    let swelling: THREE.Node<'float'> = float(0);
    const bruiseMottle = mx_noise_float(p.mul(135)).mul(0.45).add(0.65);
    for (const k of Object.keys(BRUISE_SITES) as BruiseSite[]) {
      const [x, y, z, r] = BRUISE_SITES[k];
      const u = this.bruise[k];
      const body = k.startsWith('ribs');
      if (body !== (src.name === 'body')) continue;
      const site = vec3(x, body ? pelvis.y + y - 0.95 : head.y + y - 1.6, head.z + z + 0.017);
      const d = p.sub(site);
      const mask = body
        ? exp(d.dot(d).div(-r * r))
            .mul(grain)
            .mul(bruiseMottle)
        : exp(
            d.x
              .mul(d.x)
              .add(d.y.mul(d.y))
              .div(-r * r * 1.55),
          )
            .mul(tslSmoothstep(site.z.sub(r * 3), site.z.sub(r * 0.6), p.z))
            .mul(grain)
            .mul(bruiseMottle);
      redness = redness.add(mask.mul(u.min(0.55).mul(1.85)));
      const purpleSite = mask.mul(tslSmoothstep(0.3, 0.95, u));
      purple = purple.add(purpleSite);
      if (!body && (k.startsWith('eye') || k.startsWith('cheek'))) {
        swelling = swelling.add(purpleSite);
        // Tight crimson abrasion/cut core at high damage.
        const coreMask = exp(d.dot(d).div(-r * r * 0.28)).mul(bruiseMottle);
        abrasion = abrasion.add(coreMask.mul(tslSmoothstep(0.6, 1, u)));
      }
    }
    const streakNoise = mx_noise_float(vec3(p.x.mul(92), p.y.mul(1.4), p.z.mul(92)))
      .mul(0.5)
      .add(0.5);
    const streaks = tslSmoothstep(0.66, 0.84, streakNoise);
    const faceRuns = streaks
      .mul(tslSmoothstep(0.01, 0.075, faceY))
      .mul(float(1).sub(tslSmoothstep(0.14, 0.22, faceY)))
      .mul(tslSmoothstep(0.03, 0.06, p.x.sub(head.x).abs()))
      .mul(float(1).sub(tslSmoothstep(0.11, 0.14, p.x.sub(head.x).abs())))
      .mul(front);
    const chestRuns = streaks
      .mul(tslSmoothstep(0.18, 0.34, torsoY))
      .mul(float(1).sub(tslSmoothstep(0.6, 0.78, torsoY)))
      .mul(front);
    const sweatRuns = bodySkin ? chestRuns : faceRuns;
    const base = materialColor.rgb;
    // Detect BoxerB's painted buzz-fade scalp cap so it stays matte/dark under the curly hair cards.
    const hairCap = float(fighter === 1 && !bodySkin ? 1 : 0)
      .mul(tslSmoothstep(0.03, 0.085, faceY))
      .mul(tslSmoothstep(0.24, 0.1, base.r));
    // Preserve natural MetaHuman skin warmth; add subtle macro mottling and exertion hemoglobin flush.
    const tone = mx_noise_float(p.mul(14)).mul(0.5).add(0.5);
    const flush = this.sweat.mul(0.075);
    const skin = base
      .mul(mix(vec3(0.95, 0.91, 0.87), vec3(1.03, 0.99, 0.94), tone))
      .mul(vec3(float(1).add(flush), float(1).sub(flush.mul(0.35)), float(1).sub(flush.mul(0.45))))
      .mul(float(1).sub(this.sweat.mul(wet.mul(0.045).add(sweatRuns.mul(0.13))).clamp(0, 0.16)))
      .mul(mix(vec3(1), vec3(fighter === 0 ? 0.88 : 0.8), bodyHair.mul(0.65)))
      .mul(mix(vec3(1), vec3(0.86, 0.7, 0.62), freckles.mul(0.24)))
      .mul(mix(vec3(1), vec3(0.84, 0.93, 0.92), veins.mul(0.22)))
      .mul(mix(vec3(1), vec3(0.76, 0.73, 0.7), scalpStubble.mul(0.28)))
      .mul(mix(vec3(1), vec3(0.68, 0.64, 0.62), hairCap));
    const red = mix(skin, skin.mul(vec3(1.08, 0.52, 0.44)), redness.clamp(0, 1).mul(0.78));
    const bruised = mix(red, skin.mul(vec3(0.5, 0.28, 0.44)), purple.clamp(0, 1).mul(0.84));
    const finalColor = mix(bruised, vec3(0.32, 0.05, 0.05), abrasion.clamp(0, 1).mul(0.72));
    m.colorNode = finalColor;
    // Warm blood-red subsurface scattering along rim-lit ears, nose, and shoulders.
    m.thicknessColorNode = finalColor.mul(vec3(0.96, 0.36, 0.24));
    m.thicknessDistortionNode = float(0.16);
    m.thicknessAmbientNode = float(0.02);
    m.thicknessAttenuationNode = float(0.24);
    m.thicknessPowerNode = float(2.8);
    m.thicknessScaleNode = float(0.42);
    if (!bodySkin) {
      m.positionNode = positionLocal.add(normalLocal.normalize().mul(swelling.clamp(0, 1).mul(0.005)));
    }
    const sweatMask = float(1).sub(hairCap);
    const activeSweat = this.sweat.mul(sweatMask);
    const wetFilm = activeSweat.mul(wet.mul(0.65).add(sweatRuns.mul(0.55)).add(0.15)).clamp(0, 1);
    const beadGlint = beads.mul(activeSweat);
    // Natural dry athletic skin roughness (~0.48-0.58) broken up by pores/oil; sweat smoothly lowers it.
    const baseRoughness = wet
      .mul(0.1)
      .add(0.49)
      .sub(wetFilm.mul(0.18))
      .sub(beadGlint.mul(0.16))
      .add(bodyHair.mul(0.1))
      .add(freckles.mul(0.03))
      .add(scalpStubble.mul(0.12))
      .clamp(0.24, 0.78);
    m.roughnessNode = mix(baseRoughness, float(0.88), hairCap);
    // Realistic dielectric skin specular (F0 ~ 0.028) boosted only by moisture & sweat beads.
    m.specularIntensityNode = mix(
      float(0.32).add(wet.mul(0.08)).add(wetFilm.mul(0.24)).add(beadGlint.mul(0.36)),
      float(0.08),
      hairCap,
    );
    // Clearcoat represents actual sweat/oil film + pinpoint beads + wet vaseline/blood on cuts (never dry plastic!).
    const poreBreak = mx_noise_float(p.mul(310)).mul(0.35).add(0.65);
    const topHint = normalWorld.y.clamp(0, 1).pow(4).mul(0.045);
    m.clearcoatNode = wetFilm
      .mul(0.38)
      .mul(poreBreak)
      .add(beadGlint.mul(0.64))
      .add(topHint.mul(activeSweat.mul(2.1).add(0.28)).mul(poreBreak))
      .add(abrasion.clamp(0, 1).mul(0.55))
      .mul(sweatMask)
      .clamp(0, 1);
    m.clearcoatRoughnessNode = float(0.28)
      .sub(wetFilm.mul(0.11))
      .sub(beadGlint.mul(0.15))
      .sub(abrasion.clamp(0, 1).mul(0.14))
      .clamp(0.06, 0.34);
    const rim = cameraPosition
      .sub(positionWorld)
      .normalize()
      .dot(normalWorld)
      .clamp(0, 1)
      .oneMinus()
      .pow(3.2);
    m.emissiveNode = finalColor
      .mul(vec3(0.022, 0.011, 0.009))
      .mul(rim)
      .mul(sweatMask);
    return m;
  }

  /** Where a punch lands: straights hit the eye opposite the punching hand, hooks the cheek. */
  private bruiseSite(h: HitSpec): BruiseSite {
    // The attacker's left hand lands on this boxer's right side.
    const side = h.hand === 'left' ? 'R' : 'L';
    if (h.target === 'body') return `ribs${side}`;
    if (h.type === 'uppercut') return 'mouth';
    if (h.type === 'hook' || h.type === 'haymaker') return `cheek${side}`;
    return `eye${side}`;
  }

  /** Clears bruises/sweat and stands the boxer up instantly (new match). */
  reset(): void {
    for (const u of Object.values(this.bruise)) u.value = 0;
    this.sweat.value = 0.045;
    this.sprayAge = 1;
    this.spray.visible = false;
    this.downState = 'up';
    this.collapseT = this.staggerT = this.gait = this.stride = this.advance = 0;
    this.capturedReaction = null;
    this.motionOrigin.copy(this.root.position);
    this.procTarget = this.proceduralWeight = 1;
    this.current?.fadeOut(0.3);
    this.current = null;
    this.play('Idle_Loop', 0.3);
  }

  setWear(sweat: number, bruises: Partial<Record<BruiseSite, number>>): void {
    this.sweat.value = Number.isFinite(sweat) ? THREE.MathUtils.clamp(sweat, 0, 1) : 0;
    for (const site of Object.keys(BRUISE_SITES) as BruiseSite[]) {
      const amount = bruises[site] ?? 0;
      this.bruise[site].value = Number.isFinite(amount) ? THREE.MathUtils.clamp(amount, 0, 1) : 0;
    }
  }

  /** Serializes the full visual state (bones + gloves) for KO replays. */
  snapshot(): Float32Array {
    const objs = this.replayObjects();
    const out = new Float32Array(objs.length * 7);
    objs.forEach((o, i) => {
      o.position.toArray(out, i * 7);
      o.quaternion.toArray(out, i * 7 + 3);
    });
    return out;
  }

  applySnapshot(a: Float32Array, b: Float32Array, t: number): void {
    const objs = this.replayObjects();
    const qa = new THREE.Quaternion();
    const qb = new THREE.Quaternion();
    objs.forEach((o, i) => {
      o.position.fromArray(a, i * 7).lerp(tmpA.fromArray(b, i * 7), t);
      qa.fromArray(a, i * 7 + 3);
      qb.fromArray(b, i * 7 + 3);
      o.quaternion.copy(qa.slerp(qb, t));
    });
    this.root.updateMatrixWorld(true);
    this.rig.apply();
  }

  private replayList: THREE.Object3D[] | null = null;
  private replayObjects(): THREE.Object3D[] {
    this.replayList ??= [this.root, this.model, this.gloveL, this.gloveR, ...Object.values(this.bones)];
    return this.replayList;
  }

  private bone(n: string): THREE.Bone {
    const b = this.bones[n];
    if (!b) throw new Error(`missing bone ${n}`);
    return b;
  }

  private measure(): void {
    this.root.updateMatrixWorld(true);
    const p = (n: string) => this.bone(n).getWorldPosition(new THREE.Vector3());
    const ul = p('upperarm_l');
    const ur = p('upperarm_r');
    this.upperLen = ul.distanceTo(p('lowerarm_l'));
    this.foreLen = p('lowerarm_l').distanceTo(p('hand_l'));
    this.shoulderLocal.copy(ul).add(ur).multiplyScalar(0.5);
    this.root.worldToLocal(this.shoulderLocal);
    this.shoulderLocal.y -= 0.03;
    for (const s of ['l', 'r']) {
      const thigh = this.bones[`thigh_${s}`];
      const calf = this.bones[`calf_${s}`];
      const foot = this.bones[`foot_${s}`];
      if (!thigh || !calf || !foot || !foot.parent) continue;
      const ankle = foot.getWorldPosition(new THREE.Vector3());
      const knee = calf.getWorldPosition(new THREE.Vector3());
      this.legs.push({
        thigh,
        calf,
        foot,
        rest: this.root.worldToLocal(ankle.clone()),
        flat: this.root
          .getWorldQuaternion(new THREE.Quaternion())
          .invert()
          .multiply(foot.getWorldQuaternion(new THREE.Quaternion())),
        upper: knee.distanceTo(thigh.getWorldPosition(new THREE.Vector3())),
        lower: ankle.distanceTo(knee),
      });
    }
  }

  get armLength(): number {
    return this.upperLen + this.foreLen;
  }

  /** World-space point the boxer faces (the opponent's head). */
  lookAt(world: THREE.Vector3): void {
    this.target.copy(world);
  }

  /** Fighter frame → world. */
  toWorld(p: Vec3, out = new THREE.Vector3()): THREE.Vector3 {
    out.set(-p.x, p.y, p.z).add(this.shoulderLocal);
    return this.root.localToWorld(out);
  }

  private ikWorld(p: Vec3): THREE.Vector3 {
    const out = new THREE.Vector3(-p.x, p.y, p.z).add(this.shoulderLocal).add(this.shoulderShift);
    return this.root.localToWorld(out);
  }

  /** World head position (for aiming punches at this boxer). */
  headWorld(out = new THREE.Vector3()): THREE.Vector3 {
    return this.rig.bones['head']!.getWorldPosition(out).add(tmpA.set(0, 0.08, 0));
  }

  /** World positions of one foot's ankle and ball joints (contact shadows). */
  footWorld(side: 'l' | 'r', ankle: THREE.Vector3, ball: THREE.Vector3): void {
    const b = this.rig.bones;
    b[`foot_${side}`]!.getWorldPosition(ankle);
    const toe = b[`ball_${side}`];
    if (toe) toe.getWorldPosition(ball);
    else ball.copy(ankle);
  }

  /** World pelvis position. */
  pelvisWorld(out = new THREE.Vector3()): THREE.Vector3 {
    return this.rig.bones['pelvis']!.getWorldPosition(out);
  }

  gloveWorld(hand: Hand, out = new THREE.Vector3()): THREE.Vector3 {
    return (hand === 'left' ? this.gloveL : this.gloveR).getWorldPosition(out);
  }

  play(name: string, fade = 0.25, warp = true): void {
    const a = this.actions.get(name);
    if (!a || a === this.current) return;
    a.reset().play();
    if (this.current) a.crossFadeFrom(this.current, fade, warp);
    this.current = a;
  }

  knockDown(): void {
    if (this.downState === 'down') return;
    this.downState = 'down';
    this.capturedReaction = null;
    this.collapseT = 0.19;
  }

  get isDown(): boolean {
    return this.downState !== 'up';
  }

  /**
   * Staged, boxer-like recovery (~1.8 s): roll onto a knee with a glove on the canvas, pause, push up to
   * standing, then settle back into the guard. No-op if already standing or rising.
   */
  getUp(): void {
    if (this.downState !== 'down') {
      if (this.downState === 'up') {
        this.procTarget = 1;
        this.play('Idle_Loop', 0.4);
      }
      return;
    }
    this.downState = 'rising';
    this.collapseT = 0;
    this.procTarget = 0;
    this.riseT = 0;
    const kneel = this.actions.get('Fixing_Kneeling');
    this.play(kneel ? 'Fixing_Kneeling' : 'Idle_Loop', 0.56, false);
    if (kneel) {
      kneel.time = kneel.getClip().duration * 0.8;
      kneel.paused = true;
    }
  }

  private updateRise(dt: number): void {
    if (this.downState !== 'rising') return;
    this.riseT += dt;
    const kneel = this.actions.get('Fixing_Kneeling');
    if (kneel) {
      const push = THREE.MathUtils.smoothstep(this.riseT, 0.82, 1.58);
      kneel.time = kneel.getClip().duration * THREE.MathUtils.lerp(0.8, 0.998, push);
    }
    if (this.riseT > 1.65) {
      this.play('Idle_Loop', 0.4, false);
      this.procTarget = 1;
      this.downState = 'up';
    }
  }

  celebrate(): void {
    this.procTarget = 0.35;
    this.play('Dance_Loop', 0.5);
  }

  /** Physical hit reaction + bruising, shaped by punch type, side and target. */
  hit(h: HitSpec): void {
    const k = Math.min(1, h.strength * (h.blocked ? 0.3 : h.broadcast ? 1.34 : 1));
    if (h.blocked) this.guardKnock.kick(3 + h.strength * 6);
    // +1 = the head/torso turns toward this boxer's left (away from the attacker's right hand).
    const side = h.hand === 'left' ? -1 : 1;
    if (!h.blocked && h.target === 'head' && k > 0.35) {
      this.root.worldToLocal(this.headWorld(this.sprayStart));
      this.sprayStart.z += 0.085;
      this.sprayStart.y -= 0.035;
      this.sprayAge = 0;
      this.spraySide = side;
      this.sprayStrength = k;
    }
    if (!h.blocked && !this.isDown) {
      this.capturedReaction = h.target === 'body' ? 'body' : h.type === 'cross' ? 'head' : null;
      this.reactionTime = 0;
      this.reactionStrength = k;
    }
    if (h.target === 'head' && !h.blocked) {
      if (h.type === 'hook' || h.type === 'haymaker') {
        const turn = h.type === 'haymaker' ? 1.35 : 1;
        this.headYaw.kick(side * 14 * k * turn);
        this.headRoll.kick(side * 7 * k * turn);
        this.torsoTwist.kick(side * 3.5 * k * turn);
      } else if (h.type === 'uppercut') {
        this.headPitch.kick(-16 * k);
        this.torsoFold.kick(-2.5 * k);
        if (h.broadcast) this.headSpringY.kick(-5 * k);
      } else {
        this.headPitch.kick(-(h.type === 'jab' ? 7 : 11) * k);
        this.headYaw.kick(side * 3 * k);
      }
      this.headSpringX.kick(side * 4 * k);
    } else if (h.target === 'body' && !h.blocked) {
      this.torsoFold.kick(6 * k);
      this.armDrop.kick(6 * k);
      this.torsoTwist.kick(side * 2 * k);
      if (h.broadcast) this.headSpringY.kick(4 * k);
    }
    if (!h.blocked && k > 0.54 && !this.isDown) {
      this.staggerT = 0.64;
      this.staggerSide = side;
      this.staggerStrength = THREE.MathUtils.clamp(k, 0, 1);
    }
    this.bodySpring.kick(-(h.target === 'body' ? 4.5 : 3.2) * k);
    this.shake.kick(k * 4);
    this.hurtGlow = Math.min(1, this.hurtGlow + k * 0.6);
    if (!h.blocked) {
      const u = this.bruise[this.bruiseSite(h)];
      if (u) u.value = Math.min(1, u.value + h.strength * (h.type === 'jab' ? 0.07 : 0.16));
      this.sweat.value = Math.min(1, this.sweat.value + 0.015);
    }
  }

  update(dt: number): void {
    this.breathe += dt;
    const effort = Math.max(
      THREE.MathUtils.smoothstep(Math.max(this.pose.left.wrist.z, this.pose.right.wrist.z), 0.35, 0.56),
      Math.abs(this.pose.twist) * 0.75,
    );
    this.sweat.value = Math.min(1, this.sweat.value + dt * (0.006 + effort * 0.013));
    this.updateSpray(dt);
    if (this.collapseT > 0) {
      this.collapseT = Math.max(0, this.collapseT - dt);
      if (this.collapseT === 0) {
        this.procTarget = 0;
        this.play('Death01', 0.23);
      }
    }
    this.staggerT = Math.max(0, this.staggerT - dt);
    if (this.capturedReaction) {
      this.reactionTime += dt * 1.6;
      if (this.reactionTime >= boxingReactionDuration(this.capturedReaction)) this.capturedReaction = null;
    }
    this.updateRise(dt);
    this.proceduralWeight += (this.procTarget - this.proceduralWeight) * Math.min(1, dt * 6);
    this.mixer.update(dt);
    // Face the opponent (yaw only); a fighter on the canvas stays where he fell.
    if (this.downState !== 'down') {
      const rp = this.root.position;
      const yaw = Math.atan2(this.target.x - rp.x, this.target.z - rp.z);
      const d = Math.atan2(Math.sin(yaw - this.root.rotation.y), Math.cos(yaw - this.root.rotation.y));
      this.root.rotation.y += this.downState === 'up' ? d : d * Math.min(1, dt * 3);
    }
    const hx = this.headSpringX.update(dt);
    const hy = this.headSpringY.update(dt);
    const body = this.bodySpring.update(dt);
    const shake = this.shake.update(dt);
    const yawH = this.headYaw.update(dt);
    const pitchH = this.headPitch.update(dt);
    const rollH = this.headRoll.update(dt);
    const twistT = this.torsoTwist.update(dt);
    const fold = this.torsoFold.update(dt);
    this.drop = this.armDrop.update(dt);
    this.knock = Math.max(0, this.guardKnock.update(dt));
    this.hurtGlow = Math.max(0, this.hurtGlow - dt * 3);
    for (const m of this.materials) m.emissive?.setRGB(this.hurtGlow * 0.12, 0, 0);

    const w = this.proceduralWeight;
    const P = this.pose;
    this.model.position.set(0, 0, 0);
    if (w > 0.001) {
      const collapse =
        this.downState !== 'down' ? 0 : THREE.MathUtils.smoothstep(0.19 - this.collapseT, 0, 0.19);
      const recoil =
        this.staggerT > 0 ? Math.sin((Math.PI * this.staggerT) / 0.64) * this.staggerStrength : 0;
      const drive = THREE.MathUtils.clamp(P.lunge * 4.5 + Math.abs(P.twist) * 0.35, -0.4, 0.8);
      const leg = this.legs[0];
      if (leg)
        sampleBoxingMotion(
          'idle',
          (this.breathe / IDLE_DURATION) % 1,
          leg.upper + leg.lower,
          this.idleMotion,
        );
      const bounce = leg ? this.idleMotion[HIPS_Y]! * 0.38 - 0.012 : Math.sin(this.breathe * 7.5) * 0.012;
      const crouch = 0.055 + P.duck * 0.62 + collapse * 0.2 + recoil * 0.03;
      const edge = Math.max(Math.abs(this.root.position.x), Math.abs(this.root.position.z));
      const brace = THREE.MathUtils.smoothstep(edge, RING_HALF - 0.38, RING_HALF - 0.07);
      const footwork = recoil * this.staggerSide;
      this.model.position.set(
        (-P.lean * 0.42 + footwork * 0.14) * w,
        (bounce - crouch) * w,
        (P.lunge * 0.8 + body * 0.09 - recoil * (0.095 + brace * 0.08)) * w,
      );
      const spine2 = this.bone('spine_02');
      const spine3 = this.bone('spine_03');
      const pelvis = this.bone('pelvis');
      const capture = this.capturedReaction
        ? sampleBoxingReaction(this.capturedReaction, this.reactionTime)
        : 0;
      const reaction =
        this.capturedReaction === 'body'
          ? fold * 0.42 + capture * 0.44 * this.reactionStrength
          : fold * 0.72 + capture * 0.3 * this.reactionStrength;
      const stanceYaw = this.stance === 'southpaw' ? -0.12 : 0.12;
      spine2.rotateX((0.11 + P.duck * 1.7 - body * 0.42 + reaction + collapse * 0.48 + drive * 0.07) * w);
      spine2.rotateZ((P.lean * 0.9 + shake * 0.03 - footwork * 0.31) * w);
      spine3.rotateY((P.twist * 0.72 + twistT * 0.42 - stanceYaw * 0.55) * w);
      const breath = Math.sin(this.breathe * 4.3) * 0.012 + Math.sin(this.breathe * 1.7) * 0.006;
      spine3.rotateX((fold * 0.35 + drive * 0.09 + breath) * w);
      pelvis.rotateY((P.twist * 0.56 - footwork * 0.16 + stanceYaw) * w);
      pelvis.rotateZ(THREE.MathUtils.clamp(P.twist * 0.17 + footwork * 0.14, -0.18, 0.18) * w);
      const neck = this.bones['neck_01'];
      neck?.rotateY((yawH * 0.25 - stanceYaw * 0.25) * w);
      neck?.rotateX((pitchH * 0.2 + 0.018) * w);
      const head = this.bone('Head');
      head.rotateY((yawH * 0.45 - stanceYaw * 0.2) * w);
      head.rotateZ((hx * 0.5 + rollH * 0.4) * w);
      head.rotateX((hy * 0.6 + pitchH * 0.54 + drive * 0.17 + P.duck * 0.38 - 0.025) * w);
      this.model.updateMatrixWorld(true);
      // Arm targets ride with the shoulders so the guard stays at the face when the body dips or leans.
      this.bone('upperarm_l').getWorldPosition(tmpA);
      this.bone('upperarm_r').getWorldPosition(this.shoulderShift);
      this.root.worldToLocal(this.shoulderShift.add(tmpA).multiplyScalar(0.5));
      this.shoulderShift.y -= 0.03;
      this.shoulderShift.sub(this.shoulderLocal).multiplyScalar(w);
      this.solveArm('left', P.left, w);
      this.solveArm('right', P.right, w);
      this.solveStance(dt, w, footwork);
    } else this.model.updateMatrixWorld(true);
    this.rig.apply();
    this.rig.expression((effort * 0.91 + 0.09) * w, Math.min(1, this.hurtGlow * 3.8), this.breathe);
    this.motionOrigin.copy(this.root.position);
    this.placeGlove('left');
    this.placeGlove('right');
  }

  private updateSpray(dt: number): void {
    const duration = 0.34;
    if (this.sprayAge >= duration) return;
    this.sprayAge += dt;
    const t = this.sprayAge;
    this.spray.visible = t < duration;
    if (!this.spray.visible) return;
    const drag = 1 - Math.exp(-t * 4.2);
    const fade = 1 - t / duration;
    for (let i = 0; i < SPRAY_COUNT; i++) {
      const angle = i * 2.39996;
      const isMist = i >= 24;
      const speed = this.sprayStrength * (isMist ? 0.55 + (i % 7) * 0.18 : 0.95 + (i % 5) * 0.28);
      const travel = drag * speed * 0.42;
      sprayOrigin.copy(this.sprayStart);
      sprayOrigin.x += this.spraySide * travel * (0.9 + 0.32 * Math.cos(angle));
      sprayOrigin.y += travel * (0.28 + 0.58 * Math.sin(angle)) - (isMist ? 1.4 : 3.4) * t * t;
      sprayOrigin.z += travel * (0.14 + 0.45 * Math.cos(angle * 2));
      const baseRadius = (isMist ? 0.0014 + (i % 4) * 0.00028 : 0.0022 + (i % 5) * 0.00042) * fade;
      const stretch = isMist ? 1.35 : 2.4;
      sprayTransform.makeScale(baseRadius * stretch, baseRadius, baseRadius).setPosition(sprayOrigin);
      this.spray.setMatrixAt(i, sprayTransform);
    }
    this.spray.instanceMatrix.needsUpdate = true;
  }

  private solveStance(dt: number, weight: number, stagger: number): void {
    if (this.legs.length !== 2) return;
    const yaw = this.root.rotation.y;
    this.motionDelta.copy(this.root.position).sub(this.motionOrigin);
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const rate = this.motionDelta.lengthSq() < 0.25 ** 2 ? 1 / Math.max(dt, 0.005) : 0;
    const lateral = (this.motionDelta.x * cos - this.motionDelta.z * sin) * rate;
    const forward = (this.motionDelta.x * sin + this.motionDelta.z * cos) * rate;
    const stride = THREE.MathUtils.clamp(lateral * 1.8 + stagger * 1.5, -1, 1);
    const advance = THREE.MathUtils.clamp(forward * 1.8, -1, 1);
    const blend = 1 - Math.exp(-dt * 14);
    this.stride += (stride - this.stride) * blend;
    this.advance += (advance - this.advance) * blend;
    const speed = Math.max(Math.abs(this.stride), Math.abs(this.advance));
    this.gait = (this.gait + dt * speed * 2.9) % 1;
    const mirror = this.stance === 'southpaw' ? -1 : 1;
    const motion =
      Math.abs(this.advance) > Math.abs(this.stride)
        ? this.advance > 0
          ? 'forward'
          : 'back'
        : this.stride * mirror > 0
          ? 'left'
          : 'right';
    const leg = this.legs[0]!;
    if (speed > 0.001) sampleBoxingMotion(motion, this.gait, leg.upper + leg.lower, this.stepMotion);
    const captureWeight = speed > 0.001 ? speed * (1 - Math.min(1, Math.abs(stagger) * 2)) : 0;
    this.root.getWorldQuaternion(this.legRotation);
    this.legForward.copy(FORWARD).applyQuaternion(this.legRotation);
    for (const [i, leg] of this.legs.entries()) {
      const { thigh, calf, foot, rest, flat, upper, lower } = leg;
      const lead = i === (this.stance === 'orthodox' ? 0 : 1);
      const step = stanceFoot(lead, this.stride, this.gait, this.pose.twist);
      const channel = lead ? LEFT_ANKLE : RIGHT_ANKLE;
      this.footTarget.copy(rest);
      this.footTarget.x +=
        Math.sign(rest.x) * 0.045 +
        step.x * (1 - captureWeight) +
        (this.idleMotion[channel]! * (1 - speed) + this.stepMotion[channel]! * captureWeight) * mirror * 0.35;
      this.footTarget.y +=
        step.y * (1 - captureWeight) +
        (this.idleMotion[channel + 1]! * (1 - speed) + this.stepMotion[channel + 1]! * captureWeight) * 0.55;
      this.footTarget.z +=
        step.z +
        (this.idleMotion[channel + 2]! * (1 - speed) + this.stepMotion[channel + 2]! * captureWeight) * 0.35;
      this.root.localToWorld(this.footTarget);
      const hip = thigh.getWorldPosition(this.joint);
      const bend = solveElbow(hip, this.footTarget, upper, lower, this.legForward);
      this.kneeTarget.set(bend.elbow.x, bend.elbow.y, bend.elbow.z);
      this.footTarget.set(bend.wrist.x, bend.wrist.y, bend.wrist.z);
      aimBone(thigh, calf.getWorldPosition(this.joint), this.kneeTarget, weight);
      aimBone(calf, foot.getWorldPosition(this.joint), this.footTarget, weight);
      this.flatFoot
        .setFromAxisAngle(UP, step.pivot + (lead ? -0.08 : 0.22) * Math.sign(rest.x))
        .premultiply(this.legRotation)
        .multiply(flat);
      this.flatFoot.premultiply(foot.parent!.getWorldQuaternion(this.flatFootParent).invert());
      foot.quaternion.slerp(this.flatFoot, weight);
      foot.updateMatrixWorld(true);
    }
  }

  private readonly flatFootParent = new THREE.Quaternion();

  private solveArm(hand: Hand, arm: ArmPose, w: number): void {
    const s = hand === 'left' ? 'l' : 'r';
    const upper = this.bone(`upperarm_${s}`);
    const lower = this.bone(`lowerarm_${s}`);
    const handB = this.bone(`hand_${s}`);
    const S = upper.getWorldPosition(new THREE.Vector3());
    // Targets are relative to the shoulder midpoint in the fighter frame, but IK runs from the actual
    // shoulder joint; convert the target and pole into world space.
    const d = Math.max(0, Math.min(1, this.drop));
    const kn = Math.min(1, this.knock) * Math.max(0, 1 - arm.wrist.z / 0.5);
    const wr = {
      x: arm.wrist.x * (1 + d * 0.4) * (1 - kn * 0.2),
      y: arm.wrist.y - d * 0.3 + kn * 0.03,
      z: Math.max(0.07, arm.wrist.z * (1 - d * 0.4) - kn * 0.09),
    };
    const Wt = this.ikWorld(wr);
    const poleEnd = this.ikWorld({
      x: wr.x + arm.pole.x,
      y: wr.y + arm.pole.y,
      z: wr.z + arm.pole.z,
    });
    const poleDir = poleEnd.sub(Wt);
    const { elbow, wrist } = solveElbow(
      { x: S.x, y: S.y, z: S.z },
      { x: Wt.x, y: Wt.y, z: Wt.z },
      this.upperLen,
      this.foreLen,
      { x: poleDir.x, y: poleDir.y, z: poleDir.z },
    );
    const E = new THREE.Vector3(elbow.x, elbow.y, elbow.z);
    const W = new THREE.Vector3(wrist.x, wrist.y, wrist.z);
    aimBone(upper, lower.getWorldPosition(new THREE.Vector3()), E, w);
    aimBone(lower, handB.getWorldPosition(new THREE.Vector3()), W, w);
  }

  private placeGlove(hand: Hand): void {
    const s = hand === 'left' ? 'l' : 'r';
    const handB = this.rig.bones[`hand_${s}`]!;
    const lower = this.rig.bones[`lowerarm_${s}`]!;
    const g = hand === 'left' ? this.gloveL : this.gloveR;
    const hp = handB.getWorldPosition(new THREE.Vector3());
    const ep = lower.getWorldPosition(new THREE.Vector3());
    const fwd = hp.clone().sub(ep).normalize();
    const pos = hp.clone().addScaledVector(fwd, this.gloveInset);
    (hand === 'left' ? this.gloveClipLeft : this.gloveClipRight).value.copy(pos);
    this.root.worldToLocal(pos);
    g.position.copy(pos);
    // Knuckles along the forearm; roll turns the fist over (root frame: +y up, +z toward the opponent).
    const guardRoll = GUARD_ROLL * (1 - this.proceduralWeight);
    const roll =
      (hand === 'left' ? this.pose.left.roll : this.pose.right.roll) * this.proceduralWeight + guardRoll;
    const fl = fwd.transformDirection(tmpM.copy(this.root.matrixWorld).invert());
    orientGlove(g.quaternion, fl, UP, FORWARD, roll, hand);
  }
}
