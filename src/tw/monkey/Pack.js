import { Group, Mesh, Vector3, Quaternion, Matrix4, MathUtils, BufferGeometry, Float32BufferAttribute, RoundedBoxGeometry, CylinderGeometry, TorusGeometry } from '../engine/index.js';
import { Material } from '../engine/render/Material.js';

// The parachute pack and harness the capuchin wears while he rides: a small nylon pack on his back, a chest ring and a
// waist ring of webbing, two shoulder straps that run from the pack over his shoulders into the chest ring, and, once
// the pack has opened, two risers that rise from the shoulder straps to the links the canopy lines end on.
//
// Everything is authored in the model's bind pose ( +Z forward along the spine, +Y up, +X to his left, metres ) and is
// carried by the bone that owns that stretch of the body, so it moves with the skin: the pack and the straps on spine1
// and spine2, the waist ring on the pelvis. The torso is modelled as an ellipse about the spine, which every strap
// follows, a little outside the fur.
//
//   const pack = new Pack( scene, model );  pack.update( groupMatrixWorld, openAmount );  pack.visible = true;

const YC = 0.234; // torso centre height in the bind pose
const FUR = 0.016; // the shell fur stands this far off the skin
const STRAP_W = 0.016, STRAP_T = 0.0035;

const _a = new Vector3(), _b = new Vector3(), _c = new Vector3(), _n = new Vector3(), _w = new Vector3(), _t = new Vector3();
const _m = new Matrix4(), _q = new Quaternion(), _s = new Vector3( 1, 1, 1 );

// a point on the torso at z, turned by theta from the top of the back ( 0 ) around the flank ( +-pi/2 ) to the belly ( pi )
function onTorso( z, theta, lift = 0, rx = 0.066 + FUR, ry = 0.054 + FUR ) {

	return new Vector3( Math.sin( theta ) * ( rx + lift ), YC + Math.cos( theta ) * ( ry + lift ), z );

}

// a flat strap of webbing along a path, lying on the torso: width across the spine direction, thickness outward
function webbing( pts, closed = false ) {

	const n = pts.length, P = [], N = [], W = [];
	for ( let i = 0; i < n; i ++ ) {

		const a = closed ? pts[ ( i + n - 1 ) % n ] : pts[ Math.max( i - 1, 0 ) ], b = closed ? pts[ ( i + 1 ) % n ] : pts[ Math.min( i + 1, n - 1 ) ];
		_t.subVectors( b, a ).normalize();
		_n.copy( pts[ i ] ).sub( _c.set( 0, YC, pts[ i ].z ) ).normalize();
		_w.crossVectors( _n, _t ).normalize();
		if ( i === 0 ? _w.z < 0 : _w.dot( W[ i - 1 ] ) < 0 ) _w.negate();
		P.push( pts[ i ].clone() ); N.push( _n.clone() ); W.push( _w.clone() );

	}

	const pos = [], nor = [], idx = [];
	const hw = STRAP_W / 2, th = STRAP_T;
	const corner = ( i, sw, so ) => _a.copy( P[ i ] ).addScaledVector( W[ i ], sw * hw ).addScaledVector( N[ i ], so * th );
	// build four long faces, section by section
	const last = closed ? n : n - 1;
	const faces = [ [ - 1, 1, 1, 1, 'outer' ], [ 1, 0, - 1, 0, 'inner' ], [ 1, 0, 1, 1, 'sideR' ], [ - 1, 1, - 1, 0, 'sideL' ] ];
	for ( let i = 0; i < last; i ++ ) {

		const j = ( i + 1 ) % n;
		for ( const [ s0, o0, s1, o1, kind ] of faces ) {

			const base = pos.length / 3;
			const v = [ [ i, s0, o0 ], [ i, s1, o1 ], [ j, s1, o1 ], [ j, s0, o0 ] ];
			for ( const [ k, s, o ] of v ) {

				corner( k, s, o );
				pos.push( _a.x, _a.y, _a.z );
				if ( kind === 'outer' ) nor.push( N[ k ].x, N[ k ].y, N[ k ].z ); else if ( kind === 'inner' ) nor.push( - N[ k ].x, - N[ k ].y, - N[ k ].z );
				else { const sg = kind === 'sideR' ? 1 : - 1; nor.push( W[ k ].x * sg, W[ k ].y * sg, W[ k ].z * sg ); }

			}

			idx.push( base, base + 1, base + 2, base, base + 2, base + 3 );

		}

	}

	const g = new BufferGeometry();
	g.setAttribute( 'position', new Float32BufferAttribute( pos, 3 ) );
	g.setAttribute( 'normal', new Float32BufferAttribute( nor, 3 ) );
	g.setIndex( idx );
	return g;

}

export class Pack {

	// model: the skinned capuchin ( its node names and inverse bind matrices place the parts )
	constructor( scene, model ) {

		this.model = model;
		const names = model.gltf.nodes.map( ( n ) => n.name );
		this.bone = { spine1: names.indexOf( 'spine1' ), spine2: names.indexOf( 'spine2' ), pelvis: names.indexOf( 'pelvis' ), hand_L: names.indexOf( 'hand_L' ), hand_R: names.indexOf( 'hand_R' ) };
		this.ok = this.bone.spine1 >= 0 && this.bone.spine2 >= 0 && this.bone.pelvis >= 0;
		this.root = new Group();
		this.root.name = 'ParachutePack';
		this.root.matrixAutoUpdate = false;
		const mk = ( o ) => new Material( { underwaterLighting: 'lite', ...o } );
		const nylon = mk( { name: 'pack-nylon', color: [ 0.8, 0.26, 0.07 ], roughness: 0.74, metalness: 0 } );
		const nylon2 = mk( { name: 'pack-lid', color: [ 0.68, 0.2, 0.05 ], roughness: 0.74, metalness: 0 } );
		const web = mk( { name: 'pack-webbing', color: [ 0.045, 0.047, 0.055 ], roughness: 0.82, metalness: 0 } );
		const dark = mk( { name: 'pack-inside', color: [ 0.012, 0.012, 0.014 ], roughness: 0.95, metalness: 0 } );
		const steel = mk( { name: 'pack-hardware', color: [ 0.62, 0.64, 0.66 ], roughness: 0.3, metalness: 1 } );
		const blue = mk( { name: 'pack-bundle', color: [ 0.07, 0.36, 0.62 ], roughness: 0.7, metalness: 0 } );
		this.materials = [ nylon, nylon2, web, dark, steel, blue ];
		const grp = ( name ) => { const g = new Group(); g.name = name; g.matrixAutoUpdate = false; this.root.add( g ); return g; };
		this.g = { spine1: grp( 'pack-spine1' ), spine2: grp( 'pack-spine2' ), pelvis: grp( 'pack-pelvis' ) };
		const add = ( parent, geo, mat, pos, quat, cast = true ) => {

			const m = new Mesh( geo, mat );
			if ( pos ) m.position.copy( pos );
			if ( quat ) m.quaternion.copy( quat );
			m.castShadow = cast;
			parent.add( m );
			return m;

		};

		// the pack lies on the back, tilted with it ( the back rises toward the shoulders ), clear of the fur
		const tilt = - 0.14, back = 0.2725 + FUR - 0.004;
		const packQ = new Quaternion().setFromAxisAngle( new Vector3( 1, 0, 0 ), tilt );
		const pk = new Group(); pk.position.set( 0, back + 0.0275, - 0.045 ); pk.quaternion.copy( packQ ); this.g.spine1.add( pk );
		const L = 0.13, Wd = 0.095, Tk = 0.04;
		add( pk, new RoundedBoxGeometry( Wd, Tk, L, 4, 0.017 ), nylon, null, null );
		// the recess the lid closes over ( black ) and the folded canopy that shows when it opens
		const rim = new Vector3( 0, Tk / 2 + 0.0004, 0 );
		add( pk, new RoundedBoxGeometry( Wd * 0.88, 0.002, L * 0.86, 2, 0.001 ), dark, rim, null, false );
		this.bundle = add( pk, new RoundedBoxGeometry( Wd * 0.8, 0.02, L * 0.7, 3, 0.008 ), blue, new Vector3( 0, Tk / 2 + 0.006, 0 ), null, false );
		// the lid: hinged at its rear edge, lifting off the front
		this.lid = new Group();
		this.lid.position.set( 0, Tk / 2 + 0.0055, - L * 0.49 );
		pk.add( this.lid );
		add( this.lid, new RoundedBoxGeometry( Wd * 0.98, 0.011, L * 0.98, 3, 0.0045 ), nylon2, new Vector3( 0, 0, L * 0.49 ), null );
		this.lidAngle = 0;
		// a ripcord grip on the lid and the stitched seam of the pack
		add( this.lid, new TorusGeometry( 0.011, 0.0016, 6, 16 ), steel, new Vector3( 0.026, 0.008, L * 0.8 ), new Quaternion().setFromAxisAngle( new Vector3( 1, 0, 0 ), Math.PI / 2 ), false );
		add( pk, new RoundedBoxGeometry( Wd * 1.002, 0.004, L * 1.002, 2, 0.0015 ), web, new Vector3( 0, - Tk / 2 + 0.014, 0 ), null, false );

		// harness rings: chest behind the forelegs, waist over the hips
		const ring = ( z, rx, ry, k = 40 ) => Array.from( { length: k }, ( _, i ) => onTorso( z, Math.PI * 2 * i / k, 0.001, rx, ry ) );
		add( this.g.spine2, webbing( ring( 0.064, 0.066 + FUR + 0.0035, 0.054 + FUR + 0.0035 ), true ), web, null, null, false );
		add( this.g.pelvis, webbing( Array.from( { length: 36 }, ( _, i ) => { const a = Math.PI * 2 * i / 36; return new Vector3( Math.sin( a ) * ( 0.052 + FUR + 0.002 ), 0.2155 + Math.cos( a ) * ( 0.04 + FUR + 0.002 ), - 0.165 ); } ), true ), web, null, null, false );
		// shoulder straps: off the front corners of the pack, forward over the shoulder blades, down behind the foreleg
		this.anchor = [];
		for ( const s of [ 1, - 1 ] ) {

			const path = [ [ 0.022, 0.30 ], [ 0.05, 0.50 ], [ 0.078, 0.70 ], [ 0.097, 0.92 ], [ 0.092, 1.2 ], [ 0.07, 1.45 ] ].map( ( [ z, th ] ) => onTorso( z, s * th, 0.0035 + ( z > 0.07 ? 0.004 : 0 ) ) );
			add( this.g.spine2, webbing( path ), web, null, null, false );
			// where the riser leaves the strap: the top of the shoulder
			this.anchor.push( onTorso( 0.097, s * 0.92, 0.012 ) );
			// the chest buckle on the front of each side of the ring
			add( this.g.spine2, new RoundedBoxGeometry( 0.016, 0.01, 0.014, 2, 0.003 ), steel, onTorso( 0.064, s * 2.25, 0.004 ), new Quaternion().setFromUnitVectors( new Vector3( 0, 1, 0 ), onTorso( 0.064, s * 2.25 ).sub( new Vector3( 0, YC, 0.064 ) ).normalize() ), false );

		}

		// the risers: two webbing runs and the two links, placed every frame ( they hang from the shoulders toward the canopy )
		this.riser = [ 0, 1 ].map( () => {

			const g = new Group(); g.matrixAutoUpdate = false; this.root.add( g );
			const seg = [ 0, 1 ].map( () => { const m = new Mesh( new RoundedBoxGeometry( 0.012, 1, 0.0036, 1, 0.0016 ), web ); m.castShadow = true; g.add( m ); m.matrixAutoUpdate = false; return m; } );
			const link = new Mesh( new TorusGeometry( 0.011, 0.0022, 8, 18 ), steel ); link.castShadow = false; g.add( link ); link.matrixAutoUpdate = false;
			return { g, seg, link, top: new Vector3(), a: new Vector3(), grip: new Vector3() };

		} );
		this.open = 0;
		this.risersOn = false;
		this.tops = [ new Vector3(), new Vector3() ]; // world ( y-up ) link positions, valid while the risers are on
		this.packTop = new Vector3(); // world position of the pack's open mouth
		scene.add( this.root );
		this.root.visible = false;
		this._ibm = ( name ) => { const j = model.skin.joints.indexOf( this.bone[ name ] ); return j >= 0 ? new Matrix4().fromArray( model.skin.inverseBindMatrices, j * 16 ) : null; };
		this.ibm = { spine1: this._ibm( 'spine1' ), spine2: this._ibm( 'spine2' ), pelvis: this._ibm( 'pelvis' ) };

	}

	set visible( v ) { this.root.visible = v && this.ok; }

	get visible() { return this.root.visible; }

	// groupWorld: the model group's world matrix; open: 0 closed .. 1 open ( the lid and the risers ); hands: world hand points or null
	update( groupWorld, open, hands = null ) {

		if ( ! this.ok || ! this.root.visible ) return;
		const W = this.model.world;
		for ( const k of [ 'spine1', 'spine2', 'pelvis' ] ) {

			const g = this.g[ k ];
			_m.fromArray( W, this.bone[ k ] * 16 ).multiply( this.ibm[ k ] );
			g.matrix.copy( groupWorld ).multiply( _m );
			g.matrixWorldNeedsUpdate = true;

		}

		this.open = open;
		const e = open * open * ( 3 - 2 * open );
		this.lid.quaternion.setFromAxisAngle( _a.set( 1, 0, 0 ), - 1.9 * Math.min( 1, e * 1.4 ) ); // hinge at the rear edge, the front lifts
		this.lid.matrixAutoUpdate = true;
		this.bundle.visible = open > 0 && open < 0.55;
		this.risersOn = open > 0.4;
		const sm = this.g.spine2.matrix;
		const up = _b.set( 0, 1, 0 );
		for ( let i = 0; i < 2; i ++ ) {

			const R = this.riser[ i ];
			R.g.visible = this.risersOn;
			const A = R.a.copy( this.anchor[ i ] ).applyMatrix4( sm );
			// the link sits above the shoulder, a little toward the middle, level with where the canopy pulls from
			const lift = 0.3 * Math.min( 1, ( open - 0.4 ) / 0.5 );
			const T = this.tops[ i ].copy( A ).addScaledVector( up, lift );
			if ( this.risersOn ) {

				this._placeRiser( R, A, T, hands && hands[ i ] );

			}

		}

		this.packTop.set( 0, 0.352, - 0.045 ).applyMatrix4( this.g.spine1.matrix );
		this.root.updateMatrixWorld( true );

	}

	// webbing from the shoulder strap up through the hand ( when he holds it ) to the link
	_placeRiser( R, A, T, hand ) {

		let G = null;
		if ( hand ) {

			_c.subVectors( T, A );
			const l2 = _c.lengthSq(), u = MathUtils.clamp( _a.subVectors( hand, A ).dot( _c ) / l2, 0, 1 );
			_t.copy( A ).addScaledVector( _c, u );
			if ( _t.distanceTo( hand ) < 0.07 ) G = R.grip.copy( hand );

		}

		const pts = G ? [ A, G, T ] : [ A, T ];
		for ( let k = 0; k < 2; k ++ ) {

			const m = R.seg[ k ];
			m.visible = k < pts.length - 1;
			if ( ! m.visible ) continue;
			const p = pts[ k ], q = pts[ k + 1 ];
			_w.subVectors( q, p );
			const len = _w.length();
			_q.setFromUnitVectors( _n.set( 0, 1, 0 ), _w.multiplyScalar( 1 / len ) );
			m.matrix.compose( _t.copy( p ).add( q ).multiplyScalar( 0.5 ), _q, _s.set( 1, len, 1 ) );
			m.matrixWorldNeedsUpdate = true;

		}

		R.link.matrix.compose( T, _q.identity(), _s.set( 1, 1, 1 ) );
		R.link.matrixWorldNeedsUpdate = true;
		R.g.matrix.identity();

	}

	dispose() { this.root.parent && this.root.parent.remove( this.root ); }

}
