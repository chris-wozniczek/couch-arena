import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AnimationMixer, Euler, LoopOnce, Quaternion, Vector3 } from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';

const [, , source, destination] = process.argv;
if (!source || !destination)
  throw new Error('Usage: retarget-boxing-motion.mjs <FBX directory> <output JSON>');

async function sample(name, read) {
  const bytes = await readFile(join(source, `arena-${name}.fbx`));
  const rig = new FBXLoader().parse(Uint8Array.from(bytes).buffer, '');
  const bone = (joint) => rig.getObjectByName(`mixamorig${joint}`);
  const clip = rig.animations[0];
  const count = Math.round(clip.duration * 12) + 1;
  const mixer = new AnimationMixer(rig);
  const action = mixer.clipAction(clip).setLoop(LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  return read(clip.duration, bone, (callback) =>
    Array.from({ length: count }, (_, i) => {
      mixer.setTime((i * clip.duration) / (count - 1));
      return callback();
    }),
  );
}

function withoutDrift(samples, i) {
  const t = i / (samples.length - 1);
  return samples[i] - (samples[0] * (1 - t) + samples.at(-1) * t);
}

const footwork = {};
for (const name of ['idle', 'left', 'right', 'forward', 'back']) {
  footwork[name] = await sample(name, (duration, bone, frames) => {
    const leg = bone('LeftLeg').position.length() + bone('LeftFoot').position.length();
    const joints = [bone('Hips'), bone('LeftFoot'), bone('RightFoot')];
    const samples = frames(() => joints.map((joint) => joint.getWorldPosition(new Vector3())));
    const channels = [
      [0, 'y'],
      [1, 'x'],
      [1, 'y'],
      [1, 'z'],
      [2, 'x'],
      [2, 'y'],
      [2, 'z'],
    ].map(([joint, axis]) => samples.map((frame) => frame[joint][axis]));
    const floor = channels.map((values) => Math.min(...values));
    // Store IK offsets in thousandths of a leg length, with horizontal root travel removed.
    const values = samples.flatMap((_, i) =>
      channels.map((channel, j) => {
        const value = j === 2 || j === 5 ? channel[i] - floor[j] : withoutDrift(channel, i);
        return Math.round((value / leg) * 1000);
      }),
    );
    return { duration: Math.round(duration * 1000) / 1000, values };
  });
}

const reactions = {};
for (const name of ['head', 'body']) {
  reactions[name] = await sample(name, (duration, bone, frames) => {
    const spine = bone('Spine2');
    const pitch = frames(
      () => new Euler().setFromQuaternion(spine.getWorldQuaternion(new Quaternion()), 'YXZ').x,
    );
    const values = pitch.map((_, i) => Math.round(withoutDrift(pitch, i) * 1000));
    return { duration: Math.round(duration * 1000) / 1000, values };
  });
}

await writeFile(destination, JSON.stringify({ footwork, reactions }));
