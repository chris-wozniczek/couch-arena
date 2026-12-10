import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { Referee } from '../../src/render/referee';

function makeMockRefereeScene(): THREE.Group {
  const scene = new THREE.Group();
  const boneNames = [
    'pelvis',
    'spine',
    'chest',
    'neck',
    'head',
    'upperArmL',
    'lowerArmL',
    'handL',
    'upperArmR',
    'lowerArmR',
    'handR',
    'thighL',
    'calfL',
    'footL',
    'thighR',
    'calfR',
    'footR',
  ];
  const pelvis = new THREE.Bone();
  pelvis.name = 'pelvis';
  pelvis.position.set(0, 0.94, 0);
  scene.add(pelvis);
  for (const name of boneNames.slice(1)) {
    const b = new THREE.Bone();
    b.name = name;
    pelvis.add(b);
  }
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 1.8, 0.25), new THREE.MeshStandardMaterial());
  scene.add(mesh);
  return scene;
}

describe('Referee', () => {
  it('ships a compact, valid Meshopt GLB referee asset', () => {
    const file = path.resolve('public/models/referee.glb');
    expect(fs.existsSync(file)).toBe(true);
    const buf = fs.readFileSync(file);
    // glTF binary header magic 'glTF' (0x46546c67), version 2.
    expect(buf.readUInt32LE(0)).toBe(0x46546c67);
    expect(buf.readUInt32LE(4)).toBe(2);
    expect(buf.byteLength).toBeLessThanOrEqual(900 * 1024);
  });

  it('places the referee on the ring canvas, toggles visibility, and animates stride + reactions', () => {
    const scene = makeMockRefereeScene();
    const referee = new Referee({ scene });
    const mesh = scene.children.find((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh;
    expect(mesh.castShadow).toBe(true);
    expect(mesh.receiveShadow).toBe(true);
    expect(mesh.userData.referee).toBe(true);

    const pos = new THREE.Vector3(-1.6, 0, 0.4);
    referee.setTransform(pos, 1.2, 0);
    expect(referee.root.position.x).toBeCloseTo(-1.6, 4);
    expect(referee.root.position.y).toBeCloseTo(0, 4);
    expect(referee.root.rotation.y).toBeCloseTo(1.2, 4);

    // Moving across the canvas should bend the legs into a walking stride.
    const thighL = scene.getObjectByName('thighL') as THREE.Bone;
    const restQuat = thighL.quaternion.clone();
    referee.setTransform(new THREE.Vector3(-0.8, 0, 0.4), 1.2, 0.5);
    expect(thighL.quaternion.angleTo(restQuat)).toBeGreaterThan(0.01);

    // Reacting to a punch should lean the spine forward.
    const spine = scene.getObjectByName('spine') as THREE.Bone;
    const beforeReact = spine.quaternion.clone();
    referee.react(1);
    referee.setTransform(new THREE.Vector3(-0.8, 0, 0.4), 1.2, 0.016);
    expect(spine.quaternion.angleTo(beforeReact)).toBeGreaterThan(0.02);

    referee.setVisible(false);
    expect(referee.root.visible).toBe(false);
    referee.setVisible(true);
    expect(referee.root.visible).toBe(true);
  });
});
