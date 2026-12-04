/** Boxing glove geometry + leather materials, shared by the first-person gloves and the 3D boxers. */
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  float,
  materialColor,
  materialRoughness,
  mix,
  mx_noise_float,
  positionGeometry,
  smoothstep,
  vec3,
} from 'three/tsl';
import { photoTexture } from './textures';

const profile = [
  [-0.071, 0.025, 0.025, 0],
  [-0.049, 0.045, 0.032, 0],
  [-0.015, 0.054, 0.042, 0.004],
  [0.037, 0.062, 0.051, 0.01],
  [0.071, 0.06, 0.047, 0.007],
  [0.086, 0.051, 0.039, 0.005],
  [0.095, 0.032, 0.025, 0.004],
  [0.099, 0, 0, 0.004],
] as const;

export const GLOVE_INSET = 0.062;

function pad(x: number, y: number, z: number): THREE.Vector3 {
  let i = 1;
  while (i < profile.length - 1 && z > profile[i]![0]) i++;
  const [za, xa, ya, ca] = profile[i - 1]!;
  const [zb, xb, yb, cb] = profile[i]!;
  const t = THREE.MathUtils.clamp((z - za) / (zb - za), 0, 1);
  const form = (n: number) => Math.sign(n) * Math.pow(Math.abs(n), 0.73);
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
    return new THREE.Vector3(Math.cos(a) * x, Math.sin(a) * y, z + (i / 24 - 0.5) * pitch);
  });
}

let geometry: THREE.BufferGeometry | undefined;

/** Knuckles +z, back of hand +y, left thumb −x; right-hand meshes mirror x. */
export function gloveGeometry(): THREE.BufferGeometry {
  if (geometry) return geometry;
  const fist = new THREE.SphereGeometry(1, 32, 30);
  const p = fist.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getZ(i);
    const z = -p.getY(i);
    const angle = Math.atan2(y, x);
    const v = pad(Math.cos(angle), Math.sin(angle), 0.014 + 0.085 * z);
    if (Math.abs(z) > 0.9999) {
      v.x = 0;
      v.y = z < 0 ? 0 : 0.004;
    }
    p.setXYZ(i, v.x, v.y, v.z);
  }
  fist.computeVertexNormals();
  const thumb = new THREE.CapsuleGeometry(0.024, 0.046, 5, 16);
  thumb.rotateX(Math.PI / 2);
  thumb.rotateY(0.33);
  thumb.scale(0.94, 0.76, 1.08);
  thumb.translate(-0.049, -0.021, -0.002);
  const cuff = new THREE.CylinderGeometry(0.047, 0.055, 0.083, 24, 1, true);
  cuff.rotateX(Math.PI / 2);
  cuff.scale(1, 0.93, 1);
  cuff.translate(0, 0, -0.0745);
  const wrap = new THREE.CylinderGeometry(0.05, 0.055, 0.043, 24, 1, true);
  wrap.rotateX(Math.PI / 2);
  wrap.scale(1, 0.94, 1);
  wrap.translate(0, 0, -0.1355);
  const wraps: THREE.BufferGeometry[] = [wrap];
  for (let i = 0; i < 4; i++) {
    const radius = 0.055 - i * 0.001;
    wraps.push(tube(oval(radius, radius * 0.94, -0.153 + 0.01 * i, 0.009), 0.0014));
  }

  const panel = (a: number, z: number) => pad(Math.cos(a), Math.sin(a), z);
  const line = Array.from({ length: 24 }, (_, i) => {
    const a = -0.42 + (i / 23) * 4;
    return panel(a, 0.049 + Math.sin(a) * 0.018);
  });
  const seams: THREE.BufferGeometry[] = [tube(line, 0.0015), tube(oval(0.055, 0.051, -0.115), 0.0021, true)];
  const lacePanel = new THREE.BoxGeometry(0.047, 0.006, 0.074, 1, 1, 1);
  lacePanel.rotateX(-0.08);
  lacePanel.translate(0, -0.047, -0.072);
  seams.push(lacePanel);
  for (let i = 0; i < 5; i++) {
    const z = -0.104 + i * 0.012;
    const y = -0.052 + i * 0.00085;
    wraps.push(tube([new THREE.Vector3(-0.017, y, z), new THREE.Vector3(0.017, y, z + 0.009)], 0.00155));
    wraps.push(
      tube(
        [new THREE.Vector3(0.017, y - 0.001, z), new THREE.Vector3(-0.017, y - 0.001, z + 0.009)],
        0.00155,
      ),
    );
  }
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

/**
 * Grained, lightly waxed leather (photo-scanned grain normal/roughness) with a glossy top coat, worn
 * where gloves take the punishment: scuffed, matte, slightly lighter patches over the knuckles and
 * darker creases across the finger fold.
 */
export function leatherMaterial(color: number): THREE.MeshPhysicalNodeMaterial {
  const m = new THREE.MeshPhysicalNodeMaterial({
    color,
    roughness: 0.58,
    roughnessMap: photoTexture('leather_red_02_rough', false, 2),
    normalMap: photoTexture('leather_red_02_nor_gl', false, 2),
    normalScale: new THREE.Vector2(0.46, 0.46),
    clearcoat: 0.57,
    clearcoatRoughness: 0.25,
    sheen: 0.25,
    sheenRoughness: 0.5,
    sheenColor: new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.35),
  });
  const p = positionGeometry;
  // Knuckles face +z; wear fades in over the striking surface and the top of the fist.
  const strike = smoothstep(0.05, 0.095, p.z).mul(smoothstep(-0.03, 0.03, p.y).mul(0.4).add(0.6));
  const blotch = smoothstep(0.05, 0.6, mx_noise_float(p.mul(48)).mul(0.5).add(0.5));
  const scratches = smoothstep(
    0.62,
    0.9,
    mx_noise_float(p.mul(vec3(420, 40, 110)))
      .mul(0.5)
      .add(0.5),
  );
  const wear = strike.mul(blotch.mul(0.4).add(scratches.mul(0.35))).clamp(0, 1);
  const crease = smoothstep(
    0.75,
    1,
    mx_noise_float(p.mul(vec3(14, 160, 14)))
      .abs()
      .oneMinus(),
  )
    .mul(smoothstep(0.03, 0.06, p.z))
    .mul(0.5);
  const scuffed = mix(materialColor.rgb, materialColor.rgb.mul(1.1).add(0.015), wear);
  m.colorNode = scuffed.mul(crease.mul(-0.35).add(1));
  m.roughnessNode = mix(materialRoughness, float(0.78), wear.mul(0.7)).add(crease.mul(0.1));
  m.clearcoatNode = float(0.57).mul(wear.mul(-0.6).add(1));
  return m;
}

const wrapMaterial = new THREE.MeshStandardMaterial({ color: 0xf2efe7, roughness: 0.92 });
const gloveMaterials = new Map<number, THREE.Material[]>();
const gloveLogoGeometry = new THREE.PlaneGeometry(0.074, 0.022);
gloveLogoGeometry.rotateZ(Math.PI);
gloveLogoGeometry.rotateX(-Math.PI / 2);
const firstPersonGloveLogoGeometry = new THREE.PlaneGeometry(0.074, 0.022);
let gloveLogoTexture: THREE.CanvasTexture | undefined;
let gloveLogoMaterial: THREE.MeshStandardMaterial | undefined;

function logoTexture(): THREE.CanvasTexture | null {
  if (gloveLogoTexture) return gloveLogoTexture;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not create glove lettering texture');
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = '900 82px Arial, sans-serif';
  context.lineJoin = 'round';
  context.lineWidth = 8;
  context.strokeStyle = '#182033';
  context.fillStyle = '#f8f4ec';
  context.strokeText('KESTREL', canvas.width / 2, canvas.height / 2, canvas.width * 0.94);
  context.fillText('KESTREL', canvas.width / 2, canvas.height / 2, canvas.width * 0.94);
  gloveLogoTexture = new THREE.CanvasTexture(canvas);
  gloveLogoTexture.colorSpace = THREE.SRGBColorSpace;
  gloveLogoTexture.anisotropy = 8;
  return gloveLogoTexture;
}

function printedLogoMaterial(): THREE.MeshStandardMaterial | null {
  const texture = logoTexture();
  if (!texture) return null;
  gloveLogoMaterial ??= new THREE.MeshStandardMaterial({
    map: texture,
    transparent: true,
    alphaTest: 0.04,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    roughness: 0.88,
    side: THREE.DoubleSide,
  });
  return gloveLogoMaterial;
}

export function makeFirstPersonGloveLogo(color: number): THREE.Group | null {
  const logoMaterial = printedLogoMaterial();
  if (!logoMaterial) return null;
  const logo = new THREE.Group();
  logo.name = 'First-person KESTREL glove logo';
  const patch = new THREE.Mesh(
    firstPersonGloveLogoGeometry,
    new THREE.MeshStandardMaterial({
      color,
      roughness: 0.92,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  patch.renderOrder = 1;
  const letteringMaterial = logoMaterial.clone();
  letteringMaterial.depthTest = false;
  const lettering = new THREE.Mesh(firstPersonGloveLogoGeometry, letteringMaterial);
  lettering.position.z = 0.001;
  lettering.renderOrder = 2;
  logo.add(patch, lettering);
  return logo;
}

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
  const logoMaterial = printedLogoMaterial();
  if (logoMaterial) {
    const addLogo = (geometry: THREE.BufferGeometry, y: number) => {
      const logo = new THREE.Mesh(geometry, logoMaterial);
      logo.name = 'KESTREL glove logo';
      logo.position.set(0, y, -0.074);
      if (!left) logo.scale.x = -1;
      logo.renderOrder = 1;
      mesh.add(logo);
    };
    addLogo(gloveLogoGeometry, 0.052);
  }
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
