import { Mesh, Group, Vector3, Quaternion, Matrix4 } from '../engine/index.js';
import { BufferGeometry, BufferAttribute, Float32BufferAttribute, CylinderGeometry, TorusGeometry } from '../engine/geometry/index.js';
import { standard } from './materials/Materials.js';
import { Noise2D } from './util/Noise.js';

// Recovery: a position-based-dynamics cloth canopy (gores, shroud lines, shock cord), the nose cone
// swinging on the cord, and a generic canopy for the monkey ( createCanopy: 'parachute' | 'umbrella' ).
//
// Cloth: a spherical cap of GORES x SUB columns by RINGS rings (a small spill hole at the apex for the
// parachute). Verlet integration with gravity and a drag toward the relative wind, distance
// constraints along the meridians, the rings and the diagonals, and a pressure term that pulls every
// vertex toward the inflated dome with a strength proportional to the inflation (0..1). Shroud lines
// are one-sided distance constraints from the skirt to the attachment point; the apex hangs from the
// air alone, so a collapsed canopy falls and lies on the ground.

const GORES = 12, SUB = 3, COLS = GORES * SUB, RINGS = 20;
const _v = new Vector3(), _a = new Vector3(), _b = new Vector3(), _c = new Vector3();

// thin ribbons (lines, cords): two crossed strips per segment, rebuilt each frame
class Ribbons {

	constructor( lines, pts, width, material ) {

		this.lines = lines; this.pts = pts; this.w = width;
		const n = lines * pts * 4;
		this.pos = new Float32Array( n * 3 );
		this.nor = new Float32Array( n * 3 );
		const idx = [];
		for ( let l = 0; l < lines; l ++ ) for ( let k = 0; k < pts - 1; k ++ ) {

			const a = ( l * pts + k ) * 4, b = a + 4;
			idx.push( a, a + 1, b, a + 1, b + 1, b, a + 2, a + 3, b + 2, a + 3, b + 3, b + 2 );

		}

		this.geo = new BufferGeometry();
		this.posAttr = new BufferAttribute( this.pos, 3 );
		this.norAttr = new BufferAttribute( this.nor, 3 );
		this.geo.setAttribute( 'position', this.posAttr );
		this.geo.setAttribute( 'normal', this.norAttr );
		this.geo.setIndex( new BufferAttribute( new Uint32Array( idx ), 1 ) );
		this.mesh = new Mesh( this.geo, material );
		this.mesh.frustumCulled = false;
		this.mesh.castShadow = true;

	}

	// points: array of Vector3 for line l
	set( l, points ) {

		const w = this.w, P = this.pos, N = this.nor;
		for ( let k = 0; k < this.pts; k ++ ) {

			const p = points[ k ];
			const q0 = points[ Math.max( k - 1, 0 ) ], q1 = points[ Math.min( k + 1, this.pts - 1 ) ];
			_a.subVectors( q1, q0 );
			if ( _a.lengthSq() < 1e-12 ) _a.set( 0, - 1, 0 );
			_a.normalize();
			_b.set( 0, 1, 0 );
			if ( Math.abs( _a.y ) > 0.95 ) _b.set( 1, 0, 0 );
			_c.crossVectors( _a, _b ).normalize(); // n1
			_b.crossVectors( _a, _c ).normalize(); // n2
			const o = ( l * this.pts + k ) * 12;
			const set = ( i, x, y, z, nx, ny, nz ) => { P[ o + i * 3 ] = x; P[ o + i * 3 + 1 ] = y; P[ o + i * 3 + 2 ] = z; N[ o + i * 3 ] = nx; N[ o + i * 3 + 1 ] = ny; N[ o + i * 3 + 2 ] = nz; };
			set( 0, p.x + _c.x * w, p.y + _c.y * w, p.z + _c.z * w, _b.x, _b.y, _b.z );
			set( 1, p.x - _c.x * w, p.y - _c.y * w, p.z - _c.z * w, _b.x, _b.y, _b.z );
			set( 2, p.x + _b.x * w, p.y + _b.y * w, p.z + _b.z * w, _c.x, _c.y, _c.z );
			set( 3, p.x - _b.x * w, p.y - _b.y * w, p.z - _b.z * w, _c.x, _c.y, _c.z );

		}

	}

	commit() {

		this.posAttr.needsUpdate = true;
		this.norAttr.needsUpdate = true;
		this.geo.computeBoundingSphere();

	}

}

const FABRIC_SURFACE = /* wgsl */`
	let gore = floor( in.uv.x );
	let odd = fract( gore * 0.5 ) > 0.25;
	let base = select( mat.colorA, mat.colorB, odd );
	let gu = fract( in.uv.x );
	// ripstop weave, a stitched seam between gores, a hem band and a reinforced apex
	let seam = smoothstep( 0.05, 0.0, min( gu, 1.0 - gu ) );
	let stitch = smoothstep( 0.012, 0.0, abs( min( gu, 1.0 - gu ) - 0.055 ) ) * step( 0.5, fract( in.uv.y * 140.0 ) );
	let weave = 0.5;
	let rip = 0.95 + 0.05 * step( 0.5, fract( in.uv.y * 110.0 ) ) * step( 0.5, fract( in.uv.x * 70.0 ) ) + 0.03 * weave;
	let hem = smoothstep( 0.94, 0.97, in.uv.y );
	let apex = smoothstep( 0.06, 0.0, in.uv.y );
	var c = base * rip * ( 1.0 - seam * 0.2 - stitch * 0.12 );
	c = mix( c, vec3f( 0.9, 0.9, 0.88 ) * 0.8, hem * 0.55 + apex * 0.5 );
	s.albedo = c;
	// sunlight shows through the cloth
	s.translucency = c * 0.15;
	// light passing through the thin cloth lifts the underside, which the shadow map would leave black
	s.emissive = c * ( frame.sunColor * 0.03 + frame.skyIrradiance * 0.1 );
	s.roughness = 0.5;
	s.specularIntensity = 0.35;
`;

export class Cloth {

	constructor( { diameter = 0.45, kind = 'parachute', colors = null, lineLength = null, spill = true } ) {

		this.D = diameter;
		this.kind = kind;
		this.umbrella = kind === 'umbrella';
		this.phiMax = this.umbrella ? 1.05 : 1.4;
		this.phi0 = this.umbrella ? 0.0 : ( spill ? 0.07 : 0.0 );
		this.Rs = ( diameter / 2 ) / this.phiMax;
		this.lineLen = lineLength ?? ( this.umbrella ? diameter * 0.45 : diameter * 1.0 );
		const n = ( RINGS + 1 ) * COLS;
		this.n = n;
		this.rest = new Float32Array( n * 3 );
		this.x = new Float32Array( n * 3 );
		this.xp = new Float32Array( n * 3 );
		this.nor = new Float32Array( n * 3 );
		const uv = new Float32Array( n * 2 );
		for ( let i = 0; i <= RINGS; i ++ ) for ( let j = 0; j < COLS; j ++ ) {

			const phi = this.phi0 + ( this.phiMax - this.phi0 ) * i / RINGS;
			const a = j / COLS * Math.PI * 2;
			// each gore billows outward between its seams (a scalloped dome, not a smooth cap)
			const gu = ( j / COLS * GORES ) % 1;
			const bulge = 1 + 0.07 * Math.pow( Math.sin( Math.PI * gu ), 0.85 ) * Math.pow( Math.sin( phi ), 0.6 ) - 0.03;
			const r = this.Rs * Math.sin( phi ) * bulge;
			const k = ( i * COLS + j ) * 3;
			this.rest[ k ] = Math.cos( a ) * r;
			this.rest[ k + 1 ] = this.Rs * ( Math.cos( phi ) - Math.cos( this.phiMax ) );
			this.rest[ k + 2 ] = Math.sin( a ) * r;
			uv[ ( i * COLS + j ) * 2 ] = j / COLS * GORES;
			uv[ ( i * COLS + j ) * 2 + 1 ] = i / RINGS;

		}

		// constraints
		const edges = [];
		const idx = [];
		const V = ( i, j ) => i * COLS + ( ( j % COLS ) + COLS ) % COLS;
		for ( let i = 0; i <= RINGS; i ++ ) for ( let j = 0; j < COLS; j ++ ) {

			edges.push( [ V( i, j ), V( i, j + 1 ), 1 ] );
			if ( i < RINGS ) {

				edges.push( [ V( i, j ), V( i + 1, j ), 1 ] );
				edges.push( [ V( i, j ), V( i + 1, j + 1 ), 0.5 ] );
				edges.push( [ V( i, j + 1 ), V( i + 1, j ), 0.5 ] );
				idx.push( V( i, j ), V( i + 1, j ), V( i, j + 1 ), V( i, j + 1 ), V( i + 1, j ), V( i + 1, j + 1 ) );

			}

		}

		this.edges = edges.map( ( [ a, b, s ] ) => {

			const dx = this.rest[ a * 3 ] - this.rest[ b * 3 ], dy = this.rest[ a * 3 + 1 ] - this.rest[ b * 3 + 1 ], dz = this.rest[ a * 3 + 2 ] - this.rest[ b * 3 + 2 ];
			return { a, b, L: Math.hypot( dx, dy, dz ), s };

		} );
		this.skirt = [];
		for ( let j = 0; j < COLS; j += SUB ) this.skirt.push( V( RINGS, j ) );
		this.geo = new BufferGeometry();
		this.posAttr = new BufferAttribute( this.x, 3 );
		this.norAttr = new BufferAttribute( this.nor, 3 );
		this.geo.setAttribute( 'position', this.posAttr );
		this.geo.setAttribute( 'normal', this.norAttr );
		this.geo.setAttribute( 'uv', new Float32BufferAttribute( uv, 2 ) );
		this.geo.setIndex( new BufferAttribute( new Uint32Array( idx ), 1 ) );
		this.indexArr = idx;
		const cols = colors || ( this.umbrella ? [ 0x24408a, 0x24408a ] : [ 0xd8322a, 0xf2efe6 ] );
		this.material = this._fabric( cols );
		this.mesh = new Mesh( this.geo, this.material );
		this.mesh.frustumCulled = false;
		this.mesh.castShadow = true;
		this.mesh.receiveShadow = true;
		this.frame = { right: new Vector3( 1, 0, 0 ), axis: new Vector3( 0, 1, 0 ) };
		this.noise = new Noise2D( 9 );
		this.time = 0;
		this.initialized = false;
		this.collapse = 0;

	}

	_fabric( cols ) {

		const toLin = ( h ) => { const c = ( s ) => Math.pow( s, 2.2 ); return new Vector3( c( ( ( h >> 16 ) & 255 ) / 255 ), c( ( ( h >> 8 ) & 255 ) / 255 ), c( ( h & 255 ) / 255 ) ); };
		const m = standard( {
			color: 0xffffff, roughness: 0.62, metalness: 0, side: 'double',
			uniforms: { colorA: [ 'vec3f', toLin( cols[ 0 ] ) ], colorB: [ 'vec3f', toLin( cols[ 1 ] ) ] },
			surface: FABRIC_SURFACE,
		} );
		return m;

	}

	// attach: world position the shroud lines meet; axis: unit vector from the load to the apex
	reset( attach, axis ) {
		this._o = null; this._h = 0;
		this._basis( axis );
		const o = this._origin( attach, axis );
		for ( let i = 0; i < this.n; i ++ ) {

			this._target( i, o, 0.06, 0.2, _v );
			const k = i * 3;
			this.x[ k ] = this.xp[ k ] = _v.x; this.x[ k + 1 ] = this.xp[ k + 1 ] = _v.y; this.x[ k + 2 ] = this.xp[ k + 2 ] = _v.z;

		}

		this.initialized = true;

	}

	_basis( axis ) {

		const f = this.frame;
		f.axis.copy( axis ).normalize();
		// right: keep the previous one, made perpendicular to the axis
		f.right.addScaledVector( f.axis, - f.right.dot( f.axis ) );
		if ( f.right.lengthSq() < 1e-6 ) f.right.set( 1, 0, 0 ).addScaledVector( f.axis, - f.axis.x );
		f.right.normalize();

	}

	_origin( attach, axis ) {

		return _a.copy( attach ).addScaledVector( axis, this.lineLen * ( this.umbrella ? 0.9 : 0.93 ) ).clone();

	}

	// rest position of vertex i placed in the frame at origin o, horizontally scaled by sh and vertically by sv
	_target( i, o, sh, sv, out ) {

		const f = this.frame;
		const fwd = _b.crossVectors( f.right, f.axis ).normalize();
		const k = i * 3;
		const rx = this.rest[ k ] * sh, ry = this.rest[ k + 1 ] * sv, rz = this.rest[ k + 2 ] * sh;
		return out.copy( o ).addScaledVector( f.right, rx ).addScaledVector( f.axis, ry ).addScaledVector( fwd, rz );

	}

	// state: { attach, axis, wind, velocity, inflation, ground ( ( x, z ) => y ), landed }
	update( dt, s ) {

		if ( ! this.initialized ) this.reset( s.attach, s.axis );
		// a frame much shorter than a display's own (two renders in one tick) is carried into the next: the solver's position
		// corrections, read as velocity over a very short step, would otherwise ring the cloth
		this._acc = ( this._acc || 0 ) + dt;
		if ( this._acc < 0.004 && this.initialized && this._h ) return;
		dt = Math.min( this._acc, 1 / 30 ); this._acc = 0;
		this.time += dt;
		const infl = Math.max( 0, Math.min( 1, s.inflation ));
		this.collapse = s.landed ? Math.min( 1, this.collapse + dt / 2.0 ) : 0;
		const eff = Math.min( 1, infl * 1.04 ) * ( 1 - this.collapse );
		this._basis( s.axis );
		const o = this._origin( s.attach, s.axis ).clone();
		const breathe = 1 + 0.008 * eff * Math.sin( this.time * 7.5 ), sh = ( 0.1 + 0.9 * Math.pow( eff, 0.7 ) ) * breathe, sv = 0.25 + 0.75 * eff;
		const sub = 3;
		const h = dt / sub;
		// the Verlet history holds positions one substep ago: when the frame time changes, the step it was taken over differs from h,
		// so velocity is (x - xp) / hp and the carried step is scaled by h / hp (otherwise a short frame reads the last one's motion as 5x faster)
		let hp = this._h || h, hr = h / hp;
		// the pressure spring has to beat gravity and gusts to within a few percent of the canopy's size, so it scales with 1 / D
		const k = ( this.umbrella ? 120 : Math.max( 36, 130 / this.D ) ) * eff * eff;
		const rel = new Vector3();
		const tgt = new Vector3();
		const wind = s.wind || new Vector3();
		// velocity of the canopy origin, the reference the cloth is damped against (wind only moves a canopy that is not inflated)
		if ( ! this._o ) this._o = o.clone();
		const ov = o.clone().sub( this._o ).multiplyScalar( 1 / dt );
		this._o.copy( o );
		const rvx = ov.x + wind.x * ( 1 - eff ), rvy = ov.y + wind.y * ( 1 - eff ), rvz = ov.z + wind.z * ( 1 - eff );
		const cd = 5 + 2 * Math.sqrt( k );
		for ( let step = 0; step < sub; step ++ ) {

			for ( let i = 0; i < this.n; i ++ ) {

				const q = i * 3;
				const vx = ( this.x[ q ] - this.xp[ q ] ) / hp, vy = ( this.x[ q + 1 ] - this.xp[ q + 1 ] ) / hp, vz = ( this.x[ q + 2 ] - this.xp[ q + 2 ] ) / hp;
				this._target( i, o, sh, sv, tgt );
				const nz = this.noise.noise( this.x[ q ] * 3.1 + this.time * 1.7, this.x[ q + 2 ] * 3.1 ) - 0.5;
				const turb = ( 0.08 + 2.2 * ( 1 - eff ) ) * nz;
				// drag toward the wind plus gravity; light cloth: strong damping
				// the cloth is damped against the motion of the canopy as a whole (the origin), critically for the shape spring,
				// so the dome settles without ringing and does not lag behind a falling canopy
				let ax = ( rvx - vx ) * cd + k * ( tgt.x - this.x[ q ] ) + turb * 3.0;
				let ay = - 9.81 * 0.35 + ( rvy - vy ) * cd + k * ( tgt.y - this.x[ q + 1 ] ) + turb * 3.0;
				let az = ( rvz - vz ) * cd + k * ( tgt.z - this.x[ q + 2 ] ) - turb * 3.0;
				const px = this.x[ q ], py = this.x[ q + 1 ], pz = this.x[ q + 2 ];
				this.x[ q ] += ( px - this.xp[ q ] ) * 0.998 * hr + ax * h * h;
				this.x[ q + 1 ] += ( py - this.xp[ q + 1 ] ) * 0.998 * hr + ay * h * h;
				this.x[ q + 2 ] += ( pz - this.xp[ q + 2 ] ) * 0.998 * hr + az * h * h;
				this.xp[ q ] = px; this.xp[ q + 1 ] = py; this.xp[ q + 2 ] = pz;

			}

			hp = h; hr = 1; // the next substep follows this one directly
			for ( let it = 0; it < 4; it ++ ) {

				for ( const e of this.edges ) {

					const a = e.a * 3, b = e.b * 3;
					const dx = this.x[ b ] - this.x[ a ], dy = this.x[ b + 1 ] - this.x[ a + 1 ], dz = this.x[ b + 2 ] - this.x[ a + 2 ];
					const d = Math.hypot( dx, dy, dz ) || 1e-6;
					const c = ( d - e.L ) / d * 0.5 * e.s * ( this.umbrella ? 1 : 1 );
					this.x[ a ] += dx * c; this.x[ a + 1 ] += dy * c; this.x[ a + 2 ] += dz * c;
					this.x[ b ] -= dx * c; this.x[ b + 1 ] -= dy * c; this.x[ b + 2 ] -= dz * c;

				}

				// shroud lines: the skirt cannot get farther than the line length from the attachment
				for ( const v of this.skirt ) {

					const q = v * 3;
					const dx = s.attach.x - this.x[ q ], dy = s.attach.y - this.x[ q + 1 ], dz = s.attach.z - this.x[ q + 2 ];
					const d = Math.hypot( dx, dy, dz );
					if ( d > this.lineLen ) {

						const c = ( d - this.lineLen ) / d;
						this.x[ q ] += dx * c; this.x[ q + 1 ] += dy * c; this.x[ q + 2 ] += dz * c;

					}

				}

			}

			if ( s.ground ) for ( let i = 0; i < this.n; i ++ ) {

				const q = i * 3;
				const gy = s.ground( this.x[ q ], this.x[ q + 2 ] ) + 0.004;
				if ( this.x[ q + 1 ] < gy ) { this.x[ q + 1 ] = gy; this.xp[ q + 1 ] = gy; }

			}

		}

		this._h = h;
		this._normals();
		this.posAttr.needsUpdate = true;
		this.norAttr.needsUpdate = true;
		this.geo.computeBoundingSphere();

	}

	_normals() {

		const N = this.nor, X = this.x, I = this.indexArr;
		N.fill( 0 );
		for ( let t = 0; t < I.length; t += 3 ) {

			const a = I[ t ] * 3, b = I[ t + 1 ] * 3, c = I[ t + 2 ] * 3;
			const ux = X[ b ] - X[ a ], uy = X[ b + 1 ] - X[ a + 1 ], uz = X[ b + 2 ] - X[ a + 2 ];
			const vx = X[ c ] - X[ a ], vy = X[ c + 1 ] - X[ a + 1 ], vz = X[ c + 2 ] - X[ a + 2 ];
			const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
			for ( const q of [ a, b, c ] ) { N[ q ] += nx; N[ q + 1 ] += ny; N[ q + 2 ] += nz; }

		}

		for ( let i = 0; i < N.length; i += 3 ) {

			const l = Math.hypot( N[ i ], N[ i + 1 ], N[ i + 2 ] ) || 1;
			N[ i ] /= l; N[ i + 1 ] /= l; N[ i + 2 ] /= l;

		}

	}

	vertex( j, i, out ) {

		const q = ( i * COLS + j ) * 3;
		return out.set( this.x[ q ], this.x[ q + 1 ], this.x[ q + 2 ] );

	}

	skirtPoint( lineIndex, out ) {

		const q = this.skirt[ lineIndex ] * 3;
		return out.set( this.x[ q ], this.x[ q + 1 ], this.x[ q + 2 ] );

	}

}

// ----------------------------------------------------------------------------------------------
// a canopy with its lines: parachute ( shroud lines to a point ) or umbrella ( ribs, shaft, handle )
export function createCanopy( { kind = 'parachute', diameter = 0.45, colors = null } = {} ) {

	const group = new Group();
	group.name = 'Canopy-' + kind;
	const cloth = new Cloth( { diameter, kind, colors } );
	group.add( cloth.mesh );
	const umbrella = kind === 'umbrella';
	const lineMat = standard( { color: umbrella ? 0x8e9094 : 0xeeeeee, roughness: umbrella ? 0.3 : 0.7, metalness: umbrella ? 1 : 0, side: 'double' } );
	const nLines = GORES;
	const lines = new Ribbons( nLines, 6, umbrella ? 0.003 : 0.0007, lineMat );
	group.add( lines.mesh );
	let shaft = null, handle = null;
	const L = new Vector3();
	if ( umbrella ) {

		const metal = standard( { color: 0x9a9da1, roughness: 0.3, metalness: 1 } );
		const wood = standard( { color: 0x4a2d1a, roughness: 0.45, metalness: 0 } );
		shaft = new Mesh( new CylinderGeometry( 0.006, 0.006, 1, 10 ), metal );
		handle = new Mesh( new TorusGeometry( 0.03, 0.007, 8, 14, Math.PI ), wood );
		for ( const m of [ shaft, handle ] ) { m.castShadow = true; m.frustumCulled = false; group.add( m ); }

	}

	const pts = Array.from( { length: 6 }, () => new Vector3() );
	const up = new Vector3( 0, 1, 0 ), q = new Quaternion();
	const apex = new Vector3();
	let infl = 0;
	return {
		group, cloth,
		setInflation( k ) { infl = k; },
		update( dt, s ) {

			cloth.update( dt, { ...s, inflation: s.inflation ?? infl } );
			for ( let l = 0; l < nLines; l ++ ) {

				cloth.skirtPoint( l, L );
				for ( let k = 0; k < 6; k ++ ) {

					const t = k / 5;
					if ( umbrella ) {

						// rib: from the apex ring down the meridian to the skirt
						cloth.vertex( l * SUB, Math.round( t * RINGS ), pts[ k ] );

					} else {

						pts[ k ].lerpVectors( s.attach, L, t );
						// a slight bow in slack lines
						pts[ k ].y -= Math.sin( t * Math.PI ) * 0.01 * ( 1 - ( s.inflation ?? infl ) );

					}

				}

				lines.set( l, pts );

			}

			lines.commit();
			if ( umbrella ) {

				cloth.vertex( 0, 0, apex );
				const a = s.axis, len = diameter * 0.85;
				shaft.position.copy( s.attach ).addScaledVector( a, len * 0.5 + 0.02 );
				shaft.scale.set( 1, len, 1 );
				q.setFromUnitVectors( up, a );
				shaft.quaternion.copy( q );
				handle.position.copy( s.attach ).addScaledVector( a, - 0.0 );
				handle.quaternion.copy( q ).multiply( new Quaternion().setFromAxisAngle( new Vector3( 1, 0, 0 ), Math.PI ) );

			}

		},
		dispose() {

			group.parent && group.parent.remove( group );

		},
	};

}

// ----------------------------------------------------------------------------------------------
// the rocket's recovery rig
export class Chute {

	constructor( field ) {

		this.field = field;
		this.group = new Group();
		this.group.name = 'Chute';
		field.scene.add( this.group );
		this.canopy = null;
		this.cord = null;
		this.nose = { position: new Vector3(), prev: new Vector3(), quaternion: new Quaternion(), init: false };
		this.visible = false;
		this.pack = 0;
		this.attach = new Vector3();
		this._axis = new Vector3( 0, 1, 0 );
		this.cordMat = standard( { color: 0xe2742a, roughness: 0.6, metalness: 0, side: 'double' } );

	}

	setup( { chuteDiameter = 0.45, kind = 'parachute', cordLength = 0.6, noseMass = 0.02 } = {} ) {

		this.dispose( false );
		this.cordLength = cordLength;
		this.canopy = createCanopy( { kind, diameter: chuteDiameter } );
		this.group.add( this.canopy.group );
		this.cord = new Ribbons( 2, 8, 0.0016, this.cordMat );
		this.group.add( this.cord.mesh );
		this.nose.init = false;
		this.group.visible = false;

	}

	noseConeTransform() {

		return { position: this.nose.position, quaternion: this.nose.quaternion };

	}

	// state: { noseCone: {position, quaternion}, body: {position (top of the body tube), quaternion}, ejected, inflation, wind, velocity, landed }
	update( dt, s ) {

		if ( ! this.canopy ) return;
		this.group.visible = !! s.ejected;
		if ( ! s.ejected ) { this.nose.init = false; return; }
		if ( s.sim ) { this._updateSim( dt, s ); return; }
		const g = this.field.terrainData;
		const ground = ( x, z ) => g.heightAt( x, z );
		const bodyTop = s.body.position;
		// the attachment (where the lines meet) is a cord length above the body top, along the relative wind
		const rel = new Vector3().copy( s.velocity || new Vector3() ).sub( s.wind || new Vector3() );
		const sp = rel.length();
		const up = new Vector3( 0, 1, 0 );
		if ( sp > 0.5 ) up.copy( rel ).multiplyScalar( - 1 / sp ).multiplyScalar( Math.min( 1, sp / 2 ) ).add( new Vector3( 0, 1 - Math.min( 1, sp / 2 ), 0 ) ).normalize();
		if ( s.landed ) up.set( 0, 1, 0 );
		this._axis.lerp( up, 1 - Math.exp( - dt * 4 ) ).normalize();
		const cord = this.cordLength;
		const attachTarget = new Vector3().copy( bodyTop ).addScaledVector( this._axis, cord );
		if ( ! this.attach.lengthSq() || ! this.nose.init ) this.attach.copy( attachTarget );
		this.attach.lerp( attachTarget, 1 - Math.exp( - dt * 14 ) );
		if ( s.landed ) this.attach.y = Math.max( this.attach.y, ground( this.attach.x, this.attach.z ) + 0.03 );
		// the nose cone: a pendulum on the cord below the attachment
		const n = this.nose;
		if ( ! n.init ) { n.position.copy( s.noseCone.position ); n.prev.copy( n.position ); n.init = true; }
		const vel = new Vector3().subVectors( n.position, n.prev );
		n.prev.copy( n.position );
		n.position.addScaledVector( vel, 0.985 );
		n.position.y -= 9.81 * dt * dt * 0.8;
		if ( s.wind ) n.position.addScaledVector( new Vector3().subVectors( s.wind, vel.multiplyScalar( 1 / Math.max( dt, 1e-3 ) ) ), 0.0004 );
		const d = new Vector3().subVectors( n.position, this.attach );
		const len = d.length();
		const L = cord * 0.8;
		if ( len > L ) n.position.copy( this.attach ).addScaledVector( d, L / len );
		const gy = ground( n.position.x, n.position.z ) + 0.03;
		if ( n.position.y < gy ) n.position.y = gy;
		const dirDown = new Vector3().subVectors( n.position, this.attach ).normalize();
		const qt = new Quaternion().setFromUnitVectors( new Vector3( 0, 1, 0 ), dirDown );
		n.quaternion.slerp( qt, 1 - Math.exp( - dt * 8 ) );
		// canopy
		this.canopy.update( dt, { attach: this.attach, axis: this._axis, wind: s.wind, inflation: s.inflation, ground, landed: s.landed } );
		// cords: body top to attachment, attachment to the nose cone, a little slack
		const slackA = Math.max( 0, cord - bodyTop.distanceTo( this.attach ) );
		const slackB = Math.max( 0, L - this.attach.distanceTo( n.position ) );
		const pts = Array.from( { length: 8 }, () => new Vector3() );
		for ( const [ l, a, b, sl ] of [ [ 0, bodyTop, this.attach, slackA ], [ 1, this.attach, n.position, slackB ] ] ) {

			for ( let k = 0; k < 8; k ++ ) {

				const t = k / 7;
				pts[ k ].lerpVectors( a, b, t );
				pts[ k ].y -= Math.sin( t * Math.PI ) * sl * 0.5;

			}

			this.cord.set( l, pts );

		}

		this.cord.commit();

	}

	// the recovery rig from the flight simulation: the knot where the canopy lines meet, both cord ends and the cord slack
	// all come from the integrated multibody; only the canopy cloth is animated here
	_updateSim( dt, s ) {

		const g = this.field.terrainData;
		const ground = ( x, z ) => g.heightAt( x, z );
		const m = s.sim;
		const rel = new Vector3().copy( s.velocity || new Vector3() ).sub( s.wind || new Vector3() );
		const sp = rel.length();
		const up = new Vector3( 0, 1, 0 );
		if ( sp > 0.5 ) up.copy( rel ).multiplyScalar( - 1 / sp ).multiplyScalar( Math.min( 1, sp / 2 ) ).add( new Vector3( 0, 1 - Math.min( 1, sp / 2 ), 0 ) ).normalize();
		if ( s.landed ) up.set( 0, 1, 0 );
		// the simulated canopy point sits on its lines above the knot: the cloth hangs along that line
		if ( m.canopy && ! s.landed ) { const cl = new Vector3().subVectors( m.canopy, m.knot ); if ( cl.length() > 0.05 ) up.copy( cl ).normalize(); }
		this._axis.lerp( up, 1 - Math.exp( - dt * ( m.canopy ? 30 : 4 ) ) ).normalize();
		this.attach.copy( m.knot );
		if ( s.landed ) this.attach.y = Math.max( this.attach.y, ground( this.attach.x, this.attach.z ) + 0.01 );
		this.nose.position.copy( m.origin ); this.nose.quaternion.copy( m.q ); this.nose.init = true;
		this.canopy.update( dt, { attach: this.attach, axis: this._axis, wind: s.wind, inflation: s.inflation, ground, landed: s.landed } );
		const pts = Array.from( { length: 8 }, () => new Vector3() );
		for ( const [ l, a, b, len, l0 ] of [ [ 0, m.airAttach, this.attach, m.lA, m.l0A ], [ 1, this.attach, m.noseAttach, m.lB, m.l0B ] ] ) {

			const slack = Math.max( 0, l0 - len ); // parabolic sag of a cord of length l0 over a chord len: sqrt(3 len (l0 - len) / 8)
			for ( let k = 0; k < 8; k ++ ) {

				const t = k / 7;
				pts[ k ].lerpVectors( a, b, t );
				pts[ k ].y -= Math.sin( t * Math.PI ) * Math.sqrt( 0.375 * slack * len );
				const gy = ground( pts[ k ].x, pts[ k ].z ) + 0.004;
				if ( pts[ k ].y < gy ) pts[ k ].y = gy;

			}

			this.cord.set( l, pts );

		}

		this.cord.commit();

	}

	dispose( remove = true ) {

		if ( this.canopy ) { this.group.remove( this.canopy.group ); this.canopy = null; }
		if ( this.cord ) { this.group.remove( this.cord.mesh ); this.cord = null; }
		if ( remove ) this.field.scene.remove( this.group );

	}

}
