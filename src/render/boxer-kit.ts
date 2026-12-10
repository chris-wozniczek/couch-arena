import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { bumpMap, float, materialRoughness, mx_noise_float, positionGeometry, vec3 } from 'three/tsl';
import { photoTexture } from './textures';

const hasDom = typeof document !== 'undefined';

const bootLeather = new THREE.MeshPhysicalMaterial({
  color: 0x17181f,
  roughness: 0.46,
  normalMap: hasDom ? photoTexture('fabric_leather_02_nor_gl', false, 3) : null,
  normalScale: new THREE.Vector2(0.45, 0.45),
  clearcoat: 0.22,
  clearcoatRoughness: 0.36,
  sheen: 0.14,
  sheenRoughness: 0.65,
  sheenColor: new THREE.Color(0x525568),
});
const bootMesh = new THREE.MeshStandardMaterial({
  color: 0x1e2028,
  roughness: 0.86,
  normalMap: hasDom ? photoTexture('fabric031_nor_gl', false, 6) : null,
  normalScale: new THREE.Vector2(0.55, 0.55),
});
const rubber = new THREE.MeshStandardMaterial({ color: 0x0b0b0e, roughness: 0.92 });
const textile = new THREE.MeshStandardMaterial({ color: 0xe6e0d4, roughness: 0.92 });

/**
 * Satin boxing trunks: photo-scanned crepe-satin weave + soft drapery crinkles in bind-pose space,
 * tuned so overhead arena lights create rich satin luster without blowing out to solid white.
 */
const satin = new THREE.MeshPhysicalNodeMaterial({
  vertexColors: true,
  roughness: 0.86,
  roughnessMap: hasDom ? photoTexture('crepe_satin_rough', false, 4) : null,
  normalMap: hasDom ? photoTexture('crepe_satin_nor_gl', false, 4) : null,
  normalScale: new THREE.Vector2(0.32, 0.32),
  sheen: 0.2,
  sheenColor: new THREE.Color(0x9a8c88),
  sheenRoughness: 0.54,
  clearcoat: 0,
  side: THREE.DoubleSide,
});
{
  const crinkle = mx_noise_float(positionGeometry.mul(vec3(28, 8, 28)));
  const weave = mx_noise_float(positionGeometry.mul(vec3(720, 220, 720)));
  satin.normalNode = bumpMap(crinkle.mul(0.55).add(weave.mul(0.08)), float(0.045));
  satin.roughnessNode = materialRoughness.mul(crinkle.mul(0.16).add(1));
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
  // Subtle horizontal elastic waistband channel stitching lines
  context.strokeStyle = 'rgba(255,255,255,0.12)';
  context.lineWidth = 3;
  for (const y of [42, 92, 164, 214]) {
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(canvas.width, y);
    context.stroke();
  }
  // Centered front and back embroidered fighter nameplate (2 placements around the waist)
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = '900 108px Arial, sans-serif';
  context.lineJoin = 'round';
  context.lineWidth = 12;
  context.strokeStyle = '#181a24';
  context.fillStyle = '#f5f1e8';
  for (const center of [canvas.width * 0.5, 0, canvas.width]) {
    context.strokeText(name, center, canvas.height / 2, canvas.width * 0.28);
    context.fillText(name, center, canvas.height / 2, canvas.width * 0.28);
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
  const trim = new THREE.Color(length < 0.45 ? 0xdadce8 : 0xdfb462);
  // Deepen fabric color slightly so satin reads rich under bright overhead ring lights.
  const fabric = new THREE.Color(tint).multiplyScalar(0.84);
  const band = new THREE.Color(0x1d1f2b).lerp(fabric, 0.28);
  const bandHeight = 0.095 / length;
  const bandCenter = 0.2375;
  const bandBottom = bandCenter - bandHeight / 2;
  const bandTop = bandCenter + bandHeight / 2;
  const trimHeight = 0.013 / length;
  const rows = [
    [-0.56, -0.525, trim],
    [-0.525, bandBottom - trimHeight, fabric],
    [bandBottom - trimHeight, bandBottom, trim],
    [bandBottom, bandTop, band],
    [bandTop, bandTop + trimHeight, trim],
  ] as const;
  const { position, normal, skinIndex, skinWeight } = body.geometry.attributes;
  const index = body.geometry.index!;
  const rest = new THREE.Vector3();
  // Identify arm/upper-body joints so A-pose forearms at pelvis height are NEVER wrapped in trunks fabric!
  const armJoints = new Set<number>();
  for (const [j, bone] of body.skeleton.bones.entries()) {
    if (/^(clavicle|upperarm|lowerarm|hand|index|middle|ring|pinky|thumb)/i.test(bone.name)) {
      armJoints.add(j);
    }
  }
  const isArmVertex = new Uint8Array(position!.count);
  const vertices = Array.from({ length: position!.count }, (_, i): ClothVertex => {
    body.getVertexPosition(i, rest).applyMatrix4(body.matrixWorld).sub(pelvis);
    const skin = new Map<number, number>();
    let armWeight = 0;
    for (let j = 0; j < 4; j++) {
      const weight = skinWeight!.getComponent(i, j);
      if (weight > 0) {
        const jointIdx = skinIndex!.getComponent(i, j);
        skin.set(jointIdx, weight);
        if (armJoints.has(jointIdx)) armWeight += weight;
      }
    }
    if (armWeight > 0.1) isArmVertex[i] = 1;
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
  const uvs: number[] = [];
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
    const outside = THREE.MathUtils.smoothstep(Math.abs(v.lateral), 0.04, 0.28);
    const hem = 1 - THREE.MathUtils.smoothstep(v.height, -0.56, -0.18);
    const loose = 1 - THREE.MathUtils.smoothstep(v.height, 0.08, 0.2);
    const angle = Math.atan2(v.lateral, v.depth);
    // Soft vertical satin drapery folds + horizontal ribbed elastic channels on the waistband
    const drapeFold = Math.sin(angle * 10 + v.height * 4) * 0.0024 * outside * loose;
    const bandRib =
      base === band ? Math.sin(((v.height - bandBottom) / (bandTop - bandBottom)) * Math.PI * 8) * 0.001 : 0;
    const offset = Math.min(0.03, 0.0085 + outside * (0.009 * loose + 0.011 * hem) + drapeFold + bandRib);
    p.copy(v.position).addScaledVector(n, offset);
    positions.push(p.x, p.y, p.z);
    normals.push(n.x, n.y, n.z);
    uvs.push(angle / (Math.PI * 2) + 0.5, (v.height + 0.56) * 1.2);
    color.copy(base);
    if (base === fabric) {
      const sideStripe = THREE.MathUtils.smoothstep(Math.abs(n.x), 0.91, 0.97) * outside;
      const stripeBorder =
        THREE.MathUtils.smoothstep(Math.abs(n.x), 0.87, 0.91) *
        (1 - THREE.MathUtils.smoothstep(Math.abs(n.x), 0.91, 0.94)) *
        outside;
      color.lerp(trim, sideStripe);
      color.multiplyScalar(1 - stripeBorder * 0.25);
      // Subtle fold shading + slight hem AO
      color.multiplyScalar(0.95 + drapeFold * 32 - hem * 0.04);
    } else if (base === band) {
      color.multiplyScalar(0.96 + bandRib * 55);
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
        angle / (Math.PI * 2) + 0.5,
        THREE.MathUtils.clamp((v.height - bandBottom) / (bandTop - bandBottom), 0, 1),
      );
      for (let j = 0; j < 4; j++) {
        nameJoints.push(influence[j]?.[0] ?? 0);
        nameWeights.push((influence[j]?.[1] ?? 0) / sum);
      }
    }
  };

  for (let i = 0; i < index.count; i += 3) {
    const i0 = index.getX(i);
    const i1 = index.getX(i + 1);
    const i2 = index.getX(i + 2);
    if (isArmVertex[i0] || isArmVertex[i1] || isArmVertex[i2]) continue;
    const triangle = [vertices[i0]!, vertices[i1]!, vertices[i2]!];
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
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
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
  new THREE.SphereGeometry(1, 22, 12).scale(...r).translate(...p);

function shaft(top: number, bottom: number, height: number, depth: number, y: number, z: number) {
  return new THREE.CylinderGeometry(top, bottom, height, 24, 1, true).scale(1, 1, depth).translate(0, y, z);
}

function lace(from: THREE.Vector3, to: THREE.Vector3, radius: number) {
  const d = to.clone().sub(from);
  return new THREE.CylinderGeometry(radius, radius, d.length(), 6)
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
  const trim = new THREE.MeshStandardMaterial({
    color: new THREE.Color(tint).multiplyScalar(0.88),
    roughness: 0.52,
  });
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
    // Sleek, low-profile pro boxing boot foot (thin athletic rubber sole + sculpted leather toe/heel + mesh vamp)
    const shoe = mount(foot);
    sections(
      shoe,
      [
        [oval([0.052, 0.011, 0.138], [0, -0.079, 0.068])],
        [oval([0.049, 0.036, 0.132], [0, -0.052, 0.066]), oval([0.047, 0.056, 0.062], [0, -0.025, -0.004])],
        [oval([0.051, 0.0055, 0.135], [0, -0.073, 0.067]), oval([0.049, 0.016, 0.034], [0, -0.045, 0.092])],
      ],
      [rubber, bootLeather, trim],
    );
    // Tapered form-fitting high-top ankle shaft with breathable mesh panels, ankle collar strap & flat laces
    const laces: THREE.BufferGeometry[] = [shaft(0.056, 0.054, 0.026, 1.02, 0.212, -0.007)];
    for (let i = 0; i < 8; i++) {
      const y = 0.004 + i * 0.023;
      const z = 0.054 + 0.015 * Math.exp(-i * 0.55);
      laces.push(
        lace(new THREE.Vector3(-0.019, y, z), new THREE.Vector3(0.019, y + 0.02, z - 0.003), 0.0018),
        lace(new THREE.Vector3(0.019, y, z), new THREE.Vector3(-0.019, y + 0.02, z - 0.003), 0.0018),
      );
    }
    sections(
      mount(calf),
      [
        [shaft(0.058, 0.046, 0.208, 1.03, 0.102, -0.006)],
        [shaft(0.06, 0.058, 0.022, 1.05, 0.184, -0.006), shaft(0.059, 0.057, 0.01, 1.04, 0.205, -0.006)],
        [oval([0.048, 0.098, 0.021], [0, 0.096, 0.039])],
        laces,
      ],
      [bootMesh, trim, bootLeather, textile],
    );
  }
}
