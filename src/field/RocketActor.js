import { Mesh, Group, Matrix4, Vector3, Quaternion, Color } from '../engine/index.js';
import { BufferGeometry, BufferAttribute, Float32BufferAttribute, CylinderGeometry, LatheGeometry } from '../engine/geometry/index.js';
import { standard, physical } from './materials/Materials.js';

// Draws a RocketModel (contracts.js) in the field: one mesh per Part in its flight configuration
// (removed parts hidden, hinged parts at their deployed angle). The group's transform is the model
// to world transform of the flight samples (model +Y along the axis, y = 0 at the aft end).
//
// Two looks, matching the hangar: 'finished' (white satin body, black interstage and rings, titanium
// grid fins, dark bells, carbon legs) and 'printed' (matte filament with visible layer lines).

const FINISHED = {
	nose: { color: 0xeeeeea, roughness: 0.34, metalness: 0, clearcoat: 0.5 },
	body: { color: 0xeeeeea, roughness: 0.34, metalness: 0, clearcoat: 0.5 },
	transition: { color: 0xeeeeea, roughness: 0.34, metalness: 0, clearcoat: 0.5 },
	coupler: { color: 0x151515, roughness: 0.5, metalness: 0 },
	ring: { color: 0x151515, roughness: 0.5, metalness: 0 },
	mount: { color: 0x1b1b1d, roughness: 0.45, metalness: 0.2 },
	fin: { color: 0xeeeeea, roughness: 0.38, metalness: 0, clearcoat: 0.4 },
	fincan: { color: 0xeeeeea, roughness: 0.38, metalness: 0, clearcoat: 0.4 },
	lug: { color: 0x2a2a2c, roughness: 0.4, metalness: 0.6 },
	leg: { color: 0x1a1b1d, roughness: 0.32, metalness: 0.1 },
	gridfin: { color: 0x8c8a86, roughness: 0.36, metalness: 1 },
	engine: { color: 0x2b2b2d, roughness: 0.45, metalness: 0.85 },
	cover: { color: 0x151515, roughness: 0.5, metalness: 0 },
	decor: { color: 0x151515, roughness: 0.5, metalness: 0 },
	unknown: { color: 0xcfcfca, roughness: 0.45, metalness: 0 },
};

const PRINTED = { color: 0xd9d4c8, roughness: 0.58, metalness: 0 };

// layer lines: a ridge pattern along the rocket axis (model y), strongest close up, fading before it aliases
const PRINT_SURFACE = /* wgsl */`
	let axis = mat.axis;
	let y = dot( in.P - mat.origin, axis );
	let dist = length( in.P - frame.cameraPos );
	let fade = 1.0 - smoothstep( 0.35, 1.6, dist );
	let ph = y / mat.layer;
	let ridge = cos( ph * 6.2831853 ) * 0.5 + 0.5;
	let along = ( cos( ph * 6.2831853 ) * 0.9 + sin( ph * 12.566 ) * 0.2 ) * fade * mat.depth;
	s.normal = normalize( in.N + axis * along * ( 1.0 - abs( dot( in.N, axis ) ) ) );
	s.albedo = s.albedo * ( 1.0 - 0.07 * ( 1.0 - ridge ) * fade );
`;

const _m = new Matrix4(), _t1 = new Matrix4(), _t2 = new Matrix4(), _r = new Matrix4();

export class RocketActor {

	constructor( field ) {

		this.field = field;
		this.group = new Group();
		this.group.name = 'Rocket';
		field.scene.add( this.group );
		this.parts = new Map();
		this.mode = 'finished';
		this.materials = [];
		this.printUniforms = null;
		this.model = null;
		this._axis = new Vector3( 0, 1, 0 );
		this._origin = new Vector3();

	}

	_material( role, axis = this._axis, origin = this._origin ) {

		if ( this.mode === 'printed' ) {

			const m = standard( {
				color: PRINTED.color, roughness: PRINTED.roughness, metalness: 0,
				uniforms: { axis: [ 'vec3f', axis ], origin: [ 'vec3f', origin ], layer: [ 'f32', 0.0004 ], depth: [ 'f32', 0.55 ] },
				surface: PRINT_SURFACE,
			} );
			return m;

		}

		const d = FINISHED[ role ] || FINISHED.unknown;
		const mk = d.clearcoat ? physical : standard;
		const p = { color: d.color, roughness: d.roughness, metalness: d.metalness };
		if ( d.clearcoat ) { p.clearcoat = d.clearcoat; p.clearcoatRoughness = 0.18; }
		return mk( p );

	}

	setMode( mode ) {

		if ( mode === this.mode ) return;
		this.mode = mode;
		if ( this.model ) this.setRocket( this.model );

	}

	setRocket( model ) {

		this.clear();
		this.model = model;
		const ignored = new Set( model.ignored || [] ); // set-aside shells ( the Falcon file's two 12 m spheres ) are not the rocket
		for ( const part of model.parts ) {

			if ( ( part.flight && part.flight.removed ) || ignored.has( part.id ) ) continue;
			const g = new BufferGeometry();
			g.setAttribute( 'position', new Float32BufferAttribute( part.positions, 3 ) );
			g.setAttribute( 'normal', new Float32BufferAttribute( part.normals, 3 ) );
			g.setIndex( new BufferAttribute( part.indices, 1 ) );
			g.computeBoundingSphere();
			const mat = this._material( part.role );
			const mesh = new Mesh( g, mat );
			mesh.name = part.id;
			mesh.castShadow = true;
			mesh.receiveShadow = true;
			mesh.matrixAutoUpdate = false;
			mesh.frustumCulled = false;
			this.group.add( mesh );
			const entry = { part, mesh, mat, override: null };
			this.parts.set( part.id, entry );
			this._place( entry );

		}

		this.group.updateMatrixWorld( true );

	}

	_flightMatrix( part, out ) {

		out.fromArray( part.assembled );
		const h = part.flight && part.flight.hinge;
		if ( h ) {

			const d = h.deployed - h.stowed;
			const axis = new Vector3( h.axis[ 0 ], h.axis[ 1 ], h.axis[ 2 ] ).normalize();
			_r.makeRotationAxis( axis, d );
			_t1.makeTranslation( h.pivot[ 0 ], h.pivot[ 1 ], h.pivot[ 2 ] );
			_t2.makeTranslation( - h.pivot[ 0 ], - h.pivot[ 1 ], - h.pivot[ 2 ] );
			// T(p) R T(-p) * assembled
			_m.copy( _t1 ).multiply( _r ).multiply( _t2 );
			out.premultiply( _m );

		}

		return out;

	}

	_place( entry ) {

		if ( entry.override ) entry.mesh.matrix.copy( entry.override );
		else this._flightMatrix( entry.part, entry.mesh.matrix );
		entry.mesh.matrixWorldNeedsUpdate = true;

	}

	// mat4: part frame to model frame (column-major array or Matrix4); null restores the flight pose
	setPartPose( partId, mat4 ) {

		const e = this.parts.get( partId );
		if ( ! e ) return;
		if ( mat4 == null ) e.override = null;
		else e.override = ( mat4.isMatrix4 ? mat4.clone() : new Matrix4().fromArray( mat4 ) );
		this._place( e );

	}

	getPart( id ) {

		const e = this.parts.get( id );
		return e ? e.mesh : null;

	}

	partWorldMatrix( id ) {

		const e = this.parts.get( id );
		if ( ! e ) return null;
		this.group.updateMatrixWorld();
		return new Matrix4().multiplyMatrices( this.group.matrixWorld, e.mesh.matrix );

	}

	// model origin and orientation in the world (the flight sample's position and quaternion)
	setPose( position, quaternion ) {

		this.group.position.copy( position );
		this.group.quaternion.copy( quaternion );
		this.group.updateMatrixWorld( true );
		this._origin.copy( position );
		this._axis.set( 0, 1, 0 ).applyQuaternion( quaternion );

	}

	setVisible( v ) {

		this.group.visible = v;

	}

	clear() {

		for ( const e of this.parts.values() ) {

			this.group.remove( e.mesh );
			e.mesh.geometry.dispose();
			e.mat.dispose && e.mat.dispose();

		}

		this.parts.clear();

	}

	dispose() {

		this.clear();
		this.field.scene.remove( this.group );

	}

}
