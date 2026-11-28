# MetaHuman boxers for Couch Arena

Two original, shirtless MetaHumans, not based on real fighters. Boxer A is the taller, heavier fighter: a bald head, stubble and thick brows. Boxer B is the shorter, more compact fighter, with dense brows and a dark curly fade. Their MetaHuman body-height targets were 196 cm and 172 cm respectively. The exported bodies retain MetaHuman briefs rather than custom boxing trunks and are ready for clothing work. No gloves are included.

## Inspect in Three.js

From the repository root, with the repository's Node dependencies installed:

```sh
python3 -m http.server 8765 --bind 127.0.0.1
```

In Chrome, open [the viewer](http://127.0.0.1:8765/assets/metahuman-fighters/viewer.html). Select a fighter, switch between portrait and full body, and choose a face target and weight. Drag to orbit and scroll to zoom. This standalone viewer uses Three.js 0.186.1 and GLTFLoader with WebGL, not the game's renderer. No game code or build configuration was changed.

## Export

Unreal Engine 5.8.4 (Linux) exported the MetaHumans as skeletal FBXs with **Joints and Blend Shapes**, then Blender 4.2.3 converted them to glTF. Body LOD 1 gives a mid-LOD base; head LOD 0 preserves expressive facial targets. Head LOD 1 FBX imported with named keys but no nonzero deltas in the requested expression set. Blender kept the four highest joint influences per vertex and normalized their weights. Face morphs carry position deltas but not separate normal deltas. Eye shells, lacrimal surfaces and Unreal-only translucent details are omitted.

Both GLBs have the same 1,184 named joints and parent relationships, rooted at `pelvis`. Common retargeting joints include `spine_01`, `neck_01`, `head`, `clavicle_l`, `upperarm_l`, `lowerarm_l`, `hand_l`, `thigh_l`, `calf_l`, `foot_l` and their right-side counterparts where applicable. See [the complete hierarchy](skeleton.tsv). The body skin has 341 joints and the face skin has 874; both skins reference the same hierarchy, with common joints deduplicated. A retargeter should map by name and account for the fighters' differing rest transforms. No animation clips or Unreal control rig are included.

These are the FBX-exported shape deltas, not a replacement for MetaHuman RigLogic. The targets include jaw opening, brow raise and lower, eye squint and blink, lip stretch and press, and nose wrinkle. A standalone morph can be subtle because Unreal also drives facial joints. The Chrome check covers loading and a rendered morph, not an animation-retargeting or performance benchmark.

Both 2K cloud texture requests completed after retrying. The DCC source PNGs are in `textures/`; `textures/Grooms/` contains the source masks and card textures. The GLBs bake A's stubble and brows into the face base color; B has baked brows and scalp coverage plus alpha-cutout curly-fade cards parented to the head bone. No strand grooms or Unreal material graphs are required. GLB color maps are JPEG, DirectX normals were converted to glTF's Y convention and stored as PNG, and the cards use a PNG with alpha. The simple glTF PBR materials do not reproduce Unreal's subsurface shading, skin microdetail, layered eyes or animated skin-map blending.

## Measured assets

| GLB                   | Triangles | Embedded maps       | Face targets | Size (bytes) |
| --------------------- | --------: | ------------------- | -----------: | -----------: |
| [Boxer A](BoxerA.glb) |    74,622 | 8: seven 2K, one 1K |           32 |   52,159,508 |
| [Boxer B](BoxerB.glb) |    88,376 | 9: eight 2K, one 1K |           32 |   55,364,776 |

Each DCC texture set has 17 source PNGs: sixteen 2K and a 1K teeth color map. No 1K skin fallback was needed. The seven unmodified groom PNGs include 512px, 2K and 4K maps; the GLB hair texture is 2K. See the [measured inventory](inventory.json) for every texture and blendshape name and [SHA-256 sums](SHA256SUMS) for file verification.

## Screenshots

| Fighter | Unreal Editor                             | Three.js portrait                                 | Three.js full body                                  | Three.js expression                                 |
| ------- | ----------------------------------------- | ------------------------------------------------- | --------------------------------------------------- | --------------------------------------------------- |
| A       | [Viewport](screenshots/boxera-unreal.jpg) | [Portrait](screenshots/BoxerA-three-portrait.png) | [Full body](screenshots/BoxerA-three-full-body.png) | [Jaw open](screenshots/BoxerA-three-expression.png) |
| B       | [Viewport](screenshots/boxerb-unreal.jpg) | [Portrait](screenshots/BoxerB-three-portrait.png) | [Full body](screenshots/BoxerB-three-full-body.png) | [Jaw open](screenshots/BoxerB-three-expression.png) |

## License

Epic's [MetaHuman license page](https://www.metahuman.com/en-US/license) says MetaHumans can be used with any engine or creative software, so using these exports in Three.js is permitted. The characters and maps are not CC0; use and redistribution remain subject to the applicable [Unreal Engine EULA](https://www.unrealengine.com/en-US/eula/unreal) and Epic's MetaHuman terms. See those terms before redistributing the standalone source files or shipping the game.
