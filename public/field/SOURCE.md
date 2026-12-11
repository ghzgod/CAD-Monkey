# Launch field: captured data sources

All assets below are public domain or CC0. Every URL is requested through `import.meta.env.BASE_URL + 'field/...'`
at run time, so the app works under a GitHub Pages subpath.

## Aerial orthophoto (aerial/near.jpg, mid.jpg, far.jpg)

- Source: USGS The National Map, "USGS Imagery Only" service,
  https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer
  (service credit line: "USDA, USGS The National Map: Orthoimagery", data refreshed June 2024).
  The imagery over this area is USDA NAIP orthophotography, a US federal work.
- Licence: US public domain. USGS statement, checked 2026-12-10:
  https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits
  ("USGS-authored or produced data and information are considered to be in the U.S. Public Domain").
  NAIP itself is produced for USDA, a federal agency, and is not copyrightable.
- The NAIP ImageServer (https://naip.arcgis.com/arcgis/rest/services/NAIP/ImageServer) answers "Token Required",
  so the USGS service above was used instead. The exact acquisition year of the tiles is not exposed by that service.
- Site: central Kansas pasture, roughly 38.85 N, 97.79 W (pad at the image centre), chosen for open mown pasture,
  a pond, a dirt road and tree-lined creek and windbreak strips.
- Exports (Web Mercator, scaled to true metres): near 6144 x 6144 px over 4096 m (0.67 m / px, built from 3 x 3
  exports of 2048 px, JPEG q84); mid 2048 px over 16384 m; far 2048 px over 61440 m. mid and far are packed
  side by side into one 2048 x 1024 atlas at load time. Total about 5 MB.
- Tree and shrub sites are read off the near image (dark green canopy cells on a 10 m grid), see terrain/Aerial.js.

## Ground textures (ground/*)

- grass_color.jpg, grass_normal.jpg, grass_rough.jpg: ambientCG "Grass004", 1K-JPG.
  https://ambientcg.com/a/Grass004 , licence CC0 1.0: https://docs.ambientcg.com/license/
- soil_color.jpg, soil_normal.jpg: Poly Haven "grass_path_2" (Rob Tuytel), 1k JPG.
  https://polyhaven.com/a/grass_path_2 , licence CC0: https://polyhaven.com/license

## Clouds

See clouds/LICENSING.md.

## Trees (generated locally)

trees/trees_albedo.jpg, trees/trees_hint.png, trees/trees.json: ten photographic tree cut-outs packed in a 4 x 3 atlas of
512 px cells (hackberry, Osage orange, Siberian elm, bur oak, cottonwood, two more hackberry/oak, two junipers).

- Generated on the local ComfyUI server (no cloud service), checkpoint juggernautXL_juggXIByRundiffusion (SDXL),
  1024 x 1024, 28 steps, cfg 5, seeds 101 to 109 and 201 to 205.
- Prompt: "photograph of a single isolated <species> tree [in full summer leaf, lush green foliage], side view, midday
  sun, entire tree in frame with margin, plain pure white seamless background, no ground, no shadow, sharp detail,
  professional nature photography". Negative: "ground, grass, sky, clouds, shadow, people, text, watermark, cropped,
  yellow leaves, autumn, bare branches, winter".
- Cut-out: chroma key against the white backdrop (alpha from the distance to white, colour un-premultiplied), grey
  ground and shadow remnants removed, largest connected crown kept, interior gaps filled with dark foliage so distant
  mips keep coverage. Yellow generations were hue-turned toward green.
- Hint: trees_hint.png stores the normal xy (r, g) of a dome from the blurred coverage plus luminance relief, and the
  coverage in b. The albedo has the crown-interior exposure baked in.
- The images are output of the local model run (no third-party photographs). The checkpoint is an SDXL derivative; its
  own licence terms were not re-checked here.
- The server returns image bytes only inline, so the outputs were copied off the host's ComfyUI output folder with scp
  (the one ssh gap, since the gateway cannot hand over files).

## Not used

Poly Haven's CC0 tree models (https://polyhaven.com/models/nature) contain no temperate deciduous species
(fir_tree_01, pine_tree_01, island_tree_01..03, jacaranda_tree, tree_small_02 are conifer, tropical or savanna),
so the trees are generated instead (above); the procedural crowns remain only for shrubs.

## Crash soil (crash/*)

- soil_albedo.jpg, soil_normal.jpg (OpenGL normals), soil_rough.jpg: ambientCG "Ground048", 1K-JPG downsized to 512 px.
  https://ambientcg.com/a/Ground048 , licence CC0 1.0: https://docs.ambientcg.com/license/
  Used for the divot and torn-sod soil in field/Breakup.js.
