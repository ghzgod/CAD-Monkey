import { Group, Mesh, Vector2, Quaternion, Vector3, Matrix4, SphereGeometry, CylinderGeometry, CircleGeometry, TorusGeometry, LatheGeometry } from '../engine/index.js';
import { Material } from '../engine/render/Material.js';

// The one space helmet, built here from primitives: a white hard shell with a glossy clearcoat, a clear front bubble, a gold
// sun visor pulled partway up, a low neck collar, two side lamp pods and a plain blue dot decal. It is drawn as a single
// rigid object with its own transform; whoever holds it ( the ground, his hands, his head ) sets that transform.
//
// Local frame: origin at the center of the collar's bottom edge, +Y up, +Z the way the bubble faces, meters. The shell is
// a sphere of radius R centered CENTER above the origin.

export const HELMET_R = 0.088;
export const HELMET_CENTER = 0.082;
const R = HELMET_R, C = HELMET_CENTER;
const WIN = 1.0; // half width of the front window, radians around +Z
const T0 = 0.55, T1 = 1.75; // polar angles of the window's top and bottom edges
const T_MAX = 2.38; // the shell stops here, above the collar

const GLASS = /* wgsl */`
	let vN = normalize( s.normal );
	let vV = normalize( in.V );
	let vf = pow( 1.0 - clamp( abs( dot( vN, vV ) ), 0.0, 1.0 ), 3.0 );
	let vH = normalize( normalize( frame.sunDir ) + vV );
	let vs = pow( max( dot( vN, vH ), 0.0 ), 160.0 );
	s.albedo = vec3f( 0.85, 0.93, 1.0 );
	s.alpha = clamp( 0.04 + 0.6 * vf + 0.7 * vs, 0.0, 0.88 );
	s.roughness = 0.04;
	s.metalness = 0.0;
	s.emissive += vec3f( 0.5, 0.7, 1.0 ) * vf * 0.3 + frame.sunColor * vs * 0.1;
`;

export class Helmet {

	constructor( scene ) {

		this.root = new Group();
		this.root.name = 'Helmet';
		this.root.matrixAutoUpdate = false;
		const mk = ( o ) => new Material( { underwaterLighting: 'lite', ...o } );
		const shell = mk( { name: 'helmet-shell', color: [ 0.8, 0.82, 0.85 ], roughness: 0.36, metalness: 0, defines: { CLEARCOAT: 1 }, surface: 's.clearcoat = 1.0; s.clearcoatRoughness = 0.05;' } );
		const gold = mk( { name: 'helmet-gold', color: [ 1.0, 0.77, 0.33 ], roughness: 0.07, metalness: 1, side: 'double', surface: 's.envIntensity = 1.4;' } );
		const glass = mk( { name: 'helmet-glass', roughness: 0.04, side: 'double', transparent: true, depthWrite: false, surface: GLASS } );
		const lens = mk( { name: 'helmet-lens', color: [ 0.9, 0.85, 0.6 ], emissive: [ 1.2, 1.05, 0.6 ], roughness: 0.2 } );
		const blue = mk( { name: 'helmet-dot', color: [ 0.02, 0.12, 0.5 ], roughness: 0.4, defines: { CLEARCOAT: 1 }, surface: 's.clearcoat = 0.8; s.clearcoatRoughness = 0.1;' } );
		const white = mk( { name: 'helmet-trim', color: [ 0.85, 0.86, 0.88 ], roughness: 0.3 } );
		this.materials = [ shell, gold, glass, lens, blue, white ];
		const add = ( geo, mat, pos, quat, { cast = true, layer = 0 } = {} ) => {

			const m = new Mesh( geo, mat );
			if ( pos ) m.position.copy( pos );
			if ( quat ) m.quaternion.copy( quat );
			m.castShadow = cast;
			if ( layer ) m.layers.set( layer );
			this.root.add( m );
			return m;

		};

		const at = new Vector3( 0, C, 0 );
		const half = Math.PI / 2;
		// white shell: everything outside the window, and the cap and chin strips inside it
		add( new SphereGeometry( R, 40, 28, half + WIN, Math.PI * 2 - 2 * WIN, 0, T_MAX ), shell, at );
		add( new SphereGeometry( R, 24, 8, half - WIN, 2 * WIN, 0, T0 ), shell, at );
		add( new SphereGeometry( R, 24, 8, half - WIN, 2 * WIN, T1, T_MAX - T1 ), shell, at );
		// the clear bubble over the window
		add( new SphereGeometry( R + 0.0015, 32, 18, half - WIN, 2 * WIN, T0, T1 - T0 ), glass, at, null, { cast: false, layer: 2 } );
		// the gold sun visor, pulled up over the top of the window
		add( new SphereGeometry( R + 0.011, 32, 12, half - WIN - 0.08, 2 * ( WIN + 0.08 ), T0 - 0.1, 0.78 ), gold, at );
		// the collar: a thin flared ring seated on the shoulders
		const prof = [ [ 0.058, 0.034 ], [ 0.062, 0.024 ], [ 0.078, 0.012 ], [ 0.087, 0.005 ], [ 0.087, 0.0 ], [ 0.072, 0.0 ] ].map( ( p ) => new Vector2( p[ 0 ], p[ 1 ] ) );
		add( new LatheGeometry( prof, 40 ), white );
		// lamp pods on both sides, lenses facing outward
		for ( const sx of [ - 1, 1 ] ) {

			const pod = new Quaternion().setFromUnitVectors( new Vector3( 0, 1, 0 ), new Vector3( sx, 0, 0 ) );
			add( new CylinderGeometry( 0.012, 0.014, 0.02, 16 ), white, new Vector3( sx * ( R - 0.001 ), C + 0.014, 0.034 ), pod );
			add( new CircleGeometry( 0.0085, 16 ), lens, new Vector3( sx * ( R + 0.0105 ), C + 0.014, 0.034 ), new Quaternion().setFromUnitVectors( new Vector3( 0, 0, 1 ), new Vector3( sx, 0, 0 ) ), { cast: false } );

		}

		// a plain blue dot with a thin white ring on the right side of the shell, up and back from the window
		const dir = new Vector3( 0.8, 0.5, 0.15 ).normalize();
		const face = new Quaternion().setFromUnitVectors( new Vector3( 0, 0, 1 ), dir );
		add( new CircleGeometry( 0.019, 28 ), blue, dir.clone().multiplyScalar( R + 0.0009 ).add( at ), face, { cast: false } );
		add( new TorusGeometry( 0.0135, 0.0013, 6, 28 ), white, dir.clone().multiplyScalar( R + 0.0014 ).add( at ), face, { cast: false } );
		scene.add( this.root );
		this.root.visible = false;

	}

	// world matrix of the helmet's origin
	place( m ) {

		this.root.matrix.copy( m );
		this.root.updateMatrixWorld( true );

	}

	set visible( v ) { this.root.visible = v; }

	get visible() { return this.root.visible; }

	dispose() { this.root.parent && this.root.parent.remove( this.root ); }

}

const _p = new Vector3(), _q = new Quaternion(), _s = new Vector3();
const _a = { p: new Vector3(), q: new Quaternion() }, _b = { p: new Vector3(), q: new Quaternion() };

// the pose halfway between two world matrices ( position lerp, rotation slerp ), lifted by `lift` meters at the middle
export function blendMatrices( A, B, u, lift, out ) {

	A.decompose( _a.p, _a.q, _s );
	B.decompose( _b.p, _b.q, _s );
	_p.lerpVectors( _a.p, _b.p, u );
	_p.y += lift * Math.sin( Math.PI * u );
	_q.copy( _a.q ).slerp( _b.q, u );
	return out.compose( _p, _q, _s.set( 1, 1, 1 ) );

}

export { Matrix4 };
