# Scanned PBR textures

All maps here are photo-scanned materials released under **CC0 1.0** (public domain dedication). No attribution is required; sources are listed for provenance. They are resized and re-encoded as WebP by `scripts/fetch-textures.mjs`, which can rebuild this folder from the sources.

| Files                     | Used for                     | Source                                                                    | Author             | Licence |
| ------------------------- | ---------------------------- | ------------------------------------------------------------------------- | ------------------ | ------- |
| `leather_red_02_*`        | Glove leather, corner pads   | [Poly Haven — Leather Red 02](https://polyhaven.com/a/leather_red_02)     | Rob Tuytel         | CC0     |
| `rough_linen_*`           | Ring canvas weave            | [Poly Haven — Rough Linen](https://polyhaven.com/a/rough_linen)           | colormass, Rico Cilliers         | CC0     |
| `crepe_satin_*`           | Apron skirt                  | [Poly Haven — Crepe Satin](https://polyhaven.com/a/crepe_satin)           | colormass, Rico Cilliers         | CC0     |
| `fabric_leather_02_*`     | Rope vinyl covers            | [Poly Haven — Fabric Leather 02](https://polyhaven.com/a/fabric_leather_02) | Rob Tuytel       | CC0     |
| `hangar_concrete_floor_*` | Arena floor                  | [Poly Haven — Hangar Concrete Floor](https://polyhaven.com/a/hangar_concrete_floor) | Dimitrios Savva | CC0     |
| `fabric031_*`             | Seating upholstery           | [ambientCG — Fabric 031](https://ambientcg.com/view?id=Fabric031)         | ambientCG | CC0     |

## Size per quality tier

Each tier streams one folder; maps are only shipped up to the cap in `PHOTO_MAX` (`src/render/textures.ts`), so a tier falls back to the largest copy that exists.

| Tier        | Folder | Max size | Download (all maps) |
| ----------- | ------ | -------- | ------------------- |
| Low         | `512/` | 512 px   | ~0.4 MB             |
| Medium      | `1k/`  | 1024 px  | ~3.0 MB             |
| High, Ultra | `2k/`  | 2048 px  | ~4.9 MB             |
