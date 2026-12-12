import * as THREE from '../../engine/index.js';

// Shared world layout of the launch field. Coordinates in metres, y up, x east, z south, the launch pad
// base at the origin, ground at y = 0 (contracts.js frames). Reworked from Tidewater's island layout.
//
// Two heightfield domains share one continuous height function (TerrainData.heightFn):
//   near  2048 m square, 2 m texels: the launch meadow, hedgerows, the track (grass, trees, shadows)
//   far   65536 m square, 64 m texels: fields and low hills out to the 30 km horizon
export const WORLD = {
	terrainSize: 2048,
	terrainRes: 1024,
	farSize: 65536,
	farRes: 1024,

	pad: new THREE.Vector3( 0, 0, 0 ),
	mownRadius: 140, // mown lawn around the doorway origin: the whole walkable yard (m)
	mownFade: 120, // m: mown turf blends into the meadow
	flatRadius: 380, // the ground is exactly flat (y = 0) inside this radius, so the house, drive and pad sit on it
	flatFade: 260, // m: it eases into a gentle roll

	// the track, hedgerows and trees now come from the orthophoto (terrain/Aerial.js); these stay as
	// harmless far-away stubs for the bake code that still reads them
	track: { width: 3.4, pts: [ [ 90000, 90000 ], [ 90100, 90000 ] ] },
	hedges: [],
	hedgeGaps: [],
	lonelyTrees: [],
};
