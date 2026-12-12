# CAD Monkey

A private, local-first browser simulation for exploring printed scale models. The supplied Falcon 9 Crew Dragon print layout has a dedicated preset. Flight and material predictions are exploratory. Do not rely on them for real launch or print safety decisions.

## Run

For the ready-built site, run `python3 -m http.server 8000 --directory dist` from the extracted directory and go to http://localhost:8000/. For development use Node 24, `npm ci`, then `npm run dev`. Use `npm run build` for a fresh relative-path production build. Serve over HTTPS or localhost. Direct file opening does not support the application worker. A modern browser with WebGPU is preferred. The simplified WebGL 2 view is available if WebGPU cannot start.

## Downloads and saves

Use Downloads in the header to save a JSON copy of the active setup and up to 20 flight records. Open the sample or your own file before saving to include model edits, scale, pad and weather. Custom uploads stay on your device. Reopen the same custom files in the same order before loading their save. Load save restores a setup to the hangar, merges logs by model, date, seed and altitude, and keeps up to 20 entries with imported flights first. A save from the start screen with no open model includes only preferences and history. In-progress playback and camera position are excluded.

The project ZIP is separate. It includes a working dist folder, source and the derived sample. The extracted build omits its own ZIP download. To recreate it, run the production build.

## Explore

Drop the STL or choose the sample. STL and OBJ values are interpreted in millimetres. ZIP and split ZIP files are transport containers. Extract them before importing. The app reads your files in a browser worker. Preferences, per-model edits and up to 20 flight records are stored in browser local storage. Return to the start screen with the monkey logo and choose Resume to continue.

Drag the model to orbit. Shift-drag pans. Scroll to zoom. Click a component in the list for pose and material controls. The motor library, filament and flight configuration are in the setup panel. Run Fly 100 to simulate a distribution of landings. Enter the field to see the yard.

* Walk with WASD, hold Shift to run, drag to look and press P to place the pad. Use Q/E or the left and right arrows to turn as you move. Up and down arrows tilt the view. The on-screen buttons work with touch. The walkable region extends about 125 m each way from the front door.
* Choose West roof or Solar arrays for the roof and the two panel racks. Choose Garage side from View from to inspect the two window bays and planting bed. Back patio and Garden arbor occupy the same point facing opposite directions. R turns you around. Return to yard resets the pad.
* Scale changes the model and its motor together. STL restores 1×. Cabin gives the sample a diameter of about 2.42 m. It does not create an interior. At enlarged sizes the game uses a fictional power curve derived from the chosen motor, with a different burn duration, gravity, wind and atmospheric drag evaluated along the path. Original print checks stay at 1×.
* Hold Launch for three seconds by pointer, touch, Space or Enter. Release early or press Esc to cancel. C cycles cameras. Use the speed button during longer flights. Reset returns the rocket to the pad. Monkey ride is opt-in and uses a separate parachute. Flight log stores completed flights with settings and seed.

## Reproduce

Run `npm test`. For the full-size import test set FALCON_STL to the path of the original binary file. With Chromium and Python Playwright installed, run `npm run build` and `npm run e2e`. CHROMIUM overrides /usr/bin/chromium. The browser test serves the build at /cad-monkey/ and writes screenshots under work/test.

The original binary has SHA-256 2f10854eaaf3854d6ddaf31aeacb1feef88f8ab72c5e2fe4737e8bfe32d3c13b. The browser streams the hash for matching-size files and loads the premeasured bundle only on a complete match. To regenerate it, run `node tools/pack.js /path/to/kit.stl`. Each part's mass properties are computed before mesh simplification. Resaved or edited models receive generic analysis. The source archive includes the derived sample and the original Blender capuchin rig. The uploaded raw mesh, video and reference photographs are excluded.

See public/validation.txt and public/credits.txt for limits and provenance. The house, representative orchard and aerial texture are location-specific. Review before sharing the project publicly.
