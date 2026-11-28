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

const expressions = /__(jaw_open|eye_squintInner_[LR]|brow_down_[LR]|nose_wrinkle_(left|right))$/;
const faceJoint = /^[Ff][Aa][Cc][Ii][Aa][Ll]_/;

function compactSkin(doc, skin) {
  const joints = skin.listJoints();
  const retained = joints.filter((joint) => !faceJoint.test(joint.getName()));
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
  for (const skin of root.listSkins()) compactSkin(doc, skin);
  for (const node of root.listNodes().filter((joint) => faceJoint.test(joint.getName()))) node.dispose();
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
  await doc.transform(meshopt({ encoder: MeshoptEncoder, quantizePosition: 15, quantizeTexcoord: 14 }));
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
