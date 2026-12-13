import { growTree, measureTree, scaleTree, meshTree } from './TreeGen.js';

// Species presets for the yard and the orchards, in EZ-Tree option form (see TreeGen.js), grown at nominal size
// and then fitted to the real height, crown radius and trunk radius of each tree (fitTree). Shapes follow the
// owner's photos: the spruces are dense dark cones with foliage down to the grass and drooping tiers; the cypress
// is a thin dark column; the walnut rows are tall and dense; the stone fruit are open vases of a few spreading
// limbs over bare trunks. Branch numbers start from EZ-Tree's pine, oak, ash and aspen presets (MIT).

const evergreen = ( o ) => ( {
	type: 'evergreen',
	branch: { levels: 1, angle: [ 0, o.angle, 60 ], children: [ o.children, 3, 5 ], force: { x: 0, y: 1, z: 0, strength: o.force ?? - 0.003 }, gnarliness: [ o.gn ?? 0.04, 0.08, 0, 0 ], length: [ 50, o.len, 10, 1 ], radius: [ 1, o.rad ?? 0.34, 0.7, 0.7 ], sections: [ 10, o.secs ?? 4, 6, 4 ], segments: [ 8, 4, 3, 3 ], start: [ 0, o.start, 0.3, 0.3 ], taper: [ 0.7, 0.7, 0.7, 0.7 ], twist: [ 0, 0, 0, 0 ] },
	leaves: { count: o.leaves, start: o.leafStart ?? 0.08, angle: o.leafAngle ?? 40, size: o.size, sizeVariance: 0.25, double: true },
} );

const deciduous = ( o ) => ( {
	type: 'deciduous',
	branch: { levels: o.levels, angle: [ 0, ...o.angle ], children: o.children, force: { x: 0, y: 1, z: 0, strength: o.force ?? 0.02 }, gnarliness: o.gn, length: o.len, radius: o.rad, sections: o.secs, segments: o.segs, start: [ 0, ...o.start ], taper: o.taper, twist: o.twist ?? [ 0, 0, 0, 0 ] },
	leaves: { count: o.leaves, start: o.leafStart ?? 0.1, angle: o.leafAngle ?? 42, size: o.size, sizeVariance: o.sizeVar ?? 0.5, double: true },
} );

// bark 'dark' / 'pale' pick the bark material; leaf is the atlas cell; colors are linear multipliers
export const SPECIES = {
	spruce: { ...evergreen( { angle: 100, children: 115, len: 13, start: 0.05, leaves: 96, size: 0.8, leafStart: 0.03 } ), leaf: 0, bark: 'dark', barkColor: [ 0.55, 0.5, 0.45 ], leafColor: [ 0.16, 0.29, 0.22 ], leafMul: 0.9, lodLeaf: [ 1, 3, 8 ] },
	cypress: { ...evergreen( { angle: 24, children: 60, len: 4.2, start: 0.02, leaves: 8, size: 2.1, leafAngle: 20, force: 0.002 } ), leaf: 0, bark: 'dark', barkColor: [ 0.55, 0.5, 0.45 ], leafColor: [ 0.5, 0.7, 0.55 ], leafMul: 0.9, lodLeaf: [ 1, 3, 8 ] },
	oak: { ...deciduous( { levels: 3, angle: [ 54, 58, 32 ], children: [ 6, 4, 3 ], gn: [ 0.02, - 0.1, - 0.15, 0.09 ], len: [ 37, 11, 12.4, 7.2 ], rad: [ 1.4, 0.9, 0.69, 1.19 ], secs: [ 8, 6, 3, 1 ], segs: [ 7, 5, 3, 3 ], start: [ 0.3, 0.06, 0.12 ], taper: [ 0.73, 0.42, 0.69, 0.75 ], twist: [ - 0.23, 0.42, 0, 0 ], leaves: 24, size: 2.5, sizeVar: 0.7 } ), leaf: 1, bark: 'dark', barkColor: [ 0.6, 0.55, 0.5 ], leafColor: [ 0.6, 0.85, 0.55 ], leafMul: 0.62, lodLeaf: [ 1, 3, 8 ] },
	elm: { ...deciduous( { levels: 3, angle: [ 48, 60, 50 ], children: [ 7, 4, 3 ], gn: [ 0.03, 0.18, 0.2, 0.09 ], len: [ 40, 26, 9.5, 4.6 ], rad: [ 1.6, 0.63, 0.76, 0.7 ], secs: [ 8, 6, 4, 2 ], segs: [ 8, 5, 3, 3 ], start: [ 0.3, 0.33, 0 ], taper: [ 0.7, 0.7, 0.7, 0.7 ], twist: [ 0.09, - 0.07, 0, 0 ], leaves: 18, size: 2.6, sizeVar: 0.6 } ), leaf: 2, bark: 'dark', barkColor: [ 0.62, 0.58, 0.52 ], leafColor: [ 0.62, 0.85, 0.5 ], leafMul: 0.6, lodLeaf: [ 1, 3, 8 ] },
	magnolia: { ...deciduous( { levels: 2, angle: [ 50, 40 ], children: [ 9, 5 ], gn: [ 0.05, 0.12, 0.1, 0.02 ], len: [ 20, 14, 9 ], rad: [ 1.6, 0.8, 0.6 ], secs: [ 6, 5, 3 ], segs: [ 7, 5, 3, 3 ], start: [ 0.1, 0.1 ], taper: [ 0.6, 0.5, 0.7, 0.7 ], leaves: 12, size: 2.6, sizeVar: 0.4, force: 0.012 } ), leaf: 3, bark: 'pale', barkColor: [ 0.7, 0.68, 0.64 ], leafColor: [ 0.4, 0.62, 0.42 ], leafMul: 0.6, lodLeaf: [ 1, 3, 8 ] },
	// young southern magnolia by the shed walk (p21): an upright dense oval of short limbs from about 1 m, dark waxy leaves
	smag: { ...deciduous( { levels: 2, angle: [ 30, 40 ], children: [ 18, 6 ], gn: [ 0.04, 0.12, 0.1, 0.02 ], len: [ 20, 7, 4 ], rad: [ 1.4, 0.6, 0.5 ], secs: [ 8, 4, 3 ], segs: [ 7, 4, 3, 3 ], start: [ 0.07, 0.1 ], taper: [ 0.6, 0.5, 0.7, 0.7 ], leaves: 22, size: 1.3, sizeVar: 0.35, force: 0.02 } ), leaf: 3, bark: 'dark', barkColor: [ 0.5, 0.46, 0.42 ], leafColor: [ 0.12, 0.26, 0.13 ], leafMul: 0.75, lodLeaf: [ 1, 3, 8 ] },
	birch: { ...deciduous( { levels: 2, angle: [ 55, 32 ], children: [ 11, 3 ], gn: [ 0.05, 0.12, 0.12, 0.02 ], len: [ 50, 6, 11 ], rad: [ 0.72, 0.41, 0.7 ], secs: [ 10, 6, 4 ], segs: [ 7, 4, 3, 3 ], start: [ 0.3, 0.3 ], taper: [ 0.37, 0.13, 0.7, 0.7 ], leaves: 9, size: 2, sizeVar: 0.5, force: 0.015, leafAngle: 30 } ), leaf: 4, bark: 'birch', barkColor: [ 1, 1, 1 ], leafColor: [ 0.85, 1, 0.55 ], leafMul: 0.62, lodLeaf: [ 1, 3, 8 ] },
	walnut: { ...deciduous( { levels: 3, angle: [ 50, 50, 35 ], children: [ 5, 4, 3 ], gn: [ 0.03, 0.12, 0.15, 0.05 ], len: [ 30, 14, 9, 5 ], rad: [ 1.6, 0.8, 0.7, 0.8 ], secs: [ 6, 5, 3, 2 ], segs: [ 7, 4, 3, 3 ], start: [ 0.28, 0.1, 0.1 ], taper: [ 0.7, 0.55, 0.6, 0.7 ], twist: [ 0.1, 0, 0, 0 ], leaves: 12, size: 2.8, sizeVar: 0.4 } ), leaf: 2, bark: 'dark', barkColor: [ 0.5, 0.46, 0.42 ], leafColor: [ 0.42, 0.65, 0.38 ], leafMul: 0.5, lodLeaf: [ 1, 3, 24 ] },
	stone: { ...deciduous( { levels: 2, angle: [ 42, 38 ], children: [ 4, 4 ], gn: [ 0.06, 0.1, 0.1, 0.02 ], len: [ 16, 14, 7 ], rad: [ 1.3, 0.8, 0.6 ], secs: [ 5, 5, 3 ], segs: [ 6, 4, 3, 3 ], start: [ 0.4, 0.2 ], taper: [ 0.5, 0.5, 0.7, 0.7 ], leaves: 9, size: 2.2, sizeVar: 0.4, force: 0.006 } ), leaf: 5, bark: 'dark', barkColor: [ 0.5, 0.42, 0.38 ], leafColor: [ 0.55, 0.78, 0.4 ], leafMul: 0.6, lodLeaf: [ 1, 3, 8 ] },
};

// detail per level of detail: bark ring stride, radial segments, the fraction of leaves kept (the kept ones grow to cover)
export const LOD_DETAIL = [
	{ sectionStride: 1, segmentFactor: 1, leafScale: 1 },
	{ sectionStride: 2, segmentFactor: 0.7, leafScale: 1.6, maxLevel: 2 },
	{ sectionStride: 4, segmentFactor: 0.5, leafScale: 2.8, maxLevel: 1 },
];

// Grow one tree of a species and fit it: height h, crown radius crown, trunk base radius trunk (meters); the tree
// stands on y = 0 with its trunk on the origin. Returns { lods: [ { bark, leaf } x3 ], h, crown }.
export function fitTree( sp, { h, crown, trunk, seed, lods = 3 } ) {

	const P = SPECIES[ sp ];
	const opt = { seed, type: P.type, branch: P.branch, leaves: P.leaves };
	const sk = growTree( opt );
	const m = measureTree( sk );
	const sy = h / m.Ho, sx = crown / m.Ro, rs = trunk / m.trunkR;
	scaleTree( sk, sx, sy, rs, Math.sqrt( sx * sy ) * P.leafMul );
	const style = ( cell ) => ( { barkTile: 1, barkColor: P.barkColor.map( ( c ) => c * ( P.bark === 'birch' ? 0.8 : 0.36 ) ), leafCell: [ cell % 3, Math.floor( cell / 3 ), 3, 2 ], leafColor: P.leafColor.map( ( c ) => c * ( P.leaf === 0 ? 0.14 : 0.3 ) ), leafVar: 0.28 } );
	const out = [];
	for ( let k = 0; k < lods; k ++ ) out.push( meshTree( sk, style( P.leaf ), { ...LOD_DETAIL[ k ], leafStride: P.lodLeaf[ k ] } ) );
	let minLeaf = Infinity;
	for ( const l of sk.leaves ) minLeaf = Math.min( minLeaf, l.origin.y );
	return { lods: out, h, crown, minLeaf };

}
