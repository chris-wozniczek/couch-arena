import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  color,
  float,
  mix,
  normalLocal,
  normalView,
  positionGeometry,
  positionLocal,
  positionViewDirection,
  screenCoordinate,
  smoothstep,
  texture,
  vertexColor,
  vec2,
  vec3,
} from 'three/tsl';
import type { Boxer } from '../render/boxer';
import { compression, type Beat } from './exchange';

const ink = 0x121022;
const skinTones = [
  [0x582032, 0xb84531, 0xfa8752, 0xffce85],
  [0x291935, 0x6c2d42, 0xc65a37, 0xffaa60],
];
const leather = [
  [0x3e1027, 0x9e0923, 0xff1222, 0xff5141],
  [0x100c46, 0x17239a, 0x1464ff, 0x23cbff],
];

function paint(tones: number[], source?: THREE.MeshStandardMaterial) {
  const material = new THREE.MeshBasicNodeMaterial();
  const n = normalView;
  const facing = n.dot(positionViewDirection).abs();
  const key = n
    .dot(vec3(-0.34, 0.81, 0.47))
    .mul(0.5)
    .add(0.5);
  const [dark, shadow, base, light] = tones.map((c) => color(c));
  // Pigment breaks up the large flat planes, while dark brows, mouth and stubble stay in ink.
  const pigment = source?.map ? texture(source.map).r : float(0.35);
  const value = key.add(pigment.sub(0.33).mul(source?.name === 'head' ? 0.8 : 0.36));
  const mid = mix(dark!, shadow!, smoothstep(0.32, 0.34, value));
  const sun = mix(base!, light!, smoothstep(0.76, 0.79, value));
  const planes = mix(mid, sun, smoothstep(0.52, 0.54, value));
  const glint = smoothstep(0.935, 0.955, key).mul(smoothstep(0.14, 0.3, pigment));
  const wash = mix(planes, color(0xffedd5).mul(1.8), glint);
  // An offset two-colour screen in shadow only, held in print space.
  const xy = screenCoordinate;
  const dots = vec2(xy.x.add(xy.y), xy.x.sub(xy.y)).div(8).fract().sub(0.5).length();
  const tone = smoothstep(0.17, 0.3, dots)
    .oneMinus()
    .mul(smoothstep(0.47, 0.64, value).oneMinus());
  const hatch = smoothstep(0.7, 0.93, xy.x.add(xy.y.mul(0.48)).mul(1.24).sin()).mul(
    smoothstep(0.33, 0.44, value).oneMinus(),
  );
  const stipple = mix(wash, color(ink), tone.add(hatch).clamp().mul(0.82));
  const rim = smoothstep(0.5, 0.77, n.x).mul(smoothstep(0.24, 0.43, facing).oneMinus());
  const rimLight = mix(stipple, color(0x9ffaff).mul(1.45), rim);
  const line = smoothstep(0.1, 0.2, facing).mul(smoothstep(0.026, 0.07, pigment));
  material.colorNode = mix(color(ink), rimLight, line);
  return material;
}

function contour(mesh: THREE.Mesh, width: number | THREE.Node<'float'>) {
  const stroke = new THREE.MeshBasicNodeMaterial({ color: ink, side: THREE.BackSide });
  stroke.positionNode = positionLocal.add(normalLocal.normalize().mul(width));
  const shell = mesh.clone(false);
  shell.material = stroke;
  shell.castShadow = false;
  shell.receiveShadow = false;
  shell.morphTargetInfluences = mesh.morphTargetInfluences;
  // Keep the same skinned binding and follow moving gloves without copying their world transforms.
  shell.position.setScalar(0);
  shell.quaternion.identity();
  shell.scale.setScalar(1);
  mesh.add(shell);
  return shell;
}

function crest(boxer: Boxer) {
  const head = boxer.root.getObjectByName('head')!;
  const locks: THREE.BufferGeometry[] = [];
  for (let row = -2; row <= 2; row++) {
    for (let i = -2; i <= 2; i++) {
      const lock = new THREE.IcosahedronGeometry(1, 1);
      const y = 0.018 - 0.005 * row * row - 0.004 * i * i;
      lock.scale(0.029, 0.05 + 0.006 * Math.cos(row * 4 + i), 0.042);
      lock.rotateX(-0.55);
      lock.translate(row * 0.028, y, i * 0.034);
      locks.push(lock);
    }
  }
  const hair = new THREE.Mesh(mergeGeometries(locks)!, new THREE.MeshBasicNodeMaterial());
  const key = normalView.dot(vec3(-0.36, 0.83, 0.42));
  const shade = mix(color(ink), color(0x253253), smoothstep(0.61, 0.63, key));
  hair.material.colorNode = mix(shade, color(0x428ace), smoothstep(0.93, 0.96, key));
  hair.position.copy(boxer.headWorld()).add(new THREE.Vector3(0, 0.07, 0.008));
  head.attach(hair);
  return hair;
}

export function wardrobe(boxer: Boxer, corner: 0 | 1) {
  const swaps: Array<(comic: boolean) => void> = [];
  const skins: THREE.Mesh[] = [];
  boxer.root.traverse((o) => {
    if (o instanceof THREE.Mesh && ['body', 'head'].includes(o.material.name)) skins.push(o);
  });
  const gloves = [boxer.gloveL, boxer.gloveR];
  const sizes = gloves.map((g) => g.scale.clone());
  if (corner === 1) {
    const cards = boxer.root.getObjectByName('CurlyFadeCards')!;
    const hair = crest(boxer);
    swaps.push((comic) => {
      cards.visible = !comic;
      hair.visible = comic;
    });
  }
  const trunks = boxer.root.getObjectByName('Boxing trunks') as THREE.Mesh;
  const satin = trunks.material;
  const cloth = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide });
  const shade = smoothstep(0.13, 0.17, normalView.y.add(normalView.z.mul(0.42)));
  cloth.colorNode = mix(color(ink), vertexColor().rgb.mul(1.7), shade.mul(0.77).add(0.23));
  swaps.push((comic) => (trunks.material = comic ? cloth : satin));
  for (const mesh of skins) {
    const original = mesh.material as THREE.MeshStandardMaterial;
    const print = paint(skinTones[corner]!, original);
    const bulk =
      original.name === 'body' && corner === 0 ? smoothstep(0.21, 0.38, positionGeometry.y).mul(0.016) : null;
    if (bulk) print.positionNode = positionLocal.add(normalLocal.normalize().mul(bulk));
    const shell = contour(mesh, bulk ? bulk.add(0.004) : 0.003);
    swaps.push((comic) => {
      mesh.material = comic ? print : original;
      shell.visible = comic;
    });
  }
  const pad = paint(leather[corner]!);
  for (const glove of gloves) {
    const original = glove.material as THREE.Material[];
    const print = [pad, ...original.slice(1)];
    const shell = contour(glove, 0.004);
    swaps.push((comic) => {
      glove.material = comic ? print : original;
      shell.visible = comic;
    });
  }
  let active: boolean | undefined;
  return (comic: boolean, t: number, beats: Beat[]) => {
    if (active !== comic) {
      for (const swap of swaps) swap(comic);
      active = comic;
    }
    gloves.forEach((glove, i) => {
      const beat = beats.find(
        (b) => b.corner === corner && b.hand === (i === 0 ? 'left' : 'right') && Math.abs(t - b.at) < 0.12,
      );
      const squash = beat ? compression(t - beat.at) * beat.strength : 0;
      glove.scale.copy(sizes[i]!).multiplyScalar(comic ? 1.14 : 1);
      glove.scale.x *= 1 + 0.13 * squash;
      glove.scale.y *= 1 + 0.13 * squash;
      glove.scale.z *= 1 - 0.24 * squash;
    });
  };
}
