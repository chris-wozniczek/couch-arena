import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import type { QualityTier } from './engine';

export function loadMetaHuman(base: string, name: 'BoxerA' | 'BoxerB', quality: QualityTier) {
  const tier = quality === 'ultra' ? 'high' : quality;
  const loading = new THREE.LoadingManager();
  loading.setURLModifier((url) => url.replace('/textures/high/', `/textures/${tier}/`));
  return new GLTFLoader(loading)
    .setMeshoptDecoder(MeshoptDecoder)
    .loadAsync(`${base}models/fighters/${name}/fighter.gltf`);
}

const jointMap = [
  ['pelvis', 'pelvis'],
  ['spine_01', 'spine_01'],
  ['spine_02', 'spine_03'],
  ['spine_03', 'spine_05'],
  ['neck_01', 'neck_01'],
  ['Head', 'head'],
] as const;

type Link = { source: THREE.Bone; target: THREE.Bone; correction: THREE.Quaternion };
type FaceControl = {
  weights: number[];
  index: number;
  base: number;
  effort: number;
  pain: number;
  blink: boolean;
};
const endPosition = new THREE.Vector3();
const startPosition = new THREE.Vector3();
function direction(map: Record<string, THREE.Bone>, from: string, to: string) {
  return map[to]!.getWorldPosition(endPosition).sub(map[from]!.getWorldPosition(startPosition)).normalize();
}

/** Transfers world-space rotations from the animated control skeleton into MetaHuman's A-pose basis. */
export class MetaHumanRig {
  readonly bones: Record<string, THREE.Bone> = {};
  private readonly links: Link[] = [];
  private readonly face: FaceControl[] = [];
  private readonly eyes: { bone: THREE.Bone; rest: THREE.Quaternion }[] = [];
  private readonly offset = new THREE.Vector3();
  private readonly pelvisRest = new THREE.Vector3();
  private readonly sourcePelvis: THREE.Bone;
  private readonly pelvis: THREE.Bone;
  private readonly q = new THREE.Quaternion();
  private readonly parentQ = new THREE.Quaternion();
  private readonly position = new THREE.Vector3();
  private readonly clavicleScale: number;

  constructor(
    readonly model: THREE.Object3D,
    private readonly root: THREE.Object3D,
    source: Record<string, THREE.Bone>,
  ) {
    model.updateWorldMatrix(true, true);
    model.traverse((object) => {
      if ((object as THREE.Bone).isBone) this.bones[object.name] = object as THREE.Bone;
      const { morphTargetDictionary, morphTargetInfluences } = object as THREE.Mesh;
      if (morphTargetDictionary && morphTargetInfluences) {
        for (const [name, index] of Object.entries(morphTargetDictionary)) {
          const weights = morphTargetInfluences;
          const [base, effort, pain] = name.endsWith('__jaw_open')
            ? [0, 0.16, 0.88]
            : name.includes('eye_squint')
              ? [0.24, 0.34, 0.78]
              : name.includes('brow_down')
                ? [0.34, 0.46, 0.62]
                : [0.04, 0.18, 0.55];
          this.face.push({ weights, index, base, effort, pain, blink: name.includes('__eye_blink_') });
        }
      }
    });
    for (const side of ['L', 'R']) {
      const eye = this.bones[`FACIAL_${side}_Eye`];
      if (eye) this.eyes.push({ bone: eye, rest: eye.quaternion.clone() });
    }
    this.sourcePelvis = source['pelvis']!;
    this.pelvis = this.bones['pelvis']!;
    const rest = root.worldToLocal(this.sourcePelvis.getWorldPosition(new THREE.Vector3()));
    this.pelvisRest.copy(root.worldToLocal(this.pelvis.getWorldPosition(new THREE.Vector3())));
    this.offset.copy(this.pelvisRest).sub(rest);
    this.clavicleScale = this.pelvisRest.y / rest.y;

    const link = (from: string, to: string, sourceEnd?: string, targetEnd = sourceEnd) => {
      const s = source[from]!;
      const t = this.bones[to]!;
      const sourceRest = s.getWorldQuaternion(new THREE.Quaternion());
      const targetRest = t.getWorldQuaternion(new THREE.Quaternion());
      const align = new THREE.Quaternion();
      if (sourceEnd && targetEnd) {
        const dst = direction(this.bones, to, targetEnd).clone();
        align.setFromUnitVectors(dst, direction(source, from, sourceEnd));
      }
      this.links.push({
        source: s,
        target: t,
        correction: sourceRest.invert().multiply(align).multiply(targetRest),
      });
    };
    for (const [from, to] of jointMap) link(from, to);
    for (const side of ['l', 'r']) {
      const name = (joint: string) => `${joint}_${side}`;
      link(name('clavicle'), name('clavicle'));
      for (const [joint, end] of [
        ['upperarm', 'lowerarm'],
        ['lowerarm', 'hand'],
        ['hand', 'middle_01'],
        ['thigh', 'calf'],
        ['calf', 'foot'],
      ] as const) {
        link(name(joint), name(joint), name(end));
      }
      for (const joint of ['foot', 'ball']) link(name(joint), name(joint));
      for (const finger of ['index', 'middle', 'ring', 'pinky', 'thumb']) {
        this.bones[name(`${finger}_01`)]?.scale.setScalar(0.48);
      }
    }
  }

  apply(): void {
    const position = this.root.worldToLocal(this.sourcePelvis.getWorldPosition(this.position));
    position.y = (position.y - (this.pelvisRest.y - this.offset.y)) * this.clavicleScale + this.pelvisRest.y;
    position.x += this.offset.x;
    position.z += this.offset.z;
    this.pelvis.position.copy(this.pelvis.parent!.worldToLocal(this.root.localToWorld(position)));
    for (const { source, target, correction } of this.links) {
      source.getWorldQuaternion(this.q).multiply(correction);
      target.parent!.getWorldQuaternion(this.parentQ).invert();
      target.quaternion.copy(this.parentQ.multiply(this.q));
    }
  }

  expression(effort: number, pain: number, time: number): void {
    const cycle = time + Math.sin(time * 0.87) * 0.45;
    const blink = Math.max(0, 1 - Math.abs((cycle % 4.1) - 3.8) / 0.09);
    for (const { weights, index, base, effort: e, pain: p, blink: lid } of this.face) {
      weights[index] = Math.min(1, lid ? Math.max(blink, pain * 0.68) : base + effort * e + pain * p);
    }
    for (const { bone, rest } of this.eyes) {
      bone.quaternion.copy(rest);
      const glance = time * 1.4;
      const beat = Math.floor(glance);
      const blend = THREE.MathUtils.smoothstep(glance - beat, 0, 0.15);
      bone.rotateY(THREE.MathUtils.lerp(Math.sin((beat - 1) * 2.4), Math.sin(beat * 2.4), blend) * 0.028);
      // Slight upward gaze through the brow when chin is tucked in boxing stance.
      bone.rotateX(-0.045 + Math.sin(time * 1.6) * 0.01);
    }
  }
}
