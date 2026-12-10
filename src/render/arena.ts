/**
 * The boxing arena: ring (mat, apron, posts, turnbuckles, sagging ropes), hanging light rig with shadowed
 * spotlights and volumetric light cones, stepped seating with an animated instanced crowd and camera
 * flashes, fog haze, studio image-based lighting and a baked L2 irradiance probe grid over the ring
 * (coloured bounce from the canvas, apron, LED boards and crowd onto fighters, gloves and ropes).
 */
import * as THREE from 'three/webgpu';
import {
  positionWorld,
  cameraPosition,
  instanceIndex,
  time,
  uniform,
  vec2,
  vec3,
  float,
  hash,
  normalWorld,
  uv,
  step,
  floor,
  mix,
  color,
  lights,
  materialColor,
  texture,
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { LightProbeGrid } from 'three/addons/lighting/LightProbeGrid.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import type { QualityTier } from './engine';
import { ArenaBounce, useTintedProbeGrid } from './bounce';
import { ContactShadows } from './contact-shadows';
import { Crowd, type RingsidePerson, type Stands } from './crowd';
import type { Referee } from './referee';
import {
  bannerTexture,
  ledPixelGridTexture,
  matTexture,
  monitorFeedTexture,
  noiseNormalMap,
  photoTexture,
  portraitBackdropTexture,
  portraitLabelTexture,
  ropeSleeveTexture,
  turnbuckleTexture,
} from './textures';
import { buildArenaBowl, buildWalkoutStage } from './arena-architecture';

export const RING_HALF = 3.05;
export const RING_FLOOR = 0;
const PLATFORM_H = 1.1;
const ROPE_HEIGHTS = [0.46, 0.77, 1.08, 1.39];
const ROPE_RADIUS = 0.028;
const REFEREE_POSITION_EPSILON_SQ = 1e-6;
const REFEREE_YAW_EPSILON = 0.001;
const STANDS: Stands = {
  rows: 14,
  dist: (r) => 6.2 + r * 0.9,
  seat: (r) => -PLATFORM_H + 0.45 + r * 0.42,
  blocksSlot: (x, _y, z) =>
    (x < -5.8 && x > -11.6 && Math.abs(z) < 2.35) || (x < -5.8 && x > -8.6 && Math.abs(z) < 5.75),
  extraSlots: 90,
};

interface FighterPortrait {
  root: THREE.Object3D;
  name: string;
  record: string;
  accent: number;
}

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
  /** LED boards, camera flashes and the runtime tint they put on the baked bounce light. */
  readonly bounce = new ArenaBounce();
  private readonly flashBurst = uniform(0);
  private readonly ledBoards: THREE.MeshBasicMaterial[] = [];
  private ledBoardTexture?: THREE.Texture;
  private upperRibbonTexture?: THREE.Texture;
  private readonly searchlights: THREE.Mesh[] = [];
  private readonly boardScreens: THREE.Mesh[] = [];
  private readonly boardPortraitMode = uniform(0);
  private readonly boardPortraitIndex = uniform(0);
  private readonly portraitTargets: THREE.RenderTarget[] = [];
  private keyLights: THREE.SpotLight[] = [];
  private shadowTurn = 0;
  private boardElapsed = 0;
  private boardLastSecond = -1;
  private boardDisplayState = '0:0';
  private boardCanvas?: HTMLCanvasElement;
  private boardContext?: CanvasRenderingContext2D;
  private boardTexture?: THREE.CanvasTexture;
  private boardGridTexture?: THREE.CanvasTexture;
  private boardGlow?: THREE.PointLight;
  private tunnelHazeMaterial?: THREE.MeshBasicMaterial;
  private readonly refereePerson: RingsidePerson = {
    x: -1.8,
    y: 0.42,
    z: 0,
    yaw: Math.PI / 2,
    pose: 'referee',
    archetype: 'suit',
    role: 'referee',
    scale: 1,
    height: 1,
  };
  private refereeFighters?: readonly [THREE.Object3D, THREE.Object3D];
  private readonly refereePosition = new THREE.Vector3(-1.8, 0.42, 0);
  private readonly refereeFirst = new THREE.Vector3();
  private readonly refereeSecond = new THREE.Vector3();
  private readonly refereeAxis = new THREE.Vector3();
  private readonly refereeCenter = new THREE.Vector3();
  private readonly refereeNormal = new THREE.Vector3();
  private readonly refereePositive = new THREE.Vector3();
  private readonly refereeNegative = new THREE.Vector3();
  private refereeYaw = Math.PI / 2;
  private readonly refereeAppliedPosition = new THREE.Vector3();
  private refereeAppliedYaw = 0;
  private referee: Referee | null = null;
  private readonly refereeFloorPos = new THREE.Vector3(-1.8, RING_FLOOR, 0);
  private refereeTransformInitialized = false;
  private refereeVisible = true;
  /** Fighter contact shadows on the canvas. */
  readonly contact = new ContactShadows(RING_FLOOR);
  private readonly lightCones: THREE.Mesh[] = [];
  private readonly tieredArenaGroups: THREE.Object3D[] = [];
  crowd!: Crowd;
  readonly ringsidePeople: RingsidePerson[] = [];
  private readonly photographers: RingsidePerson[] = [];
  private readonly floorReflections = new THREE.Group();
  /** Light sources themselves (lenses, bulbs, beams, flashes): hidden while baking bounce light. */
  private readonly emitters: THREE.Object3D[] = [];
  /** Lit materials outside the probe grid (stands, floor). */
  private readonly outsideMaterials: THREE.NodeMaterial[] = [];
  probes: LightProbeGrid | null = null;
  private tier?: QualityTier;

  constructor(private scene: THREE.Scene) {
    scene.add(this.group);
    scene.background = new THREE.Color(0x020308);
    scene.fog = new THREE.FogExp2(0x05070e, 0.017);
    this.buildRing();
    this.buildCornerDressings();
    this.buildLights();
    this.buildSeatingAndCrowd();
    this.buildFloorAndScreens();
    this.buildBowlEnclosure();
    this.buildWalkoutTunnel();
    this.buildPressRow();
    this.ringsidePeople.push(this.refereePerson);
    this.group.add(this.floorReflections);
  }

  loadEnvironment(renderer: THREE.WebGPURenderer): void {
    const studio = new THREE.Scene();
    studio.background = new THREE.Color(0x0a0d16);
    const panel = new THREE.PlaneGeometry(1, 1);
    const materials: THREE.Material[] = [];
    const addPanel = (
      x: number,
      y: number,
      z: number,
      width: number,
      height: number,
      tint: number,
      power: number,
      lookY = 0.4,
    ) => {
      const material = new THREE.MeshBasicMaterial({
        color: new THREE.Color(tint).multiplyScalar(power),
        side: THREE.DoubleSide,
      });
      materials.push(material);
      const mesh = new THREE.Mesh(panel, material);
      mesh.position.set(x, y, z);
      mesh.scale.set(width, height, 1);
      mesh.lookAt(0, lookY, 0);
      studio.add(mesh);
    };

    // Overhead high-CRI broadcast light rig bank (matches the overhead truss layout for realistic skin/chrome IBL)
    addPanel(0, 5.2, 0.3, 4.6, 1.35, 0xfff0dc, 4.6);
    addPanel(-2.4, 5.0, -2.0, 2.0, 1.0, 0xffe8cc, 2.8);
    addPanel(2.4, 5.0, -2.0, 2.0, 1.0, 0xffe8cc, 2.8);
    addPanel(-2.4, 5.0, 2.0, 2.0, 1.0, 0xeaf2ff, 2.4);
    addPanel(2.4, 5.0, 2.0, 2.0, 1.0, 0xeaf2ff, 2.4);

    // Sculptural warm/cool broadcast rim reflections
    addPanel(-4.2, 2.6, -3.4, 2.2, 3.4, 0x7ca6ff, 2.6);
    addPanel(4.2, 2.6, -3.4, 2.2, 3.4, 0xff9a74, 2.3);
    addPanel(0, 1.8, 4.6, 3.6, 1.6, 0xc4d8fa, 0.75);

    // 360° upper-bowl LED ribbon & stage accents (subtle metallic/sweat specular glints)
    addPanel(0, 2.2, -7.5, 9.0, 0.38, 0xf2c982, 0.85, 2.2);
    addPanel(0, 2.2, 7.5, 9.0, 0.38, 0xff4662, 0.7, 2.2);
    addPanel(-7.5, 2.2, 0, 9.0, 0.38, 0x5c96ff, 0.85, 2.2);
    addPanel(7.5, 2.2, 0, 9.0, 0.38, 0xf2c982, 0.75, 2.2);

    // Subtle blue canvas floor bounce from underneath
    addPanel(0, -3.2, 0, 5.2, 5.2, 0x2a528c, 0.65, 1.0);

    const pmrem = new THREE.PMREMGenerator(renderer);
    this.scene.environment = pmrem.fromScene(studio, 0.032, 0.1, 24, { size: 256 }).texture;
    this.scene.environmentIntensity = 0.24;
    pmrem.dispose();
    panel.dispose();
    for (const material of materials) material.dispose();
  }

  setReferee(referee: Referee): void {
    this.referee = referee;
    this.group.add(referee.root);
    this.crowd.setRefereeVisible(false);
    this.refereeFloorPos.set(this.refereePosition.x, RING_FLOOR, this.refereePosition.z);
    referee.setTransform(this.refereeFloorPos, this.refereeYaw, 0);
    referee.setVisible(this.refereeVisible);
  }

  setRefereeFighters(first: THREE.Object3D, second: THREE.Object3D): void {
    this.refereeFighters = [first, second];
    this.refereeTransformInitialized = false;
  }

  setRefereeVisible(visible: boolean): void {
    if (this.refereeVisible === visible) return;
    this.refereeVisible = visible;
    this.refereeTransformInitialized = false;
    if (this.referee) {
      this.referee.setVisible(visible);
      this.crowd.setRefereeVisible(false);
    } else {
      this.crowd.setRefereeVisible(visible);
    }
  }

  private updateReferee(dt: number): void {
    if (!this.refereeVisible || !this.refereeFighters) return;
    const [first, second] = this.refereeFighters;
    first.getWorldPosition(this.refereeFirst);
    second.getWorldPosition(this.refereeSecond);
    this.refereeAxis.set(
      this.refereeSecond.x - this.refereeFirst.x,
      0,
      this.refereeSecond.z - this.refereeFirst.z,
    );
    if (this.refereeAxis.lengthSq() < 0.04) return;
    this.refereeAxis.normalize();
    this.refereeCenter.set(
      (this.refereeFirst.x + this.refereeSecond.x) / 2,
      RING_FLOOR + 0.42,
      (this.refereeFirst.z + this.refereeSecond.z) / 2,
    );
    this.refereeNormal.set(-this.refereeAxis.z, 0, this.refereeAxis.x);
    this.refereePositive.copy(this.refereeCenter).addScaledVector(this.refereeNormal, 1.8);
    this.refereeNegative.copy(this.refereeCenter).addScaledVector(this.refereeNormal, -1.8);
    const target =
      this.refereePosition.distanceToSquared(this.refereePositive) <=
      this.refereePosition.distanceToSquared(this.refereeNegative)
        ? this.refereePositive
        : this.refereeNegative;
    const blend = 1 - Math.exp(-dt * 5);
    this.refereePosition.lerp(target, blend);
    const targetYaw = Math.atan2(
      this.refereeCenter.x - this.refereePosition.x,
      this.refereeCenter.z - this.refereePosition.z,
    );
    const yawDelta = Math.atan2(Math.sin(targetYaw - this.refereeYaw), Math.cos(targetYaw - this.refereeYaw));
    this.refereeYaw += yawDelta * blend;
    this.refereePerson.x = this.refereePosition.x;
    this.refereePerson.y = this.refereePosition.y;
    this.refereePerson.z = this.refereePosition.z;
    this.refereePerson.yaw = this.refereeYaw;
    const yawError = Math.atan2(
      Math.sin(this.refereeYaw - this.refereeAppliedYaw),
      Math.cos(this.refereeYaw - this.refereeAppliedYaw),
    );
    if (this.referee) {
      this.refereeFloorPos.set(this.refereePosition.x, RING_FLOOR, this.refereePosition.z);
      this.referee.setTransform(this.refereeFloorPos, this.refereeYaw, dt);
      this.refereeAppliedPosition.copy(this.refereePosition);
      this.refereeAppliedYaw = this.refereeYaw;
      this.refereeTransformInitialized = true;
    } else if (
      !this.refereeTransformInitialized ||
      this.refereePosition.distanceToSquared(this.refereeAppliedPosition) > REFEREE_POSITION_EPSILON_SQ ||
      Math.abs(yawError) > REFEREE_YAW_EPSILON
    ) {
      this.crowd.updateRefereeTransform(this.refereePosition, this.refereeYaw);
      this.refereeAppliedPosition.copy(this.refereePosition);
      this.refereeAppliedYaw = this.refereeYaw;
      this.refereeTransformInitialized = true;
    }
  }

  async bakeFighterBanners(
    renderer: THREE.WebGPURenderer,
    fighters: readonly FighterPortrait[],
    tier: QualityTier,
  ): Promise<void> {
    const width = tier === 'low' ? 256 : 512;
    const height = width * 2;
    const backdropMap = portraitBackdropTexture();
    const backdropGeometry = new THREE.PlaneGeometry(8, 8);
    const backdropMaterial = new THREE.MeshBasicMaterial({
      map: backdropMap,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const backdrop = new THREE.Mesh(backdropGeometry, backdropMaterial);
    backdrop.position.set(0, 1.1, -2.2);

    const portraitScene = new THREE.Scene();
    portraitScene.environment = this.scene.environment;
    portraitScene.environmentIntensity = this.scene.environmentIntensity;
    portraitScene.add(backdrop);
    portraitScene.add(new THREE.AmbientLight(0xffe1c6, 0.65));
    const key = new THREE.DirectionalLight(0xffd2ad, 2.8);
    key.position.set(-3, 4, 4);
    const rim = new THREE.DirectionalLight(0x7194ff, 3.4);
    rim.position.set(2.5, 3.2, -3);
    const fill = new THREE.DirectionalLight(0xffffff, 0.75);
    fill.position.set(3, 2, 3);
    portraitScene.add(key, rim, fill);

    const models = fighters.map(({ root }) => {
      root.updateMatrixWorld(true);
      const clone = cloneSkinned(root);
      clone.position.set(0, 0, 0);
      clone.rotation.set(0, 0, 0);
      clone.visible = true;
      portraitScene.add(clone);
      return clone;
    });
    const camera = new THREE.PerspectiveCamera(30, width / height, 0.1, 30);
    camera.position.set(0.9, 1.22, 2.65);
    camera.lookAt(0, 1.08, 0);
    camera.updateProjectionMatrix();

    const targets = fighters.map(() => {
      const target = new THREE.RenderTarget(width, height, { depthBuffer: true, stencilBuffer: false });
      target.texture.colorSpace = THREE.SRGBColorSpace;
      target.texture.minFilter = THREE.LinearFilter;
      target.texture.magFilter = THREE.LinearFilter;
      target.texture.generateMipmaps = false;
      return target;
    });
    await renderer.compileAsync(portraitScene, camera);
    const previousTarget = renderer.getRenderTarget();
    for (let i = 0; i < targets.length; i++) {
      for (const [index, model] of models.entries()) model.visible = index === i;
      renderer.setRenderTarget(targets[i]!);
      renderer.render(portraitScene, camera);
    }
    renderer.setRenderTarget(previousTarget);

    const frameGeometries: THREE.BufferGeometry[] = [];
    const frameMaterial = new THREE.MeshStandardMaterial({
      color: 0x292a32,
      metalness: 0.72,
      roughness: 0.38,
    });
    const posterGeometry = new THREE.PlaneGeometry(1.3, 2.6);

    for (const [index, fighter] of fighters.entries()) {
      const target = targets[index]!;
      const label = portraitLabelTexture(
        fighter.name,
        fighter.record,
        new THREE.Color(fighter.accent).getStyle(),
      );
      this.portraitTargets.push(target);

      const banner = new THREE.Group();
      banner.position.set(index === 0 ? -5.55 : 5.55, 4.55, index === 0 ? 5.5 : -7.35);
      banner.updateMatrix();
      const widthMeters = 1.3;
      const heightMeters = 2.6;
      const frameParts = [
        new THREE.BoxGeometry(widthMeters + 0.14, 0.045, 0.06).translate(0, heightMeters / 2 + 0.02, 0),
        new THREE.BoxGeometry(0.025, heightMeters, 0.04).translate(-widthMeters / 2, 0, 0),
        new THREE.BoxGeometry(0.025, heightMeters, 0.04).translate(widthMeters / 2, 0, 0),
        new THREE.BoxGeometry(0.018, 0.45, 0.018).translate(-0.43, heightMeters / 2 + 0.34, 0),
        new THREE.BoxGeometry(0.018, 0.45, 0.018).translate(0.43, heightMeters / 2 + 0.34, 0),
      ];
      const frameGeometry = mergeGeometries(frameParts)!;
      frameGeometry.applyMatrix4(banner.matrix);
      frameGeometries.push(frameGeometry);
      for (const part of frameParts) part.dispose();

      const posterMaterial = new THREE.MeshBasicNodeMaterial({
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const posterUv = uv();
      const portraitColor = texture(target.texture, vec2(posterUv.x, float(1).sub(posterUv.y)));
      const labelColor = texture(label, uv());
      posterMaterial.colorNode = mix(portraitColor.rgb, labelColor.rgb, labelColor.a);
      const poster = new THREE.Mesh(posterGeometry, posterMaterial);
      poster.position.z = 0.034;
      banner.add(poster);
      freezeStaticTransforms(banner);
      this.group.add(banner);
      banner.visible = this.tier !== 'low';
      this.tieredArenaGroups.push(banner);
    }

    const mergedFrames = mergeGeometries(frameGeometries, false);
    for (const geometry of frameGeometries) geometry.dispose();
    if (mergedFrames) {
      const frames = new THREE.Mesh(mergedFrames, frameMaterial);
      freezeStaticTransforms(frames);
      frames.visible = this.tier !== 'low';
      this.group.add(frames);
      this.tieredArenaGroups.push(frames);
    }

    this.installBoardPortraitMaterial();
    backdropGeometry.dispose();
    backdropMaterial.dispose();
    backdropMap.dispose();
  }

  /**
   * Bakes the ring's bounce light into an irradiance probe grid (call after the environment is set and
   * before the fighters are added, so only the static arena is captured). The spotlights stay on so the
   * surfaces are lit, but emissive bulbs, lenses and volumetric cones are hidden: the probes should hold
   * only what the canvas, apron, ropes, boards and stands reflect back, not the lamps themselves.
   */
  bakeBounceLight(renderer: THREE.WebGPURenderer, tier: QualityTier): void {
    const [x, y, z] = PROBE_GRID[tier];
    useTintedProbeGrid(renderer);
    const grid = new LightProbeGrid(RING_HALF * 1.84, 2.3, RING_HALF * 1.84, x, y, z);
    grid.position.set(0, 1.3, 0);
    grid.userData.arenaBounce = this.bounce;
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
    // The grid only spans the ring: the stands and floor would just sample its clamped edge, so they
    // skip the probe fetches (7 per lit pixel, a large share of the frame) and keep the other lights.
    const others: THREE.Light[] = [];
    this.scene.traverse((o) => {
      if ((o as THREE.Light).isLight && o !== grid) others.push(o as THREE.Light);
    });
    const outside = lights(others);
    for (const m of [...this.outsideMaterials, ...this.crowd.materials]) {
      m.lightsNode = outside;
      m.needsUpdate = true;
    }
  }

  private buildRing(): void {
    const g = this.group;
    const S = RING_HALF;
    // Mat with slight padding lift.
    const matTex = matTexture();
    // Woven cotton-duck canvas: photo-scanned weave normal/roughness under the printed branding.
    const mat = new THREE.MeshStandardNodeMaterial({
      map: matTex,
      color: 0xaab5cd,
      roughness: 1,
      roughnessMap: photoTexture('rough_linen_rough', false, 9),
      normalMap: photoTexture('rough_linen_nor_gl', false, 9),
      normalScale: new THREE.Vector2(0.55, 0.55),
    });
    mat.colorNode = materialColor.mul(this.contact.visibility());
    const top = new THREE.Mesh(new RoundedBoxGeometry(S * 2 + 0.7, 0.12, S * 2 + 0.7, 4, 0.05), mat);
    top.position.y = RING_FLOOR - 0.06;
    top.receiveShadow = true;
    g.add(top);

    // Apron skirt with realistic taut vinyl banners (lit by arena lights, not self-glowing).
    const apronMat = (text: string, tint: number) => {
      const map = bannerTexture(text, '#10172b', '#ebe4d2', 1536, 192);
      return new THREE.MeshPhysicalMaterial({
        map,
        emissiveMap: map,
        emissive: tint,
        emissiveIntensity: 0.08,
        roughness: 0.68,
        roughnessMap: photoTexture('crepe_satin_rough', false, 3),
        normalMap: photoTexture('crepe_satin_nor_gl', false, 3),
        normalScale: new THREE.Vector2(0.45, 0.45),
        sheen: 0.45,
        sheenRoughness: 0.45,
        sheenColor: new THREE.Color(0x3a486e),
      });
    };
    const sides = [
      'COUCH ARENA|WEBCAM BOXING',
      'WORLD CHAMPIONSHIP|FIGHT NIGHT',
      'COUCH ARENA|FIGHT NIGHT',
      'CHAMPIONSHIP BOXING|LIVE',
    ];
    for (let i = 0; i < 4; i++) {
      const hue = i % 2 === 0 ? 0xe59058 : 0x5d94f5;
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
        new THREE.BoxGeometry(S * 2 + 0.62, 0.014, 0.022),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(hue).multiplyScalar(1.85) }),
      );
      light.position.set(Math.sin(a) * (S + 0.365), -PLATFORM_H + 0.028, Math.cos(a) * (S + 0.365));
      light.rotation.y = a;
      this.emitters.push(light);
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
      reflection.opacityNode = st.y.pow(4.2).mul(along).mul(streak).mul(0.18);
      const spill = new THREE.Mesh(new THREE.PlaneGeometry(S * 2 + 0.68, 1.55), reflection);
      const distance = S + 0.36 + 1.55 / 2;
      spill.position.set(Math.sin(a) * distance, -PLATFORM_H - 0.095, Math.cos(a) * distance);
      spill.rotation.set(-Math.PI / 2, 0, a, 'YXZ');
      this.floorReflections.add(spill);
    }

    // Structural black corner apron gussets + folding metal ring staircases at the two neutral corners.
    const stairParts: THREE.BufferGeometry[] = [];
    const stairRailParts: THREE.BufferGeometry[] = [];
    const apronEdge = S + 0.352;
    for (const [sx, sz] of [
      [1, 1],
      [-1, 1],
      [-1, -1],
      [1, -1],
    ] as const) {
      stairParts.push(
        new THREE.BoxGeometry(0.08, PLATFORM_H + 0.04, 0.08).translate(
          sx * apronEdge,
          -PLATFORM_H / 2 - 0.08,
          sz * apronEdge,
        ),
      );
    }
    const floorY = -PLATFORM_H - 0.1;
    // Two neutral-corner ring staircases
    for (const [dirX, offsetZ] of [
      [-1, S - 0.58],
      [1, -S + 0.58],
    ] as const) {
      const baseX = dirX * (S + 0.36);
      for (let stepIdx = 0; stepIdx < 4; stepIdx++) {
        const stepY = floorY + 0.14 + stepIdx * 0.255;
        const stepX = baseX + dirX * (0.98 - stepIdx * 0.26);
        stairParts.push(new THREE.BoxGeometry(0.28, 0.045, 0.72).translate(stepX, stepY, offsetZ));
      }
      // Side stringers & tubular steel handrails
      for (const sideZ of [-0.36, 0.36]) {
        const zPos = offsetZ + sideZ;
        const s0 = new THREE.Vector3(baseX + dirX * 1.12, floorY + 0.04, zPos);
        const s1 = new THREE.Vector3(baseX + dirX * 0.04, floorY + 1.08, zPos);
        const d = s1.clone().sub(s0);
        const stringer = new THREE.BoxGeometry(0.045, d.length(), 0.035);
        stringer.applyQuaternion(
          new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()),
        );
        stringer.translate((s0.x + s1.x) / 2, (s0.y + s1.y) / 2, zPos);
        stairParts.push(stringer);
        // Handrail posts & sloped top rail
        stairRailParts.push(
          new THREE.CylinderGeometry(0.016, 0.016, 0.72, 8).translate(s0.x, s0.y + 0.36, zPos),
          new THREE.CylinderGeometry(0.016, 0.016, 0.72, 8).translate(s1.x, s1.y + 0.36, zPos),
        );
        const rail = new THREE.CylinderGeometry(0.017, 0.017, d.length(), 8);
        rail.applyQuaternion(
          new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()),
        );
        rail.translate((s0.x + s1.x) / 2, (s0.y + s1.y) / 2 + 0.72, zPos);
        stairRailParts.push(rail);
      }
    }
    const stairMesh = new THREE.Mesh(
      mergeGeometries(stairParts)!,
      new THREE.MeshStandardMaterial({ color: 0x161922, metalness: 0.72, roughness: 0.44 }),
    );
    stairMesh.castShadow = true;
    stairMesh.receiveShadow = true;
    g.add(stairMesh);
    for (const part of stairParts) part.dispose();

    const chrome = new THREE.MeshStandardMaterial({ color: 0xd0d6e0, metalness: 0.96, roughness: 0.16 });
    const darkSteel = new THREE.MeshStandardMaterial({ color: 0x262a34, metalness: 0.86, roughness: 0.32 });
    const stairRailMesh = new THREE.Mesh(mergeGeometries(stairRailParts)!, chrome);
    stairRailMesh.castShadow = true;
    g.add(stairRailMesh);
    for (const part of stairRailParts) part.dispose();

    // Corner posts + flanged bolted bases + real steel turnbuckle tensioner hardware + stitched pads.
    const padColors = [0xb3122a, 0xf2f2f2, 0x1b3fa6, 0xf2f2f2];
    const padLogos = ['VOLTWAVE', 'NORDKAP', 'KESTREL', 'ORBIT CHAMPIONSHIP'];
    const corners: THREE.Vector3[] = [
      new THREE.Vector3(S, 0, S),
      new THREE.Vector3(-S, 0, S),
      new THREE.Vector3(-S, 0, -S),
      new THREE.Vector3(S, 0, -S),
    ];
    const post = new THREE.CylinderGeometry(0.056, 0.064, 1.66, 32);
    const hardwareChrome: THREE.BufferGeometry[] = [];
    const hardwareDark: THREE.BufferGeometry[] = [];
    corners.forEach((c, i) => {
      const px = c.x * 1.045;
      const pz = c.z * 1.045;
      const p = new THREE.Mesh(post, chrome);
      p.position.set(px, 0.83, pz);
      p.castShadow = true;
      g.add(p);

      // Machined dome cap + bolted flange base plate
      hardwareChrome.push(
        new THREE.SphereGeometry(0.057, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2).translate(px, 1.66, pz),
      );
      hardwareDark.push(new THREE.CylinderGeometry(0.115, 0.125, 0.032, 20).translate(px, 0.016, pz));
      for (let b = 0; b < 4; b++) {
        const ba = (b * Math.PI) / 2 + Math.PI / 4;
        hardwareChrome.push(
          new THREE.CylinderGeometry(0.01, 0.01, 0.044, 6).translate(
            px + Math.cos(ba) * 0.09,
            0.022,
            pz + Math.sin(ba) * 0.09,
          ),
        );
      }

      // Welded rope collar rings & real steel turnbuckle tensioners at all 4 rope heights
      const inward = new THREE.Vector3(-c.x, 0, -c.z).normalize();
      const tbQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), inward);
      for (const h of ROPE_HEIGHTS) {
        // Post collar ring
        hardwareDark.push(new THREE.CylinderGeometry(0.072, 0.072, 0.036, 18).translate(px, h, pz));
        // Threaded eye-bolt & turnbuckle tensioner barrel linking post to corner pad/rope
        const rodStart = new THREE.Vector3(px, h, pz).addScaledVector(inward, 0.06);
        const rodEnd = new THREE.Vector3(c.x * 0.985, h, c.z * 0.985);
        const rodLen = rodStart.distanceTo(rodEnd);
        const rodMid = rodStart.clone().lerp(rodEnd, 0.5);
        const rod = new THREE.CylinderGeometry(0.01, 0.01, rodLen, 8);
        rod.applyQuaternion(tbQuat);
        rod.translate(rodMid.x, rodMid.y, rodMid.z);
        hardwareChrome.push(rod);

        const barrel = new THREE.CylinderGeometry(0.022, 0.022, Math.min(0.14, rodLen * 0.6), 8);
        barrel.applyQuaternion(tbQuat);
        barrel.translate(rodMid.x, rodMid.y, rodMid.z);
        hardwareDark.push(barrel);
      }

      const padColor = padColors[(i + 2) % 4]!;
      const padMat = new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map: turnbuckleTexture(
          padLogos[i]!,
          `#${padColor.toString(16).padStart(6, '0')}`,
          padColor === 0xf2f2f2 ? '#171923' : '#fff7e7',
        ),
        roughness: 0.5,
        roughnessMap: photoTexture('leather_red_02_rough'),
        normalMap: photoTexture('leather_red_02_nor_gl'),
        normalScale: new THREE.Vector2(0.65, 0.65),
        clearcoat: 0.72,
        clearcoatRoughness: 0.28,
      });
      const pad = new THREE.Mesh(new RoundedBoxGeometry(0.21, 1.12, 0.21, 5, 0.072), padMat);
      pad.position.set(c.x * 0.992, 0.93, c.z * 0.992);
      pad.rotation.y = Math.atan2(c.x, c.z);
      pad.castShadow = true;
      pad.receiveShadow = true;
      g.add(pad);
    });
    const hwChromeMesh = new THREE.Mesh(mergeGeometries(hardwareChrome)!, chrome);
    hwChromeMesh.castShadow = true;
    g.add(hwChromeMesh);
    for (const part of hardwareChrome) part.dispose();
    const hwDarkMesh = new THREE.Mesh(mergeGeometries(hardwareDark)!, darkSteel);
    hwDarkMesh.castShadow = true;
    g.add(hwDarkMesh);
    for (const part of hardwareDark) part.dispose();

    // Ropes: slightly sagging tubes in printed, faux-leather sleeves.
    const ropeLength = RING_HALF * 2 * 0.985;
    const ropeMats = [0xb3122a, 0xf0f0f0, 0x1b3fa6, 0xf0f0f0].map((c) => {
      const map = ropeSleeveTexture(
        `#${c.toString(16).padStart(6, '0')}`,
        c === 0xf0f0f0 ? '#1b2436' : '#fff9ee',
      );
      map.repeat.set(ropeLength / 1.8, 2);
      map.offset.y = 0.25;
      return new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        map,
        roughness: 0.56,
        roughnessMap: photoTexture('fabric_leather_02_rough', false, [36, 1]),
        normalMap: photoTexture('fabric_leather_02_nor_gl', false, [36, 1]),
        normalScale: new THREE.Vector2(0.7, 0.7),
        clearcoat: 0.68,
        clearcoatRoughness: 0.32,
      });
    });
    const ties: THREE.BufferGeometry[] = [];
    const tieRivets: THREE.BufferGeometry[] = [];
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
          new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 64, ROPE_RADIUS, 12),
          ropeMats[k]!,
        );
        rope.castShadow = true;
        g.add(rope);
      });
      // Realistic stitched canvas rope spacer straps with wrap-around loop cuffs at each rope
      for (const t of [1 / 3, 2 / 3]) {
        const baseCenter = a.clone().lerp(b, t).multiplyScalar(0.985);
        const sag = Math.sin(t * Math.PI) * 0.035;
        const up = new THREE.Vector3(0, 1, 0);
        const outward = new THREE.Vector3().crossVectors(up, b.clone().sub(a)).normalize();
        const across = new THREE.Vector3().crossVectors(up, outward).normalize();
        const rotation = new THREE.Quaternion().setFromRotationMatrix(
          new THREE.Matrix4().makeBasis(across, up, outward),
        );
        // Vertical tensioned canvas webbing between the ropes
        const strapCenter = baseCenter.clone().addScaledVector(outward, ROPE_RADIUS * 0.15);
        strapCenter.y = (ROPE_HEIGHTS[0]! + ROPE_HEIGHTS[3]!) / 2 - sag;
        const strap = new THREE.BoxGeometry(0.036, ROPE_HEIGHTS[3]! - ROPE_HEIGHTS[0]!, 0.01);
        ties.push(
          strap.applyMatrix4(new THREE.Matrix4().compose(strapCenter, rotation, new THREE.Vector3(1, 1, 1))),
        );
        // Individual wrap-around cuffs hugging each of the 4 ropes + tiny grommet rivets
        for (const h of ROPE_HEIGHTS) {
          const cuffPos = baseCenter.clone();
          cuffPos.y = h - sag;
          const cuff = new THREE.CylinderGeometry(ROPE_RADIUS + 0.006, ROPE_RADIUS + 0.006, 0.044, 14);
          cuff.rotateZ(Math.PI / 2);
          ties.push(
            cuff.applyMatrix4(new THREE.Matrix4().compose(cuffPos, rotation, new THREE.Vector3(1, 1, 1))),
          );
          const rivetPos = cuffPos.clone().addScaledVector(outward, ROPE_RADIUS + 0.007);
          const rivet = new THREE.CylinderGeometry(0.005, 0.005, 0.004, 8);
          rivet.rotateX(Math.PI / 2);
          tieRivets.push(
            rivet.applyMatrix4(new THREE.Matrix4().compose(rivetPos, rotation, new THREE.Vector3(1, 1, 1))),
          );
        }
      }
    }
    const tieGeometry = mergeGeometries(ties, false);
    for (const tie of ties) tie.dispose();
    if (tieGeometry) {
      const tieMaterial = new THREE.MeshStandardMaterial({
        color: 0xded9cc,
        roughness: 0.92,
        roughnessMap: photoTexture('rough_linen_rough', false, [1, 5]),
        normalMap: photoTexture('rough_linen_nor_gl', false, [1, 5]),
        normalScale: new THREE.Vector2(0.55, 0.55),
      });
      const tieMesh = new THREE.Mesh(tieGeometry, tieMaterial);
      tieMesh.castShadow = true;
      tieMesh.receiveShadow = true;
      g.add(tieMesh);
    }
    const rivetGeo = mergeGeometries(tieRivets, false);
    for (const rivet of tieRivets) rivet.dispose();
    if (rivetGeo) g.add(new THREE.Mesh(rivetGeo, chrome));
  }

  private buildCornerDressings(): void {
    const floorY = -PLATFORM_H - 0.1;
    const seatMaterials = [
      new THREE.MeshPhysicalMaterial({
        color: 0x1b3fa6,
        roughness: 0.48,
        clearcoat: 0.45,
        clearcoatRoughness: 0.34,
      }),
      new THREE.MeshPhysicalMaterial({
        color: 0xb3122a,
        roughness: 0.48,
        clearcoat: 0.45,
        clearcoatRoughness: 0.34,
      }),
    ];
    const metal = new THREE.MeshStandardMaterial({ color: 0xc2c8d4, metalness: 0.9, roughness: 0.22 });
    const waterBucket = new THREE.MeshStandardMaterial({ color: 0xbcc4cf, metalness: 0.86, roughness: 0.24 });
    const spitBucket = new THREE.MeshStandardMaterial({ color: 0x2a2f3a, metalness: 0.55, roughness: 0.38 });
    const inside = new THREE.MeshStandardMaterial({ color: 0x11151c, roughness: 0.92 });
    const bottle = new THREE.MeshPhysicalMaterial({
      color: 0x9fc8c0,
      transparent: true,
      opacity: 0.76,
      roughness: 0.16,
      metalness: 0.04,
    });
    const cap = new THREE.MeshStandardMaterial({ color: 0x242b33, roughness: 0.42 });
    const towel = new THREE.MeshStandardMaterial({
      color: 0xe1ddd1,
      roughness: 0.95,
      normalMap: noiseNormalMap(64, 20, 1.2, 41),
      normalScale: new THREE.Vector2(0.08, 0.08),
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    const towelProfile = [
      [-0.09, -0.45],
      [-0.09, -0.35],
      [-0.085, -0.22],
      [-0.07, -0.08],
      [-0.05, -0.025],
      [-0.025, 0.025],
      [0, 0.045],
      [0.025, 0.025],
      [0.05, -0.025],
      [0.07, -0.08],
      [0.085, -0.22],
      [0.09, -0.35],
      [0.09, -0.45],
    ] as const;
    const foldedTowel = (
      anchor: THREE.Vector3,
      outward: THREE.Vector3,
      tangent: THREE.Vector3,
      seed: number,
    ) => {
      const width = 0.35;
      const widthSegments = 12;
      const rows = towelProfile.length;
      const rowSize = widthSegments + 1;
      const layerSize = rows * rowSize;
      const thickness = 0.012;
      const positions: number[] = [];
      const uvs: number[] = [];
      const colors: number[] = [];
      const indices: number[] = [];
      for (let layer = 0; layer < 2; layer++) {
        const side = layer === 0 ? -1 : 1;
        for (let row = 0; row < rows; row++) {
          const [offset, height] = towelProfile[row]!;
          const before = towelProfile[Math.max(0, row - 1)]!;
          const after = towelProfile[Math.min(rows - 1, row + 1)]!;
          const dx = after[0] - before[0];
          const dy = after[1] - before[1];
          const length = Math.hypot(dx, dy) || 1;
          const normalX = -dy / length;
          const normalY = dx / length;
          for (let column = 0; column <= widthSegments; column++) {
            const u = column / widthSegments;
            const along = (u - 0.5) * width;
            const wave =
              Math.sin(u * Math.PI * 2 + row * 0.42 + seed) * Math.sin((row / (rows - 1)) * Math.PI) * 0.006;
            const point = anchor
              .clone()
              .addScaledVector(outward, offset + normalX * side * thickness * 0.5)
              .addScaledVector(tangent, along)
              .add(new THREE.Vector3(0, height + normalY * side * thickness * 0.5 + wave, 0));
            positions.push(point.x, point.y, point.z);
            uvs.push(u, row / (rows - 1));
            const noise = Math.sin((row + 1) * 127.1 + (column + 1) * 311.7 + seed * 74.7) * 43758.5453;
            const shade = 0.97 + (noise - Math.floor(noise)) * 0.06;
            colors.push(shade, shade * 1.005, shade * 0.985);
          }
        }
        const base = layer * layerSize;
        for (let row = 0; row < rows - 1; row++) {
          for (let column = 0; column < widthSegments; column++) {
            const a = base + row * rowSize + column;
            const b = a + 1;
            const c = a + rowSize;
            const d = c + 1;
            if (layer === 0) indices.push(a, c, b, b, c, d);
            else indices.push(a, b, c, b, d, c);
          }
        }
      }
      const addSide = (a: number, b: number, c: number, d: number) => indices.push(a, b, c, b, d, c);
      for (let column = 0; column < widthSegments; column++) {
        const a = column;
        const b = column + 1;
        const c = layerSize + a;
        const d = layerSize + b;
        addSide(a, b, c, d);
        const tail = (rows - 1) * rowSize;
        addSide(tail + a, tail + b, layerSize + tail + a, layerSize + tail + b);
      }
      for (let row = 0; row < rows - 1; row++) {
        const a = row * rowSize;
        const b = a + rowSize;
        addSide(a, b, layerSize + a, layerSize + b);
        const edge = a + widthSegments;
        const nextEdge = b + widthSegments;
        addSide(edge, nextEdge, layerSize + edge, layerSize + nextEdge);
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
      return geometry;
    };
    const merged = new Map<THREE.Material, THREE.BufferGeometry[]>();
    const add = (material: THREE.Material, geometry: THREE.BufferGeometry) => {
      const parts = merged.get(material) ?? [];
      parts.push(geometry);
      merged.set(material, parts);
    };
    const cylinderAt = (
      material: THREE.Material,
      geometry: THREE.BufferGeometry,
      x: number,
      y: number,
      z: number,
    ) => {
      add(material, geometry.translate(x, y, z));
    };
    for (const [cornerIndex, sign] of [
      [0, 1],
      [2, -1],
    ] as const) {
      const tangent = new THREE.Vector3(-sign, 0, sign).normalize();
      const radial = new THREE.Vector3(sign / Math.SQRT2, 0, sign / Math.SQRT2);
      const edge = RING_HALF + 0.35;
      const center = new THREE.Vector3(sign * edge, floorY, sign * edge).addScaledVector(radial, 0.9);
      const at = (along: number, out: number) =>
        center.clone().addScaledVector(tangent, along).addScaledVector(radial, out);
      const stoolSeat = seatMaterials[cornerIndex === 0 ? 0 : 1]!;
      add(
        stoolSeat,
        new RoundedBoxGeometry(0.48, 0.09, 0.43, 3, 0.035).translate(center.x, floorY + 0.49, center.z),
      );
      for (const dx of [-0.18, 0.18]) {
        for (const dz of [-0.15, 0.15]) {
          cylinderAt(
            metal,
            new THREE.CylinderGeometry(0.024, 0.03, 0.43, 8),
            center.x + dx,
            floorY + 0.215,
            center.z + dz,
          );
        }
      }
      const ringY = floorY + 0.16;
      for (const dz of [-0.15, 0.15])
        add(metal, new THREE.BoxGeometry(0.34, 0.022, 0.022).translate(center.x, ringY, center.z + dz));
      for (const dx of [-0.18, 0.18])
        add(metal, new THREE.BoxGeometry(0.022, 0.022, 0.28).translate(center.x + dx, ringY, center.z));

      const waterPos = at(-0.43, -0.05);
      const spitPos = at(0.43, -0.05);
      cylinderAt(
        waterBucket,
        new THREE.CylinderGeometry(0.15, 0.12, 0.31, 16, 1, true),
        waterPos.x,
        floorY + 0.155,
        waterPos.z,
      );
      cylinderAt(
        inside,
        new THREE.CircleGeometry(0.125, 16).rotateX(-Math.PI / 2),
        waterPos.x,
        floorY + 0.3,
        waterPos.z,
      );
      add(
        metal,
        new THREE.TorusGeometry(0.148, 0.012, 5, 18)
          .rotateX(Math.PI / 2)
          .translate(waterPos.x, floorY + 0.31, waterPos.z),
      );
      cylinderAt(
        bottle,
        new THREE.CylinderGeometry(0.04, 0.045, 0.19, 8),
        waterPos.x + 0.035,
        floorY + 0.39,
        waterPos.z,
      );
      cylinderAt(
        bottle,
        new THREE.CylinderGeometry(0.021, 0.021, 0.065, 8),
        waterPos.x + 0.035,
        floorY + 0.515,
        waterPos.z,
      );
      add(
        cap,
        new THREE.CylinderGeometry(0.024, 0.024, 0.025, 8).translate(
          waterPos.x + 0.035,
          floorY + 0.56,
          waterPos.z,
        ),
      );
      cylinderAt(
        spitBucket,
        new THREE.CylinderGeometry(0.16, 0.125, 0.34, 16, 1, true),
        spitPos.x,
        floorY + 0.17,
        spitPos.z,
      );
      add(
        metal,
        new THREE.TorusGeometry(0.155, 0.012, 5, 18)
          .rotateX(Math.PI / 2)
          .translate(spitPos.x, floorY + 0.34, spitPos.z),
      );
      add(
        inside,
        new THREE.CircleGeometry(0.13, 16)
          .rotateX(-Math.PI / 2)
          .translate(spitPos.x, floorY + 0.33, spitPos.z),
      );

      const person = at(0.58, 0.3);
      this.ringsidePeople.push({
        x: person.x,
        y: floorY + 0.38,
        z: person.z,
        yaw: Math.atan2(-person.x, -person.z),
        pose: 'standing',
      });

      const anchorX = sign * RING_HALF * 0.985;
      const towelAnchor = new THREE.Vector3(anchorX, ROPE_HEIGHTS[3]!, sign * (RING_HALF * 0.985 - 0.34));
      add(
        towel,
        foldedTowel(towelAnchor, new THREE.Vector3(sign, 0, 0), new THREE.Vector3(0, 0, 1), cornerIndex + 1),
      );
    }
    for (const [material, parts] of merged) {
      const geometry = mergeGeometries(parts, false);
      if (geometry) {
        const mesh = new THREE.Mesh(geometry, material);
        mesh.castShadow =
          material === metal || seatMaterials.includes(material as THREE.MeshPhysicalMaterial);
        mesh.receiveShadow = true;
        this.group.add(mesh);
      }
      for (const part of parts) part.dispose();
    }
  }

  private buildPressRow(): void {
    const fabric = new THREE.MeshPhysicalMaterial({
      color: 0x161924,
      roughness: 0.88,
      sheen: 0.35,
      sheenRoughness: 0.55,
      sheenColor: new THREE.Color(0x2c3448),
    });
    const equipment = new THREE.MeshStandardMaterial({ color: 0x12151f, roughness: 0.42, metalness: 0.62 });
    const brass = new THREE.MeshStandardMaterial({ color: 0xd9b35c, roughness: 0.22, metalness: 0.92 });
    const tallyMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff2c38).multiplyScalar(2.6) });
    const monitorTex = monitorFeedTexture();
    const screens = new THREE.MeshBasicMaterial({
      map: monitorTex,
      color: new THREE.Color(1.25, 1.28, 1.32),
    });
    const table = new THREE.Group();
    const boxes = (material: THREE.Material, parts: [number, number, number, number, number, number][]) => {
      const geometries = parts.map(([w, h, d, x, y, z]) => new THREE.BoxGeometry(w, h, d).translate(x, y, z));
      table.add(new THREE.Mesh(mergeGeometries(geometries)!, material));
      for (const geometry of geometries) geometry.dispose();
    };
    boxes(fabric, [
      [2.32, 0.08, 0.68, 0, 0.76, 0],
      [2.26, 0.72, 0.04, 0, 0.38, -0.32],
      [0.05, 0.74, 0.62, -1.11, 0.37, 0],
      [0.05, 0.74, 0.62, 1.11, 0.37, 0],
      [0.38, 0.07, 0.36, -0.69, 0.37, 0.67],
      [0.38, 0.07, 0.36, 0.65, 0.37, 0.67],
      [0.38, 0.38, 0.04, -0.69, 0.58, 0.83],
      [0.38, 0.38, 0.04, 0.65, 0.58, 0.83],
    ]);
    // Dual broadcast monitors, gooseneck mics, and tripod camera body
    boxes(equipment, [
      [0.44, 0.28, 0.04, -0.45, 0.94, -0.05],
      [0.41, 0.03, 0.25, -0.45, 0.815, 0.06],
      [0.44, 0.28, 0.04, 0.14, 0.94, -0.05],
      [0.41, 0.03, 0.25, 0.14, 0.815, 0.06],
      // Broadcast camera head + lens hood + pedestal
      [0.24, 0.16, 0.25, 0.72, 1.11, 0.3],
      [0.14, 0.14, 0.26, 0.72, 1.11, 0.1],
      [0.05, 0.2, 0.05, 0.72, 0.92, 0.34],
      // Gooseneck mic bases
      [0.08, 0.025, 0.08, -0.85, 0.81, -0.02],
      [0.015, 0.24, 0.015, -0.85, 0.94, -0.04],
    ]);
    // Live broadcast telemetry screens (both monitors)
    const screenGeos = [
      new THREE.PlaneGeometry(0.4, 0.24).translate(-0.45, 0.94, -0.028),
      new THREE.PlaneGeometry(0.4, 0.24).translate(0.14, 0.94, -0.028),
    ];
    table.add(new THREE.Mesh(mergeGeometries(screenGeos)!, screens));
    for (const g of screenGeos) g.dispose();
    // Red broadcast camera tally light
    const tally = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.022, 0.022), tallyMat);
    tally.position.set(0.72, 1.2, 0.22);
    table.add(tally);
    // Classic brass timekeeper ring bell on a dark wood plinth
    const bellParts = [
      new THREE.SphereGeometry(0.105, 18, 12, 0, Math.PI * 2, 0, Math.PI / 2).translate(-0.92, 0.825, 0.08),
      new THREE.CylinderGeometry(0.016, 0.016, 0.035, 10).translate(-0.92, 0.935, 0.08),
    ];
    table.add(new THREE.Mesh(mergeGeometries(bellParts)!, brass));
    for (const bp of bellParts) bp.dispose();
    for (const side of [0, 1, 2, 3]) {
      const desk = table.clone();
      const angle = side * Math.PI * 0.5;
      desk.rotation.y = angle;
      desk.position.set(Math.sin(angle) * 4.7, -PLATFORM_H - 0.1, Math.cos(angle) * 4.7);
      this.group.add(desk);
      for (const localX of [-0.69, 0.65]) {
        const person = new THREE.Vector3(localX, 0, 0.67)
          .applyAxisAngle(new THREE.Vector3(0, 1, 0), angle)
          .add(desk.position);
        if (side !== 0) {
          this.ringsidePeople.push({
            x: person.x,
            y: -PLATFORM_H - 0.1 + 0.45,
            z: person.z,
            yaw: angle + Math.PI,
            pose: 'seated',
          });
        }
      }
    }
    const floorY = -PLATFORM_H - 0.1;
    for (const x of [-1.45, 0, 1.45]) {
      const person = { x, y: floorY + 0.26, z: RING_HALF + 0.82, yaw: Math.PI, pose: 'camera' as const };
      this.photographers.push(person);
      this.ringsidePeople.push(person);
    }
    for (const z of [-1.25, 1.25]) {
      const person = { x: RING_HALF + 0.82, y: floorY + 0.26, z, yaw: -Math.PI / 2, pose: 'camera' as const };
      this.photographers.push(person);
      this.ringsidePeople.push(person);
    }
  }

  addPhotographerProps(): void {
    if (!this.photographers.length) return;
    const bodyParts: THREE.BufferGeometry[] = [];
    const flashParts: THREE.BufferGeometry[] = [];
    for (const person of this.photographers) {
      const rotation = new THREE.Matrix4().makeRotationY(person.yaw);
      const place = (geometry: THREE.BufferGeometry, y: number, z: number) => {
        geometry.translate(0, y, z).applyMatrix4(rotation).translate(person.x, person.y, person.z);
        return geometry;
      };
      bodyParts.push(
        place(new THREE.BoxGeometry(0.15, 0.1, 0.14), 0.91, 0.17),
        place(new THREE.CylinderGeometry(0.036, 0.036, 0.08, 10).rotateX(Math.PI / 2), 0.91, 0.27),
      );
      flashParts.push(
        place(new THREE.CylinderGeometry(0.025, 0.025, 0.006, 10).rotateX(Math.PI / 2), 0.91, 0.314),
      );
    }
    const body = new THREE.Mesh(
      mergeGeometries(bodyParts)!,
      new THREE.MeshStandardMaterial({ color: 0x11141a, roughness: 0.38, metalness: 0.5 }),
    );
    body.castShadow = false;
    this.group.add(body);
    for (const part of bodyParts) part.dispose();
    const lensMaterial = new THREE.MeshBasicNodeMaterial();
    lensMaterial.colorNode = vec3(this.flashBurst.mul(14).add(0.025));
    lensMaterial.toneMapped = false;
    const lens = new THREE.Mesh(mergeGeometries(flashParts)!, lensMaterial);
    lens.castShadow = false;
    this.emitters.push(lens);
    this.group.add(lens);
    for (const part of flashParts) part.dispose();
  }

  private buildLights(): void {
    const s = this.scene;
    // Deep moody arena ambient fill so the ring blazes while the crowd recedes into rich darkness.
    s.add(new THREE.HemisphereLight(0x283452, 0x07060b, 0.035));

    // Light rig: dark anodized structural steel box truss over the ring (catches specular highlights).
    const trussMat = new THREE.MeshStandardMaterial({
      color: 0x1b1f29,
      metalness: 0.85,
      roughness: 0.34,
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
      for (const z of [-0.17, 0.17]) {
        for (const y of [-0.22, 0.22]) {
          truss.push(new THREE.BoxGeometry(7.45, 0.068, 0.068).translate(0, y, z).applyMatrix4(matrix));
        }
        for (let n = 0; n < 14; n++) {
          const x = -3.55 + n * 0.51;
          const y = n % 2 ? -0.21 : 0.21;
          truss.push(
            rail(new THREE.Vector3(x, y, z), new THREE.Vector3(x + 0.51, -y, z), 0.036).applyMatrix4(matrix),
          );
          if (z > 0 && n % 2 === 0) {
            // Overhead high-CRI LED broadcast light bar modules mounted under the truss
            truss.push(
              new THREE.BoxGeometry(0.32, 0.08, 0.14).translate(x + 0.255, -0.26, 0).applyMatrix4(matrix),
            );
            bulbs.push(
              new THREE.BoxGeometry(0.26, 0.025, 0.09).translate(x + 0.255, -0.305, 0).applyMatrix4(matrix),
            );
          }
        }
      }
    }
    // Internal diagonal overhead truss cross-beams supporting the center spotlights
    for (const [x0, z0, x1, z1] of [
      [-3.5, 0, 3.5, 0],
      [0, -3.5, 0, 3.5],
    ] as const) {
      truss.push(rail(new THREE.Vector3(x0, 6.35, z0), new THREE.Vector3(x1, 6.35, z1), 0.1));
    }
    s.add(new THREE.Mesh(mergeGeometries(truss)!, trussMat));
    const bulbMesh = new THREE.Mesh(
      mergeGeometries(bulbs)!,
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0xfff1dc).multiplyScalar(3.2),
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
    // Smooth Fresnel edge falloff & vertical attenuation so beams read as crisp atmospheric shafts.
    const viewDir = cameraPosition.sub(positionWorld).normalize();
    const edge = normalWorld.dot(viewDir).abs().pow(3.6);
    const along = uv().y;
    coneMat.colorNode = color(0xfff4e2);
    coneMat.opacityNode = edge.mul(along.pow(1.45)).mul(0.038);

    const fixtureGeo = new THREE.CylinderGeometry(0.16, 0.24, 0.38, 24);
    const fixtureMat = new THREE.MeshStandardMaterial({ color: 0x0d1016, metalness: 0.85, roughness: 0.34 });
    const lensMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff5e4).multiplyScalar(4.2) });

    // Tighter, higher-contrast broadcast overhead spotlight array focused strictly on the ring canvas.
    const spots: Array<[number, number, number, boolean]> = [
      [0, 6.0, 0.55, true],
      [2.1, 6.0, 2.1, false],
      [-2.1, 6.0, 2.1, false],
      [2.1, 6.0, -2.1, false],
      [-2.1, 6.0, -2.1, true],
    ];
    for (const [x, y, z, shadow] of spots) {
      const L = new THREE.SpotLight(0xfff5e8, shadow ? 225 : 58, 13.5, 0.44, 0.52, 1.85);
      L.position.set(x, y, z);
      L.target.position.set(x * 0.22, 0, z * 0.22);
      if (shadow) {
        L.castShadow = true;
        L.shadow.mapSize.set(2048, 2048);
        L.shadow.bias = -0.00018;
        L.shadow.normalBias = 0.018;
        L.shadow.radius = 3.5;
        L.shadow.camera.near = 2.6;
        L.shadow.camera.far = 10.5;
        this.keyLights.push(L);
      }
      s.add(L, L.target);
      const f = new THREE.Mesh(fixtureGeo, fixtureMat);
      f.position.set(x, y + 0.05, z);
      s.add(f);
      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.16, 24), lensMat);
      lens.position.set(x, y - 0.141, z);
      lens.rotation.x = Math.PI / 2;
      this.emitters.push(lens);
      s.add(lens);
      // Volumetric cone.
      const dir = L.target.position.clone().sub(L.position);
      const len = dir.length();
      const cone = new THREE.Mesh(
        new THREE.CylinderGeometry(0.15, Math.tan(0.44) * len * 0.88, len, 32, 1, true),
        coneMat,
      );
      cone.position.copy(L.position).addScaledVector(dir, 0.5);
      cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir.normalize());
      cone.renderOrder = 10;
      this.lightCones.push(cone);
      s.add(cone);
    }

    // Tighter sculptural rim lights to carve fighters out from the dark arena without washing out the crowd.
    const rimA = new THREE.SpotLight(0x7ca4ff, 155, 15.5, 0.44, 0.72, 1.85);
    rimA.position.set(-6.4, 3.9, -5.6);
    rimA.target.position.set(0, 1.35, 0);
    const rimB = new THREE.SpotLight(0xffa474, 128, 15.5, 0.44, 0.72, 1.85);
    rimB.position.set(6.4, 3.9, -5.6);
    rimB.target.position.set(0, 1.35, 0);
    s.add(rimA, rimA.target, rimB, rimB.target);
  }

  private buildSeatingAndCrowd(): void {
    // Stepped seating banks on all four sides.
    // Upholstered banks in a scanned wool weave (world-space box UVs, one tile per 0.6 m).
    const seatMat = new THREE.MeshStandardNodeMaterial({
      color: 0x231820,
      roughness: 1,
      roughnessMap: photoTexture('fabric031_rough'),
      normalMap: photoTexture('fabric031_nor_gl'),
      normalScale: new THREE.Vector2(0.9, 0.9),
    });
    this.outsideMaterials.push(seatMat);
    const rows = STANDS.rows;
    const seats: THREE.BufferGeometry[] = [];
    for (let side = 0; side < 4; side++) {
      const a = (side * Math.PI) / 2;
      for (let r = 0; r < rows; r++) {
        const d = STANDS.dist(r);
        const h = STANDS.seat(r) + PLATFORM_H;
        seats.push(
          new THREE.BoxGeometry(2 * d + 2, h, 0.9)
            .rotateY(a)
            .translate(Math.sin(a) * d, -PLATFORM_H + h / 2, Math.cos(a) * d),
        );
      }
    }

    this.group.add(new THREE.Mesh(boxProjectUVs(mergeGeometries(seats)!, 0.6), seatMat));
    for (const g of seats) g.dispose();

    this.crowd = new Crowd(this.group, STANDS, this.excitement);

    const m = new THREE.Matrix4();
    const rng = (() => {
      let s = 7;
      return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
    })();
    // Camera flashes: tiny emissive quads that pop randomly; bloom turns them into sparkles.
    const flashGeo = new THREE.SphereGeometry(0.03, 6, 4);
    const flashMat = new THREE.MeshBasicNodeMaterial();
    const slot = floor(time.mul(float(7)).add(hash(instanceIndex).mul(100)));
    const pop = step(
      float(0.985).sub(this.excitement.mul(0.03)).sub(this.flashBurst.mul(0.05)),
      hash(slot.add(instanceIndex.mul(13))),
    );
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
    const floorMat = new THREE.MeshStandardNodeMaterial({
      map: photoTexture('hangar_concrete_floor_diff', true, 7),
      color: 0x4c4e58,
      roughness: 0.62,
      roughnessMap: photoTexture('hangar_concrete_floor_rough', false, 7),
      normalMap: photoTexture('hangar_concrete_floor_nor_gl', false, 7),
      normalScale: new THREE.Vector2(0.55, 0.55),
      metalness: 0.06,
    });
    this.outsideMaterials.push(floorMat);
    const fl = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), floorMat);
    fl.rotation.x = -Math.PI / 2;
    fl.position.y = -PLATFORM_H - 0.1;
    fl.receiveShadow = true;
    this.group.add(fl);

    // Glowing LED ribbon boards around the first row.
    const led = bannerTexture('COUCH ARENA|★|FIGHT NIGHT|★', '#1a0610', '#ff3b5c', 2048, 128);
    led.wrapS = THREE.RepeatWrapping;
    led.repeat.set(3, 1);
    led.needsUpdate = true;
    this.ledBoardTexture = led;
    const ledMat = new THREE.MeshBasicNodeMaterial();
    ledMat.colorNode = mix(vec3(0.02), vec3(1.6, 0.5, 0.6), float(1)).mul(vec3(1).mul(float(0.9)));
    const ledGroup = new THREE.Group();
    for (let side = 0; side < 4; side++) {
      const a = (side * Math.PI) / 2;
      const mat = new THREE.MeshBasicMaterial({ map: led, color: new THREE.Color(2.2, 2.2, 2.2) });
      this.ledBoards.push(mat);
      const board = new THREE.Mesh(new THREE.PlaneGeometry(12, 0.5), mat);
      board.position.set(Math.sin(a) * 5.7, -PLATFORM_H + 0.3, Math.cos(a) * 5.7);
      board.rotation.y = a + Math.PI;
      ledGroup.add(board);
    }
    freezeStaticTransforms(ledGroup);
    this.group.add(ledGroup);
    this.tieredArenaGroups.push(ledGroup);
    ledMat.dispose();
  }

  private buildBowlEnclosure(): void {
    const bowl = buildArenaBowl(PLATFORM_H, this.outsideMaterials, this.emitters);
    this.upperRibbonTexture = bowl.upperRibbonTexture;
    this.searchlights.push(...bowl.searchlights);
    freezeStaticTransforms(bowl.group);
    this.group.add(bowl.group);
    this.tieredArenaGroups.push(bowl.group);
  }

  private buildWalkoutTunnel(): void {
    const stage = buildWalkoutStage(-PLATFORM_H - 0.1, this.emitters, this.outsideMaterials);
    this.tunnelHazeMaterial = stage.tunnelHazeMaterial;
    freezeStaticTransforms(stage.group);
    this.group.add(stage.group);
    this.tieredArenaGroups.push(stage.group);
  }

  private buildVideoBoard(): void {
    const board = new THREE.Group();
    board.position.set(0, 7.42, 0);
    const housingMat = new THREE.MeshStandardMaterial({ color: 0x161922, roughness: 0.42, metalness: 0.78 });
    const housingParts = [
      new THREE.BoxGeometry(3.12, 1.32, 3.12),
      // Upper & lower architectural halo collars
      new THREE.BoxGeometry(3.36, 0.14, 3.36).translate(0, 0.73, 0),
      new THREE.BoxGeometry(3.26, 0.1, 3.26).translate(0, -0.71, 0),
    ];
    board.add(new THREE.Mesh(mergeGeometries(housingParts)!, housingMat));
    for (const part of housingParts) part.dispose();

    // Glowing gold/amber upper & lower LED accent rings around the jumbotron halo
    const ringTrimParts = [
      new THREE.BoxGeometry(3.4, 0.04, 3.4).translate(0, 0.66, 0),
      new THREE.BoxGeometry(3.3, 0.035, 3.3).translate(0, -0.66, 0),
    ];
    const ringTrim = new THREE.Mesh(
      mergeGeometries(ringTrimParts)!,
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0xeab563).multiplyScalar(1.9) }),
    );
    this.emitters.push(ringTrim);
    board.add(ringTrim);
    for (const part of ringTrimParts) part.dispose();

    this.boardCanvas = document.createElement('canvas');
    this.boardCanvas.width = 512;
    this.boardCanvas.height = 192;
    this.boardContext = this.boardCanvas.getContext('2d')!;
    this.boardTexture = new THREE.CanvasTexture(this.boardCanvas);
    this.boardTexture.colorSpace = THREE.SRGBColorSpace;
    this.boardGridTexture = ledPixelGridTexture();
    const glass = new THREE.MeshBasicMaterial({
      map: this.boardTexture,
      color: new THREE.Color(1.45, 1.45, 1.45),
      toneMapped: false,
    });
    const screenParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      const screen = new THREE.PlaneGeometry(2.94, 1.06);
      screen.rotateY(a);
      screen.translate(Math.sin(a) * 1.568, 0, Math.cos(a) * 1.568);
      screenParts.push(screen);
    }
    const screenGeometry = mergeGeometries(screenParts, false)!;
    for (const part of screenParts) part.dispose();
    const screen = new THREE.Mesh(screenGeometry, glass);
    board.add(screen);
    this.boardScreens.push(screen);
    const glow = new THREE.PointLight(0x7caaff, 4.5, 14, 1.6);
    glow.position.y = -0.15;
    board.add(glow);
    this.boardGlow = glow;
    this.emitters.push(glow);
    freezeStaticTransforms(board);
    this.group.add(board);
    this.tieredArenaGroups.push(board);
    this.drawVideoBoard(0, 0);
  }

  private installBoardPortraitMaterial(): void {
    if (!this.boardTexture || !this.boardGridTexture || this.portraitTargets.length < 2) return;
    const material = new THREE.MeshBasicNodeMaterial({ toneMapped: false });
    const screenUv = uv();
    const base = texture(this.boardTexture, screenUv);
    const grid = texture(this.boardGridTexture, screenUv.mul(vec2(48, 18)));
    const portraitUv = vec2(screenUv.x.sub(0.44).div(0.12), float(1).sub(screenUv.y.sub(0.16).div(0.68)));
    const red = texture(this.portraitTargets[0]!.texture, portraitUv);
    const blue = texture(this.portraitTargets[1]!.texture, portraitUv);
    const portrait = mix(red.rgb, blue.rgb, this.boardPortraitIndex);
    const inCard = step(float(0.44), screenUv.x)
      .mul(step(screenUv.x, float(0.56)))
      .mul(step(float(0.16), screenUv.y))
      .mul(step(screenUv.y, float(0.84)))
      .mul(this.boardPortraitMode);
    material.colorNode = mix(base.rgb, portrait, inCard).mul(float(1).sub(grid.a.mul(0.26)));
    for (const screen of this.boardScreens) screen.material = material;
  }

  private drawVideoBoard(mode: number, portraitIndex: number): void {
    const ctx = this.boardContext;
    const textureMap = this.boardTexture;
    if (!ctx || !textureMap) return;
    const w = this.boardCanvas!.width;
    const h = this.boardCanvas!.height;
    const gradient = ctx.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, '#1d2436');
    gradient.addColorStop(0.52, mode === 2 ? '#28131b' : '#101521');
    gradient.addColorStop(1, '#07090e');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = mode === 2 ? '#ff8c5a' : '#76aaff';
    ctx.fillRect(0, 0, w, 6);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    if (mode === 0) {
      ctx.fillStyle = '#ffe2b4';
      ctx.font = '900 24px "Arial Black", Impact, sans-serif';
      ctx.fillText('MAIN EVENT', w / 2, 22);
      ctx.font = '900 24px "Arial Black", Impact, sans-serif';
      ctx.fillStyle = portraitIndex === 0 ? '#f2b483' : '#d7d9e0';
      ctx.fillText('VOLKOV', 111, 100);
      ctx.fillStyle = portraitIndex === 1 ? '#8db8ff' : '#d7d9e0';
      ctx.fillText('REYES', 401, 100);
      ctx.fillStyle = '#aeb5c4';
      ctx.font = '700 15px Arial, sans-serif';
      ctx.fillText('14-0  ·  11 KO', 111, 129);
      ctx.fillText('12-1  ·  8 KO', 401, 129);
      ctx.fillStyle = '#ffe2b4';
      ctx.font = '700 14px Arial, sans-serif';
      ctx.fillText('FIGHT NIGHT', w / 2, 177);
    } else if (mode === 1) {
      const remaining = Math.max(0, 180 - Math.floor(this.boardElapsed));
      const clock = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
      ctx.fillStyle = '#f0e6d2';
      ctx.font = '900 50px "Arial Black", Impact, sans-serif';
      ctx.fillText('ROUND 2', w / 2, 72);
      ctx.fillStyle = '#ffdfac';
      ctx.font = '900 76px "Arial Black", Impact, sans-serif';
      ctx.fillText(clock, w / 2, 151);
    } else {
      const sponsors = ['VOLTWAVE', 'KESTREL', 'COUCH ARENA'];
      const sponsor = sponsors[Math.floor(this.boardElapsed / 2) % sponsors.length]!;
      ctx.fillStyle = '#f1e9d9';
      ctx.font = '900 43px "Arial Black", Impact, sans-serif';
      ctx.fillText(sponsor, w / 2, 100);
      ctx.fillStyle = '#ff9a62';
      ctx.font = '700 16px Arial, sans-serif';
      ctx.fillText('OFFICIAL FIGHT NIGHT PARTNER', w / 2, 151);
    }
    textureMap.needsUpdate = true;
  }

  private updateVideoBoard(dt: number): void {
    if (!this.boardTexture) return;
    this.boardElapsed += dt;
    const second = Math.floor(this.boardElapsed);
    if (second === this.boardLastSecond) return;
    this.boardLastSecond = second;
    const mode = Math.floor(this.boardElapsed / 6) % 3;
    const portraitIndex = Math.floor(this.boardElapsed / 3) % 2;
    const remaining = Math.max(0, 180 - Math.floor(this.boardElapsed));
    const sponsorIndex = Math.floor(this.boardElapsed / 2) % 3;
    const displayState =
      mode === 0 ? `0:${portraitIndex}` : mode === 1 ? `1:${remaining}` : `2:${sponsorIndex}`;
    if (displayState === this.boardDisplayState) return;
    this.boardDisplayState = displayState;
    const portraitMode = mode === 0 ? 1 : 0;
    if (this.boardPortraitMode.value !== portraitMode) this.boardPortraitMode.value = portraitMode;
    if (portraitMode && this.boardPortraitIndex.value !== portraitIndex) {
      this.boardPortraitIndex.value = portraitIndex;
    }
    this.drawVideoBoard(mode, portraitIndex);
  }

  setTier(tier: QualityTier): void {
    if (tier === this.tier) return;
    this.tier = tier;
    for (const group of this.tieredArenaGroups) group.visible = tier !== 'low';
    this.floorReflections.visible = tier !== 'low';
    this.crowd.setTier(tier);
    if (this.boardGlow) this.boardGlow.visible = tier !== 'low';
    for (const [index, cone] of this.lightCones.entries()) {
      cone.visible = tier === 'ultra' || tier === 'high' || (tier === 'medium' && index === 0);
    }
    for (const beam of this.searchlights) {
      beam.visible = tier === 'ultra' || tier === 'high';
    }
  }

  /**
   * Staggered shadow maps: the two key lights re-render their 2048² maps on alternate frames (the
   * first frame renders both). Halves the per-frame shadow cost; a one-frame lag on one of two
   * overlapping shadows is not visible at game frame rates.
   */
  prepareShadows(): void {
    const n = this.keyLights.length;
    for (const [i, light] of this.keyLights.entries()) {
      light.shadow.autoUpdate = false;
      if (this.shadowTurn === 0 || i === this.shadowTurn % n) light.shadow.needsUpdate = true;
    }
    this.shadowTurn++;
  }

  /** A landed punch: the crowd jumps, the LED boards strobe and camera flashes go off. */
  react(strength: number): void {
    this.crowd.react(strength);
    this.referee?.react(strength);
    this.bounce.hit(strength);
  }

  calmCrowd(): void {
    this.crowd.calm();
  }

  update(dt: number, excitementTarget: number): void {
    this.excitement.value += (excitementTarget - this.excitement.value) * Math.min(1, dt * 1.5);
    this.crowd.update(dt);
    this.updateReferee(dt);
    this.updateVideoBoard(dt);
    if (this.tunnelHazeMaterial) {
      this.tunnelHazeMaterial.opacity = 0.14 + Math.sin(this.boardElapsed * 0.9) * 0.02;
    }
    const { bounce } = this;
    bounce.update(dt, this.excitement.value);
    this.flashBurst.value = bounce.flash;
    for (const [side, board] of this.ledBoards.entries()) {
      const brightness = 2.2 * bounce.ledBrightness[side]!;
      if (board.color.r !== brightness) board.color.setScalar(brightness);
    }
    if (this.ledBoardTexture) {
      this.ledBoardTexture.offset.x = (this.ledBoardTexture.offset.x + dt * 0.04) % 1;
    }
    if (this.upperRibbonTexture) {
      this.upperRibbonTexture.offset.x = (this.upperRibbonTexture.offset.x - dt * 0.015 + 1) % 1;
    }
  }
}

function freezeStaticTransforms(root: THREE.Object3D): void {
  root.traverse((object) => {
    object.updateMatrix();
    object.matrixAutoUpdate = false;
  });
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
