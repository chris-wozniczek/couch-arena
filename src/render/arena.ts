/**
 * The boxing arena: ring (mat, apron, posts, turnbuckles, sagging ropes), hanging light rig with shadowed
 * spotlights and volumetric light cones, stepped seating with an animated instanced crowd and camera
 * flashes, fog haze, studio image-based lighting and a baked L2 irradiance probe grid over the ring
 * (coloured bounce from the canvas, apron, LED boards and crowd onto fighters, gloves and ropes).
 */
import * as THREE from 'three/webgpu';
import {
  positionLocal,
  positionWorld,
  cameraPosition,
  instanceIndex,
  time,
  uniform,
  vec3,
  float,
  sin,
  hash,
  normalWorld,
  uv,
  step,
  floor,
  mix,
  color,
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { LightProbeGrid } from 'three/addons/lighting/LightProbeGrid.js';
import type { QualityTier } from './engine';
import { bannerTexture, matTexture, photoTexture } from './textures';

export const RING_HALF = 3.05;
export const RING_FLOOR = 0;
const PLATFORM_H = 1.1;
const ROPE_HEIGHTS = [0.46, 0.77, 1.08, 1.39];

/**
 * Irradiance probes per tier (x, y, z) over the ring interior. Each probe is one 16² cubemap capture at
 * load; shading cost is a handful of 3D-texture fetches per lit pixel, independent of the count.
 */
export const PROBE_GRID: Record<QualityTier, readonly [number, number, number]> = {
  low: [3, 2, 3],
  medium: [4, 3, 4],
  high: [6, 4, 6],
  ultra: [6, 4, 6],
};

export class Arena {
  group = new THREE.Group();
  /** Crowd excitement 0..1 (animates bounce + flash rate). */
  excitement = uniform(0.3);
  private keyLights: THREE.SpotLight[] = [];
  private readonly lightCones: THREE.Mesh[] = [];
  private readonly crowdLayers: THREE.InstancedMesh[] = [];
  private readonly floorReflections = new THREE.Group();
  /** Light sources themselves (lenses, bulbs, beams, flashes): hidden while baking bounce light. */
  private readonly emitters: THREE.Object3D[] = [];
  probes: LightProbeGrid | null = null;
  private tier?: QualityTier;

  constructor(private scene: THREE.Scene) {
    scene.add(this.group);
    scene.background = new THREE.Color(0x020306);
    scene.fog = new THREE.FogExp2(0x080913, 0.015);
    this.buildRing();
    this.buildLights();
    this.buildSeatingAndCrowd();
    this.buildFloorAndScreens();
    this.buildPressRow();
    this.group.add(this.floorReflections);
  }

  loadEnvironment(renderer: THREE.WebGPURenderer): void {
    const studio = new THREE.Scene();
    studio.background = new THREE.Color(0x161623);
    const panel = new THREE.PlaneGeometry(1, 1);
    const materials: THREE.Material[] = [];
    for (const [x, y, z, width, height, tint, power] of [
      [0, 4.8, 0.4, 5, 1.25, 0xffe4bd, 4],
      [-3.2, 2.5, -2.8, 2, 3.3, 0x819dff, 2.4],
      [3.2, 2.5, -2.8, 2, 3.3, 0xff916e, 2.1],
      [0, 1.7, 4, 3.4, 1.7, 0xc8d7f8, 0.85],
    ] as const) {
      const material = new THREE.MeshBasicMaterial({
        color: new THREE.Color(tint).multiplyScalar(power),
        side: THREE.DoubleSide,
      });
      materials.push(material);
      const mesh = new THREE.Mesh(panel, material);
      mesh.position.set(x, y, z);
      mesh.scale.set(width, height, 1);
      mesh.lookAt(0, 0.4, 0);
      studio.add(mesh);
    }
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.scene.environment = pmrem.fromScene(studio, 0.035, 0.1, 20, { size: 128 }).texture;
    this.scene.environmentIntensity = 0.27;
    pmrem.dispose();
    panel.dispose();
    for (const material of materials) material.dispose();
  }

  /**
   * Bakes the ring's bounce light into an irradiance probe grid (call after the environment is set and
   * before the fighters are added, so only the static arena is captured). The spotlights stay on so the
   * surfaces are lit, but emissive bulbs, lenses and volumetric cones are hidden: the probes should hold
   * only what the canvas, apron, ropes, boards and stands reflect back, not the lamps themselves.
   */
  bakeBounceLight(renderer: THREE.WebGPURenderer, tier: QualityTier): void {
    const [x, y, z] = PROBE_GRID[tier];
    const grid = new LightProbeGrid(RING_HALF * 1.84, 2.3, RING_HALF * 1.84, x, y, z);
    grid.position.set(0, 1.3, 0);
    const hidden = [...this.emitters, ...this.lightCones].filter((o) => o.visible);
    for (const o of hidden) o.visible = false;
    const fog = this.scene.fog;
    this.scene.fog = null;
    grid.bake(renderer, this.scene, {
      cubemapSize: 16,
      near: 0.05,
      far: 40,
      bounces: tier === 'low' ? 0 : 1,
      sampleCount: 256,
    });
    this.scene.fog = fog;
    for (const o of hidden) o.visible = true;
    grid.intensity = 2.6;
    this.probes = grid;
    this.scene.add(grid);
  }

  private buildRing(): void {
    const g = this.group;
    const S = RING_HALF;
    // Mat with slight padding lift.
    const matTex = matTexture();
    // Woven cotton-duck canvas: photo-scanned weave normal/roughness under the printed branding.
    const mat = new THREE.MeshStandardMaterial({
      map: matTex,
      color: 0xaab5cd,
      roughness: 1,
      roughnessMap: photoTexture('rough_linen_rough', false, 9),
      normalMap: photoTexture('rough_linen_nor_gl', false, 9),
      normalScale: new THREE.Vector2(0.55, 0.55),
    });
    const top = new THREE.Mesh(new RoundedBoxGeometry(S * 2 + 0.7, 0.12, S * 2 + 0.7, 4, 0.05), mat);
    top.position.y = RING_FLOOR - 0.06;
    top.receiveShadow = true;
    g.add(top);

    // Apron skirt with banners.
    const apronMat = (text: string, tint: number) => {
      const map = bannerTexture(text, '#131a33', '#e8e2d0', 1536, 192);
      return new THREE.MeshPhysicalMaterial({
        map,
        emissiveMap: map,
        emissive: tint,
        emissiveIntensity: 0.7,
        roughness: 0.75,
        roughnessMap: photoTexture('crepe_satin_rough', false, 3),
        normalMap: photoTexture('crepe_satin_nor_gl', false, 3),
        normalScale: new THREE.Vector2(0.4, 0.4),
        sheen: 0.5,
        sheenRoughness: 0.4,
        sheenColor: new THREE.Color(0x4a5580),
      });
    };
    const sides = [
      'COUCH ARENA|WEBCAM BOXING',
      'ROUND ONE|FIGHT NIGHT',
      'COUCH ARENA|NO CONTROLLER',
      'JAB|CROSS|HOOK|UPPERCUT',
    ];
    for (let i = 0; i < 4; i++) {
      const hue = i % 2 === 0 ? 0xe87e52 : 0x659cff;
      const skirt = new THREE.Mesh(
        new THREE.PlaneGeometry(S * 2 + 0.7, PLATFORM_H),
        apronMat(sides[i]!, hue),
      );
      const a = (i * Math.PI) / 2;
      skirt.position.set(Math.sin(a) * (S + 0.351), -PLATFORM_H / 2 - 0.1, Math.cos(a) * (S + 0.351));
      skirt.rotation.y = a;
      skirt.receiveShadow = true;
      g.add(skirt);
      const light = new THREE.Mesh(
        new THREE.BoxGeometry(S * 2 + 0.62, 0.019, 0.025),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(hue).multiplyScalar(2.4) }),
      );
      light.position.set(Math.sin(a) * (S + 0.367), -PLATFORM_H + 0.035, Math.cos(a) * (S + 0.367));
      light.rotation.y = a;
      g.add(light);

      const reflection = new THREE.MeshBasicNodeMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      reflection.colorNode = color(hue);
      const st = uv();
      const along = st.x.mul(2).sub(1).abs().oneMinus().mul(5).min(1);
      const streak = hash(floor(st.x.mul(162)))
        .mul(0.24)
        .add(0.76);
      reflection.opacityNode = st.y.pow(3.8).mul(along).mul(streak).mul(0.24);
      const spill = new THREE.Mesh(new THREE.PlaneGeometry(S * 2 + 0.68, 1.65), reflection);
      const distance = S + 0.36 + 1.65 / 2;
      spill.position.set(Math.sin(a) * distance, -PLATFORM_H - 0.095, Math.cos(a) * distance);
      spill.rotation.set(-Math.PI / 2, 0, a, 'YXZ');
      this.floorReflections.add(spill);
    }

    // Corner posts + turnbuckle pads.
    const chrome = new THREE.MeshStandardMaterial({ color: 0xd8dce4, metalness: 1, roughness: 0.18 });
    const padColors = [0xb3122a, 0xf2f2f2, 0x1b3fa6, 0xf2f2f2];
    const corners: THREE.Vector3[] = [
      new THREE.Vector3(S, 0, S),
      new THREE.Vector3(-S, 0, S),
      new THREE.Vector3(-S, 0, -S),
      new THREE.Vector3(S, 0, -S),
    ];
    const post = new THREE.CylinderGeometry(0.055, 0.065, 1.65, 32);
    corners.forEach((c, i) => {
      const p = new THREE.Mesh(post, chrome);
      p.position.set(c.x * 1.03, 0.82, c.z * 1.03);
      p.castShadow = true;
      g.add(p);
      const padMat = new THREE.MeshPhysicalMaterial({
        color: padColors[(i + 2) % 4],
        roughness: 0.55,
        roughnessMap: photoTexture('leather_red_02_rough'),
        normalMap: photoTexture('leather_red_02_nor_gl'),
        normalScale: new THREE.Vector2(0.6, 0.6),
        clearcoat: 0.8,
        clearcoatRoughness: 0.25,
      });
      const pad = new THREE.Mesh(new RoundedBoxGeometry(0.2, 1.1, 0.2, 5, 0.07), padMat);
      pad.position.set(c.x * 0.995, 0.93, c.z * 0.995);
      pad.rotation.y = Math.atan2(c.x, c.z);
      pad.castShadow = true;
      g.add(pad);
    });

    // Ropes: slightly sagging tubes in scanned faux-leather vinyl covers, alternating colors.
    const ropeMats = [0xb3122a, 0xf0f0f0, 0x1b3fa6, 0xf0f0f0].map(
      (c) =>
        new THREE.MeshPhysicalMaterial({
          color: c,
          roughness: 0.62,
          roughnessMap: photoTexture('fabric_leather_02_rough', false, [36, 1]),
          normalMap: photoTexture('fabric_leather_02_nor_gl', false, [36, 1]),
          normalScale: new THREE.Vector2(0.7, 0.7),
          clearcoat: 0.7,
          clearcoatRoughness: 0.3,
        }),
    );
    for (let side = 0; side < 4; side++) {
      const a = corners[side]!;
      const b = corners[(side + 1) % 4]!;
      ROPE_HEIGHTS.forEach((h, k) => {
        const pts: THREE.Vector3[] = [];
        for (let i = 0; i <= 16; i++) {
          const t = i / 16;
          const p = a.clone().lerp(b, t).multiplyScalar(0.985);
          p.y = h - Math.sin(t * Math.PI) * 0.035;
          pts.push(p);
        }
        const rope = new THREE.Mesh(
          new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 64, 0.021, 12),
          ropeMats[k]!,
        );
        rope.castShadow = true;
        g.add(rope);
      });
    }

    // Steps, stools and a timekeeper table silhouette.
    const wood = new THREE.MeshStandardMaterial({ color: 0x3a2518, roughness: 0.55 });
    const stool = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.18, 0.5, 24), wood);
    stool.position.set(S - 0.35, 0.25, S - 0.35);
    stool.castShadow = true;
    g.add(stool);
    const stool2 = stool.clone();
    stool2.position.set(-S + 0.35, 0.25, -S + 0.35);
    g.add(stool2);
  }

  private buildPressRow(): void {
    const fabric = new THREE.MeshStandardMaterial({ color: 0x242735, roughness: 0.91 });
    const equipment = new THREE.MeshStandardMaterial({ color: 0x141622, roughness: 0.55, metalness: 0.45 });
    const people = new THREE.MeshStandardMaterial({ color: 0xbd8f72, roughness: 0.83 });
    const screens = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x679bc7).multiplyScalar(1.6) });
    const table = new THREE.Group();
    const boxes = (material: THREE.Material, parts: [number, number, number, number, number, number][]) => {
      const geometries = parts.map(([w, h, d, x, y, z]) => new THREE.BoxGeometry(w, h, d).translate(x, y, z));
      table.add(new THREE.Mesh(mergeGeometries(geometries)!, material));
      for (const geometry of geometries) geometry.dispose();
    };
    boxes(fabric, [
      [2.28, 0.09, 0.67, 0, 0.76, 0],
      [2.2, 0.59, 0.03, 0, 0.46, -0.32],
      [0.05, 0.74, 0.57, -1.05, 0.37, 0],
      [0.05, 0.74, 0.57, 1.05, 0.37, 0],
      [0.39, 0.54, 0.23, -0.69, 0.95, 0.61],
      [0.37, 0.49, 0.24, 0.65, 0.89, 0.62],
    ]);
    boxes(equipment, [
      [0.44, 0.28, 0.045, -0.33, 0.93, -0.05],
      [0.41, 0.035, 0.27, -0.33, 0.824, 0.06],
      [0.22, 0.15, 0.23, 0.62, 1.091, 0.32],
      [0.13, 0.13, 0.22, 0.62, 1.091, 0.13],
      [0.045, 0.17, 0.045, 0.62, 0.92, 0.35],
    ]);
    boxes(screens, [[0.39, 0.23, 0.005, -0.33, 0.93, -0.023]]);
    const heads = [
      new THREE.SphereGeometry(0.098, 10, 7).scale(0.86, 1.22, 1).translate(-0.69, 1.28, 0.58),
      new THREE.SphereGeometry(0.092, 10, 7).scale(0.89, 1.24, 1).translate(0.66, 1.2, 0.54),
    ];
    table.add(new THREE.Mesh(mergeGeometries(heads)!, people));
    for (const head of heads) head.dispose();
    for (const side of [0, 1, 2, 3]) {
      const desk = table.clone();
      const angle = side * Math.PI * 0.5;
      desk.rotation.y = angle;
      desk.position.set(Math.sin(angle) * 4.7, -PLATFORM_H - 0.1, Math.cos(angle) * 4.7);
      this.group.add(desk);
    }
  }

  private buildLights(): void {
    const s = this.scene;
    s.add(new THREE.HemisphereLight(0x7080a0, 0x100808, 0.06));

    // Light rig: truss square over the ring.
    const trussMat = new THREE.MeshStandardMaterial({
      color: 0x624337,
      emissive: 0x50200c,
      emissiveIntensity: 0.45,
      metalness: 0.5,
      roughness: 0.55,
    });
    const truss: THREE.BufferGeometry[] = [];
    const bulbs: THREE.BufferGeometry[] = [];
    const rail = (a: THREE.Vector3, b: THREE.Vector3, width: number) => {
      const d = b.clone().sub(a);
      const geo = new THREE.BoxGeometry(width, d.length(), width);
      geo.applyQuaternion(
        new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()),
      );
      geo.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
      return geo;
    };
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      const matrix = new THREE.Matrix4()
        .makeRotationY(a)
        .setPosition(Math.sin(a) * 3.55, 6.35, Math.cos(a) * 3.55);
      for (const z of [-0.15, 0.15]) {
        for (const y of [-0.21, 0.21]) {
          truss.push(new THREE.BoxGeometry(7.3, 0.065, 0.065).translate(0, y, z).applyMatrix4(matrix));
        }
        for (let n = 0; n < 14; n++) {
          const x = -3.55 + n * 0.51;
          const y = n % 2 ? -0.2 : 0.2;
          truss.push(
            rail(new THREE.Vector3(x, y, z), new THREE.Vector3(x + 0.51, -y, z), 0.037).applyMatrix4(matrix),
          );
          if (z > 0 && n % 2 === 0) {
            bulbs.push(
              new THREE.BoxGeometry(0.24, 0.054, 0.059).translate(x + 0.255, -0.24, z).applyMatrix4(matrix),
            );
          }
        }
      }
    }
    s.add(new THREE.Mesh(mergeGeometries(truss)!, trussMat));
    const bulbMesh = new THREE.Mesh(
      mergeGeometries(bulbs)!,
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xffa859).multiplyScalar(2.8),
      }),
    );
    this.emitters.push(bulbMesh);
    s.add(bulbMesh);
    for (const g of [...truss, ...bulbs]) g.dispose();
    this.buildVideoBoard();

    const coneMat = new THREE.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    coneMat.blending = THREE.AdditiveBlending;
    // Fade toward cone edges (fresnel on view angle) and toward the floor.
    const viewDir = cameraPosition.sub(positionWorld).normalize();
    const edge = normalWorld.dot(viewDir).abs().pow(2.2);
    const along = uv().y;
    coneMat.colorNode = color(0xfff1d8);
    coneMat.opacityNode = edge.mul(along.pow(1.4)).mul(0.034);

    const fixtureGeo = new THREE.CylinderGeometry(0.16, 0.22, 0.34, 24);
    const fixtureMat = new THREE.MeshStandardMaterial({ color: 0x0c0c10, metalness: 0.8, roughness: 0.4 });
    const lensMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff0d0).multiplyScalar(3.5) });

    const spots: Array<[number, number, number, boolean]> = [
      [0, 6.0, 0.6, true],
      [2.2, 6.0, 2.2, false],
      [-2.2, 6.0, 2.2, false],
      [2.2, 6.0, -2.2, false],
      [-2.2, 6.0, -2.2, true],
    ];
    for (const [x, y, z, shadow] of spots) {
      const L = new THREE.SpotLight(0xffe9cc, shadow ? 197 : 49, 16, 0.5, 0.65, 1.6);
      L.position.set(x, y, z);
      L.target.position.set(x * 0.25, 0, z * 0.25);
      if (shadow) {
        L.castShadow = true;
        L.shadow.mapSize.set(2048, 2048);
        L.shadow.bias = -0.0002;
        L.shadow.normalBias = 0.02;
        L.shadow.radius = 5;
        L.shadow.camera.near = 2;
        L.shadow.camera.far = 12;
        this.keyLights.push(L);
      }
      s.add(L, L.target);
      const f = new THREE.Mesh(fixtureGeo, fixtureMat);
      f.position.set(x, y + 0.05, z);
      s.add(f);
      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.15, 24), lensMat);
      lens.position.set(x, y - 0.121, z);
      lens.rotation.x = Math.PI / 2;
      this.emitters.push(lens);
      s.add(lens);
      // Volumetric cone.
      const dir = L.target.position.clone().sub(L.position);
      const len = dir.length();
      const cone = new THREE.Mesh(
        new THREE.CylinderGeometry(0.14, Math.tan(0.5) * len * 0.9, len, 32, 1, true),
        coneMat,
      );
      cone.position.copy(L.position).addScaledVector(dir, 0.5);
      cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir.normalize());
      cone.renderOrder = 10;
      this.lightCones.push(cone);
      s.add(cone);
    }

    // Cool rim lights from the stands to separate fighters from the background.
    const rimA = new THREE.SpotLight(0x839eff, 125, 20, 0.6, 0.9, 1.5);
    rimA.position.set(-7, 4, -6);
    rimA.target.position.set(0, 1.4, 0);
    const rimB = new THREE.SpotLight(0xff967b, 104, 20, 0.6, 0.9, 1.5);
    rimB.position.set(7, 4, -6);
    rimB.target.position.set(0, 1.4, 0);
    s.add(rimA, rimA.target, rimB, rimB.target);
  }

  private buildSeatingAndCrowd(): void {
    // Stepped seating banks on all four sides.
    // Upholstered banks in a scanned wool weave (world-space box UVs, one tile per 0.6 m).
    const seatMat = new THREE.MeshStandardMaterial({
      color: 0x231820,
      roughness: 1,
      roughnessMap: photoTexture('fabric031_rough'),
      normalMap: photoTexture('fabric031_nor_gl'),
      normalScale: new THREE.Vector2(0.9, 0.9),
    });
    const rows = 14;
    const seats: THREE.BufferGeometry[] = [];
    for (let side = 0; side < 4; side++) {
      const a = (side * Math.PI) / 2;
      for (let r = 0; r < rows; r++) {
        const d = 6.2 + r * 0.9;
        const h = 0.45 + r * 0.42;
        seats.push(
          new THREE.BoxGeometry(2 * d + 2, h, 0.9)
            .rotateY(a)
            .translate(Math.sin(a) * d, -PLATFORM_H + h / 2, Math.cos(a) * d),
        );
      }
    }

    this.group.add(new THREE.Mesh(boxProjectUVs(mergeGeometries(seats)!, 0.6), seatMat));
    for (const g of seats) g.dispose();

    const crowdMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.85 });
    const h = hash(instanceIndex);
    const h2 = hash(instanceIndex.add(911));
    const bounce = sin(time.mul(float(6).add(h.mul(5))).add(h2.mul(40)))
      .max(0)
      .mul(this.excitement.mul(0.07).add(0.008));
    const sway = sin(time.mul(2.3).add(h.mul(31)))
      .mul(positionLocal.y)
      .mul(0.038);
    crowdMat.positionNode = positionLocal.add(vec3(sway, bounce, 0));
    // Muted clothing, skin-toned heads, and rows fading into the dark away from the ring light.
    const shirt = mix(
      vec3(0.03, 0.035, 0.05),
      vec3(h.mul(0.35), h2.mul(0.22), h.mul(h2).mul(0.4)).add(0.04),
      step(0.45, h2),
    );
    const skinTone = mix(vec3(0.32, 0.2, 0.14), vec3(0.62, 0.44, 0.34), hash(instanceIndex.add(37)));
    const isHead = step(0.68, positionLocal.y).mul(step(positionLocal.y, 0.93));
    const falloff = float(1).sub(positionWorld.y.add(PLATFORM_H).div(5.8).clamp(0, 0.9));
    const tint = mix(shirt, skinTone.mul(0.55), isHead);
    crowdMat.colorNode = tint.mul(falloff);
    crowdMat.emissiveNode = tint
      .mul(vec3(0.42, 0.11, 0.061))
      .mul(falloff.mul(falloff))
      .mul(
        sin(positionWorld.x.mul(0.55).add(positionWorld.z.mul(0.66)))
          .mul(0.3)
          .add(0.7),
      );
    const distantCrowd = crowdMat.clone();
    distantCrowd.positionNode = null;
    const cards = distantCrowd.clone();
    cards.side = THREE.DoubleSide;
    const audience = new THREE.Shape();
    audience.moveTo(-0.23, 0.05);
    audience.lineTo(-0.21, 0.51);
    audience.quadraticCurveTo(-0.2, 0.65, -0.08, 0.65);
    audience.quadraticCurveTo(-0.18, 0.95, 0.008, 0.93);
    audience.quadraticCurveTo(0.17, 0.93, 0.08, 0.65);
    audience.quadraticCurveTo(0.23, 0.63, 0.24, 0.48);
    audience.lineTo(0.22, 0.05);
    audience.closePath();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const rng = (() => {
      let s = 7;
      return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
    })();
    const up = new THREE.Vector3(0, 1, 0);
    for (const [from, to, count, detail] of [
      [0, 3, 190, 2],
      [3, 8, 730, 1],
      [8, rows, 1680, 0],
    ] as const) {
      const torso = new THREE.CapsuleGeometry(0.19, 0.34, detail ? 3 : 1, detail === 2 ? 10 : 6);
      torso.scale(1, 1, 0.68);
      torso.translate(0, 0.38, 0);
      const head = new THREE.SphereGeometry(0.105, detail === 2 ? 10 : 6, detail === 2 ? 7 : 4);
      head.scale(0.86, 1.24, 0.9);
      head.translate(0, 0.79, 0.012);
      const parts: THREE.BufferGeometry[] =
        detail === 0
          ? [
              new THREE.ShapeGeometry(audience, 3).rotateY(-0.38),
              new THREE.ShapeGeometry(audience, 3).rotateY(0.38),
            ]
          : [torso, head];
      if (detail === 0) {
        torso.dispose();
        head.dispose();
      }
      if (detail === 2) {
        for (const side of [-1, 1]) {
          parts.push(
            new THREE.CapsuleGeometry(0.057, 0.3, 2, 6)
              .rotateZ(side * 0.29)
              .translate(side * 0.173, 0.42, 0.045),
          );
          parts.push(
            new THREE.CapsuleGeometry(0.048, 0.15, 1, 6).rotateX(1.05).translate(side * 0.218, 0.32, 0.105),
            new THREE.CapsuleGeometry(0.081, 0.23, 1, 6)
              .rotateX(Math.PI / 2)
              .translate(side * 0.091, 0.19, 0.135),
          );
          parts.push(new THREE.SphereGeometry(0.026, 6, 4).translate(side * 0.082, 0.78, 0.016));
        }
        parts.push(new THREE.SphereGeometry(0.075, 8, 4).scale(1.22, 0.44, 1.28).translate(0, 0.911, 0.013));
        parts.push(new THREE.SphereGeometry(0.024, 6, 4).scale(0.62, 1.15, 1).translate(0, 0.787, 0.103));
      }
      const crowd = new THREE.InstancedMesh(
        mergeGeometries(parts)!,
        detail === 2 ? crowdMat : detail === 1 ? distantCrowd : cards,
        count,
      );
      for (const part of parts) part.dispose();
      let n = 0;
      while (n < count) {
        const side = Math.floor(rng() * 4);
        const r = from + Math.floor(rng() * (to - from));
        const d = 6.2 + r * 0.9;
        const along = (rng() * 2 - 1) * (d - 0.25);
        if (Math.abs(Math.abs(along) - d * 0.48) < 0.34 || Math.abs(along) < 0.46) continue;
        const a = (side * Math.PI) / 2;
        const y = -PLATFORM_H + 0.45 + r * 0.42;
        const x = Math.sin(a) * d + Math.cos(a) * along;
        const z = Math.cos(a) * d - Math.sin(a) * along;
        q.setFromAxisAngle(up, a + Math.PI + (rng() - 0.5) * 0.75);
        const sc = 0.84 + rng() * 0.28;
        m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sc, sc * (0.85 + rng() * 0.24), sc));
        crowd.setMatrixAt(n++, m);
      }
      crowd.computeBoundingSphere();
      this.crowdLayers.push(crowd);
      this.group.add(crowd);
    }

    // Camera flashes: tiny emissive quads that pop randomly; bloom turns them into sparkles.
    const flashGeo = new THREE.SphereGeometry(0.03, 6, 4);
    const flashMat = new THREE.MeshBasicNodeMaterial();
    const slot = floor(time.mul(float(7)).add(hash(instanceIndex).mul(100)));
    const pop = step(float(0.985).sub(this.excitement.mul(0.03)), hash(slot.add(instanceIndex.mul(13))));
    flashMat.colorNode = vec3(pop.mul(40));
    const flashes = new THREE.InstancedMesh(flashGeo, flashMat, 180);
    for (let i = 0; i < 180; i++) {
      const side = Math.floor(rng() * 4);
      const r = Math.floor(rng() * rows);
      const d = 6.2 + r * 0.9 - 0.2;
      const along = (rng() * 2 - 1) * d;
      const a = (side * Math.PI) / 2;
      m.makeTranslation(
        Math.sin(a) * d + Math.cos(a) * along,
        -PLATFORM_H + 0.45 + r * 0.42 + 1.0,
        Math.cos(a) * d - Math.sin(a) * along,
      );
      flashes.setMatrixAt(i, m);
    }
    flashes.frustumCulled = false;
    this.emitters.push(flashes);
    this.group.add(flashes);
  }

  private buildFloorAndScreens(): void {
    // Polished arena concrete: photo-scanned albedo/normal/roughness, darkened so spill light pools on it.
    const floorMat = new THREE.MeshStandardMaterial({
      map: photoTexture('hangar_concrete_floor_diff', true, 7),
      color: 0x5a5a60,
      roughness: 0.75,
      roughnessMap: photoTexture('hangar_concrete_floor_rough', false, 7),
      normalMap: photoTexture('hangar_concrete_floor_nor_gl', false, 7),
      metalness: 0,
    });
    const fl = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), floorMat);
    fl.rotation.x = -Math.PI / 2;
    fl.position.y = -PLATFORM_H - 0.1;
    fl.receiveShadow = true;
    this.group.add(fl);

    // Glowing LED ribbon boards around the first row.
    const led = bannerTexture('COUCH ARENA|★|FIGHT NIGHT|★', '#1a0610', '#ff3b5c', 2048, 128);
    led.wrapS = THREE.RepeatWrapping;
    const ledMat = new THREE.MeshBasicNodeMaterial();
    ledMat.colorNode = mix(vec3(0.02), vec3(1.6, 0.5, 0.6), float(1)).mul(vec3(1).mul(float(0.9)));
    for (let side = 0; side < 4; side++) {
      const a = (side * Math.PI) / 2;
      const t = led.clone();
      t.repeat.set(3, 1);
      t.needsUpdate = true;
      const mat = new THREE.MeshBasicMaterial({ map: t, color: new THREE.Color(2.2, 2.2, 2.2) });
      const board = new THREE.Mesh(new THREE.PlaneGeometry(12, 0.5), mat);
      board.position.set(Math.sin(a) * 5.7, -PLATFORM_H + 0.3, Math.cos(a) * 5.7);
      board.rotation.y = a + Math.PI;
      this.group.add(board);
    }
    ledMat.dispose();
  }

  private buildVideoBoard(): void {
    const board = new THREE.Group();
    board.position.set(0, 7.38, 0);
    const housing = new THREE.Mesh(
      new THREE.BoxGeometry(2.9, 1.18, 2.9),
      new THREE.MeshStandardMaterial({ color: 0x22212a, roughness: 0.72, metalness: 0.35 }),
    );
    board.add(housing);
    const display = bannerTexture('COUCH ARENA|FIGHT NIGHT', '#5c1427', '#ffe0a4', 512, 192);
    const glass = new THREE.MeshBasicMaterial({ map: display, color: new THREE.Color(1.7, 1.7, 1.7) });
    const screen = new THREE.PlaneGeometry(2.73, 0.94);
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      const face = new THREE.Mesh(screen, glass);
      face.position.set(Math.sin(a) * 1.456, 0, Math.cos(a) * 1.456);
      face.rotation.y = a;
      board.add(face);
    }
    this.group.add(board);
  }

  setTier(tier: QualityTier): void {
    if (tier === this.tier) return;
    this.tier = tier;
    this.floorReflections.visible = tier !== 'low';
    const visible =
      tier === 'low' ? [100, 500, 1020] : tier === 'medium' ? [142, 620, 1350] : [190, 730, 1680];
    for (const [index, crowd] of this.crowdLayers.entries()) crowd.count = visible[index]!;
    for (const [index, cone] of this.lightCones.entries()) {
      cone.visible = tier === 'ultra' || tier === 'high' || (tier === 'medium' && index === 0);
    }
  }

  update(dt: number, excitementTarget: number): void {
    this.excitement.value += (excitementTarget - this.excitement.value) * Math.min(1, dt * 1.5);
  }
}

/** Replaces UVs with axis-aligned world-space projections (dominant normal axis), `tile` metres per repeat. */
function boxProjectUVs(geometry: THREE.BufferGeometry, tile: number): THREE.BufferGeometry {
  const pos = geometry.getAttribute('position');
  const nor = geometry.getAttribute('normal');
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const [x, y, z] = [pos.getX(i), pos.getY(i), pos.getZ(i)];
    const [ax, ay, az] = [Math.abs(nor.getX(i)), Math.abs(nor.getY(i)), Math.abs(nor.getZ(i))];
    const [u, v] = ax >= ay && ax >= az ? [z, y] : ay >= az ? [x, z] : [x, y];
    uvs[i * 2] = u / tile;
    uvs[i * 2 + 1] = v / tile;
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return geometry;
}
