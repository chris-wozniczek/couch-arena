import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const boot = new THREE.MeshStandardMaterial({ color: 0x1c1c23, roughness: 0.52 });
const rubber = new THREE.MeshStandardMaterial({ color: 0x0c0b0e, roughness: 0.88 });
const textile = new THREE.MeshStandardMaterial({ color: 0xded8cb, roughness: 0.93 });
const satin = new THREE.MeshPhysicalMaterial({
  vertexColors: true,
  roughness: 0.48,
  sheen: 0.72,
  sheenColor: new THREE.Color(0xc0a3a0),
  sheenRoughness: 0.42,
  clearcoat: 0.24,
  clearcoatRoughness: 0.42,
  side: THREE.DoubleSide,
});

const cloth = [
  [0.33, 0.36, 0.29, 0.035],
  [0.294, 0.365, 0.295, 0.035],
  [0.22, 0.37, 0.294, 0.035],
  [0.178, 0.37, 0.295, 0.032],
  [0.15, 0.375, 0.299, 0.03],
  [0.04, 0.398, 0.32, 0.015],
  [-0.12, 0.455, 0.345, 0.012],
  [-0.32, 0.5, 0.32, 0.016],
  [-0.48, 0.51, 0.305, 0.012],
  [-0.69, 0.492, 0.275, 0.02],
  [-0.72, 0.49, 0.274, 0.02],
  [-0.75, 0.487, 0.272, 0.02],
] as const;

function addTrunks(model: THREE.Object3D, bones: Record<string, THREE.Bone>, tint: number): void {
  const anchors = [bones['pelvis']!, bones['spine_01']!, bones['thigh_l']!, bones['thigh_r']!];
  const pelvis = anchors[0]!.getWorldPosition(new THREE.Vector3());
  const thigh = anchors[2]!.getWorldPosition(new THREE.Vector3());
  const knee = bones['calf_l']!.getWorldPosition(new THREE.Vector3());
  const size = thigh.distanceTo(knee);
  const hip = Math.abs(thigh.x - pelvis.x);
  const width = size * THREE.MathUtils.lerp(0.94, 1, THREE.MathUtils.smoothstep(size, 0.42, 0.48));
  const depth = width * (size < 0.45 ? 0.89 : 1);
  const segments = 32;
  const positions: number[] = [],
    indices: number[] = [],
    hues: number[] = [];
  const joints: number[] = [],
    weights: number[] = [];
  const fabric = new THREE.Color(tint);
  const trim = new THREE.Color(size < 0.45 ? 0xe3e1ec : 0xe5bd70);
  const band = new THREE.Color(0x272833).lerp(fabric, 0.3);
  const color = new THREE.Color();
  for (const [side, sign] of [1, -1].entries()) {
    const first = positions.length / 3;
    for (const [row, [y, outer, radiusZ, centerZ]] of cloth.entries()) {
      const split = THREE.MathUtils.smoothstep(-y, 0.32, 0.65);
      for (let i = 0; i <= segments; i++) {
        const theta = (i / segments - 0.25) * Math.PI * 2;
        const across = Math.cos(theta);
        const fore = Math.sin(theta);
        const fold = Math.sin(theta * 8 + y * 6 + side * 0.65) * (row < 5 ? 0.002 : 0.007);
        const center = hip + split * 0.019;
        const innerRadius = center - 0.012 - split * 0.009;
        const ease = THREE.MathUtils.smoothstep(-y, 0.02, 0.28) * size;
        const legRadius = across < 0 ? innerRadius : outer * width + ease * 0.075 - center;
        const half = Math.max(0, across) * (outer * width + ease * 0.12);
        const leg = center + legRadius * across;
        const x = THREE.MathUtils.lerp(half, leg, split);
        const zShape = THREE.MathUtils.lerp(Math.sign(fore) * Math.pow(Math.abs(fore), 0.78), fore, split);
        const frontEase = (1 - split) * THREE.MathUtils.smoothstep(-y, -0.12, 0.18) * size;
        const z =
          centerZ * depth + (radiusZ * depth + ease * 0.12) * zShape + frontEase * Math.max(0, fore) * 0.12;
        const wrinkles = (i !== 0 && i !== segments / 2 && i !== segments) || split > 0;
        positions.push(
          pelvis.x + sign * (x + (wrinkles ? fold * across : 0)),
          pelvis.y + y * size + (row >= 9 ? across * 0.009 : 0),
          pelvis.z + z + (wrinkles ? fold * fore : 0),
        );
        const strip = i === segments / 4 || i === segments / 4 + 1;
        color.copy(row === 1 || row === 3 || strip || row === 10 ? trim : row < 4 ? band : fabric);
        color.multiplyScalar(0.94 + fold * 11);
        hues.push(color.r, color.g, color.b);
        const lateral = THREE.MathUtils.smoothstep(x, 0.004, hip * 0.65);
        const legWeight = THREE.MathUtils.lerp(
          THREE.MathUtils.smoothstep(-y, -0.025, 0.27) * lateral,
          1,
          THREE.MathUtils.smoothstep(-y, 0.33, 0.63),
        );
        const upper = THREE.MathUtils.smoothstep(y, 0.02, 0.33) * 0.7;
        joints.push(0, 1, side + 2, 0);
        weights.push(1 - legWeight - upper, upper, legWeight, 0);
        if (row > 0 && i < segments && (i < segments / 2 || row >= 8)) {
          const a = first + (row - 1) * (segments + 1) + i;
          const b = a + segments + 1;
          if (sign === 1) indices.push(a, a + 1, b, a + 1, b + 1, b);
          else indices.push(a, b, a + 1, a + 1, b, b + 1);
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(hues, 3));
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(joints, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const trunks = new THREE.SkinnedMesh(geometry, satin);
  trunks.name = 'Boxing trunks';
  model.add(trunks);
  trunks.bind(new THREE.Skeleton(anchors));
  trunks.frustumCulled = false;
  trunks.castShadow = true;
  trunks.receiveShadow = true;
}

const oval = (r: [number, number, number], p: [number, number, number]) =>
  new THREE.SphereGeometry(1, 20, 10).scale(...r).translate(...p);

function shaft(top: number, bottom: number, height: number, depth: number, y: number, z: number) {
  return new THREE.CylinderGeometry(top, bottom, height, 20, 1, true).scale(1, 1, depth).translate(0, y, z);
}

function lace(from: THREE.Vector3, to: THREE.Vector3, radius: number) {
  const d = to.clone().sub(from);
  return new THREE.CylinderGeometry(radius, radius, d.length(), 5)
    .applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()))
    .translate(...from.clone().lerp(to, 0.5).toArray());
}

function sections(root: THREE.Group, parts: THREE.BufferGeometry[][], materials: THREE.Material[]): void {
  const groups = parts.map((pieces) => mergeGeometries(pieces)!);
  const mesh = new THREE.Mesh(mergeGeometries(groups, true)!, materials);
  for (const part of [...parts.flat(), ...groups]) part.dispose();
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  root.add(mesh);
}

export function addBoxingKit(model: THREE.Object3D, bones: Record<string, THREE.Bone>, tint: number): void {
  addTrunks(model, bones, tint);
  const trim = new THREE.MeshStandardMaterial({ color: tint, roughness: 0.54 });
  for (const side of ['l', 'r']) {
    const foot = bones[`foot_${side}`]!;
    const toe = bones[`ball_${side}`]!;
    const calf = bones[`calf_${side}`]!;
    const origin = model.worldToLocal(foot.getWorldPosition(new THREE.Vector3()));
    const heading = model.worldToLocal(toe.getWorldPosition(new THREE.Vector3())).sub(origin);
    const length = Math.hypot(heading.x, heading.z) / 0.15;
    const mount = (bone: THREE.Bone) => {
      const gear = new THREE.Group();
      gear.position.copy(origin);
      gear.rotation.y = Math.atan2(heading.x, heading.z);
      gear.scale.setScalar(length);
      model.add(gear);
      bone.attach(gear);
      return gear;
    };
    const shoe = mount(foot);
    sections(
      shoe,
      [
        [oval([0.059, 0.018, 0.143], [0, -0.076, 0.072])],
        [oval([0.057, 0.045, 0.139], [0, -0.047, 0.07]), oval([0.052, 0.067, 0.07], [0, -0.022, -0.005])],
        [oval([0.059, 0.007, 0.14], [0, -0.069, 0.071])],
      ],
      [rubber, boot, trim],
    );
    const laces: THREE.BufferGeometry[] = [shaft(0.064, 0.061, 0.044, 1.02, 0.226, -0.008)];
    for (let i = 0; i < 7; i++) {
      const y = 0.007 + i * 0.025;
      const z = 0.062 + 0.016 * Math.exp(-i * 0.6);
      laces.push(
        lace(new THREE.Vector3(-0.023, y, z), new THREE.Vector3(0.023, y + 0.022, z - 0.003), 0.002),
      );
      laces.push(
        lace(new THREE.Vector3(0.023, y, z), new THREE.Vector3(-0.023, y + 0.022, z - 0.003), 0.002),
      );
    }
    sections(
      mount(calf),
      [
        [shaft(0.066, 0.052, 0.219, 1.03, 0.107, -0.006)],
        [shaft(0.067, 0.065, 0.015, 1.04, 0.21, -0.006), oval([0.057, 0.108, 0.023], [0, 0.103, 0.044])],
        laces,
      ],
      [boot, trim, textile],
    );
  }
}
