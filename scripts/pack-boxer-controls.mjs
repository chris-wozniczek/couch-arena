import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune } from '@gltf-transform/functions';

const [, , character, animation, destination = 'public/models'] = process.argv;
if (!character || !animation)
  throw new Error('Usage: pack-boxer-controls.mjs <original boxer.glb> <original boxer-anims.glb> [output]');
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const rig = await io.read(character);
const scene = rig.getRoot().getDefaultScene();
const armature = scene.listChildren().find((n) => n.getName() === 'Armature');
const joints =
  /^(Armature|root|pelvis|spine_0[1-3]|neck_01|Head|(?:clavicle|upperarm|lowerarm|hand|middle_01|thigh|calf|foot|ball)_[lr])$/;
function pack(node) {
  return {
    name: node.getName(),
    p: node.getTranslation(),
    q: node.getRotation(),
    children: node
      .listChildren()
      .filter((n) => joints.test(n.getName()))
      .map(pack),
  };
}
await writeFile(join(destination, 'boxer-controls.json'), JSON.stringify(pack(armature)));

const doc = await io.read(animation);
for (const clip of doc.getRoot().listAnimations()) {
  if (!['Idle_Loop', 'Death01', 'Fixing_Kneeling', 'Dance_Loop'].includes(clip.getName())) {
    clip.dispose();
    continue;
  }
  for (const track of clip.listChannels()) {
    if (!joints.test(track.getTargetNode().getName())) track.dispose();
  }
  const used = new Set(clip.listChannels().map((track) => track.getSampler()));
  for (const sampler of clip.listSamplers()) if (!used.has(sampler)) sampler.dispose();
}
await doc.transform(prune());
await io.write(join(destination, 'boxer-motion.glb'), doc);
