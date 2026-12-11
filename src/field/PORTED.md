# Ported from Tidewater (MIT)

Source root: `/tmp/cadmonkey_src/tidewater/src/` (Tidewater, MIT). Paths below are relative to that root and to `src/field/`.

Straight ports (import paths fixed only):
- core/CDLOD.js, core/Input.js, core/Globals.js, core/Profiler.js, core/SceneRenderer.js
- sky/Atmosphere.js, sky/Sky.js, sky/Environment.js, sky/Clouds.js, sky/SkyProClouds.js (small edit: wind-driven drift speed)
- ocean/ComputeMips.js
- post/AirHaze.js, GTAO.js, LensFlare.js, TemporalUpscale.js, MotionBlur.js, AntiAlias.js, PostFX.js, CameraVelocity.js
- post/LensDroplets.js (edit: rain-driven reseed and wetness)
- util/Noise.js
- materials/* (edit in GroundBounce.js: meadow, lawn and track albedo)
- world/terrain/* (TerrainShading.js palette retuned to temperate meadow)
- world/vegetation/* (GrassField.js retuned: meadow height, wildflower palette, mown lawn)

Reworked ports (structure kept, content replaced):
- core/Engine.js: takes a given canvas
- post/Underwater.js: air only
- world/WorldLayout.js, TerrainData.js, terrain/TerrainBake.js, TerrainGPU.js, Terrain.js: meadow terrain, 2 m near grid, 64 m far grid, Voronoi field parcels
- world/Vegetation.js: trimmed port, own meadow scatter (hedgerows, copses, lone trees)

Not ported: IslandShape.js, RockGeometry.js.

Original to CAD Monkey: Field.js, Rain.js, Smoke.js, Plume.js, Pad.js, RocketActor.js, Chute.js, Cameras.js, sky/Solar.js, fx/FxMesh.js.

Assets: `public/field/clouds/{baseShape64.bin,blueNoise.bin}` are Sky Pro cloud data, see `public/field/clouds/LICENSING.md`. `public/field/textures/smaa/` are the SMAA lookup images.

## Reworks after the realism review

- Overcast: the cloud shader's coverage is not monotonic above about 0.8, so full overcast is a separate stratus deck in `sky/Sky.js` (`overcast` param, `skyApplyDeck`), also applied to the horizon haze in `post/AirHaze.js`. Direct sun, sky irradiance and exposure follow the overcast level in `Field.applyAtmosphereReadback`.
- Farmland: `world/Terrain.js` `terFieldPatch` builds rectilinear parcels on a bent road grid with hedges, crop rows, tramlines, woodland and farmsteads. No Voronoi, no outlines.
- Lawn: mower stripes, clover, straw and bare patches, daisies, grazing-angle sheen; `GrassField` blades run over the mown area (4 to 7 cm).
- Smoke: instanced puffs emitted every frame, shaded by a 4-step ray-march with sun forward scattering. Transparent layers write no motion vectors, so `Field.step` switches post to FXAA while any smoke is alive. Proper fix is an engine-side reactive mask.
- Floating origin: no engine change. The view matrix is built in f64 in JS; f32 error at 5 km from the origin is under 1 mm at the camera, and rocket close-ups stay stable. A camera-relative path would touch every world-position shader and was not justified by any artefact seen. `src/engine` is untouched, so the hangar test is unaffected.

## Captured ground data (round 3)

- `world/terrain/Aerial.js` loads the orthophoto (near 4 km, mid 16 km, far 61 km, all centred on the pad) and the CC0
  grass and soil sets, builds mipmapped textures and the WGSL helpers `terAerial`, `terAerialLod`, `terGrassTex`,
  `terSoilTex`, `terGroundNormals`. `Field.init` awaits `prepareAerial()` before building the terrain.
- Terrain albedo is the photograph everywhere; the scanned grass modulates it inside about 220 m and soil shows through
  soft-edged dry patches. The procedural farmland, hedge and track code is gone; `WorldLayout` keeps empty stubs.
- Grass blades take their tone from the photograph at each clump (per-clump hue, value and dryness variance) and fade
  by 3D distance, so there is no blade disc seen from altitude. Mown radius 22 m with a 40 m fade.
- Trees and shrubs are placed where the orthophoto shows canopy (`getAerialSites`).
- Smoke: emission jittered across the trail and per-puff radius variance; still FXAA while smoke is alive (transparent
  layers write no motion vectors).
- No change under `src/engine`.

## Round 4

- Trees: `world/vegetation/PhotoTrees.js` renders photographic impostor cards (atlas loaded by `Aerial.js`,
  `getAerialTrees()`), instanced at the orthophoto canopy sites. Cards hold the vertical axis, with per-instance
  height, hue turn, brightness and flip. Lighting uses the baked dome normal (sun-aware shading). In the depth pass the
  card turns to face the sun and is alpha tested, so each crown casts a full-width shadow. Procedural crowns remain for
  shrubs only.
- Smoke: a volume per puff (world-space noise density, 3 ray-march steps toward the sun for self shadow, multi-scatter
  approximation). The ground blast is 260 small swirling puffs. Smoke writes its alpha to `mask.r`.
- TAA stays on always: `TemporalUpscale` drops history where `mask.r >= 0.12` (reactive mask from smoke density).
- Dusk: the shot used an unconverged exposure (settle 1) and a sun below the horizon (hour 19.9). Fixed by a low-sun
  sky irradiance lift in `Field.applyAtmosphereReadback`, a smaller low-sun grass darkening, hour 19.6, settle 90.
- No change under `src/engine`; no public API signature changed.
