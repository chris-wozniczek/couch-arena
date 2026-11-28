import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import { meshopt, prune } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';

const [, , source, destination = 'public/models/fighters'] = process.argv;
if (!source)
  throw new Error('Usage: pack-metahuman-fighters.mjs <directory with BoxerA.glb and BoxerB.glb> [output]');
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'meshopt.encoder': MeshoptEncoder,
});
await MeshoptEncoder.ready;

const expressions = /__(jaw_open|eye_(blink|squintInner)_[LR]|brow_down_[LR]|nose_wrinkle_(left|right))$/;
const faceJoint = /^[Ff][Aa][Cc][Ii][Aa][Ll]_/;
const keepFaceJoint = /^FACIAL_(C_FacialRoot|[LR]_Eye)$/;
const removableFaceJoint = (name) => faceJoint.test(name) && !keepFaceJoint.test(name);

function surface(root, name) {
  for (const node of root.listNodes()) {
    const primitive = node
      .getMesh()
      ?.listPrimitives()
      .find((p) => p.getMaterial()?.getName() === name);
    if (primitive) return { primitive, joints: node.getSkin().listJoints() };
  }
  throw new Error(`Missing fighter surface: ${name}`);
}

function boundary(primitive) {
  const positions = primitive.getAttribute('POSITION');
  const vertices = Array.from({ length: positions.getCount() }, (_, i) => positions.getElement(i, []));
  const canonical = new Map();
  const weld = vertices.map((p, i) => {
    const key = p.map((v) => Math.round(v * 100_000)).join(',');
    if (!canonical.has(key)) canonical.set(key, i);
    return canonical.get(key);
  });
  const edges = new Map();
  const indices = primitive.getIndices().getArray();
  for (let i = 0; i < indices.length; i += 3) {
    for (let j = 0; j < 3; j++) {
      const a = weld[indices[i + j]];
      const b = weld[indices[i + ((j + 1) % 3)]];
      if (a === b) continue;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      const edge = edges.get(key) ?? { a, b, count: 0 };
      edge.count++;
      edges.set(key, edge);
    }
  }
  const rim = new Set([...edges.values()].filter((e) => e.count === 1).flatMap(({ a, b }) => [a, b]));
  return vertices.flatMap((p, i) => (rim.has(weld[i]) ? [{ p, i }] : []));
}

function closeNeckline(body, head) {
  const bodyRim = boundary(body.primitive);
  const headRim = boundary(head.primitive);
  const matched = new Set();
  const inHead = new Map(head.joints.map((joint, i) => [joint, i]));
  // The head rim is denser than the body rim. Collapse it to the same skinned loop.
  for (const { p, i } of headRim) {
    let nearest;
    let distance = Infinity;
    for (const v of bodyRim) {
      const d = Math.hypot(p[0] - v.p[0], p[1] - v.p[1], p[2] - v.p[2]);
      if (d < distance) {
        nearest = v;
        distance = d;
      }
    }
    if (distance > 0.02) throw new Error('Head and body neckline do not match');
    matched.add(nearest.p.join(','));
    for (const name of ['POSITION', 'NORMAL', 'JOINTS_0', 'WEIGHTS_0']) {
      const value = body.primitive.getAttribute(name).getElement(nearest.i, []);
      const weights = body.primitive.getAttribute('WEIGHTS_0').getElement(nearest.i, []);
      const mapped =
        name === 'JOINTS_0' ? value.map((j, k) => (weights[k] ? inHead.get(body.joints[j]) : 0)) : value;
      if (mapped.includes(undefined)) throw new Error('Neckline joint missing from head skin');
      head.primitive.getAttribute(name).setElement(i, mapped);
    }
    for (const target of head.primitive.listTargets()) {
      for (const name of target.listSemantics()) target.getAttribute(name).setElement(i, [0, 0, 0]);
    }
  }
  if (!headRim.length || matched.size !== new Set(bodyRim.map(({ p }) => p.join(','))).size) {
    throw new Error('Head does not cover the entire body neckline');
  }
}

function hideSkinUnderGear({ primitive, joints }, anchor) {
  const influences = primitive.getAttribute('JOINTS_0');
  const weights = primitive.getAttribute('WEIGHTS_0');
  const coveredJoints = new Set();
  for (const joint of joints) {
    for (let node = joint; node; node = node.getParentNode()) {
      if (anchor.test(node.getName())) {
        coveredJoints.add(joint);
        break;
      }
    }
  }
  const covered = Array.from({ length: influences.getCount() }, (_, i) => {
    const blend = weights.getElement(i, []);
    return (
      influences
        .getElement(i, [])
        .reduce((sum, j, k) => sum + (coveredJoints.has(joints[j]) ? blend[k] : 0), 0) >= 0.8
    );
  });
  const indices = primitive.getIndices();
  const input = indices.getArray();
  const output = [];
  for (let i = 0; i < input.length; i += 3) {
    if (!(covered[input[i]] && covered[input[i + 1]] && covered[input[i + 2]])) {
      output.push(input[i], input[i + 1], input[i + 2]);
    }
  }
  if (output.length === input.length) throw new Error(`No gear-covered triangles found for ${anchor}`);
  indices.setArray(input.constructor.from(output));
}

function compactSkin(doc, skin) {
  const joints = skin.listJoints();
  const retained = joints.filter((joint) => !removableFaceJoint(joint.getName()));
  if (retained.length === joints.length) return;
  const index = new Map(retained.map((joint, i) => [joint, i]));
  const remap = joints.map((joint) => {
    while (joint && !index.has(joint)) joint = joint.getParentNode();
    if (!joint) throw new Error('Facial skin has no retained ancestor');
    return index.get(joint);
  });
  const buffers = skin.getInverseBindMatrices();
  const matrices = buffers.getArray();
  const bind = new Float32Array(retained.length * 16);
  let row = 0;
  for (const [i, joint] of joints.entries()) {
    if (index.has(joint)) {
      bind.set(matrices.subarray(i * 16, i * 16 + 16), row++ * 16);
    } else skin.removeJoint(joint);
  }
  buffers.setArray(bind);
  const rewritten = new Set();
  for (const node of doc
    .getRoot()
    .listNodes()
    .filter((node) => node.getSkin() === skin)) {
    for (const p of node.getMesh().listPrimitives()) {
      const attribute = p.getAttribute('JOINTS_0');
      if (rewritten.has(attribute)) continue;
      rewritten.add(attribute);
      attribute.setArray(Uint16Array.from(attribute.getArray(), (i) => remap[i]));
    }
  }
}

for (const name of ['BoxerA', 'BoxerB']) {
  const doc = await io.read(join(source, name + '.glb'));
  const root = doc.getRoot();
  const body = surface(root, 'body');
  closeNeckline(body, surface(root, 'head'));
  hideSkinUnderGear(body, /^hand_[lr]$/);
  hideSkinUnderGear(body, /^foot_[lr]$/);
  for (const skin of root.listSkins()) compactSkin(doc, skin);
  for (const node of root.listNodes().filter((joint) => removableFaceJoint(joint.getName()))) node.dispose();
  for (const mesh of root.listMeshes()) {
    const names = mesh.getExtras().targetNames;
    if (!names) continue;
    const keep = names.map((name) => expressions.test(name));
    for (const p of mesh.listPrimitives()) {
      for (const [i, target] of p.listTargets().entries()) if (!keep[i]) p.removeTarget(target);
    }
    mesh.setExtras({ ...mesh.getExtras(), targetNames: names.filter((_, i) => keep[i]) });
    mesh.setWeights(mesh.getWeights().filter((_, i) => keep[i]));
    for (const node of root.listNodes()) {
      if (node.getMesh() === mesh) node.setWeights(node.getWeights().filter((_, i) => keep[i]));
    }
  }
  await doc.transform(prune({ keepAttributes: true, keepLeaves: true }));
  await doc.transform(
    meshopt({
      encoder: MeshoptEncoder,
      quantizationVolume: 'scene',
      quantizePosition: 15,
      quantizeTexcoord: 14,
    }),
  );
  doc.createExtension(EXTTextureWebP).setRequired(true);

  const dir = join(destination, name);
  const totals = { high: 0, medium: 0, low: 0 };
  const originals = new Map(root.listTextures().map((texture) => [texture, texture.getImage()]));
  for (const [tier, size] of Object.entries({ high: 2048, medium: 1024, low: 512 })) {
    await mkdir(join(dir, 'textures', tier), { recursive: true });
    await Promise.all(
      root.listTextures().map(async (texture, i) => {
        const uri = `textures/high/${i}.webp`;
        const encoded = await sharp(originals.get(texture))
          .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: /Normal/i.test(texture.getName()) ? 92 : 87 })
          .toBuffer();
        totals[tier] += encoded.byteLength;
        if (tier === 'high') texture.setImage(encoded).setMimeType('image/webp').setURI(uri);
        else await writeFile(join(dir, 'textures', tier, `${i}.webp`), encoded);
      }),
    );
  }
  for (const buffer of root.listBuffers()) buffer.setURI('fighter.bin');
  await io.write(join(dir, 'fighter.gltf'), doc);
  const geometry = (await stat(join(dir, 'fighter.gltf'))).size + (await stat(join(dir, 'fighter.bin'))).size;
  console.log(
    name,
    Object.fromEntries(Object.entries(totals).map(([tier, bytes]) => [tier, bytes + geometry])),
  );
  if (totals.high + geometry >= 15_000_000) throw new Error(`${name} exceeds its High-tier budget`);
}
