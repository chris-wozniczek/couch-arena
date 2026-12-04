import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { bumpMap, float, materialRoughness, mx_noise_float, positionGeometry, vec3 } from 'three/tsl';

const boot = new THREE.MeshPhysicalMaterial({
  color: 0x1c1c23,
  roughness: 0.49,
  clearcoat: 0.3,
  clearcoatRoughness: 0.34,
  sheen: 0.24,
  sheenRoughness: 0.65,
  sheenColor: new THREE.Color(0x656577),
});
const rubber = new THREE.MeshStandardMaterial({ color: 0x0c0b0e, roughness: 0.88 });
const textile = new THREE.MeshStandardMaterial({ color: 0xded8cb, roughness: 0.93 });
/**
 * Satin trunks: a soft sheen lobe with only a thin top coat (more clearcoat reads as plastic), and
 * crinkles plus a fine weave bumped in bind-pose space so the fabric texture sticks to the rig.
 */
const satin = new THREE.MeshPhysicalNodeMaterial({
  vertexColors: true,
  roughness: 0.4,
  sheen: 0.55,
  sheenColor: new THREE.Color(0xd8c2bc),
  sheenRoughness: 0.32,
  clearcoat: 0.12,
  clearcoatRoughness: 0.5,
  side: THREE.DoubleSide,
});
{
  const crinkle = mx_noise_float(positionGeometry.mul(vec3(34, 9, 34)));
  const weave = mx_noise_float(positionGeometry.mul(vec3(900, 260, 900)));
  satin.normalNode = bumpMap(crinkle.mul(0.6).add(weave.mul(0.08)), float(0.05));
  satin.roughnessNode = materialRoughness.mul(crinkle.mul(0.18).add(1));
}

const waistbandTextures = new Map<string, THREE.CanvasTexture>();

function waistbandTexture(name: string): THREE.CanvasTexture | null {
  let texture = waistbandTextures.get(name);
  if (texture) return texture;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 256;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not create waistband lettering texture');
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = '900 142px Arial, sans-serif';
  context.lineJoin = 'round';
  context.lineWidth = 12;
  context.strokeStyle = '#20212a';
  context.fillStyle = '#f4f0e8';
  for (let i = 0; i < 4; i++) {
    const center = ((i + 0.5) * canvas.width) / 4;
    context.strokeText(name, center, canvas.height / 2, canvas.width * 0.22);
    context.fillText(name, center, canvas.height / 2, canvas.width * 0.22);
  }
  texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = 16;
  waistbandTextures.set(name, texture);
  return texture;
}

type ClothVertex = {
  position: THREE.Vector3;
  normal: THREE.Vector3;
  height: number;
  lateral: number;
  depth: number;
  skin: Map<number, number>;
};

function clipRow(vertices: ClothVertex[], height: number, keepAbove: boolean): ClothVertex[] {
  const inside = (v: ClothVertex) => (keepAbove ? v.height >= height : v.height <= height);
  const result: ClothVertex[] = [];
  for (const [i, a] of vertices.entries()) {
    const b = vertices[(i + 1) % vertices.length]!;
    if (inside(a)) result.push(a);
    if (inside(a) === inside(b)) continue;
    const t = (height - a.height) / (b.height - a.height);
    const skin = new Map<number, number>();
    for (const [joint, weight] of a.skin) skin.set(joint, weight * (1 - t));
    for (const [joint, weight] of b.skin) skin.set(joint, (skin.get(joint) ?? 0) + weight * t);
    result.push({
      position: a.position.clone().lerp(b.position, t),
      normal: a.normal.clone().lerp(b.normal, t),
      height,
      lateral: THREE.MathUtils.lerp(a.lateral, b.lateral, t),
      depth: THREE.MathUtils.lerp(a.depth, b.depth, t),
      skin,
    });
  }
  return result;
}

function addTrunks(
  body: THREE.SkinnedMesh,
  bones: Record<string, THREE.Bone>,
  tint: number,
  name: string,
): void {
  const pelvis = bones['pelvis']!.getWorldPosition(new THREE.Vector3());
  const thigh = bones['thigh_l']!.getWorldPosition(new THREE.Vector3());
  const knee = bones['calf_l']!.getWorldPosition(new THREE.Vector3());
  const length = thigh.distanceTo(knee);
  const trim = new THREE.Color(length < 0.45 ? 0xe3e1ec : 0xe5bd70);
  const fabric = new THREE.Color(tint);
  const band = new THREE.Color(0x272833).lerp(fabric, 0.3);
  const bandHeight = 0.09 / length;
  const bandCenter = 0.2375;
  const bandBottom = bandCenter - bandHeight / 2;
  const bandTop = bandCenter + bandHeight / 2;
  const trimHeight = 0.012 / length;
  const rows = [
    [-0.56, -0.53, trim],
    [-0.53, bandBottom - trimHeight, fabric],
    [bandBottom - trimHeight, bandBottom, trim],
    [bandBottom, bandTop, band],
    [bandTop, bandTop + trimHeight, trim],
  ] as const;
  const { position, normal, skinIndex, skinWeight } = body.geometry.attributes;
  const index = body.geometry.index!;
  const rest = new THREE.Vector3();
  const vertices = Array.from({ length: position!.count }, (_, i): ClothVertex => {
    body.getVertexPosition(i, rest).applyMatrix4(body.matrixWorld).sub(pelvis);
    const skin = new Map<number, number>();
    for (let j = 0; j < 4; j++) {
      const weight = skinWeight!.getComponent(i, j);
      if (weight > 0) skin.set(skinIndex!.getComponent(i, j), weight);
    }
    return {
      position: new THREE.Vector3().fromBufferAttribute(position!, i),
      normal: new THREE.Vector3().fromBufferAttribute(normal!, i),
      height: rest.y / length,
      lateral: rest.x / length,
      depth: rest.z / length,
      skin,
    };
  });

  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const joints: number[] = [];
  const weights: number[] = [];
  const namePositions: number[] = [];
  const nameNormals: number[] = [];
  const nameUvs: number[] = [];
  const nameJoints: number[] = [];
  const nameWeights: number[] = [];
  const color = new THREE.Color();
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  const add = (v: ClothVertex, base: THREE.Color) => {
    n.copy(v.normal).normalize();
    const outside = THREE.MathUtils.smoothstep(Math.abs(v.lateral), 0.05, 0.32);
    const hem = 1 - THREE.MathUtils.smoothstep(v.height, -0.56, -0.26);
    const loose = 1 - THREE.MathUtils.smoothstep(v.height, 0.12, 0.21);
    const fold = Math.sin(v.position.z * 73 + v.height * 5) * 0.003 * outside * loose;
    p.copy(v.position).addScaledVector(n, 0.009 + outside * (0.006 * loose + 0.013 * hem) + fold);
    positions.push(p.x, p.y, p.z);
    normals.push(n.x, n.y, n.z);
    color.copy(base);
    if (base === fabric) {
      const stripe = THREE.MathUtils.smoothstep(Math.abs(n.x), 0.93, 0.99) * outside;
      color.lerp(trim, stripe).multiplyScalar(0.98 + fold * 24);
    }
    colors.push(color.r, color.g, color.b);
    const influence = [...v.skin].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 4);
    const sum = influence.reduce((total, [, weight]) => total + weight, 0);
    for (let j = 0; j < 4; j++) {
      joints.push(influence[j]?.[0] ?? 0);
      weights.push((influence[j]?.[1] ?? 0) / sum);
    }
    if (base === band) {
      namePositions.push(p.x + n.x * 0.0015, p.y + n.y * 0.0015, p.z + n.z * 0.0015);
      nameNormals.push(n.x, n.y, n.z);
      nameUvs.push(
        Math.atan2(v.lateral, v.depth) / (Math.PI * 2) + 0.5,
        THREE.MathUtils.clamp((v.height - bandBottom) / (bandTop - bandBottom), 0, 1),
      );
      for (let j = 0; j < 4; j++) {
        nameJoints.push(influence[j]?.[0] ?? 0);
        nameWeights.push((influence[j]?.[1] ?? 0) / sum);
      }
    }
  };

  for (let i = 0; i < index.count; i += 3) {
    const triangle = [vertices[index.getX(i)]!, vertices[index.getX(i + 1)]!, vertices[index.getX(i + 2)]!];
    const heights = triangle.map((v) => v.height);
    const min = Math.min(...heights);
    const max = Math.max(...heights);
    for (const [bottom, top, base] of rows) {
      if (max <= bottom || min >= top) continue;
      const polygon = clipRow(clipRow(triangle, bottom, true), top, false);
      for (let j = 1; j < polygon.length - 1; j++) {
        for (const v of [polygon[0]!, polygon[j]!, polygon[j + 1]!]) add(v, base);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(joints, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
  const trunks = new THREE.SkinnedMesh(geometry, satin);
  trunks.name = 'Boxing trunks';
  body.add(trunks);
  trunks.bind(body.skeleton, body.bindMatrix);
  trunks.frustumCulled = false;
  trunks.castShadow = true;
  trunks.receiveShadow = true;
  const texture = waistbandTexture(name);
  if (texture) {
    const nameGeometry = new THREE.BufferGeometry();
    nameGeometry.setAttribute('position', new THREE.Float32BufferAttribute(namePositions, 3));
    nameGeometry.setAttribute('normal', new THREE.Float32BufferAttribute(nameNormals, 3));
    nameGeometry.setAttribute('uv', new THREE.Float32BufferAttribute(nameUvs, 2));
    nameGeometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(nameJoints, 4));
    nameGeometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(nameWeights, 4));
    const nameMaterial = new THREE.MeshStandardMaterial({
      map: texture,
      transparent: true,
      alphaTest: 0.04,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      roughness: 0.86,
      side: THREE.DoubleSide,
    });
    const lettering = new THREE.SkinnedMesh(nameGeometry, nameMaterial);
    lettering.name = `${name} waistband lettering`;
    body.add(lettering);
    lettering.bind(body.skeleton, body.bindMatrix);
    lettering.frustumCulled = false;
    lettering.renderOrder = 1;
  }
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

export function addBoxingKit(
  model: THREE.Object3D,
  bones: Record<string, THREE.Bone>,
  tint: number,
  body: THREE.SkinnedMesh,
  name = tint === 0xa91e37 ? 'VOLKOV' : 'REYES',
): void {
  addTrunks(body, bones, tint, name);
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
