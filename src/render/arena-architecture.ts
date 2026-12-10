/**
 * Championship arena bowl architecture and broadcast walkout entrance stage.
 *
 * Keeps all static structural geometry tightly merged into a handful of draw calls so the arena feels
 * like a 20,000-seat championship venue (upper deck, luxury suites, 360° upper LED ribbon, roof trusses,
 * rigging cables, sweeping searchlights, and a multi-screen walkout stage) without hurting frame rate.
 */
import * as THREE from 'three/webgpu';
import { cameraPosition, color, normalWorld, positionWorld, sin, time, uv } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  bannerTexture,
  hazeSpriteTexture,
  ledPixelGridTexture,
  photoTexture,
  stageScreenTexture,
  suiteWallTexture,
} from './textures';

export interface ArenaBowlResult {
  group: THREE.Group;
  upperRibbonTexture: THREE.Texture;
  searchlights: THREE.Mesh[];
}

export interface WalkoutStageResult {
  group: THREE.Group;
  tunnelHazeMaterial: THREE.MeshBasicMaterial;
}

function railGeometry(a: THREE.Vector3, b: THREE.Vector3, width: number): THREE.BufferGeometry {
  const d = b.clone().sub(a);
  const geo = new THREE.BoxGeometry(width, d.length(), width);
  geo.applyQuaternion(
    new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()),
  );
  geo.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  return geo;
}

/**
 * Builds the upper arena enclosure: concourse wall, luxury suite row, mezzanine fascia with 360° LED
 * ribbon, upper-deck bowl silhouette, roof span trusses, catwalk ring, suspension rigging cables, and
 * sweeping volumetric searchlight beams.
 */
export function buildArenaBowl(
  platformH: number,
  outsideMaterials: THREE.NodeMaterial[],
  emitters: THREE.Object3D[],
): ArenaBowlResult {
  const group = new THREE.Group();
  const concreteParts: THREE.BufferGeometry[] = [];
  const steelParts: THREE.BufferGeometry[] = [];
  const cableParts: THREE.BufferGeometry[] = [];
  const suiteParts: THREE.BufferGeometry[] = [];
  const ribbonParts: THREE.BufferGeometry[] = [];
  const accentLedParts: THREE.BufferGeometry[] = [];
  const stepLightParts: THREE.BufferGeometry[] = [];
  const catwalkLampParts: THREE.BufferGeometry[] = [];

  const lowerTopY = -platformH + 0.45 + 14 * 0.42; // ~5.23m
  const bowlDist = 19.2;
  const sideSpan = bowlDist * 2 + 1.2;

  for (let side = 0; side < 4; side++) {
    const a = (side * Math.PI) / 2;
    const rot = new THREE.Matrix4().makeRotationY(a);

    // 1. Rear concourse retaining wall behind the lower bowl (with vomitory pilasters)
    const wall = new THREE.BoxGeometry(sideSpan, 1.5, 0.5)
      .translate(0, lowerTopY + 0.55, bowlDist + 0.25)
      .applyMatrix4(rot);
    concreteParts.push(wall);

    // Architectural concrete pilasters & vomitory portals along the concourse
    for (const x of [-12.5, -6.2, 0, 6.2, 12.5]) {
      concreteParts.push(
        new THREE.BoxGeometry(0.65, 10.6, 0.85)
          .translate(x, lowerTopY + 5.2, bowlDist + 0.15)
          .applyMatrix4(rot),
      );
    }

    // Subtle warm aisle stair step lights running up the lower bowl (4 aisles per side)
    for (const aisleX of [-9.2, -3.1, 3.1, 9.2]) {
      for (let r = 1; r < 14; r += 2) {
        const d = 6.2 + r * 0.9 - 0.44;
        const y = -platformH + 0.45 + r * 0.42 + 0.08;
        // Skip aisle lights that would intersect the walkout tunnel on the -X side (side === 3)
        if (side === 3 && Math.abs(aisleX) < 3.5) continue;
        stepLightParts.push(
          new THREE.BoxGeometry(0.18, 0.035, 0.03).translate(aisleX, y, d).applyMatrix4(rot),
        );
      }
    }

    // 2. Luxury suite / skybox glass row (y: 6.1 -> 8.2)
    const suitePlane = new THREE.PlaneGeometry(sideSpan - 0.8, 2.15);
    suitePlane.rotateY(Math.PI);
    suitePlane.translate(0, lowerTopY + 2.05, bowlDist - 0.05);
    suitePlane.applyMatrix4(rot);
    suiteParts.push(suitePlane);

    // 3. Mezzanine overhang fascia + 360° Upper-Tier LED Ribbon Board
    const fasciaDist = bowlDist - 0.7;
    const fasciaY = lowerTopY + 3.45;
    concreteParts.push(
      new THREE.BoxGeometry(sideSpan - 0.6, 1.12, 0.6)
        .translate(0, fasciaY, fasciaDist + 0.3)
        .applyMatrix4(rot),
    );
    const ribbon = new THREE.PlaneGeometry(sideSpan - 1.2, 0.56);
    ribbon.rotateY(Math.PI);
    ribbon.translate(0, fasciaY, fasciaDist - 0.02);
    ribbon.applyMatrix4(rot);
    ribbonParts.push(ribbon);

    // Thin gold/amber architectural trim strip beneath the upper fascia
    accentLedParts.push(
      new THREE.BoxGeometry(sideSpan - 1.2, 0.045, 0.04)
        .translate(0, fasciaY - 0.46, fasciaDist - 0.03)
        .applyMatrix4(rot),
    );

    // 4. Upper-deck stepped bowl rising into the dark roof
    for (let u = 0; u < 8; u++) {
      const ud = fasciaDist + 0.7 + u * 0.92;
      const uy = fasciaY + 0.65 + u * 0.64;
      concreteParts.push(
        new THREE.BoxGeometry(ud * 2 + 1.4, 0.66, 0.92).translate(0, uy, ud).applyMatrix4(rot),
      );
    }

    // 5. Outer upper arena perimeter wall up to roof
    concreteParts.push(new THREE.BoxGeometry(56, 5.5, 0.6).translate(0, 15.8, 26.8).applyMatrix4(rot));

    // 6. Perimeter catwalk steel beam & subtle catwalk work lights
    const catDist = 14.5;
    const catY = 14.2;
    steelParts.push(
      new THREE.BoxGeometry(catDist * 2 + 0.6, 0.36, 0.48).translate(0, catY, catDist).applyMatrix4(rot),
    );
    for (const lx of [-10, -5, 0, 5, 10]) {
      catwalkLampParts.push(
        new THREE.BoxGeometry(0.28, 0.08, 0.14).translate(lx, catY - 0.22, catDist - 0.18).applyMatrix4(rot),
      );
    }
  }

  // 7. Overhead structural steel roof trusses spanning X and Z at y = 16.2m
  const roofY = 16.2;
  for (const offset of [-14, -7, 0, 7, 14]) {
    // Primary chord beams along X
    steelParts.push(new THREE.BoxGeometry(52, 0.28, 0.24).translate(0, roofY, offset));
    steelParts.push(new THREE.BoxGeometry(52, 0.22, 0.22).translate(0, roofY + 1.1, offset));
    // Web diagonals
    for (let x = -22; x < 22; x += 4.4) {
      steelParts.push(
        railGeometry(
          new THREE.Vector3(x, roofY, offset),
          new THREE.Vector3(x + 2.2, roofY + 1.1, offset),
          0.11,
        ),
        railGeometry(
          new THREE.Vector3(x + 2.2, roofY + 1.1, offset),
          new THREE.Vector3(x + 4.4, roofY, offset),
          0.11,
        ),
      );
    }
    // Secondary purlins along Z
    steelParts.push(new THREE.BoxGeometry(0.2, 0.24, 52).translate(offset, roofY + 0.55, 0));
  }

  // Dark acoustic ceiling deck above roof trusses (seals the arena from black void)
  concreteParts.push(new THREE.BoxGeometry(58, 0.3, 58).translate(0, roofY + 1.5, 0));

  // 8. Steel suspension rigging cables from roof trusses down to overhead light rig & jumbotron
  for (const [cx, cz] of [
    [-3.55, -3.55],
    [3.55, -3.55],
    [-3.55, 3.55],
    [3.55, 3.55],
    [0, -3.55],
    [0, 3.55],
    [-3.55, 0],
    [3.55, 0],
  ] as const) {
    cableParts.push(railGeometry(new THREE.Vector3(cx, 6.56, cz), new THREE.Vector3(cx, roofY, cz), 0.032));
  }
  for (const [jx, jz] of [
    [-1.4, -1.4],
    [1.4, -1.4],
    [-1.4, 1.4],
    [1.4, 1.4],
  ] as const) {
    cableParts.push(railGeometry(new THREE.Vector3(jx, 8.1, jz), new THREE.Vector3(jx, roofY, jz), 0.042));
  }

  // Assemble merged meshes
  const concreteMat = new THREE.MeshStandardNodeMaterial({
    color: 0x121622,
    emissive: 0x0b101d,
    emissiveIntensity: 0.55,
    roughness: 0.9,
    metalness: 0.08,
  });
  outsideMaterials.push(concreteMat);
  const concreteMesh = new THREE.Mesh(mergeGeometries(concreteParts)!, concreteMat);
  group.add(concreteMesh);
  for (const g of concreteParts) g.dispose();

  const steelMat = new THREE.MeshStandardNodeMaterial({
    color: 0x1e2432,
    emissive: 0x12192b,
    emissiveIntensity: 0.65,
    roughness: 0.4,
    metalness: 0.78,
  });
  outsideMaterials.push(steelMat);
  const steelMesh = new THREE.Mesh(mergeGeometries(steelParts)!, steelMat);
  group.add(steelMesh);
  for (const g of steelParts) g.dispose();

  const cableMat = new THREE.MeshStandardNodeMaterial({
    color: 0x383e4a,
    roughness: 0.35,
    metalness: 0.9,
  });
  outsideMaterials.push(cableMat);
  const cableMesh = new THREE.Mesh(mergeGeometries(cableParts)!, cableMat);
  group.add(cableMesh);
  for (const g of cableParts) g.dispose();

  const suiteTex = suiteWallTexture();
  suiteTex.repeat.set(3, 1);
  const suiteMat = new THREE.MeshBasicMaterial({
    map: suiteTex,
    color: new THREE.Color(0.92, 0.92, 0.96),
  });
  const suiteMesh = new THREE.Mesh(mergeGeometries(suiteParts)!, suiteMat);
  group.add(suiteMesh);
  for (const g of suiteParts) g.dispose();

  const upperRibbonTexture = bannerTexture(
    'COUCH ARENA|★|WORLD CHAMPIONSHIP BOXING|★|FIGHT NIGHT LIVE|★',
    '#0e1528',
    '#f0d69c',
    2048,
    128,
  );
  upperRibbonTexture.wrapS = THREE.RepeatWrapping;
  upperRibbonTexture.repeat.set(4, 1);
  const ribbonMat = new THREE.MeshBasicMaterial({
    map: upperRibbonTexture,
    color: new THREE.Color(1.25, 1.2, 1.15),
  });
  const ribbonMesh = new THREE.Mesh(mergeGeometries(ribbonParts)!, ribbonMat);
  emitters.push(ribbonMesh);
  group.add(ribbonMesh);
  for (const g of ribbonParts) g.dispose();

  const accentMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0xdba255).multiplyScalar(1.35),
  });
  const accentMesh = new THREE.Mesh(mergeGeometries(accentLedParts)!, accentMat);
  emitters.push(accentMesh);
  group.add(accentMesh);
  for (const g of accentLedParts) g.dispose();

  const stepMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0xffb86c).multiplyScalar(1.5),
  });
  const stepMesh = new THREE.Mesh(mergeGeometries(stepLightParts)!, stepMat);
  emitters.push(stepMesh);
  group.add(stepMesh);
  for (const g of stepLightParts) g.dispose();

  const lampMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0xd8e8ff).multiplyScalar(2.6),
  });
  const lampMesh = new THREE.Mesh(mergeGeometries(catwalkLampParts)!, lampMat);
  emitters.push(lampMesh);
  group.add(lampMesh);
  for (const g of catwalkLampParts) g.dispose();

  // 9. Sweeping atmospheric searchlight beams from the upper catwalk (Undisputed-style arena scale)
  const searchlights: THREE.Mesh[] = [];
  const beamMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  const viewDir = cameraPosition.sub(positionWorld).normalize();
  const edgeFade = normalWorld.dot(viewDir).abs().pow(3.2);
  const axial = uv().y;
  const dust = sin(positionWorld.y.mul(1.6).sub(time.mul(0.25)))
    .mul(0.12)
    .add(0.88);
  beamMat.colorNode = color(0xcbe0ff);
  beamMat.opacityNode = edgeFade.mul(axial.pow(1.5)).mul(dust).mul(0.052);

  const beamOrigins: Array<[THREE.Vector3, THREE.Vector3]> = [
    [new THREE.Vector3(-13.5, 14.0, -13.5), new THREE.Vector3(-7.5, 1.5, -8.5)],
    [new THREE.Vector3(13.5, 14.0, -13.5), new THREE.Vector3(7.5, 1.5, -8.5)],
    [new THREE.Vector3(-13.5, 14.0, 13.5), new THREE.Vector3(-8.5, 1.5, 7.5)],
    [new THREE.Vector3(13.5, 14.0, 13.5), new THREE.Vector3(8.5, 1.5, 7.5)],
    [new THREE.Vector3(-13.5, 14.0, -4.5), new THREE.Vector3(-9.5, 2.0, -1.5)],
    [new THREE.Vector3(-13.5, 14.0, 4.5), new THREE.Vector3(-9.5, 2.0, 1.5)],
    [new THREE.Vector3(13.5, 14.0, -4.5), new THREE.Vector3(9.0, 2.0, -2.0)],
    [new THREE.Vector3(13.5, 14.0, 4.5), new THREE.Vector3(9.0, 2.0, 2.0)],
  ];
  for (const [origin, target] of beamOrigins) {
    const dir = target.clone().sub(origin);
    const len = dir.length();
    const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 1.35, len, 20, 1, true), beamMat);
    cone.position.copy(origin).addScaledVector(dir, 0.5);
    cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir.normalize());
    cone.renderOrder = 9;
    searchlights.push(cone);
    emitters.push(cone);
    group.add(cone);
  }

  return { group, upperRibbonTexture, searchlights };
}

/**
 * Builds the championship walkout entrance stage: dark steel truss portal, flanking angled LED
 * titantron screens, ribbed acoustic tunnel, runway edge uplighting, and metallic crowd barricades.
 */
export function buildWalkoutStage(
  floorY: number,
  emitters: THREE.Object3D[],
  outsideMaterials: THREE.NodeMaterial[],
): WalkoutStageResult {
  const tunnel = new THREE.Group();
  const width = 4.2;
  const height = 3.35;
  const depth = 5.2;
  const centerZ = 0;
  const frontZ = centerZ + depth / 2;
  const backZ = centerZ - depth / 2;
  const topY = floorY + height;

  // 1. Dark architectural shell + ceiling acoustic baffles
  const shellParts: THREE.BufferGeometry[] = [
    new THREE.BoxGeometry(0.18, height, depth).translate(-width / 2 + 0.09, floorY + height / 2, centerZ),
    new THREE.BoxGeometry(0.18, height, depth).translate(width / 2 - 0.09, floorY + height / 2, centerZ),
    new THREE.BoxGeometry(width, 0.18, depth).translate(0, topY - 0.09, centerZ),
    new THREE.BoxGeometry(width, 0.12, depth).translate(0, floorY + 0.06, centerZ),
    new THREE.BoxGeometry(width, height, 0.16).translate(0, floorY + height / 2, backZ),
  ];
  // Ribbed dark ceiling & wall acoustic baffles inside the tunnel
  for (let z = backZ + 0.55; z < frontZ - 0.2; z += 0.72) {
    shellParts.push(
      new THREE.BoxGeometry(width - 0.36, 0.14, 0.1).translate(0, topY - 0.24, z),
      new THREE.BoxGeometry(0.1, height - 0.4, 0.12).translate(-width / 2 + 0.22, floorY + height / 2, z),
      new THREE.BoxGeometry(0.1, height - 0.4, 0.12).translate(width / 2 - 0.22, floorY + height / 2, z),
    );
  }
  const shellMat = new THREE.MeshStandardNodeMaterial({
    color: 0x10131b,
    roughness: 0.88,
    metalness: 0.16,
  });
  outsideMaterials.push(shellMat);
  const shell = new THREE.Mesh(mergeGeometries(shellParts)!, shellMat);
  shell.receiveShadow = true;
  tunnel.add(shell);
  for (const part of shellParts) part.dispose();

  // Deep black backstage recess + warm golden-amber atmospheric backlight & corridor rib lights
  const recess = new THREE.Mesh(
    new THREE.PlaneGeometry(width - 0.4, height - 0.35),
    new THREE.MeshBasicMaterial({ color: 0x05070e, side: THREE.DoubleSide }),
  );
  recess.position.set(0, floorY + height / 2, backZ + 0.1);
  tunnel.add(recess);
  const rearLight = new THREE.PointLight(0xffa65e, 2.8, 7.5, 1.8);
  rearLight.position.set(0, floorY + 2.1, backZ + 0.6);
  tunnel.add(rearLight);

  // Subtle recessed warm amber overhead rib strips & floor guide rails inside the walkout corridor
  const ribLightParts: THREE.BufferGeometry[] = [];
  for (let z = backZ + 0.65; z < frontZ - 0.3; z += 0.9) {
    ribLightParts.push(new THREE.BoxGeometry(width - 0.9, 0.025, 0.035).translate(0, topY - 0.31, z));
  }
  ribLightParts.push(
    new THREE.BoxGeometry(0.03, 0.02, depth - 0.4).translate(-width / 2 + 0.32, floorY + 0.13, centerZ),
    new THREE.BoxGeometry(0.03, 0.02, depth - 0.4).translate(width / 2 - 0.32, floorY + 0.13, centerZ),
  );
  const ribLights = new THREE.Mesh(
    mergeGeometries(ribLightParts)!,
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xffb46a).multiplyScalar(1.35),
      toneMapped: false,
    }),
  );
  emitters.push(ribLights);
  tunnel.add(ribLights);
  for (const part of ribLightParts) part.dispose();

  // 2. Brushed dark-steel entrance portal truss frame + overhead stage lighting bar + crowd barricades
  const steelParts: THREE.BufferGeometry[] = [
    // Portal pilasters & lintel housing
    new THREE.BoxGeometry(0.28, height + 0.65, 0.34).translate(
      -width / 2 - 0.08,
      floorY + (height + 0.65) / 2,
      frontZ,
    ),
    new THREE.BoxGeometry(0.28, height + 0.65, 0.34).translate(
      width / 2 + 0.08,
      floorY + (height + 0.65) / 2,
      frontZ,
    ),
    new THREE.BoxGeometry(width + 0.44, 0.58, 0.42).translate(0, topY + 0.28, frontZ + 0.04),
    // Stage header truss beam spanning across both flanking LED screens
    new THREE.BoxGeometry(11.6, 0.1, 0.1).translate(0, topY + 0.66, frontZ + 0.12),
    new THREE.BoxGeometry(11.6, 0.1, 0.1).translate(0, topY + 0.98, frontZ + 0.12),
    // Stage fixture cans along header truss
    ...[-4.6, -2.8, -1.1, 1.1, 2.8, 4.6].map((fx) =>
      new THREE.CylinderGeometry(0.08, 0.1, 0.22, 12).translate(fx, topY + 0.56, frontZ + 0.24),
    ),
  ];
  // Metallic crowd barricades along both sides of the walkout runway
  for (const side of [-1, 1]) {
    const bx = side * 1.48;
    // Top & mid rails
    steelParts.push(
      new THREE.BoxGeometry(0.045, 0.045, 3.05).translate(bx, floorY + 0.92, frontZ + 1.58),
      new THREE.BoxGeometry(0.035, 0.035, 3.05).translate(bx, floorY + 0.52, frontZ + 1.58),
    );
    // Vertical stanchions + foot plates
    for (let z = frontZ + 0.25; z <= frontZ + 3.05; z += 0.7) {
      steelParts.push(
        new THREE.BoxGeometry(0.04, 0.92, 0.04).translate(bx, floorY + 0.46, z),
        new THREE.BoxGeometry(0.22, 0.025, 0.14).translate(bx, floorY + 0.015, z),
      );
    }
  }
  const stageSteelMat = new THREE.MeshStandardNodeMaterial({
    color: 0x1c202a,
    roughness: 0.36,
    metalness: 0.84,
  });
  outsideMaterials.push(stageSteelMat);
  const stageSteel = new THREE.Mesh(mergeGeometries(steelParts)!, stageSteelMat);
  tunnel.add(stageSteel);
  for (const part of steelParts) part.dispose();

  // 3. Sleek recessed architectural LED trim strips (thin 3cm lines — replaces garish cyan box)
  const trimCoolParts = [
    new THREE.BoxGeometry(width + 0.06, 0.035, 0.035).translate(0, topY - 0.02, frontZ + 0.18),
    new THREE.BoxGeometry(0.035, height, 0.035).translate(
      -width / 2 + 0.06,
      floorY + height / 2,
      frontZ + 0.18,
    ),
    new THREE.BoxGeometry(0.035, height, 0.035).translate(
      width / 2 - 0.06,
      floorY + height / 2,
      frontZ + 0.18,
    ),
  ];
  const trimCool = new THREE.Mesh(
    mergeGeometries(trimCoolParts)!,
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(0x62a8ff).multiplyScalar(1.9),
      toneMapped: false,
    }),
  );
  emitters.push(trimCool);
  tunnel.add(trimCool);
  for (const part of trimCoolParts) part.dispose();

  // Thin warm-gold runway edge uplight strips + header stage light lenses
  const warmAccentParts: THREE.BufferGeometry[] = [
    new THREE.BoxGeometry(0.04, 0.02, 3.15).translate(-1.36, floorY + 0.155, frontZ + 1.575),
    new THREE.BoxGeometry(0.04, 0.02, 3.15).translate(1.36, floorY + 0.155, frontZ + 1.575),
    ...[-4.6, -2.8, -1.1, 1.1, 2.8, 4.6].map((fx) =>
      new THREE.CylinderGeometry(0.075, 0.075, 0.02, 12).translate(fx, topY + 0.445, frontZ + 0.24),
    ),
  ];
  const warmAccents = new THREE.Mesh(
    mergeGeometries(warmAccentParts)!,
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(0xffc882).multiplyScalar(2.4),
      toneMapped: false,
    }),
  );
  emitters.push(warmAccents);
  tunnel.add(warmAccents);
  for (const part of warmAccentParts) part.dispose();

  // 4. Flanking angled championship LED stage walls (Undisputed-style titantron wings)
  const gridTex = ledPixelGridTexture();
  gridTex.repeat.set(36, 26);
  for (const [side, dir] of [
    ['left', -1],
    ['right', 1],
  ] as const) {
    const wing = new THREE.Group();
    wing.position.set(dir * 4.15, floorY + height * 0.56, frontZ - 0.15);
    wing.rotation.y = -dir * 0.22;

    const housing = new THREE.Mesh(new THREE.BoxGeometry(3.55, 2.85, 0.18), stageSteelMat);
    wing.add(housing);

    const screenTex = stageScreenTexture(side);
    const screenMat = new THREE.MeshBasicMaterial({
      map: screenTex,
      color: new THREE.Color(1.05, 1.05, 1.08),
    });
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(3.38, 2.66), screenMat);
    screen.position.z = 0.095;
    emitters.push(screen);
    wing.add(screen);
    tunnel.add(wing);
  }

  // 5. Atmospheric warm backstage haze sprite
  const haze = new THREE.Mesh(
    new THREE.PlaneGeometry(3.4, 2.45),
    new THREE.MeshBasicMaterial({
      map: hazeSpriteTexture(),
      color: 0xffc486,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: false,
    }),
  );
  haze.position.set(0, floorY + 1.62, backZ + 0.22);
  const tunnelHazeMaterial = haze.material as THREE.MeshBasicMaterial;
  tunnel.add(haze);

  // 6. Sleek architectural header marquee
  const lettering = bannerTexture('COUCH ARENA|FIGHT NIGHT', '#080c16', '#f2e6cf', 1024, 128);
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(width + 0.18, 0.44),
    new THREE.MeshBasicMaterial({
      map: lettering,
      color: new THREE.Color(1.3, 1.28, 1.25),
      toneMapped: false,
    }),
  );
  sign.position.set(0, topY + 0.28, frontZ + 0.26);
  emitters.push(sign);
  tunnel.add(sign);

  // 7. Textured walkout runway carpet/mat
  const runwayMat = new THREE.MeshStandardNodeMaterial({
    color: 0x242228,
    roughness: 0.9,
    roughnessMap: photoTexture('fabric031_rough', false, [2, 3]),
    normalMap: photoTexture('fabric031_nor_gl', false, [2, 3]),
    normalScale: new THREE.Vector2(0.4, 0.4),
  });
  outsideMaterials.push(runwayMat);
  const runway = new THREE.Mesh(new THREE.PlaneGeometry(2.72, 3.15), runwayMat);
  runway.rotation.x = -Math.PI / 2;
  runway.position.set(0, floorY + 0.14, frontZ + 1.575);
  runway.receiveShadow = true;
  tunnel.add(runway);

  tunnel.position.set(-8.7, 0, 0);
  tunnel.rotation.y = Math.PI / 2;

  return { group: tunnel, tunnelHazeMaterial };
}
