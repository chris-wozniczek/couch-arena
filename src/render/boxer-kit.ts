import * as THREE from 'three/webgpu';

const boot = new THREE.MeshStandardMaterial({ color: 0x17171c, roughness: 0.55 });
const sole = new THREE.MeshStandardMaterial({ color: 0x252432, roughness: 0.9 });
const sock = new THREE.MeshStandardMaterial({ color: 0xd9d4c4, roughness: 0.95 });
const lace = new THREE.MeshStandardMaterial({ color: 0xd5c7ae, roughness: 0.9 });
const bootShell = new THREE.SphereGeometry(1, 20, 12);
const bootCuff = new THREE.CylinderGeometry(1, 1, 1, 20);

export function addBoxingBoots(model: THREE.Object3D, bones: Record<string, THREE.Bone>, tint: number): void {
  const trim = new THREE.MeshStandardMaterial({ color: tint, roughness: 0.6 });
  const world = new THREE.Vector3();
  for (const side of ['l', 'r']) {
    const foot = bones[`foot_${side}`]!;
    const toe = bones[`ball_${side}`]!;
    const origin = model.worldToLocal(foot.getWorldPosition(new THREE.Vector3()));
    const heading = model.worldToLocal(toe.getWorldPosition(world)).sub(origin);
    const length = Math.hypot(heading.x, heading.z) / 0.15;
    const gear = new THREE.Group();
    gear.position.copy(origin);
    gear.rotation.y = Math.atan2(heading.x, heading.z);
    gear.scale.setScalar(length);
    model.add(gear);
    model.updateWorldMatrix(true, true);
    foot.attach(gear);

    function mesh(
      geometry: THREE.BufferGeometry,
      material: THREE.Material,
      position: [number, number, number],
      scale: [number, number, number],
    ) {
      const part = new THREE.Mesh(geometry, material);
      part.position.set(...position);
      part.scale.set(...scale);
      part.castShadow = true;
      part.receiveShadow = true;
      gear.add(part);
    }
    mesh(bootShell, sole, [0, -0.082, 0.074], [0.062, 0.018, 0.146]);
    mesh(bootShell, boot, [0, -0.052, 0.075], [0.061, 0.052, 0.142]);
    mesh(bootCuff, boot, [0, 0.017, -0.007], [0.053, 0.15, 0.06]);
    mesh(bootCuff, sock, [0, 0.099, -0.008], [0.051, 0.054, 0.057]);
    mesh(bootCuff, trim, [0, 0.111, -0.008], [0.052, 0.012, 0.058]);
    for (let i = 0; i < 4; i++) {
      mesh(bootShell, lace, [0, 0.068 - i * 0.024, 0.053 + i * 0.018], [0.025, 0.004, 0.008]);
    }
  }
}
