/** Boxing glove geometry + leather materials, shared by the first-person gloves and the 3D boxers. */
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { photoTexture } from './textures';

const profile = [
  [-0.088, 0.025, 0.028, -0.004],
  [-0.065, 0.047, 0.037, -0.003],
  [-0.025, 0.056, 0.045, 0.001],
  [0.028, 0.065, 0.054, 0.008],
  [0.07, 0.062, 0.049, 0.005],
  [0.096, 0.035, 0.033, -0.005],
  [0.105, 0.003, 0.004, -0.01],
] as const;

function pad(x: number, y: number, z: number): THREE.Vector3 {
  let i = 1;
  while (i < profile.length - 1 && z > profile[i]![0]) i++;
  const [za, xa, ya, ca] = profile[i - 1]!;
  const [zb, xb, yb, cb] = profile[i]!;
  const t = THREE.MathUtils.clamp((z - za) / (zb - za), 0, 1);
  const form = (n: number) => Math.sign(n) * Math.pow(Math.abs(n), 0.76);
  return new THREE.Vector3(
    form(x) * THREE.MathUtils.lerp(xa, xb, t),
    form(y) * THREE.MathUtils.lerp(ya, yb, t) + THREE.MathUtils.lerp(ca, cb, t),
    z,
  );
}

function tube(points: THREE.Vector3[], width: number, closed = false): THREE.TubeGeometry {
  const curve = new THREE.CatmullRomCurve3(points, closed, 'centripetal');
  return new THREE.TubeGeometry(curve, points.length, width, 4, closed);
}

function oval(x: number, y: number, z: number, pitch = 0): THREE.Vector3[] {
  return Array.from({ length: 24 }, (_, i) => {
    const a = (i * Math.PI) / 12;
    return new THREE.Vector3(Math.cos(a) * x, Math.sin(a) * y - 0.005, z + (i / 24 - 0.5) * pitch);
  });
}

let geometry: THREE.BufferGeometry | undefined;

/** Knuckles +z, back of hand +y, left thumb −x; right-hand meshes mirror x. */
export function gloveGeometry(): THREE.BufferGeometry {
  if (geometry) return geometry;
  const fist = new THREE.SphereGeometry(1, 32, 22);
  const p = fist.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getZ(i);
    const z = -p.getY(i);
    const angle = Math.atan2(y, x);
    const v = pad(Math.cos(angle), Math.sin(angle), 0.0085 + 0.0965 * z);
    if (Math.abs(z) > 0.9999) {
      v.x = 0;
      v.y = z < 0 ? -0.004 : -0.01;
    }
    p.setXYZ(i, v.x, v.y, v.z);
  }
  fist.computeVertexNormals();
  const thumb = new THREE.CapsuleGeometry(0.021, 0.048, 4, 12);
  thumb.rotateX(Math.PI / 2);
  thumb.rotateY(0.24);
  thumb.translate(-0.049, -0.021, -0.001);
  const cuff = new THREE.CylinderGeometry(0.048, 0.041, 0.071, 24);
  cuff.rotateX(Math.PI / 2);
  cuff.scale(1, 0.8, 1);
  cuff.translate(0, -0.005, -0.079);
  const wrap = new THREE.CylinderGeometry(0.044, 0.042, 0.039, 24);
  wrap.rotateX(Math.PI / 2);
  wrap.scale(1, 0.97, 1);
  wrap.translate(0, -0.005, -0.127);
  const wraps: THREE.BufferGeometry[] = [wrap];
  for (let i = 0; i < 4; i++) {
    const radius = 0.0427 + i * 0.0006;
    wraps.push(tube(oval(radius, radius * 0.97, -0.143 + 0.009 * i, 0.009), 0.0017));
  }

  const panel = (a: number, z: number) => pad(Math.cos(a), Math.sin(a), z);
  const line = Array.from({ length: 24 }, (_, i) => {
    const a = -0.42 + (i / 23) * 4;
    return panel(a, 0.049 + Math.sin(a) * 0.018);
  });
  const seams = [tube(line, 0.0015), tube(oval(0.041, 0.033, -0.112), 0.0022, true)];
  for (let i = 0; i < 17; i++) {
    const a = -0.37 + i * 0.235;
    const stitch = [panel(a, 0.042 + Math.sin(a) * 0.018), panel(a + 0.061, 0.043 + Math.sin(a) * 0.018)];
    seams.push(tube(stitch, 0.0011));
  }

  const parts = [mergeGeometries([fist, thumb, cuff])!, mergeGeometries(wraps)!, mergeGeometries(seams)!];
  geometry = mergeGeometries(parts, true)!;
  for (const part of [fist, thumb, cuff, ...wraps, ...seams, ...parts]) part.dispose();
  return geometry;
}

/** Grained, lightly waxed leather (photo-scanned grain normal/roughness) with a glossy top coat. */
export function leatherMaterial(color: number): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color,
    roughness: 0.69,
    roughnessMap: photoTexture('leather_red_02_rough', false, 2),
    normalMap: photoTexture('leather_red_02_nor_gl', false, 2),
    normalScale: new THREE.Vector2(0.46, 0.46),
    clearcoat: 0.38,
    clearcoatRoughness: 0.3,
    sheen: 0.25,
    sheenRoughness: 0.5,
    sheenColor: new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.35),
  });
}

const wrapMaterial = new THREE.MeshStandardMaterial({ color: 0xc8bdae, roughness: 0.92 });
const gloveMaterials = new Map<number, THREE.Material[]>();

export function makeGlove(color: number, left: boolean): THREE.Mesh {
  let materials = gloveMaterials.get(color);
  if (!materials) {
    materials = [
      leatherMaterial(color),
      wrapMaterial,
      new THREE.MeshStandardMaterial({ color: new THREE.Color(color).multiplyScalar(0.48), roughness: 0.92 }),
    ];
    gloveMaterials.set(color, materials);
  }
  const mesh = new THREE.Mesh(gloveGeometry(), materials);
  if (!left) mesh.scale.x = -1;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

const gx = new THREE.Vector3();
const gy = new THREE.Vector3();
const gz = new THREE.Vector3();
const gm = new THREE.Matrix4();

/**
 * Orients a glove with its knuckles along `fwd` (forearm direction). The back of the hand starts facing
 * `up` for a level forearm and `forward` (toward the opponent) as the forearm turns vertical (guard,
 * uppercut), then rolls about the forearm: roll 0 = palm down / knuckles to the opponent, positive turns
 * the back of the hand outward (π/2 = vertical thumb-up fist). `up`, `forward` and `fwd` share one
 * right-handed frame.
 */
export function orientGlove(
  out: THREE.Quaternion,
  fwd: THREE.Vector3,
  up: THREE.Vector3,
  forward: THREE.Vector3,
  roll: number,
  hand: 'left' | 'right',
): THREE.Quaternion {
  gz.copy(fwd).normalize();
  const vert = Math.abs(gz.dot(up));
  const a = Math.min(1, Math.max(0, (vert - 0.5) / 0.4));
  const k = a * a * (3 - 2 * a);
  gy.copy(up)
    .multiplyScalar(1 - k)
    .addScaledVector(forward, k);
  gy.addScaledVector(gz, -gy.dot(gz));
  if (gy.lengthSq() < 1e-6) gy.copy(forward).addScaledVector(gz, -forward.dot(gz));
  gy.normalize().applyAxisAngle(gz, hand === 'right' ? roll : -roll);
  gx.crossVectors(gy, gz);
  return out.setFromRotationMatrix(gm.makeBasis(gx, gy, gz));
}
