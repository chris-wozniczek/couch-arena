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

// Cross-section profile along +z (knuckles): [z, halfWidth, halfHeight, yCenterOffset]
const profile = [
  [-0.072, 0.026, 0.025, 0],
  [-0.048, 0.047, 0.035, 0.002],
  [-0.012, 0.056, 0.045, 0.006],
  [0.036, 0.064, 0.053, 0.012],
  [0.068, 0.061, 0.048, 0.006],
  [0.085, 0.052, 0.039, 0.001],
  [0.095, 0.033, 0.025, -0.002],
  [0.099, 0, 0, -0.003],
] as const;

export const GLOVE_INSET = 0.062;

function pad(x: number, y: number, z: number): THREE.Vector3 {
  let i = 1;
  while (i < profile.length - 1 && z > profile[i]![0]) i++;
  const [za, xa, ya, ca] = profile[i - 1]!;
  const [zb, xb, yb, cb] = profile[i]!;
  const t = THREE.MathUtils.clamp((z - za) / (zb - za), 0, 1);
  const form = (n: number) => Math.sign(n) * Math.pow(Math.abs(n), 0.72);
  let vx = form(x) * THREE.MathUtils.lerp(xa, xb, t);
  let vy = form(y) * THREE.MathUtils.lerp(ya, yb, t) + THREE.MathUtils.lerp(ca, cb, t);
  // Subtle recessed palm indentation + curled fingertip tuck on the underside (-y, +z)
  const palmMask = THREE.MathUtils.smoothstep(-y, 0.25, 0.85) * THREE.MathUtils.smoothstep(-0.02, 0.045, z);
  const tipCurl = THREE.MathUtils.smoothstep(0.03, 0.085, z) * THREE.MathUtils.smoothstep(-y, 0.1, 0.8);
  vy += palmMask * 0.008 - tipCurl * 0.004;
  // Slightly flatter, broader knuckle ridge on the top striking surface (+y, +z)
  const knuckleRidge =
    THREE.MathUtils.smoothstep(y, 0.2, 0.85) *
    THREE.MathUtils.smoothstep(0.01, 0.055, z) *
    (1 - THREE.MathUtils.smoothstep(0.065, 0.095, z));
  vy += knuckleRidge * 0.0035;
  vx *= 1 + knuckleRidge * 0.03;
  return new THREE.Vector3(vx, vy, z);
}

function tube(points: THREE.Vector3[], width: number, closed = false, radial = 6): THREE.TubeGeometry {
  const curve = new THREE.CatmullRomCurve3(points, closed, 'centripetal');
  return new THREE.TubeGeometry(curve, Math.max(8, points.length * 2), width, radial, closed);
}

function oval(x: number, y: number, z: number, pitch = 0): THREE.Vector3[] {
  return Array.from({ length: 28 }, (_, i) => {
    const a = (i * Math.PI * 2) / 28;
    return new THREE.Vector3(Math.cos(a) * x, Math.sin(a) * y, z + (i / 28 - 0.5) * pitch);
  });
}

function tapeBand(height: number, z: number, radiusOffset = 0): THREE.BufferGeometry {
  const geometry = new THREE.CylinderGeometry(
    0.0604 + radiusOffset,
    0.0634 + radiusOffset,
    height,
    40,
    2,
    true,
  );
  geometry.rotateX(Math.PI / 2);
  geometry.scale(1, 0.92, 1);
  // Subtle organic tape overlap ripples
  const p = geometry.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const vx = p.getX(i);
    const vy = p.getY(i);
    const vz = p.getZ(i);
    const ang = Math.atan2(vy, vx);
    const ripple = 1 + Math.sin(ang * 5 + vz * 120) * 0.006 + Math.cos(ang * 3 - vz * 80) * 0.004;
    p.setXYZ(i, vx * ripple, vy * ripple, vz);
  }
  geometry.computeVertexNormals();
  geometry.translate(0, 0, z);
  return geometry;
}

function laceSegment(from: THREE.Vector3, to: THREE.Vector3, radius: number): THREE.BufferGeometry {
  const d = to.clone().sub(from);
  const g = new THREE.CylinderGeometry(radius, radius, d.length(), 6);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
  g.translate(...from.clone().lerp(to, 0.5).toArray());
  return g;
}

let geometry: THREE.BufferGeometry | undefined;
let cuffLogoGeometry: THREE.BufferGeometry | undefined;

/** Curved label geometry that hugs the top of the cylindrical wrist cuff cleanly. */
function curvedCuffPatchGeometry(): THREE.BufferGeometry {
  if (cuffLogoGeometry) return cuffLogoGeometry;
  const radius = 0.0585;
  const arc = 1.24;
  const height = 0.032;
  const g = new THREE.CylinderGeometry(radius, radius * 1.03, height, 20, 1, true, -arc / 2, arc);
  // Orient so cylinder axis is along z and patch sits on +y top of cuff, UVs readable left-to-right.
  g.rotateX(Math.PI / 2);
  g.rotateZ(Math.PI);
  g.scale(1, 0.935, 1);
  cuffLogoGeometry = g;
  return g;
}

/** Knuckles +z, back of hand +y, left thumb −x; right-hand meshes mirror x. */
export function gloveGeometry(): THREE.BufferGeometry {
  if (geometry) return geometry;
  const fist = new THREE.SphereGeometry(1, 40, 34);
  const p = fist.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getZ(i);
    const z = -p.getY(i);
    const angle = Math.atan2(y, x);
    const v = pad(Math.cos(angle), Math.sin(angle), 0.014 + 0.085 * z);
    if (Math.abs(z) > 0.9999) {
      v.x = 0;
      v.y = z < 0 ? 0 : -0.003;
    }
    p.setXYZ(i, v.x, v.y, v.z);
  }
  fist.computeVertexNormals();

  // Contoured attached thumb + leather thumb-lock bridge to main fist body
  const thumb = new THREE.CapsuleGeometry(0.023, 0.048, 8, 18);
  thumb.rotateX(Math.PI / 2);
  thumb.rotateY(0.36);
  thumb.rotateZ(-0.12);
  thumb.scale(0.92, 0.78, 1.08);
  thumb.translate(-0.048, -0.019, 0.002);

  const thumbBridge = new THREE.CylinderGeometry(0.011, 0.013, 0.028, 10);
  thumbBridge.rotateZ(Math.PI / 2);
  thumbBridge.rotateY(0.2);
  thumbBridge.translate(-0.044, -0.012, 0.036);

  // Structured ergonomic leather wrist cuff with subtle bolster padding
  const cuff = new THREE.CylinderGeometry(0.053, 0.058, 0.106, 32, 4, false);
  cuff.rotateX(Math.PI / 2);
  cuff.scale(1, 0.92, 1);
  const cp = cuff.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < cp.count; i++) {
    const vx = cp.getX(i);
    const vy = cp.getY(i);
    const vz = cp.getZ(i);
    // Subtle padded wrist bolsters on dorsal (+y) and lateral sides
    const bolster = Math.max(0, vy / 0.055) * Math.sin(((vz + 0.053) / 0.106) * Math.PI);
    cp.setXYZ(i, vx * (1 + bolster * 0.05), vy + bolster * 0.0035, vz);
  }
  cuff.computeVertexNormals();
  cuff.translate(0, 0, -0.092);

  // Layered white athletic wrist tape + inner cuff lace-up crisscrosses
  const wraps: THREE.BufferGeometry[] = [
    tapeBand(0.042, -0.135, 0.0),
    tapeBand(0.015, -0.148, 0.0012),
    tapeBand(0.015, -0.134, 0.0014),
    tapeBand(0.015, -0.12, 0.0011),
  ];
  // Crisscross white laces along the inner (-y) wrist lace channel
  for (let i = 0; i < 4; i++) {
    const z0 = -0.055 - i * 0.015;
    const z1 = z0 - 0.013;
    const yLace = -0.051;
    wraps.push(
      laceSegment(new THREE.Vector3(-0.013, yLace, z0), new THREE.Vector3(0.013, yLace, z1), 0.0018),
      laceSegment(new THREE.Vector3(0.013, yLace, z0), new THREE.Vector3(-0.013, yLace, z1), 0.0018),
    );
  }

  // Piped seams: finger-fold knuckle seam, wrist-cuff collar piping, cuff rim piping, palm grip bar, thumb weld
  const panel = (a: number, z: number) => pad(Math.cos(a), Math.sin(a), z);
  const knuckleSeam = Array.from({ length: 24 }, (_, i) => {
    const a = -0.45 + (i / 23) * 4.05;
    return panel(a, 0.048 + Math.sin(a) * 0.018);
  });
  const palmGripBar = new THREE.CapsuleGeometry(0.0075, 0.064, 5, 10);
  palmGripBar.rotateZ(Math.PI / 2);
  palmGripBar.translate(0.004, -0.041, 0.032);

  const laceGusset = new THREE.BoxGeometry(0.022, 0.006, 0.068);
  laceGusset.translate(0, -0.049, -0.082);

  const seams: THREE.BufferGeometry[] = [
    tube(knuckleSeam, 0.0018),
    tube(oval(0.0555, 0.051, -0.046), 0.0022, true),
    tube(oval(0.057, 0.052, -0.114), 0.0023, true),
    palmGripBar,
    laceGusset,
  ];
  for (let i = 0; i < 18; i++) {
    const a = -0.38 + i * 0.22;
    const stitch = [panel(a, 0.044 + Math.sin(a) * 0.018), panel(a + 0.052, 0.0445 + Math.sin(a) * 0.018)];
    seams.push(tube(stitch, 0.00085, false, 4));
  }

  const parts = [
    mergeGeometries([fist, thumb, thumbBridge, cuff])!,
    mergeGeometries(wraps)!,
    mergeGeometries(seams)!,
  ];
  geometry = mergeGeometries(parts, true)!;
  for (const part of [fist, thumb, thumbBridge, cuff, ...wraps, ...seams, ...parts]) part.dispose();
  return geometry;
}

/**
 * Grained, lightly oiled cowhide leather (photo-scanned grain normal/roughness) with a realistic
 * satin sheen, knuckle compression creases, and scuffed impact wear over the striking surface.
 */
export function leatherMaterial(color: number): THREE.MeshPhysicalNodeMaterial {
  // Deepen slightly so pro leather reads as rich oxblood/navy cowhide instead of bright toy plastic.
  const richColor = new THREE.Color(color).multiplyScalar(0.84);
  const m = new THREE.MeshPhysicalNodeMaterial({
    color: richColor,
    roughness: 0.56,
    roughnessMap: photoTexture('leather_red_02_rough', false, 3),
    normalMap: photoTexture('leather_red_02_nor_gl', false, 3),
    normalScale: new THREE.Vector2(0.76, 0.76),
    clearcoat: 0.34,
    clearcoatRoughness: 0.28,
    sheen: 0.16,
    sheenRoughness: 0.58,
    sheenColor: richColor.clone().lerp(new THREE.Color(0xffffff), 0.25),
  });
  const p = positionGeometry;
  // Knuckles face +z; wear fades in over the striking surface and the top of the fist.
  const strike = smoothstep(0.048, 0.095, p.z).mul(smoothstep(-0.03, 0.035, p.y).mul(0.45).add(0.55));
  const blotch = smoothstep(0.08, 0.62, mx_noise_float(p.mul(52)).mul(0.5).add(0.5));
  const scratches = smoothstep(
    0.6,
    0.88,
    mx_noise_float(p.mul(vec3(440, 44, 120)))
      .mul(0.5)
      .add(0.5),
  );
  const wear = strike.mul(blotch.mul(0.42).add(scratches.mul(0.38))).clamp(0, 1);
  // Subtle leather compression creases near the knuckle fold and wrist cuff bend.
  const crease = smoothstep(
    0.72,
    1,
    mx_noise_float(p.mul(vec3(16, 175, 16)))
      .abs()
      .oneMinus(),
  )
    .mul(smoothstep(0.02, 0.065, p.z))
    .mul(0.55);
  const wristFold = smoothstep(
    0.76,
    1,
    mx_noise_float(p.mul(vec3(12, 14, 180)))
      .abs()
      .oneMinus(),
  )
    .mul(smoothstep(-0.03, -0.075, p.z))
    .mul(0.35);
  const darkCrease = crease.add(wristFold).clamp(0, 0.65);
  const scuffed = mix(materialColor.rgb, materialColor.rgb.mul(1.12).add(0.018), wear);
  m.colorNode = scuffed.mul(darkCrease.mul(-0.4).add(1));
  m.roughnessNode = mix(materialRoughness, float(0.82), wear.mul(0.75)).add(darkCrease.mul(0.12));
  m.clearcoatNode = float(0.34).mul(wear.mul(-0.65).add(1)).mul(darkCrease.mul(-0.4).add(1));
  return m;
}

const wrapMaterial = new THREE.MeshStandardNodeMaterial({
  color: 0xeae5db,
  roughness: 0.94,
  normalMap: typeof document !== 'undefined' ? photoTexture('rough_linen_nor_gl', false, 4) : null,
  normalScale: new THREE.Vector2(0.35, 0.35),
});
const tapeEdge = smoothstep(0.144, 0.156, positionGeometry.z.abs()).mul(0.45);
const tapeBands = smoothstep(
  0.82,
  1,
  mx_noise_float(positionGeometry.mul(vec3(12, 12, 260)))
    .abs()
    .oneMinus(),
).mul(0.16);
wrapMaterial.colorNode = materialColor.rgb.mul(tapeEdge.add(tapeBands).mul(-0.2).add(1));
wrapMaterial.roughnessNode = materialRoughness.add(tapeEdge.mul(0.03));

const gloveMaterials = new Map<number, THREE.Material[]>();
const firstPersonGloveLogoGeometry = new THREE.PlaneGeometry(0.072, 0.028);
let gloveLogoTexture: THREE.CanvasTexture | undefined;
let gloveLogoMaterial: THREE.MeshStandardMaterial | undefined;

function logoTexture(): THREE.CanvasTexture | null {
  if (gloveLogoTexture) return gloveLogoTexture;
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 192;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not create glove lettering texture');
  // Woven dark navy/charcoal leather wrist label patch with gold embroidered border
  context.clearRect(0, 0, canvas.width, canvas.height);
  const padX = 16;
  const padY = 16;
  const w = canvas.width - padX * 2;
  const h = canvas.height - padY * 2;
  context.fillStyle = '#151924';
  context.beginPath();
  context.roundRect(padX, padY, w, h, 14);
  context.fill();
  // Subtle woven textile micro-stripes
  context.fillStyle = 'rgba(255,255,255,0.04)';
  for (let y = padY; y < padY + h; y += 4) context.fillRect(padX + 6, y, w - 12, 1.5);
  // Stitched gold border
  context.strokeStyle = '#d4b26a';
  context.lineWidth = 4;
  context.setLineDash([12, 6]);
  context.beginPath();
  context.roundRect(padX + 10, padY + 10, w - 20, h - 20, 8);
  context.stroke();
  context.setLineDash([]);
  // Brand typography
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = '900 72px Arial, sans-serif';
  context.fillStyle = '#f5f0e6';
  context.fillText('KESTREL', canvas.width / 2, canvas.height * 0.44, w * 0.82);
  context.font = '700 24px Arial, sans-serif';
  context.fillStyle = '#d4b26a';
  context.fillText('PRO FIGHT · 10 OZ', canvas.width / 2, canvas.height * 0.74, w * 0.76);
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
    alphaTest: 0.08,
    roughness: 0.84,
    polygonOffset: true,
    polygonOffsetFactor: -2,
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
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(color).multiplyScalar(0.32),
        roughness: 0.82,
      }),
    ];
    gloveMaterials.set(color, materials);
  }
  const mesh = new THREE.Mesh(gloveGeometry(), materials);
  if (!left) mesh.scale.x = -1;
  const logoMaterial = printedLogoMaterial();
  if (logoMaterial) {
    const logo = new THREE.Mesh(curvedCuffPatchGeometry(), logoMaterial);
    logo.name = 'KESTREL glove logo';
    logo.position.set(0, 0, -0.082);
    if (!left) logo.scale.x = -1;
    logo.renderOrder = 1;
    mesh.add(logo);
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
