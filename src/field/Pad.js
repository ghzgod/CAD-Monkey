import { Mesh, Group, Vector3, Color, CatmullRomCurve3 } from '../engine/index.js';
import { BoxGeometry, CylinderGeometry, TubeGeometry, RoundedBoxGeometry, SphereGeometry, TorusGeometry, PlaneGeometry } from '../engine/geometry/index.js';
import { Material } from '../engine/render/Material.js';
import { LAYERS } from './core/SceneRenderer.js';
import { standard } from './materials/Materials.js';
import { Fuse } from './Fuse.js';

// The launch pad: an Estes Porta-Pad style tripod with a 5 in blast deflector and a launch rod
// (1/8 in for 13-18 mm motors, 3/16 in for 24 mm) or a 1010 rail (29 mm and up), plus the
// launch controller on the ground with its safety key, flip cover and the cable to the pad clips.
// Real dimensions in metres; the pad stands at the world origin on the terrain.

const IN = 0.0254;
const ROD_H = 0.9;
const RAIL_H = 1.2;

export class Pad {

	constructor( field, { motorDiameterMm = 18 } = {} ) {

		this.field = field;
		this.group = new Group();
		this.group.name = 'Pad';
		this.ground = field.terrainData ? field.terrainData.heightAt( 0, 0 ) : 0;
		this.group.position.set( 0, this.ground, 0 );
		field.scene.add( this.group );
		this.motorDiameterMm = motorDiameterMm;
		this.scorchK = 0;

		const steel = standard( { color: 0x9a9da1, roughness: 0.42, metalness: 0.4 } );
		this.deflectorMat = standard( { color: 0x9ea1a5, roughness: 0.5, metalness: 0.35, uniforms: { scorch: [ 'f32', 0 ] },
			surface: /* wgsl */`
	let r = length( in.P.xz );
	let sc = mat.scorch * smoothstep( 0.075, 0.0, r );
	s.albedo = mix( s.albedo, vec3f( 0.025, 0.022, 0.02 ), sc );
	s.metalness = mix( s.metalness, 0.0, sc );
	s.roughness = mix( s.roughness, 0.95, sc );
` } );
		const zinc = standard( { color: 0xb4b8bc, roughness: 0.3, metalness: 0.5 } );
		const paint = standard( { color: 0x1d4f8c, roughness: 0.45, metalness: 0.3 } );
		const rubber = standard( { color: 0x101010, roughness: 0.85, metalness: 0 } );
		const abs = standard( { color: 0x232323, roughness: 0.5, metalness: 0 } );
		const yellow = standard( { color: 0xd7a812, roughness: 0.5, metalness: 0 } );
		const red = standard( { color: 0xb01412, roughness: 0.5, metalness: 0 } );
		const alu = standard( { color: 0xc6c8cb, roughness: 0.38, metalness: 0.6 } );
		this.mats = { steel, zinc, paint, rubber, abs, yellow, red, alu };

		const add = ( parent, geo, mat, x, y, z, ry = 0 ) => {

			const m = new Mesh( geo, mat );
			m.position.set( x, y, z );
			m.rotation.y = ry;
			m.castShadow = true;
			m.receiveShadow = true;
			parent.add( m );
			return m;

		};

		// ---- tripod: hub, three legs splayed out, rubber feet
		const hubH = 0.12;
		add( this.group, new CylinderGeometry( 0.022, 0.022, 0.05, 20 ), steel, 0, hubH, 0 );
		for ( let i = 0; i < 3; i ++ ) {

			// a leg from the hub down and outward: built along +Y, tilted out about the horizontal axis
			// perpendicular to its azimuth, its top end at the hub
			const az = i * Math.PI * 2 / 3 + 0.5, splay = 0.62, len = 0.2;
			const holder = new Group();
			holder.position.set( 0, hubH, 0 );
			holder.rotation.y = - az; // local +X points along the azimuth
			const leg = new Mesh( new CylinderGeometry( 0.006, 0.006, len, 10 ), steel );
			leg.position.set( 0, - len / 2, 0 );
			const tilt = new Group();
			tilt.rotation.z = - splay; // swing the lower end toward +X
			tilt.add( leg );
			holder.add( tilt );
			leg.castShadow = true;
			this.group.add( holder );
			const fx = Math.sin( splay ) * len, fy = - Math.cos( splay ) * len;
			const foot = new Mesh( new SphereGeometry( 0.011, 10, 8 ), rubber );
			foot.position.set( fx, fy + 0.004, 0 );
			holder.add( foot );

		}

		// ---- blast deflector: 5 in plate with a bent-up lip, on a post
		const plateY = hubH + 0.055;
		this.deflector = new Group();
		this.deflector.position.set( 0, plateY, 0 );
		this.group.add( this.deflector );
		const P = 5 * IN;
		const plate = add( this.deflector, new BoxGeometry( P, 0.002, P ), this.deflectorMat, 0, 0, 0 );
		for ( const [ sx, sz, w, d ] of [ [ 1, 0, 0.002, P ], [ - 1, 0, 0.002, P ], [ 0, 1, P, 0.002 ], [ 0, - 1, P, 0.002 ] ] ) {

			const lip = add( this.deflector, new BoxGeometry( w, 0.009, d ), steel, sx * ( P / 2 ), 0.004, sz * ( P / 2 ) );
			lip.rotation.z = sx * - 0.5;
			lip.rotation.x = sz * 0.5;

		}

		add( this.group, new CylinderGeometry( 0.01, 0.014, plateY - hubH, 14 ), paint, 0, ( plateY + hubH ) / 2 - 0.01, 0 );
		add( this.group, new CylinderGeometry( 0.03, 0.03, 0.004, 24 ), paint, 0, plateY - 0.005, 0 );

		// ---- rod or rail
		this.guide = new Group();
		this.guide.position.set( 0, plateY, 0 );
		this.group.add( this.guide );
		this.plateY = plateY;
		this._buildGuide( add );

		// ---- controller, cable, clips
		this._buildController( add, { abs, yellow, red, rubber, zinc, alu } );
		this.fuse = new Fuse( field, this ); // the igniter lead from the clips to the nozzle
		this.group.updateMatrixWorld( true );

	}

	_buildGuide( add ) {

		const { zinc, alu } = this.mats;
		for ( const c of [ ...this.guide.children ] ) { this.guide.remove( c ); c.geometry.dispose(); }
		const mm = this.motorDiameterMm;
		if ( mm >= 29 ) {

			// 1010 rail: 25.4 mm square T-slot extrusion, 1.2 m (web with four slots, built from boxes)
			const s = 1.0 * IN;
			for ( const [ w, d, ox, oz ] of [ [ s, 0.0035, 0, s / 2 - 0.00175 ], [ s, 0.0035, 0, - s / 2 + 0.00175 ], [ 0.0035, s, s / 2 - 0.00175, 0 ], [ 0.0035, s, - s / 2 + 0.00175, 0 ] ] ) {

				add( this.guide, new BoxGeometry( w, RAIL_H, d ), alu, ox, RAIL_H / 2, oz );

			}

			for ( const [ ox, oz ] of [ [ 1, 1 ], [ 1, - 1 ], [ - 1, 1 ], [ - 1, - 1 ] ] ) add( this.guide, new BoxGeometry( 0.0075, RAIL_H, 0.0075 ), alu, ox * 0.0105, RAIL_H / 2, oz * 0.0105 );
			this.guideTop = RAIL_H;

		} else {

			const r = mm >= 24 ? 3 / 16 * IN / 2 : 1 / 8 * IN / 2;
			add( this.guide, new CylinderGeometry( r, r, ROD_H, 12 ), zinc, 0, ROD_H / 2, 0 );
			add( this.guide, new CylinderGeometry( r * 1.9, r * 1.9, 0.01, 12 ), zinc, 0, 0.005, 0 );
			this.guideTop = ROD_H;

		}

	}

	_buildController( add, { abs, yellow, red, rubber, zinc, alu } ) {

		// Moulded hand controller in the style of the Estes Electron Beam: a two-part ABS shell, a recessed
		// red push button in a raised bezel, a continuity lamp, a safety key on a lanyard, a strain-relief
		// boot where the cable leaves. About 16 x 8 x 3.5 cm.
		const c = new Group();
		this.controller = c;
		const cx = 3.4, cz = 3.6;
		const cy = this.field.terrainData ? this.field.terrainData.heightAt( cx, cz ) - this.ground : 0;
		const lift = 0.014; // rests on the blade tips of the lawn
		c.position.set( cx, cy + lift, cz );
		c.rotation.y = - 0.8;
		this.group.add( c );
		const shell = standard( { color: 0x2b2d31, roughness: 0.42, metalness: 0 } );
		const shellTop = standard( { color: 0x35383d, roughness: 0.38, metalness: 0 } );
		const bezel = standard( { color: 0x1b1c1f, roughness: 0.35, metalness: 0 } );
		const label = standard( { color: 0xb9bcc0, roughness: 0.55, metalness: 0 } );
		const lens = standard( { color: 0x3a1a05, roughness: 0.2, metalness: 0, uniforms: { glow: [ 'f32', 1 ] },
			surface: /* wgsl */`
	s.emissive = vec3f( 1.0, 0.42, 0.06 ) * mat.glow * 3.0;
` } );
		this.lampMat = lens;
		const btn = standard( { color: 0xc2161a, roughness: 0.28, metalness: 0 } );
		const keyMat = standard( { color: 0xd9ad12, roughness: 0.4, metalness: 0 } );
		const cord = standard( { color: 0x9c1c1c, roughness: 0.8, metalness: 0 } );
		// lower and upper shells with a parting line between them
		add( c, new RoundedBoxGeometry( 0.168, 0.022, 0.078, 4, 0.01 ), shell, 0, 0.011, 0 );
		add( c, new RoundedBoxGeometry( 0.158, 0.016, 0.07, 4, 0.0075 ), shellTop, 0, 0.0285, 0 );
		add( c, new BoxGeometry( 0.16, 0.0009, 0.072 ), bezel, 0, 0.0205, 0 ).scale.set( 1, 1, 1 );
		// raised end block that holds the key socket and the lamp
		add( c, new RoundedBoxGeometry( 0.05, 0.014, 0.062, 3, 0.006 ), shellTop, - 0.045, 0.0395, 0 );
		// bezel ring and recessed push button
		const ring = add( c, new TorusGeometry( 0.0215, 0.0038, 10, 40 ), bezel, 0.042, 0.0368, 0.0 );
		ring.rotation.x = Math.PI / 2;
		add( c, new CylinderGeometry( 0.0215, 0.0215, 0.002, 40 ), bezel, 0.042, 0.0335, 0 );
		add( c, new CylinderGeometry( 0.0165, 0.0175, 0.0065, 32 ), btn, 0.042, 0.0368, 0 );
		add( c, new CylinderGeometry( 0.0125, 0.0135, 0.0015, 32 ), standard( { color: 0xe0282c, roughness: 0.22, metalness: 0 } ), 0.042, 0.0408, 0 );
		// continuity lamp: an amber lens in a small collar
		add( c, new CylinderGeometry( 0.0082, 0.0082, 0.003, 20 ), bezel, - 0.058, 0.0466, 0.018 );
		add( c, new SphereGeometry( 0.0058, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2 ), lens, - 0.058, 0.0478, 0.018 );
		// key socket and the key: a round brass-yellow head with a tab and a short shaft in the socket
		add( c, new CylinderGeometry( 0.0105, 0.0105, 0.0025, 24 ), bezel, - 0.036, 0.0466, - 0.016 );
		add( c, new CylinderGeometry( 0.0042, 0.0042, 0.018, 14 ), zinc, - 0.036, 0.0498, - 0.016 );
		const head = add( c, new RoundedBoxGeometry( 0.03, 0.006, 0.016, 3, 0.0028 ), keyMat, - 0.036, 0.0605, - 0.016 );
		head.rotation.y = 0.5;
		const hole = add( c, new TorusGeometry( 0.0036, 0.0011, 8, 16 ), zinc, - 0.047, 0.0605, - 0.0215 );
		hole.rotation.x = Math.PI / 2;
		// label plate and printed legend bars on the lower shell
		add( c, new BoxGeometry( 0.05, 0.0006, 0.026 ), label, 0.0, 0.0373, 0.0215 );
		add( c, new BoxGeometry( 0.044, 0.0008, 0.0022 ), bezel, 0.0, 0.0377, 0.0215 );
		// battery cover seam and strain-relief boot at the back
		add( c, new BoxGeometry( 0.004, 0.0009, 0.05 ), bezel, - 0.0, 0.0368, 0.0 ).visible = false;
		const boot = add( c, new CylinderGeometry( 0.0075, 0.0105, 0.03, 14 ), rubber, - 0.098, 0.018, 0 );
		boot.rotation.z = Math.PI / 2;
		// the lanyard: from the key hole across the grass, a loose curl near the controller
		const kl = new Vector3( - 0.047, 0.0605, - 0.0215 );
		const lp = [ kl, new Vector3( - 0.056, 0.02, - 0.05 ), new Vector3( - 0.02, 0.0, - 0.1 ), new Vector3( 0.06, 0.0, - 0.13 ), new Vector3( 0.12, 0.0, - 0.1 ), new Vector3( 0.14, 0.0, - 0.045 ) ];
		const lanyard = new Mesh( new TubeGeometry( new CatmullRomCurve3( lp ), 40, 0.0017, 6, false ), cord );
		lanyard.castShadow = true;
		c.add( lanyard );
		// soft contact shadow where it rests on the blades
		this._contactShadow( c, 0.23, 0.15, 0, - lift + 0.004, 0 );

		// ---- the 5 m cable: lies on the lawn with slack and S bends, rises to the pad clips
		c.updateMatrixWorld( true );
		const bootWorld = new Vector3( - 0.115, 0.018, 0 ).applyMatrix4( c.matrixWorld ).sub( this.group.position );
		const end = new Vector3( 0.05, this.plateY - 0.004, 0.0 );
		const n = 160;
		const pts = [];
		const dx = end.x - bootWorld.x, dz = end.z - bootWorld.z;
		const L = Math.hypot( dx, dz );
		const ux = dx / L, uz = dz / L, px = - uz, pz = ux;
		for ( let i = 0; i <= n; i ++ ) {

			const t = i / n;
			const env = Math.pow( Math.sin( Math.PI * Math.min( t * 1.06, 1 ) ), 0.6 );
			const off = ( 0.34 * Math.sin( t * Math.PI * 2.3 + 0.4 ) + 0.1 * Math.sin( t * Math.PI * 7.1 + 1.3 ) ) * env;
			const x = bootWorld.x + ux * L * t + px * off;
			const z = bootWorld.z + uz * L * t + pz * off;
			let y = lift - 0.002 + 0.004 * Math.sin( t * 61 ) + this.field.terrainData.heightAt( x, z ) - this.ground;
			const a = Math.max( 0, ( t - 0.955 ) / 0.045 );
			y = y + ( end.y - y ) * a * a * ( 3 - 2 * a );
			const ca = Math.max( 0, 1 - t / 0.025 );
			y = y + ( bootWorld.y - y ) * ca;
			pts.push( new Vector3( a > 0 ? x + ( end.x - x ) * a : x, y, a > 0 ? z + ( end.z - z ) * a : z ) );

		}

		const curve = new CatmullRomCurve3( pts );
		this.cableLength = curve.getLength();
		const cable = new Mesh( new TubeGeometry( curve, 320, 0.0023, 8, false ), rubber );
		cable.castShadow = true;
		this.group.add( cable );
		// two clips at the pad end (red and black leads)
		this.clips = [];
		for ( const [ i, mat ] of [ [ 0, red ], [ 1, abs ] ] ) {

			const clip = add( this.group, new BoxGeometry( 0.006, 0.006, 0.02 ), alu, 0.012 + i * 0.012, this.plateY + 0.008, 0.012 );
			clip.rotation.y = 0.3 * ( i ? 1 : - 1 );
			add( this.group, new BoxGeometry( 0.004, 0.004, 0.012 ), mat, 0.012 + i * 0.012, this.plateY + 0.008, 0.026 );
			this.clips.push( new Vector3( 0.012 + i * 0.012, this.plateY + 0.008, 0.012 ) );

		}

	}

	// a dark soft ellipse on the ground under an object (ambient occlusion against the blade tips)
	_contactShadow( parent, w, d, x, y, z ) {

		const mat = new Material( {
			name: 'contactShadow', lit: false, transparent: true, depthWrite: false, side: 'double', blending: 'premultiplied',
			surface: /* wgsl */`
	let q = in.uv * 2.0 - 1.0;
	let a = pow( sat( 1.0 - dot( q, q ) ), 1.6 ) * 0.55;
	s.albedo = vec3f( 0.0 );
	s.emissive = vec3f( 0.0 );
	s.alpha = a;
`,
		} );
		const m = new Mesh( new PlaneGeometry( w, d ), mat );
		m.rotation.x = - Math.PI / 2;
		m.position.set( x, y, z );
		m.castShadow = false;
		m.layers.set( LAYERS.TRANSPARENT );
		m.renderOrder = 5;
		parent.add( m );
		return m;

	}

	setMotorDiameter( mm ) {

		if ( mm === this.motorDiameterMm ) return;
		this.motorDiameterMm = mm;
		const add = ( parent, geo, mat, x, y, z ) => {

			const m = new Mesh( geo, mat );
			m.position.set( x, y, z );
			m.castShadow = true;
			parent.add( m );
			return m;

		};

		this._buildGuide( add );
		this.group.updateMatrixWorld( true );

	}

	launchRodTop() {

		return new Vector3( 0, this.ground + this.plateY + this.guideTop, 0 );

	}

	// where the rocket's aft end rests: the deflector's top face
	rodBase() {

		return new Vector3( 0, this.ground + this.plateY + 0.003, 0 );

	}

	controllerPosition() {

		return this.controller.getWorldPosition( new Vector3() );

	}

	clipPositions() {

		return this.clips.map( ( c ) => c.clone().add( this.group.position ) );

	}

	setScorch( k ) {

		this.scorchK = k;
		this.deflectorMat.uniforms.scorch.value = k;

	}

	dispose() {

		this.field.scene.remove( this.group );

	}

}
