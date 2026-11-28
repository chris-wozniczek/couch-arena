import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const canvas = document.querySelector('canvas');
const fighter = document.querySelector('#fighter');
const morph = document.querySelector('#morph');
const weight = document.querySelector('#weight');
const frame = document.querySelector('#frame');
const status = document.querySelector('#status');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
const scene = new THREE.Scene();
scene.background = new THREE.Color('#1c2631');
const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 20);
const controls = new OrbitControls(camera, canvas);
scene.add(new THREE.HemisphereLight(0xe6efff, 0x91776b, 2.1));
for (const [color, intensity, position] of [
  [0xffe5ca, 2.7, [2, 3, 3]],
  [0xb6dcff, 1.65, [-2, 2, -2]],
]) {
  const light = new THREE.DirectionalLight(color, intensity);
  light.position.set(...position);
  scene.add(light);
}
const loader = new GLTFLoader();
const models = new Map();
let model;
let head = true;
let generation = 0;

function positionCamera() {
  if (!model) return;
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  controls.target.copy(box.getCenter(new THREE.Vector3()));
  if (head) controls.target.y = box.max.y - size.y * 0.11;
  const span = Math.max(size.y, size.x / Math.min(camera.aspect, 1));
  const distance = head ? size.y * 0.58 : span * 1.85;
  camera.position.copy(controls.target).add(new THREE.Vector3(distance * 0.11, distance * 0.03, distance));
  controls.update();
  frame.textContent = head ? 'Full body' : 'Head close-up';
}

function applyMorph() {
  let applied = 0;
  model?.traverse((mesh) => {
    if (!mesh.morphTargetInfluences) return;
    mesh.morphTargetInfluences.fill(0);
    const index = mesh.morphTargetDictionary[morph.value];
    if (index !== undefined) {
      mesh.morphTargetInfluences[index] = Number(weight.value);
      applied += 1;
    }
  });
  status.dataset.activeMorphMeshes = String(applied);
}

async function show() {
  const current = ++generation;
  const name = fighter.value;
  status.textContent = 'Loading…';
  status.dataset.ready = 'false';
  try {
    if (!models.has(name)) models.set(name, loader.loadAsync('./' + name + '.glb'));
    const result = await models.get(name);
    if (current !== generation) return;
    if (model) scene.remove(model);
    model = result.scene;
    scene.add(model);
    const names = new Set();
    let triangles = 0;
    let skinned = 0;
    model.traverse((mesh) => {
      if (!mesh.isMesh) return;
      if (mesh.isSkinnedMesh) skinned += 1;
      triangles += (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
      for (const name of Object.keys(mesh.morphTargetDictionary ?? {})) names.add(name);
    });
    morph.replaceChildren(
      new Option('Neutral', ''),
      ...[...names].sort().map((name) => new Option(name, name)),
    );
    positionCamera();
    applyMorph();
    status.textContent = `${name} · ${triangles.toLocaleString()} triangles · ${names.size} face targets`;
    status.dataset.skinned = String(skinned);
    status.dataset.ready = 'true';
  } catch (error) {
    if (current === generation) status.textContent = String(error);
    console.error(error);
  }
}

const name = new URLSearchParams(location.search).get('fighter');
if (name === 'BoxerB') fighter.value = name;
fighter.addEventListener('change', show);
morph.addEventListener('change', applyMorph);
weight.addEventListener('input', applyMorph);
frame.addEventListener('click', () => {
  head = !head;
  positionCamera();
});
renderer.setAnimationLoop(() => {
  const { clientWidth, clientHeight } = canvas;
  const aspect = clientWidth / clientHeight;
  if (camera.aspect !== aspect) {
    renderer.setSize(clientWidth, clientHeight, false);
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
  }
  renderer.render(scene, camera);
});
void show();
