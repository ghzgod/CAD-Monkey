// What the renderer's draw list ( outdoors.js ) needs to know about the parachute harness on the capuchin: where the two
// risers end, relative to the point the app tracks him by ( z-up, metres ), and how far the pack has opened. The driver
// writes it after every frame; outdoors.js reads it the next one, so the canopy lines meet the risers instead of a point
// that only the clip knew about.

export const harness = {
	valid: false, // the pack is on him and the risers are out
	worn: false, // the pack is on his back ( closed or open )
	open: 0, // 0 closed .. 1 open
	left: [ 0, 0, 0 ], right: [ 0, 0, 0 ], // riser links relative to his tracked point
	mouth: [ 0, 0, 0 ], // the pack's mouth relative to his tracked point
	stamp: 0,
};
