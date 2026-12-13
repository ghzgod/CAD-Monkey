// The capuchin's own life on the property: a brain that picks an activity, plans a route on a waypoint graph and
// walks it, climbs trunks, leaps along ballistic arcs and runs the roof, with no engine or GPU in it.
//
//   const world = makeWorld( { trees, roofAt, eaves, solids, clear, house } );
//   const roamer = new Roamer( { world, seed, start: [ x, y ] } );
//   const out = roamer.update( dt, { mode, pad, stand, nose, target } );
//
// Everything is z-up meters, absolute. mode: 'free' roams on his own; 'recall' goes to the pad's climbing spot by the
// shortest route and waits there; 'watch' goes to a spot to watch the launch from and holds; 'chase' follows ctx.target
// like a dog after a frisbee and stops short of it; 'hold' stays put.
//
// Graph. Ground nodes: the four corners of the house outline pushed out 2.6 m, the foot of every tree near the house
// and the foot of each eave drop; ground edges exist where the straight line stays on clear ground. Tree nodes: a trunk
// to climb (0.8 m/s) and a crown node at the height that meets the roof. Leaps join crown to crown and crown to roof
// ( a ballistic arc: at most 3 m across, 1.5 m up, more going down, a roll after a drop of 1.8 m or more ). Roof nodes:
// a 1 m grid of the roof surface with a slope limit; he runs it. Eave drops: roof edge cells that leap down to clear
// ground outside the eave. Nothing is walked through the house, a trunk, the pad or a solid.

const { sin, cos, atan2, hypot, min, max, abs, sqrt, PI } = Math;
const G = 9.81;
const TAU = PI * 2;
const TOWN_R = 200;
const MAX_REACH = 3.0, MAX_UP = 1.5, CLIMB_UP = 0.8, CLIMB_DOWN = 1.0;
const clamp = ( x, a, b ) => max( a, min( b, x ) );
const wrap = ( a ) => atan2( sin( a ), cos( a ) );

export function rng( seed ) {

	let a = seed >>> 0;
	return () => { a = ( a + 0x6D2B79F5 ) | 0; let t = Math.imul( a ^ ( a >>> 15 ), 1 | a ); t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t; return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296; };

}

// -------------------------------------------------------------------------------------------- the world

// trees: [ { x, y, kind, h, crown, trunk, crownBase } ] ( crown = crown radius ); roofAt( x, y ) -> roof height or -1;
// solids: optional [ { x0, y0, x1, y1 } | { x, y, r } ]; clear( x, y ) -> true on open ground; house: { x0, y0, x1, y1 }
// town: optional, or later through W.attachTown( town ): { roofAt( x, y ) -> roof height or -1, trees: [ { x, y, h, crown } ],
// lanes: [ [ x, y ] ] open ground points to walk out along, yardHalf: the half-width of the square the yard's clear() covers }. The town's walls and roofs are walked like the house's; its
// trees within TOWN_R of the house are climbable, and a few beside the lanes are brain trees he sometimes goes out to.
export function makeWorld( { trees = [], roofAt = null, eaves = null, solids: rawSolids = [], clear = () => true, orchardAt = null, town: townIn = null, house = { x0: - 13.3, y0: - 2.2, x1: 17.8, y1: 19.79 } } = {} ) {

	// yard solids: boxes and circles with a top; trunks are the trees' own, pad-only ones are walked under
	const solids = rawSolids.filter( ( s ) => ! s.tree && ! s.pad ).map( ( s ) => ( {
		...( s.kind === 'circle' || s.r !== undefined ? { x: s.x, y: s.y, r: s.r } : { x0: s.x0, x1: s.x1, y0: s.y0, y1: s.y1 } ),
		h: s.top ?? s.h, stand: s.name !== 'house', z0: s.z0 || 0, // z0: a solid that floats ( the tilted array ) fills only z0 to its top
	} ) );
	// a body point at z has headroom under a floating solid when it clears z0 by the body's height ( the point sits 0.12 above the foot )
	const under = ( s, z ) => s.z0 > 0 && z + 0.33 <= s.z0;
	// the veranda and its four front steps from the yard drawing, until the yard's own solids carry them: a base slab,
	// the raised deck and four treads, each a walkable top ( a step is at most 0.154 m )
	if ( ! rawSolids.some( ( s ) => /stair|step|porch|veranda|deck/i.test( s.name || '' ) ) ) {

		const box = ( cx, cy, w, d, h ) => solids.push( { x0: cx - w / 2, x1: cx + w / 2, y0: cy - d / 2, y1: cy + d / 2, h, stand: true, fallback: true } );
		box( 2.04, 18.3, 29.03, 2.65, 0.18 );
		box( 8.99, 18.26, 14.67, 2.67, 0.675 );
		for ( let i = 0; i < 4; i ++ ) box( 3.37, 19.727 + i * 0.29, 1.78, 0.313, 0.675 - 0.154 * i );

	}

	let town = null; // attached later: the town's roofs and trees
	const yardRoof = roofAt || ( ( x, y ) => {

		const d = min( x - house.x0, house.x1 - x, y - house.y0, house.y1 - y );
		return d < 0 ? - 1 : 3.7 + min( d, 3.6 ) * 0.7;

	} );
	const W = { trees: [], solids, house, roofAt: ( x, y ) => {

		const r = yardRoof( x, y );
		return r >= 0 || ! town ? r : town.roofAt( x, y );

	}, eaves, clearRaw: clear };
	const cx = ( house.x0 + house.x1 ) / 2, cy = ( house.y0 + house.y1 ) / 2;
	W.center = [ cx, cy ];
	for ( const t of trees ) {

		if ( hypot( t.x - cx, t.y - cy ) > 70 ) continue;
		W.trees.push( { x: t.x, y: t.y, kind: t.kind || 'tree', h: t.h || 6, crown: t.crown || 2, trunk: t.trunk || 0.12, crownBase: t.crownBase ?? ( ( t.h || 6 ) * 0.3 ) } );

	}

	const nYard = W.trees.length, HOME = 70;
	// the town: buildings by its roof query, trunks in a 16 m hash ( every town tree near the house is climbable, only a few are brain trees )
	const TH = 16, trunkHash = new Map(), townPoles = [];
	const trunksNear = ( x, y, r ) => {

		const out = [];
		if ( ! town ) return out;
		for ( let j = Math.floor( ( y - r ) / TH ); j <= Math.floor( ( y + r ) / TH ); j ++ ) for ( let i = Math.floor( ( x - r ) / TH ); i <= Math.floor( ( x + r ) / TH ); i ++ ) {

			const l = trunkHash.get( i + ',' + j );
			if ( l ) for ( const t of l ) out.push( t );

		}

		return out;

	};
	// the town's roof over the body: the point and a ring of eight at radius m, the highest roof there
	const ring8 = [ 0, 1, 2, 3, 4, 5, 6, 7 ].map( ( k ) => [ cos( k * PI / 4 ), sin( k * PI / 4 ) ] );
	const townRoofNear = ( x, y, m ) => {

		let top = town.roofAt( x, y );
		for ( const [ c, s ] of ring8 ) top = max( top, town.roofAt( x + c * m, y + s * m ) );
		return top;

	};
	// ground: open, off every trunk and solid
	W.free = ( x, y, pad ) => {

		// the yard's own test only speaks for the yard; past town.yardHalf the town's roofs and trunks are all there is
		if ( ! ( town && town.yardHalf && ( abs( x ) > town.yardHalf || abs( y ) > town.yardHalf ) ) && ! clear( x, y ) ) return false;
		if ( town ) {

			if ( townRoofNear( x, y, 0.3 ) >= 0 ) return false;
			for ( const t of trunksNear( x, y, 1 ) ) if ( hypot( x - t.x, y - t.y ) < t.trunk + 0.3 ) return false;

		}

		for ( const t of W.trees ) if ( hypot( x - t.x, y - t.y ) < t.trunk + 0.3 ) return false;
		for ( const s of solids ) {

			if ( s.h <= 0.22 || under( s, 0 ) ) continue; // a curb or slab he steps onto, or one raised clear of the ground
			if ( s.r !== undefined && hypot( x - s.x, y - s.y ) < s.r + 0.3 ) return false;
			if ( s.x0 !== undefined && x > s.x0 - 0.3 && x < s.x1 + 0.3 && y > s.y0 - 0.3 && y < s.y1 + 0.3 ) return false;

		}

		if ( pad && hypot( x - pad[ 0 ], y - pad[ 1 ] ) < pad[ 2 ] ) return false;
		return true;

	};

	W.seg = ( a, b, pad, ignoreTree = - 1 ) => {

		const n = max( 1, Math.ceil( hypot( b[ 0 ] - a[ 0 ], b[ 1 ] - a[ 1 ] ) / 0.35 ) );
		for ( let i = 1; i <= n; i ++ ) {

			const k = i / n, x = a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * k, y = a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * k;
			if ( ! W.free( x, y, pad ) ) {

				// the goal itself may stand against its own tree
				if ( ignoreTree >= 0 && i >= n - 2 && hypot( x - W.trees[ ignoreTree ].x, y - W.trees[ ignoreTree ].y ) < W.trees[ ignoreTree ].trunk + 0.9 ) continue;
				return false;

			}

		}

		return true;

	};

	// roof grid, 1 m cells over the house outline
	const step = 1.0, gx0 = house.x0 - 1, gy0 = house.y0 - 1;
	const nx = Math.ceil( ( house.x1 - house.x0 + 2 ) / step ), ny = Math.ceil( ( house.y1 - house.y0 + 2 ) / step );
	const cells = new Map(), list = [];
	for ( let i = 0; i < nx; i ++ ) for ( let j = 0; j < ny; j ++ ) {

		const x = gx0 + ( i + 0.5 ) * step, y = gy0 + ( j + 0.5 ) * step, z = W.roofAt( x, y );
		if ( z < 0 ) continue;
		const c = { i, j, x, y, z, id: list.length, edge: false };
		cells.set( i + ',' + j, c ); list.push( c );

	}

	const N8 = [ [ 1, 0 ], [ - 1, 0 ], [ 0, 1 ], [ 0, - 1 ], [ 1, 1 ], [ 1, - 1 ], [ - 1, 1 ], [ - 1, - 1 ] ];
	for ( const c of list ) {

		c.nb = [];
		for ( const [ di, dj ] of N8 ) {

			const o = cells.get( ( c.i + di ) + ',' + ( c.j + dj ) );
			if ( ! o ) { if ( di === 0 || dj === 0 ) { c.edge = true; c.out = [ di, dj ]; } continue; }
			const d = hypot( di, dj ) * step;
			// every quarter meter along the way must be walkable: a wall ( a step in the roof surface ) is not
			let ok = true, prev = c.z;
			for ( let q = 1; q <= 4 && ok; q ++ ) {

				const zz = W.roofAt( c.x + ( o.x - c.x ) * q / 4, c.y + ( o.y - c.y ) * q / 4 );
				if ( zz < 0 || abs( zz - prev ) / ( d / 4 ) > 1.4 ) ok = false;
				prev = zz;

			}

			if ( ok ) c.nb.push( { c: o, d } );

		}

	}

	W.cells = list;
	W.nearestCell = ( x, y ) => { let b = null, bd = 1e9; for ( const c of list ) { const d = hypot( c.x - x, c.y - y ); if ( d < bd ) { bd = d; b = c; } } return b; };
	const zs = list.map( ( c ) => c.z ).sort( ( a, b ) => a - b );
	W.ridgeZ = zs.length ? zs[ Math.floor( zs.length * 0.75 ) ] : 99;
	W.roofOK = list.length > 20;
	W.orchardAt = orchardAt;

	// ------------------------------------------------------------ what the body stands on and bumps into
	const STEP = 0.22; // the tallest edge he walks onto without a jump
	W.STEP = STEP;
	for ( const t of W.trees ) t.zc = clamp( t.crownBase + ( t.h - t.crownBase ) * 0.55, t.crownBase + 0.3, t.h - 0.3 );
	W.pad = null; // { x, y, stand }: the plate and legs
	W.setPad = ( x, y, stand ) => { W.pad = { x, y, stand }; };
	const buildPoles = () => {

		W.poles = W.trees.map( ( t, i ) => ( { x: t.x, y: t.y, r: t.trunk, get top() { return t.zc; }, tree: i, crown: i } ) );
		// every upright post, pillar or pole in the solids list is climbable, round or square, thin or a brick pillar: a box no wider
		// than 0.6 m and at least 1 m tall wraps as a pole of its half width. A trunk entry ( tree: true, r, top ) is one too, unless
		// the yard's own tree list already holds a trunk there.
		for ( const s of rawSolids ) {

			let x, y, r, top, z0 = s.z0 || 0;
			if ( s.r !== undefined && ( s.r < 0.35 || s.tree ) ) { x = s.x; y = s.y; r = s.r; top = s.top ?? s.h ?? 2.4; } else if ( s.kind === 'box' && s.x0 !== undefined && ! s.walk && ! s.ladder && ! s.pad && ! s.soft ) {

				const w = s.x1 - s.x0, d = s.y1 - s.y0;
				if ( w > 0.6 || d > 0.6 || ( s.top - z0 ) < 1.0 ) continue;
				x = ( s.x0 + s.x1 ) / 2; y = ( s.y0 + s.y1 ) / 2; r = max( w, d ) / 2; top = s.top;

			} else continue;
			if ( s.tree && W.trees.some( ( t ) => hypot( t.x - x, t.y - y ) < 0.4 ) ) continue;
			W.poles.push( { x, y, r, top, tree: - 1 } );

		}

		for ( const p of townPoles ) W.poles.push( p );

	};

	buildPoles();
	// the highest support at or below zref + a step: ground, roof plane, a crown, the plate, the top of a box
	W.floorAt = ( x, y, zref ) => {

		const lim = zref + STEP;
		let z = 0, on = 'ground', tree = - 1;
		const r = W.roofAt( x, y );
		if ( r >= 0 && r <= lim && r > z ) { z = r; on = 'roof'; }
		for ( let i = 0; i < W.trees.length; i ++ ) {

			const t = W.trees[ i ];
			if ( t.zc <= lim && t.zc > z && hypot( x - t.x, y - t.y ) < t.crown * 0.85 ) { z = t.zc; on = 'crown'; tree = i; }

		}

		if ( town ) for ( const t of trunksNear( x, y, 3 ) ) if ( t.zc <= lim && t.zc > z && hypot( x - t.x, y - t.y ) < t.crown * 0.85 ) { z = t.zc; on = 'crown'; tree = - 1; }
		const p = W.pad;
		if ( p ) { const pz = 0.261 * p.stand; if ( pz <= lim && pz > z && hypot( x - p.x, y - p.y ) < 0.15 * p.stand ) { z = pz; on = 'plate'; } }
		for ( const s of solids ) {

			if ( s.h === undefined || s.stand === false || s.h > lim || s.h <= z ) continue;
			const inside = s.r !== undefined ? hypot( x - s.x, y - s.y ) < s.r : x > s.x0 && x < s.x1 && y > s.y0 && y < s.y1;
			if ( inside ) { z = s.h; on = 'solid'; }

		}

		return { z, on, tree };

	};

	// the top of whatever he would be inside at ( x, y, z ), a body radius r wide, or -1 when the air is free
	W.solidAt = ( x, y, z, r ) => {

		let top = - 1;
		const ro = W.roofAt( x, y );
		if ( ro >= 0 && z < ro - 0.1 ) top = max( top, ro );
		for ( const t of W.trees ) {

			if ( z < t.h - 0.2 && hypot( x - t.x, y - t.y ) < t.trunk + r ) top = Infinity;

		}

		if ( town ) {

			// the town's walls: the roof over any point of the body's ring is solid up to the roof
			const rt = townRoofNear( x, y, r );
			if ( rt >= 0 && z < rt - 0.1 ) top = max( top, rt );
			for ( const t of trunksNear( x, y, r + 0.5 ) ) if ( z < t.h - 0.2 && hypot( x - t.x, y - t.y ) < t.trunk + r ) top = Infinity;

		}

		const p = W.pad;
		if ( p ) {

			const d = hypot( x - p.x, y - p.y );
			if ( d < 0.15 * p.stand + r * 0.3 ) { if ( z < 0.261 * p.stand - 0.02 ) top = max( top, 0.261 * p.stand ); } else if ( d < 0.38 * p.stand + r && z < 0.254 * p.stand ) top = Infinity;

		}

		if ( orchardAt ) {

			const o = orchardAt( x, y );
			if ( o && o.d < o.block.trunk + r && z < o.block.h ) top = Infinity;

		}

		for ( const s of solids ) {

			const h = s.h ?? 1.5;
			if ( z >= h || under( s, z ) ) continue;
			const inside = s.r !== undefined ? hypot( x - s.x, y - s.y ) < s.r + r : x > s.x0 - r && x < s.x1 + r && y > s.y0 - r && y < s.y1 + r;
			if ( inside ) top = max( top, s.h ?? Infinity );

		}

		return top;

	};

	W.resolve = ( x, y, z, r ) => {

		const out = ( cx, cy, rr ) => {

			const dx = x - cx, dy = y - cy, d = hypot( dx, dy ), m = rr + r + 0.002;
			if ( d < m ) { const k = d > 1e-6 ? m / d : 0; if ( d > 1e-6 ) { x = cx + dx * k; y = cy + dy * k; } else x = cx + m; }

		};

		for ( const t of W.trees ) if ( z < t.h - 0.2 ) out( t.x, t.y, t.trunk );
		if ( town ) for ( const t of trunksNear( x, y, 1 ) ) if ( z < t.h - 0.2 ) out( t.x, t.y, t.trunk );
		const p = W.pad;
		if ( p && z < 0.254 * p.stand && hypot( x - p.x, y - p.y ) > 0.15 * p.stand ) out( p.x, p.y, 0.38 * p.stand );
		for ( const s of solids ) if ( s.r !== undefined && z < ( s.h ?? 1.5 ) && ! under( s, z ) ) out( s.x, s.y, s.r );
		return [ x, y ];

	};

	W.roofGrad = ( x, y ) => {

		const e = 0.3, a = W.roofAt( x + e, y ), b = W.roofAt( x - e, y ), c = W.roofAt( x, y + e ), d = W.roofAt( x, y - e );
		if ( a < 0 || b < 0 || c < 0 || d < 0 ) return null;
		return [ ( a - b ) / ( 2 * e ), ( c - d ) / ( 2 * e ) ];

	};

	// an eave edge within reach of ( x, y ) from outside the roof: the boundary point, the way out and the eave height
	W.eaveAt = ( x, y ) => {

		if ( W.roofAt( x, y ) >= 0 ) return null;
		let best = null;
		for ( let k = 0; k < 16; k ++ ) {

			const a = k * TAU / 16, c = cos( a ), s = sin( a );
			if ( W.roofAt( x + c * 0.6, y + s * 0.6 ) < 0 ) continue;
			let d = 0;
			while ( d < 0.6 && W.roofAt( x + c * d, y + s * d ) < 0 ) d += 0.05;
			if ( ! best || d < best.d ) best = { d, bx: x + c * d, by: y + s * d, nx: - c, ny: - s, z: W.roofAt( x + c * ( d + 0.15 ), y + s * ( d + 0.15 ) ) };

		}

		return best && best.z >= 1.5 ? best : null;

	};

	// Put the town in the world ( again ): every tree within TOWN_R of the house is a climbable trunk, a dozen beside the
	// lanes join the brain's trees ( after the yard's, so their indices stay ), and the lane points become ground nodes.
	W.attachTown = ( t ) => {

		town = t;
		trunkHash.clear(); townPoles.length = 0; W.trees.length = nYard; W.townOut = [];
		W.lanes = ( t.lanes || [] ).filter( ( p ) => hypot( p[ 0 ] - cx, p[ 1 ] - cy ) <= TOWN_R && W.free( p[ 0 ], p[ 1 ] ) );
		const cand = [];
		for ( const k of t.trees || [] ) {

			if ( hypot( k.x - cx, k.y - cy ) > TOWN_R ) continue;
			const h = k.h || 6, o = { x: k.x, y: k.y, h, crown: k.crown || 2, trunk: 0.1 + h * 0.01, crownBase: h * 0.3 };
			o.zc = clamp( o.crownBase + ( h - o.crownBase ) * 0.55, o.crownBase + 0.3, h - 0.3 );
			const key = Math.floor( o.x / TH ) + ',' + Math.floor( o.y / TH );
			if ( ! trunkHash.has( key ) ) trunkHash.set( key, [] );
			trunkHash.get( key ).push( o );
			townPoles.push( { x: o.x, y: o.y, r: o.trunk, top: o.zc, tree: - 1, crown: - 2 } );
			if ( hypot( o.x - cx, o.y - cy ) > HOME ) cand.push( o );

		}

		// brain trees: a lane point within 45 m with open ground from it to the trunk's foot, a long way apart
		const key = ( o ) => ( o.x * 12.9898 + o.y * 78.233 ) % 1;
		cand.sort( ( a, b ) => key( a ) - key( b ) );
		for ( const o of cand ) {

			if ( W.townOut.length >= 12 ) break;
			if ( W.townOut.some( ( q ) => hypot( q.x - o.x, q.y - o.y ) < 30 ) ) continue;
			let best = null, bd = 45;
			for ( const p of W.lanes ) { const d = hypot( p[ 0 ] - o.x, p[ 1 ] - o.y ); if ( d < bd ) { bd = d; best = p; } }
			if ( ! best ) continue;
			const k = ( bd - o.trunk - 0.9 ) / bd, foot = [ best[ 0 ] + ( o.x - best[ 0 ] ) * k, best[ 1 ] + ( o.y - best[ 1 ] ) * k ];
			if ( W.free( foot[ 0 ], foot[ 1 ] ) && W.seg( best, foot ) ) W.townOut.push( o );

		}

		for ( const o of W.townOut ) { o.kind = 'tree'; W.trees.push( o ); }
		buildPoles();
		return W;

	};

	if ( townIn ) W.attachTown( townIn );
	return W;

}

// -------------------------------------------------------------------------------------------- the graph

function leapOK( A, B ) {

	const h = hypot( B[ 0 ] - A[ 0 ], B[ 1 ] - A[ 1 ] ), dz = B[ 2 ] - A[ 2 ];
	if ( dz > MAX_UP ) return false;
	return h <= MAX_REACH + ( dz < 0 ? min( 2, - dz * 0.5 ) : 0 );

}

// a ballistic arc from A to B: apex 0.25 m above the higher end, so the flight time follows from the heights alone
function arc( A, B ) {

	const apex = max( A[ 2 ], B[ 2 ] ) + 0.25;
	const vz = sqrt( 2 * G * ( apex - A[ 2 ] ) ), tUp = vz / G, tDown = sqrt( 2 * max( 0.01, apex - B[ 2 ] ) / G );
	const T = tUp + tDown, h = hypot( B[ 0 ] - A[ 0 ], B[ 1 ] - A[ 1 ] );
	return { A, B, T, vz, vh: h / T, dir: atan2( B[ 1 ] - A[ 1 ], B[ 0 ] - A[ 0 ] ), roll: A[ 2 ] - B[ 2 ] >= 1.8 };

}

export class Graph {

	constructor( W ) {

		this.W = W;
		this.nodes = [];
		this.adj = [];
		const add = ( n ) => { n.id = this.nodes.length; this.nodes.push( n ); this.adj.push( [] ); return n.id; };
		const edge = ( a, b, segs, cost ) => this.adj[ a ].push( { to: b, segs, cost } );
		this.add = add; this.edge = edge;
		const h = W.house, off = 2.6;
		// ground ring of the house
		this.ring = [ [ h.x0 - off, h.y0 - off ], [ h.x1 + off, h.y0 - off ], [ h.x1 + off, h.y1 + off ], [ h.x0 - off, h.y1 + off ] ].map( ( p ) => {

			let [ x, y ] = p;
			for ( let k = 0; k < 6 && ! W.free( x, y ); k ++ ) { x += Math.sign( x - W.center[ 0 ] ); y += Math.sign( y - W.center[ 1 ] ); }
			return add( { kind: 'ground', x, y, z: 0 } );

		} );
		// the town's lane points: open ground to walk out along, each a ground node
		for ( const p of W.lanes || [] ) add( { kind: 'ground', x: p[ 0 ], y: p[ 1 ], z: 0 } );
		// trees
		this.treeNode = W.trees.map( ( t, i ) => {

			const g = add( { kind: 'ground', x: t.x, y: t.y, z: 0, tree: i } );
			return { g, c: - 1, e: - 1 };

		} );
		this.drops = [];
		this.build();

	}

	// ground node positions are those of ring, tree feet and drop feet; edges follow the straight-line test
	build() {

		const W = this.W, T = W.trees;
		// crown nodes and the climb
		T.forEach( ( t, i ) => {

			const roofLink = this.roofLink( t );
			t.zc = roofLink ? roofLink.zc : clamp( t.crownBase + ( t.h - t.crownBase ) * 0.55, t.crownBase + 0.3, t.h - 0.3 );
			const c = this.add( { kind: 'crown', x: t.x, y: t.y, z: t.zc, tree: i } );
			this.treeNode[ i ].c = c;
			const time = t.zc / CLIMB_UP;
			this.edge( this.treeNode[ i ].g, c, [ { t: 'climb', tree: i, z0: 0, z1: t.zc } ], time );
			this.edge( c, this.treeNode[ i ].g, [ { t: 'climb', tree: i, z0: t.zc, z1: 0 } ], t.zc / CLIMB_DOWN );
			t.roofLink = roofLink;

		} );
		// crown to crown
		for ( let i = 0; i < T.length; i ++ ) for ( let j = 0; j < T.length; j ++ ) {

			if ( i === j ) continue;
			const a = T[ i ], b = T[ j ];
			const d = hypot( b.x - a.x, b.y - a.y );
			if ( d < 0.5 ) continue;
			const ux = ( b.x - a.x ) / d, uy = ( b.y - a.y ) / d;
			const E = [ a.x + ux * a.crown * 0.7, a.y + uy * a.crown * 0.7, a.zc ], F = [ b.x - ux * b.crown * 0.7, b.y - uy * b.crown * 0.7, b.zc ];
			if ( ! leapOK( E, F ) ) continue;
			const ar = arc( E, F );
			this.edge( this.treeNode[ i ].c, this.treeNode[ j ].c, [ { t: 'walk', a: [ a.x, a.y, a.zc ], b: E, surf: 'crown' }, { t: 'leap', ...ar, endSurf: 'crown', tree: j }, { t: 'walk', a: F, b: [ b.x, b.y, b.zc ], surf: 'crown' } ], hypot( E[ 0 ] - a.x, E[ 1 ] - a.y ) + ar.T + hypot( F[ 0 ] - b.x, F[ 1 ] - b.y ) );

		}

		// roof cells
		this.roofNode = W.cells.map( ( c ) => this.add( { kind: 'roof', x: c.x, y: c.y, z: c.z, cell: c.id } ) );
		for ( const c of W.cells ) for ( const { c: o, d } of c.nb ) this.edge( this.roofNode[ c.id ], this.roofNode[ o.id ], [ { t: 'walk', a: [ c.x, c.y, c.z ], b: [ o.x, o.y, o.z ], surf: 'roof' } ], d / 2.2 );
		// tree to roof and back
		T.forEach( ( t, i ) => {

			const L = t.roofLink;
			if ( ! L ) return;
			const cell = W.cells[ L.cell ], P = [ cell.x, cell.y, cell.z ];
			const c = this.treeNode[ i ].c;
			const to = arc( L.E, P ), from = arc( P, L.E );
			this.edge( c, this.roofNode[ cell.id ], [ { t: 'walk', a: [ t.x, t.y, t.zc ], b: L.E, surf: 'crown' }, { t: 'leap', ...to, endSurf: 'roof' } ], hypot( L.E[ 0 ] - t.x, L.E[ 1 ] - t.y ) + to.T );
			if ( leapOK( P, L.E ) ) this.edge( this.roofNode[ cell.id ], c, [ { t: 'leap', ...from, endSurf: 'crown', tree: i }, { t: 'walk', a: L.E, b: [ t.x, t.y, t.zc ], surf: 'crown' } ], from.T + hypot( L.E[ 0 ] - t.x, L.E[ 1 ] - t.y ) );

		} );
		// the roof cells he can walk to from a tree: a raised block with walls all round is not one of them
		const seen = new Set(), stack = [];
		for ( const t of T ) if ( t.roofLink ) { seen.add( t.roofLink.cell ); stack.push( W.cells[ t.roofLink.cell ] ); }
		while ( stack.length ) { const c = stack.pop(); for ( const { c: o } of c.nb ) if ( ! seen.has( o.id ) ) { seen.add( o.id ); stack.push( o ); } }
		this.reach = seen;
		W.reach = seen;
		const rz = [ ...seen ].map( ( i ) => W.cells[ i ].z ).sort( ( a, b ) => a - b );
		W.reachRidge = rz.length ? rz[ Math.floor( rz.length * 0.7 ) ] : 99;
		// eave drops: edge cells that leap down onto clear ground outside the eave
		const edges = W.cells.filter( ( c ) => c.edge && seen.has( c.id ) ).sort( ( a, b ) => atan2( a.y - W.center[ 1 ], a.x - W.center[ 0 ] ) - atan2( b.y - W.center[ 1 ], b.x - W.center[ 0 ] ) );
		let lastP = null;
		for ( const c of edges ) {

			if ( lastP && hypot( c.x - lastP.x, c.y - lastP.y ) < 5 ) continue;
			const [ di, dj ] = c.out;
			const gx = c.x + di * 1.7, gy = c.y + dj * 1.7;
			if ( ! W.free( gx, gy ) ) continue;
			const A = [ c.x + di * 0.4, c.y + dj * 0.4, c.z ], B = [ gx, gy, 0 ];
			if ( ! leapOK( A, B ) ) continue;
			lastP = c;
			const gn = this.add( { kind: 'ground', x: gx, y: gy, z: 0 } );
			const ar = arc( A, B );
			this.edge( this.roofNode[ c.id ], gn, [ { t: 'walk', a: [ c.x, c.y, c.z ], b: A, surf: 'roof' }, { t: 'leap', ...ar, endSurf: 'ground' } ], ar.T + 1.2 );
			this.drops.push( gn );

		}

		// ground nodes see each other
		const gnodes = this.nodes.filter( ( n ) => n.kind === 'ground' );
		for ( const a of gnodes ) for ( const b of gnodes ) {

			if ( a === b ) continue;
			const ib = b.tree ?? - 1, ia = a.tree ?? - 1;
			if ( ! W.seg( [ a.x, a.y ], [ b.x, b.y ], null, ib >= 0 ? ib : ia ) ) continue;
			const t = hypot( b.x - a.x, b.y - a.y );
			this.edge( a.id, b.id, [ { t: 'walk', a: [ a.x, a.y, 0 ], b: [ b.x, b.y, 0 ], surf: 'ground', stopShort: ib >= 0 ? W.trees[ ib ].trunk + 0.3 : 0 } ], t / 3 );

		}

	}

	// the crown spot that meets the roof: a roof cell within reach of the crown's edge, at a crown height within 1.5 m of it
	roofLink( t ) {

		const W = this.W;
		if ( ! W.roofOK ) return null;
		let best = null;
		for ( const c of W.cells ) {

			const d = hypot( c.x - t.x, c.y - t.y );
			const reach = d - t.crown * 0.7;
			if ( reach > MAX_REACH - 0.2 || reach < - 0.2 ) continue;
			const zc = clamp( c.z - 1.0, t.crownBase + 0.4, t.h - 0.5 );
			if ( c.z - zc > MAX_UP - 0.1 ) continue;
			if ( ! best || reach < best.reach ) best = { cell: c.id, reach, zc, c };

		}

		if ( ! best ) return null;
		const c = best.c, d = hypot( c.x - t.x, c.y - t.y ) || 1;
		// the leap-off spot stays on the open crown, clear of the walls under the eave by a paw's reach
		let k = t.crown * 0.7;
		const at = ( k ) => [ t.x + ( c.x - t.x ) / d * k, t.y + ( c.y - t.y ) / d * k, best.zc ];
		while ( k > t.crown * 0.3 && W.solidAt( at( k )[ 0 ], at( k )[ 1 ], best.zc + 0.03, 0.2 ) > best.zc + 0.03 ) k -= 0.05;
		const E = at( k );
		if ( W.solidAt( E[ 0 ], E[ 1 ], best.zc + 0.03, 0.2 ) > best.zc + 0.03 || hypot( c.x - E[ 0 ], c.y - E[ 1 ] ) > MAX_REACH ) return null;
		return { cell: best.cell, zc: best.zc, E };

	}

	// shortest route ( seconds ) from a start descriptor to a goal descriptor: { kind: 'ground'|'roof'|'crown', x, y, z, tree }
	route( from, to, pad ) {

		const W = this.W, N = this.nodes.length;
		const extra = [];
		const adj = this.adj.map( ( l ) => l.slice() );
		const addNode = ( n ) => { n.id = N + extra.length; extra.push( n ); adj.push( [] ); return n.id; };
		const link = ( a, b, segs, cost ) => adj[ a ].push( { to: b, segs, cost } );
		const S = addNode( { ...from } ), E = addNode( { ...to } );
		const hookGround = ( n, isStart ) => {

			for ( const g of this.nodes ) {

				if ( g.kind !== 'ground' ) continue;
				const it = g.tree ?? - 1;
				const ok = W.seg( [ n.x, n.y ], [ g.x, g.y ], pad, it );
				if ( ! ok ) continue;
				const segs = isStart ? [ { t: 'walk', a: [ n.x, n.y, 0 ], b: [ g.x, g.y, 0 ], surf: 'ground', stopShort: it >= 0 ? W.trees[ it ].trunk + 0.3 : 0 } ] : [ { t: 'walk', a: [ g.x, g.y, 0 ], b: [ n.x, n.y, 0 ], surf: 'ground' } ];
				if ( isStart ) link( n.id, g.id, segs, hypot( g.x - n.x, g.y - n.y ) / 3 ); else link( g.id, n.id, segs, hypot( g.x - n.x, g.y - n.y ) / 3 );

			}

			if ( isStart ) { if ( W.seg( [ n.x, n.y ], [ to.x, to.y ], pad, to.tree ?? - 1 ) && to.kind === 'ground' ) link( S, E, [ { t: 'walk', a: [ n.x, n.y, 0 ], b: [ to.x, to.y, 0 ], surf: 'ground' } ], hypot( to.x - n.x, to.y - n.y ) / 3 ); }

		};

		for ( const [ n, isStart ] of [ [ extra[ 0 ], true ], [ extra[ 1 ], false ] ] ) {

			if ( n.kind === 'ground' ) hookGround( n, isStart );
			else if ( n.kind === 'roof' ) {

				const c = W.nearestCell( n.x, n.y );
				const cn = this.roofNode[ c.id ];
				const segs = isStart ? [ { t: 'walk', a: [ n.x, n.y, n.z ], b: [ c.x, c.y, c.z ], surf: 'roof' } ] : [ { t: 'walk', a: [ c.x, c.y, c.z ], b: [ n.x, n.y, n.z ], surf: 'roof' } ];
				if ( isStart ) link( n.id, cn, segs, 0.1 ); else link( cn, n.id, segs, 0.1 );

			} else if ( n.kind === 'crown' ) {

				const cn = this.treeNode[ n.tree ].c, t = W.trees[ n.tree ];
				if ( isStart ) link( n.id, cn, [ { t: 'walk', a: [ n.x, n.y, n.z ], b: [ t.x, t.y, t.zc ], surf: 'crown' } ], 0.1 );
				else link( cn, n.id, [], 0.1 );

			}

		}

		// two ground spots near the pad with the pad between them: walk round it on a ring just outside its disc, the short
		// way when that is clear, instead of out to a far graph node and back
		if ( pad && from.kind === 'ground' && to.kind === 'ground' && hypot( from.x - pad[ 0 ], from.y - pad[ 1 ] ) < 8 && hypot( to.x - pad[ 0 ], to.y - pad[ 1 ] ) < 8 ) {

			const R = pad[ 2 ] + 0.2, ang = ( p ) => atan2( p.y - pad[ 1 ], p.x - pad[ 0 ] ), a0 = ang( from ), d = wrap( ang( to ) - a0 );
			for ( const sweep of [ d, d - Math.sign( d || 1 ) * TAU ] ) {

				const n = max( 1, Math.ceil( abs( sweep ) / 0.4 ) ), pts = [ [ from.x, from.y ] ];
				for ( let k = 0; k <= n; k ++ ) { const a = a0 + sweep * k / n; pts.push( [ pad[ 0 ] + cos( a ) * R, pad[ 1 ] + sin( a ) * R ] ); }
				pts.push( [ to.x, to.y ] );
				let ok = true, len = 0;
				for ( let k = 1; k < pts.length && ok; k ++ ) { ok = W.seg( pts[ k - 1 ], pts[ k ], pad, k === pts.length - 1 ? to.tree ?? - 1 : - 1 ); len += hypot( pts[ k ][ 0 ] - pts[ k - 1 ][ 0 ], pts[ k ][ 1 ] - pts[ k - 1 ][ 1 ] ); }
				if ( ! ok ) continue;
				link( S, E, pts.slice( 1 ).map( ( p, k ) => ( { t: 'walk', a: [ pts[ k ][ 0 ], pts[ k ][ 1 ], 0 ], b: [ p[ 0 ], p[ 1 ], 0 ], surf: 'ground' } ) ), len / 3 );
				break;

			}

		}

		// Dijkstra
		const dist = new Float64Array( adj.length ).fill( Infinity ), prev = new Int32Array( adj.length ).fill( - 1 ), via = new Array( adj.length ), done = new Uint8Array( adj.length );
		dist[ S ] = 0;
		for ( ;; ) {

			let u = - 1, bd = Infinity;
			for ( let i = 0; i < dist.length; i ++ ) if ( ! done[ i ] && dist[ i ] < bd ) { bd = dist[ i ]; u = i; }
			if ( u < 0 || u === E ) break;
			done[ u ] = 1;
			for ( const e of adj[ u ] ) { const nd = bd + e.cost; if ( nd < dist[ e.to ] ) { dist[ e.to ] = nd; prev[ e.to ] = u; via[ e.to ] = e; } }

		}

		if ( ! isFinite( dist[ E ] ) ) return null;
		const out = [];
		for ( let v = E; v !== S; v = prev[ v ] ) out.unshift( ...via[ v ].segs.map( ( g ) => ( { ...g } ) ) );
		return out;

	}

}

// -------------------------------------------------------------------------------------------- the brain

const SPEEDS = { walk: 0.9, amble: 3.0, gallop: 5.0 };
const maxOf = [ 1.2, 3.5, 5.0 ];

// The roaming brain. It never places him: each frame it reads the body and writes an intent for MonkeyBody.step.
export class Roamer {

	constructor( { world, seed = 1 } ) {

		this.W = world;
		this.graph = new Graph( world );
		this.rand = rng( seed );
		this.plan = [];
		this.seg = null;
		this.sub = 'idle';
		this.subT = 3 + this.rand() * 6;
		this.act = 'rest';
		this.after = { sub: 'idle', dur: 6 };
		this.goal = null;
		this.speed = SPEEDS.walk;
		this.mode = 'free';
		this.gaze = null;
		this.gazeT = 0;
		this.arrived = false;
		this.t = 0;
		this.chaseAt = - 99;
		this.goalKey = '';
		this.retry = 0;
		this.lost = false;
		this.prevMode = 'free';

	}

	// the world changed ( the town arrived ): plan again over the new graph
	rebuild() {

		this.graph = new Graph( this.W );
		this.plan = []; this.seg = null; this.goal = null;
		this.act = 'rest'; this.after = { sub: 'idle', dur: 2 }; this.startSub();

	}

	where( b ) {

		let kind = b.state === 'climb' ? 'crown' : b.on === 'crown' ? 'crown' : b.on === 'roof' ? 'roof' : 'ground';
		const tree = b.state === 'climb' && b.pole ? b.pole.tree : b.tree;
		// a town tree that is not one of the brain's: plan from the ground
		if ( kind === 'crown' && ! ( tree >= 0 && this.graph.treeNode[ tree ] ) ) kind = 'ground';
		return { kind, x: b.x, y: b.y, z: b.z, tree };

	}

	// ------------------------------------------------------------ choices

	randIn( a, b ) { return a + ( b - a ) * this.rand(); }

	pickFree( cx, cy, r0, r1, pad ) {

		for ( let k = 0; k < 40; k ++ ) {

			const a = this.rand() * TAU, r = this.randIn( r0, r1 ), x = cx + cos( a ) * r, y = cy + sin( a ) * r;
			if ( this.W.free( x, y, pad ) ) return [ x, y ];

		}

		return null;

	}

	padDisc( ctx ) { return ctx.pad ? [ ctx.pad[ 0 ], ctx.pad[ 1 ], 0.62 * ( ctx.stand || 1 ) ] : null; }

	choose( b, ctx ) {

		const W = this.W, here = this.where( b ), pad = this.padDisc( ctx );
		const roofOK = W.roofOK && W.trees.some( ( t ) => t.roofLink );
		const opts = [
			[ 'rest', 26 ], [ 'forage', 12 ], [ 'wander', 14 ], [ 'run', 7 ], [ 'tree', W.trees.length ? 10 : 0 ],
			[ 'roof', roofOK ? 11 : 0 ], [ 'hide', 7 ], [ 'pad', ctx.pad ? 4 : 0 ], [ 'town', W.townOut && W.townOut.length ? 5 : 0 ],
		];
		const total = opts.reduce( ( s, o ) => s + o[ 1 ], 0 );
		let u = this.rand() * total, name = 'rest';
		for ( const [ n, w ] of opts ) { if ( ( u -= w ) <= 0 ) { name = n; break; } }
		// up a tree or on the roof he mostly stays a while
		if ( here.kind !== 'ground' && this.rand() < 0.5 ) name = 'rest';
		if ( ctx.stay ) name = 'rest';
		return this.begin( name, here, ctx, pad );

	}

	begin( name, here, ctx, pad ) {

		const W = this.W, G_ = this.graph, c = ctx.pad || W.center;
		let goal = null, after = { sub: 'idle', dur: this.randIn( 8, 24 ) }, speed = SPEEDS.walk, label = name;
		if ( name === 'rest' ) {

			const subs = [ 'idle', 'sit', 'sit', 'groom', 'look', 'sit' ];
			after = { sub: subs[ Math.floor( this.rand() * subs.length ) ], dur: this.randIn( 12, 45 ) };
			if ( here.kind === 'roof' ) after.dur += 15;

		} else if ( name === 'forage' ) {

			const p = this.pickFree( here.x, here.y, 3, 12, pad ); if ( ! p ) return false;
			goal = { kind: 'ground', x: p[ 0 ], y: p[ 1 ], z: 0 }; speed = this.rand() < 0.4 ? SPEEDS.amble : SPEEDS.walk; after = { sub: 'forage', dur: this.randIn( 6, 16 ) };

		} else if ( name === 'wander' ) {

			const p = this.pickFree( here.x, here.y, 6, 22, pad ); if ( ! p ) return false;
			goal = { kind: 'ground', x: p[ 0 ], y: p[ 1 ], z: 0 }; speed = this.rand() < 0.5 ? SPEEDS.amble : SPEEDS.walk; after = { sub: this.rand() < 0.5 ? 'look' : 'idle', dur: this.randIn( 4, 14 ) };

		} else if ( name === 'run' ) {

			const ring = G_.ring.map( ( i ) => G_.nodes[ i ] ).sort( ( a, b ) => hypot( b.x - here.x, b.y - here.y ) - hypot( a.x - here.x, a.y - here.y ) );
			const n = ring[ Math.floor( this.rand() * 2 ) ];
			goal = { kind: 'ground', x: n.x, y: n.y, z: 0 }; speed = SPEEDS.gallop; after = { sub: 'look', dur: this.randIn( 4, 10 ) };

		} else if ( name === 'tree' ) {

			const i = Math.floor( this.rand() * W.trees.length ), t = W.trees[ i ];
			goal = { kind: 'crown', x: t.x, y: t.y, z: t.zc, tree: i }; speed = SPEEDS.amble; after = { sub: 'sit', dur: this.randIn( 8, 26 ), hops: Math.floor( this.rand() * 3 ) };

		} else if ( name === 'town' ) {

			// out along the lane to one of the town trees beside it, up to its crown
			const t = W.townOut[ Math.floor( this.rand() * W.townOut.length ) ];
			goal = { kind: 'crown', x: t.x, y: t.y, z: t.zc, tree: W.trees.indexOf( t ) }; speed = SPEEDS.amble; after = { sub: 'sit', dur: this.randIn( 15, 40 ) };

		} else if ( name === 'roof' ) {

			const top = W.cells.filter( ( c2 ) => W.reach && W.reach.has( c2.id ) && c2.z >= W.reachRidge );
			const c2 = top[ Math.floor( this.rand() * top.length ) ];
			goal = { kind: 'roof', x: c2.x, y: c2.y, z: c2.z }; speed = SPEEDS.amble; after = { sub: [ 'sit', 'groom', 'look' ][ Math.floor( this.rand() * 3 ) ], dur: this.randIn( 18, 45 ) };

		} else if ( name === 'hide' ) {

			const behind = this.rand() < 0.6;
			let p = null;
			if ( behind ) {

				const h = W.house, away = atan2( W.center[ 1 ] - c[ 1 ], W.center[ 0 ] - c[ 0 ] );
				p = this.pickFree( W.center[ 0 ] + cos( away ) * ( h.x1 - h.x0 ) * 0.62, W.center[ 1 ] + sin( away ) * ( h.y1 - h.y0 ) * 0.62, 0, 5, pad );

			} else {

				// a spot among the orchard rows, out of sight of the pad
				for ( let k = 0; k < 120 && ! p; k ++ ) {

					const a = this.rand() * TAU, r = this.randIn( 22, 70 ), x = W.center[ 0 ] + cos( a ) * r, y = W.center[ 1 ] + sin( a ) * r;
					const q = W.orchardAt ? W.orchardAt( x, y ) : null;
					if ( q && W.free( x, y, pad ) && W.free( q.x + 1.2, q.y + 0.8, pad ) ) p = [ q.x + 1.2, q.y + 0.8 ];

				}

			}

			if ( ! p ) return false;
			goal = { kind: 'ground', x: p[ 0 ], y: p[ 1 ], z: 0 }; speed = SPEEDS.amble; after = { sub: this.rand() < 0.5 ? 'forage' : 'sit', dur: this.randIn( 25, 60 ) }; label = behind ? 'hide:house' : 'hide:orchard';

		} else if ( name === 'pad' ) {

			const p = this.pickFree( ctx.pad[ 0 ], ctx.pad[ 1 ], 1.6 * ( ctx.stand || 1 ), 3.5 * ( ctx.stand || 1 ), pad ); if ( ! p ) return false;
			goal = { kind: 'ground', x: p[ 0 ], y: p[ 1 ], z: 0 }; after = { sub: 'sit', dur: this.randIn( 10, 30 ) };

		}

		this.act = label; this.after = after; this.speed = speed; this.goal = goal; this.arrived = false;
		if ( goal ) {

			const plan = G_.route( here, goal, pad );
			if ( ! plan ) { this.act = 'rest'; this.goal = null; this.after = { sub: 'idle', dur: this.randIn( 8, 20 ) }; this.startSub(); return false; }
			this.plan = plan;

		} else { this.plan = []; this.startSub(); }

		this.seg = null;
		return true;

	}

	startSub( dur ) {

		const a = this.after || { sub: 'idle', dur: 8 };
		this.sub = a.sub; this.subT = dur ?? a.dur; this.goal = null;

	}

	goTo( b, goal, speed, ctx, after ) {

		const plan = this.graph.route( this.where( b ), goal, this.padDisc( ctx ) );
		this.plan = plan || []; this.seg = null; this.speed = speed; this.goal = plan ? goal : null; this.after = after; this.arrived = false;
		return !! plan;

	}

	// ------------------------------------------------------------ the frame

	// ctx: { mode, pad, stand, nose, target, goto: { x, y, tol, pace }, hold } ; returns { intent, act, sub, gaze, arrived }
	update( dt, b, ctx ) {

		dt = clamp( dt, 0, 0.1 );
		this.t += dt;
		const mode = ctx.mode || 'free';
		const key = mode === 'goto' && ctx.goto ? ctx.goto.x.toFixed( 1 ) + ',' + ctx.goto.y.toFixed( 1 ) : '';
		if ( mode !== this.prevMode || key !== this.goalKey ) { this.goalKey = key; this.prevMode = mode; this.enterMode( mode, b, ctx ); }
		const intent = { move: [ 0, 0 ], yaw: b.heading, run: 0, jump: false, grab: false, crouch: false, face: false, launch: null };
		this.mode = mode;
		if ( b.state === 'ride' ) return this.out( intent, b, ctx, dt );
		// knocked off the plan ( a fall, a roll ): wait for the ground, then plan again
		const flying = this.seg && this.seg.t === 'leap' && this.seg.fired;
		if ( ( b.state === 'air' || b.state === 'roll' || b.state === 'hang' ) && ! flying ) { if ( this.seg || this.plan.length ) { this.plan = []; this.seg = null; this.lost = true; } return this.out( intent, b, ctx, dt ); }
		if ( this.lost && b.state === 'ground' ) { this.lost = false; this.replan( b, ctx ); }
		if ( mode === 'chase' ) this.chase( b, ctx );
		if ( mode === 'hold' || ctx.hold ) { this.plan = []; this.seg = null; }
		if ( ! this.seg && this.plan.length ) this.seg = this.begSeg( this.plan.shift(), b );
		if ( this.seg ) this.exec( this.seg, b, intent, dt, ctx );
		else {

			this.arrived = mode === 'goto' && ctx.goto ? hypot( ctx.goto.x - b.x, ctx.goto.y - b.y ) < ( ctx.goto.tol ?? 0.4 ) : true;
			if ( mode === 'goto' && ctx.goto && ! this.arrived && ! this.plan.length && b.state === 'ground' ) { this.retry -= dt; if ( this.retry <= 0 ) { this.retry = 1.5; this.enterMode( mode, b, ctx ); } }
			if ( ( mode === 'watch' || mode === 'chase' ) && ctx.nose ) { intent.face = true; intent.yaw = atan2( ctx.nose[ 1 ] - b.y, ctx.nose[ 0 ] - b.x ); }
			if ( mode === 'free' ) {

				this.subT -= dt;
				if ( this.subT <= 0 ) {

					if ( this.after && this.after.hops > 0 && b.on === 'crown' ) {

						// a hop to a neighboring crown
						this.after = { ...this.after, hops: this.after.hops - 1 };
						const nb = this.graph.adj[ this.graph.treeNode[ b.tree ].c ].filter( ( e ) => this.graph.nodes[ e.to ].kind === 'crown' && e.segs.length === 3 );
						if ( nb.length ) { const e = nb[ Math.floor( this.rand() * nb.length ) ]; this.plan = e.segs.map( ( s ) => ( { ...s } ) ); this.speed = SPEEDS.amble; this.after.dur = this.randIn( 5, 12 ); }
						else this.subT = 6;

					} else this.choose( b, ctx );

				}

			}

		}

		return this.out( intent, b, ctx, dt );

	}

	replan( b, ctx ) {

		if ( this.mode === 'goto' || this.mode === 'watch' ) this.enterMode( this.mode, b, ctx );
		else if ( this.mode === 'free' ) { this.act = 'rest'; this.after = { sub: 'idle', dur: this.randIn( 2, 6 ) }; this.startSub(); }

	}

	enterMode( mode, b, ctx ) {

		const here = this.where( b ), W = this.W;
		if ( mode === 'goto' && ctx.goto ) {

			this.act = ctx.act || 'recall';
			this.goTo( b, { kind: 'ground', x: ctx.goto.x, y: ctx.goto.y, z: 0 }, ctx.goto.pace ?? SPEEDS.gallop, ctx, { sub: 'wait', dur: 1e9 } );

		} else if ( mode === 'watch' && ctx.pad ) {

			this.act = 'watch';
			let g = null;
			if ( W.roofOK && ( here.kind === 'roof' || ( here.kind === 'crown' && W.trees[ here.tree ]?.roofLink ) ) ) {

				const near = W.cells.filter( ( c ) => W.reach && W.reach.has( c.id ) && ( c.edge || c.z >= W.reachRidge ) ).sort( ( a, c ) => hypot( a.x - ctx.pad[ 0 ], a.y - ctx.pad[ 1 ] ) - hypot( c.x - ctx.pad[ 0 ], c.y - ctx.pad[ 1 ] ) )[ 0 ];
				if ( near && hypot( near.x - ctx.pad[ 0 ], near.y - ctx.pad[ 1 ] ) < 60 ) g = { kind: 'roof', x: near.x, y: near.y, z: near.z };

			}

			if ( ! g ) {

				const s = ctx.stand || 1;
				const p = this.pickFree( ctx.pad[ 0 ], ctx.pad[ 1 ], 3.5 * s, 6 * s, this.padDisc( ctx ) ) || [ ctx.pad[ 0 ] + 4, ctx.pad[ 1 ] ];
				g = { kind: 'ground', x: p[ 0 ], y: p[ 1 ], z: 0 };

			}

			this.goTo( b, g, SPEEDS.gallop, ctx, { sub: 'look', dur: 1e9 } );

		} else if ( mode === 'chase' ) {

			this.act = 'chase'; this.chaseAt = - 99; this.sub = 'look'; this.after = { sub: 'look', dur: 1e9 };

		} else if ( mode === 'free' ) {

			// settles where he is, or finishes the climb he began
			this.act = 'rest'; this.after = { sub: 'idle', dur: this.randIn( 3, 9 ) }; this.plan = []; this.seg = null; this.startSub();

		}

	}

	chase( b, ctx ) {

		if ( ! ctx.target || this.t - this.chaseAt < 0.5 ) return;
		if ( this.seg && ( this.seg.t === 'leap' || this.seg.t === 'climb' ) ) return;
		this.chaseAt = this.t;
		const here = this.where( b ), tx = ctx.target[ 0 ], ty = ctx.target[ 1 ];
		const d = hypot( tx - b.x, ty - b.y );
		const k = d > 1.7 ? ( d - 1.7 ) / d : 0;
		const goal = { kind: 'ground', x: b.x + ( tx - b.x ) * k, y: b.y + ( ty - b.y ) * k, z: 0 };
		const pace = clamp( ( d - 2 ) * 1.5, 0, 5.5 );
		if ( here.kind === 'ground' && this.W.seg( [ b.x, b.y ], [ goal.x, goal.y ], this.padDisc( ctx ) ) ) {

			this.plan = [ { t: 'walk', a: [ b.x, b.y, 0 ], b: [ goal.x, goal.y, 0 ], surf: 'ground' } ]; this.seg = null; this.speed = pace; return;

		}

		const plan = this.graph.route( here, goal, this.padDisc( ctx ) );
		if ( plan ) { this.plan = plan; this.seg = null; this.speed = max( 0.9, pace ); }

	}

	// ------------------------------------------------------------ segments -> intents

	begSeg( s, b ) {

		const seg = { ...s, u: 0, t0: this.t, d0: 1e9, stall: 0 };
		if ( s.t === 'walk' ) {

			const dx = s.b[ 0 ] - b.x, dy = s.b[ 1 ] - b.y, d = hypot( dx, dy );
			seg.goal = d > 1e-4 && s.stopShort ? [ s.b[ 0 ] - dx / d * s.stopShort, s.b[ 1 ] - dy / d * s.stopShort ] : [ s.b[ 0 ], s.b[ 1 ] ];
			seg.tol = s.surf === 'crown' ? 0.45 : s.stopShort ? 0.3 : 0.28;

		}

		return seg;

	}

	done( b, ctx ) {

		this.seg = null;
		if ( ! this.plan.length ) {

			if ( this.mode === 'free' ) this.startSub(); else this.arrived = true;

		}

	}

	abort( b, ctx ) {

		this.plan = []; this.seg = null;
		if ( this.mode === 'free' ) { this.act = 'rest'; this.after = { sub: 'idle', dur: this.randIn( 2, 5 ) }; this.startSub(); }

	}

	exec( s, b, I, dt, ctx ) {

		if ( s.t === 'walk' ) {

			const dx = s.goal[ 0 ] - b.x, dy = s.goal[ 1 ] - b.y, d = hypot( dx, dy );
			if ( d < s.tol ) { this.done( b, ctx ); return; }
			if ( d < s.d0 - 0.02 ) { s.d0 = d; s.stall = 0; } else s.stall += dt;
			if ( s.stall > 2.5 ) { this.abort( b, ctx ); return; }
			const yaw = atan2( dy, dx );
			let vt = this.speed;
			if ( s.surf === 'roof' ) vt = min( vt, 3.0 );
			if ( s.surf === 'crown' ) vt = min( vt, 1.4 );
			const last = this.plan.length === 0;
			if ( last ) vt = min( vt, max( 0.7, d * 2.2 ) );
			const run = vt > 3.6 ? 2 : vt > 1.3 ? 1 : 0;
			let mag = min( 1, vt / maxOf[ run ] );
			if ( abs( wrap( yaw - b.heading ) ) > 0.9 && b.moving > 1.0 ) mag *= 0.3;
			I.move = [ mag, 0 ]; I.yaw = yaw; I.run = run;

		} else if ( s.t === 'climb' ) {

			const t = this.W.trees[ s.tree ], up = s.z1 > s.z0;
			if ( b.state === 'climb' && b.pole && b.pole.tree === s.tree ) {

				s.attached = true;
				I.grab = true; I.move = [ up ? 1 : - 1, 0 ]; I.yaw = b.heading;
				s.stall = 0;
				return;

			}

			if ( s.attached && b.state === 'ground' ) { this.done( b, ctx ); return; }
			if ( b.state !== 'ground' ) return;
			const d = hypot( t.x - b.x, t.y - b.y );
			if ( d > t.trunk + 0.12 + 0.5 ) {

				// walk up to the trunk
				I.move = [ 0.5, 0 ]; I.yaw = atan2( t.y - b.y, t.x - b.x ); I.run = 0;

			} else { I.grab = true; I.yaw = atan2( t.y - b.y, t.x - b.x ); I.face = true; }

			if ( this.t - s.t0 > 12 ) this.abort( b, ctx );

		} else if ( s.t === 'leap' ) {

			s.u += dt;
			const B = s.B;
			if ( ! s.fired ) {

				// crouch for a beat, facing the landing, then the planned arc from where he actually stands
				I.crouch = true; I.face = true; I.yaw = atan2( B[ 1 ] - b.y, B[ 0 ] - b.x );
				if ( s.u > 0.14 && abs( wrap( I.yaw - b.heading ) ) < 0.4 && b.state === 'ground' ) {

					const A = [ b.x, b.y, b.z ], dz = B[ 2 ] - A[ 2 ], h = hypot( B[ 0 ] - A[ 0 ], B[ 1 ] - A[ 1 ] );
					if ( dz > MAX_UP + 0.6 || h > MAX_REACH + 1.2 + ( dz < 0 ? min( 2, - dz * 0.5 ) : 0 ) ) { this.abort( b, ctx ); return; }
					const a = arc( A, B );
					I.launch = { dir: a.dir, vh: a.vh, vz: a.vz };
					s.fired = true; s.tFire = this.t;

				}

				if ( s.u > 6 ) this.abort( b, ctx );

			} else if ( b.state === 'ground' || b.state === 'climb' || b.state === 'hang' ) {

				const miss = hypot( B[ 0 ] - b.x, B[ 1 ] - b.y );
				if ( b.state !== 'ground' ) { this.abort( b, ctx ); return; }
				if ( miss > 1.8 && ( this.plan.length || s.endSurf !== 'ground' ) ) { this.abort( b, ctx ); return; }
				this.done( b, ctx );

			}

		}

	}

	// ------------------------------------------------------------ gaze and output

	out( intent, b, ctx, dt ) {

		return { intent, act: this.act, sub: this.sub, gaze: this.gazeFor( b, ctx, dt ), arrived: this.arrived, busy: !! ( this.seg || this.plan.length ) };

	}

	gazeFor( b, ctx, dt ) {

		this.gazeT -= dt;
		if ( ctx.nose && ( this.mode === 'watch' || this.mode === 'chase' ) ) return ctx.nose;
		if ( this.gazeT > 0 && this.gaze ) return this.gaze;
		this.gazeT = this.randIn( 2, 6 );
		const a = b.heading + this.randIn( - 1.6, 1.6 ), d = this.randIn( 5, 14 );
		this.gaze = [ b.x + cos( a ) * d, b.y + sin( a ) * d, b.z + this.randIn( 0.2, 2.5 ) ];
		return this.gaze;

	}

}
