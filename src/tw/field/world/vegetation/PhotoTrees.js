import * as THREE from '../../../engine/index.js';
import { Material } from '../../../engine/render/Material.js';

// Photographic tree impostors: generated side-on tree photographs (public/field/trees, see SOURCE.md),
// cut to alpha and packed in an atlas with a baked normal hint (dome from the coverage, relief from the
// luminance). Each instance is a camera-facing card that holds the vertical axis, with a per-instance
// height, hue turn, brightness and left/right flip. The card is lit by the sun through the hint normal,
// so the side away from the sun goes dark. In the shadow pass the card turns to face the light, so the
// alpha-tested crown casts a full-width shadow whatever the camera does.
//
// Instance data: iPos = ( base xyz, card side in metres ), iDat = ( flip +-1 times width scale, tile, hue turn rad, seed ).

const SINK = 0.012; // the trunk foot sits slightly below the ground

function makeMaterial( d ) {

	const cols = d.meta.cols, rows = d.meta.rows;
	const f = ( n ) => n.toFixed( 6 );
	return new Material( {
		name: 'photo-trees',
		side: 'double',
		// The cards turn to face the sun in the shadow pass, so a crown's own caster card would shade its view card
		// (a dark wedge through the crown) and the shadow lookup cannot be turned off per material. The crowns are
		// therefore lit here from the hint normal: sun, sky and a soft wrap, no shadow-map lookup.
		lit: false,
		textures: { treeAlbedo: { texture: d.albedo }, treeHint: { texture: d.hint } },
		attributes: { iPos: 'vec4f', iDat: 'vec4f' },
		varyings: { vUV: 'vec2f', vR: 'vec4f', vF: 'vec4f', vFlip: 'f32', vH: 'vec2f' },
		vertex: /* wgsl */`
	let iPos = v.iPos;
	let iDat = v.iDat;
	let base = iPos.xyz;
	let S = iPos.w;
	let d = length( frame.cameraPos - base );
	let vis = select( 0.0, 1.0, d < 9000.0 );
	let up = vec3f( 0.0, 1.0, 0.0 );
	// every card faces the camera's own horizontal axis, not its own bearing to the camera: neighbouring cards
	// stay parallel, so their planes never cross inside an overlap (a crossing shows as a dark seam)
	var fwd = normalize( vec3f( frame.cameraPos.x - base.x, 0.0, frame.cameraPos.z - base.z ) + vec3f( 1e-4, 0.0, 0.0 ) );
	let vz = vec3f( frame.view[ 0 ][ 2 ], 0.0, frame.view[ 2 ][ 2 ] );
	if ( dot( vz, vz ) > 0.04 ) { fwd = normalize( vz ); }
#if PASS_DEPTH
	let sh = vec3f( frame.sunDir.x, 0.0, frame.sunDir.z );
	if ( dot( sh, sh ) > 1e-4 ) { fwd = normalize( sh ); }
#endif
	let right = cross( up, fwd );
	let p = v.position;
	let uvx = p.x * 0.5 + 0.5;
	let uvy = p.y * 0.5 + 0.5;
	// slow sway of the crown (the foot stays put)
	// iDat.w = seed + crown cut in decimetres: below the cut the card is discarded (a mesh trunk stands there)
	let seed = fract( iDat.w );
	let sway = ( sin( frame.time * 0.8 + seed * 6.2832 ) * 0.5 + sin( frame.time * 1.9 + seed * 17.0 ) * 0.2 ) * 0.006 * S * uvy * uvy;
	let local = right * ( p.x * 0.5 * S * abs( iDat.x ) + sway ) + up * ( uvy * S - ${ f( SINK ) } * S );
	v.useWorld = true;
	v.worldPos = base + local * vis;
	v.worldNormal = fwd;
	let ux = select( 1.0 - uvx, uvx, iDat.x > 0.0 );
	let tile = floor( iDat.y + 0.5 );
	let col = tile - floor( tile / ${ f( cols ) } ) * ${ f( cols ) };
	let row = floor( tile / ${ f( cols ) } );
	o.vUV = vec2f( ( col + ux ) / ${ f( cols ) }, ( row + 1.0 - uvy ) / ${ f( rows ) } );
	o.vR = vec4f( right, iDat.z );
	o.vF = vec4f( fwd, seed );
	o.vH = vec2f( ( uvy - ${ f( SINK ) } ) * S, floor( iDat.w ) * 0.1 );
	o.vFlip = iDat.x;`,
		shadow: /* wgsl */`
	return textureSample( treeHint, smpLinearClamp, in.vs.vUV ).b > 0.42 && in.vs.vH.x >= in.vs.vH.y;`,
		surface: /* wgsl */`
	let h = textureSample( treeHint, smpLinearClamp, in.vs.vUV );
	let a = textureSample( treeAlbedo, smpLinearClamp, in.vs.vUV ).rgb;
	if ( h.b < 0.42 || in.vs.vH.x < in.vs.vH.y ) { discard; }
	let seed = in.vs.vF.w;
	// hue turn about the grey axis, plus a per-tree brightness
	let ang = in.vs.vR.w;
	let k = vec3f( 0.57735 );
	var c = pow( a, vec3f( 2.2 ) );
	c = c * cos( ang ) + cross( k, c ) * sin( ang ) + k * dot( k, c ) * ( 1.0 - cos( ang ) );
	c = max( c, vec3f( 0.0 ) ) * vec3f( 0.62, 0.72, 0.6 ) * ( 0.5 + 0.22 * fract( seed * 7.13 ) );
	s.albedo = c;
	var nl = vec2f( h.r, h.g ) * 2.0 - 1.0;
	let nz = sqrt( max( 1.0 - dot( nl, nl ), 0.05 ) );
	// a mirrored card reads the stored x along -right
	let nw = in.vs.vR.xyz * nl.x * sign( in.vs.vFlip ) + vec3f( 0.0, 1.0, 0.0 ) * nl.y + in.vs.vF.xyz * nz;
	// crowns scatter light every way: lean the dome normal up so the shade side is dark, not black
	s.normal = normalize( nw * 0.5 + vec3f( 0.0, 1.1, 0.0 ) + in.V * 0.1 );
	let nn = s.normal;
	let ndl = max( dot( nn, frame.sunDir ), 0.0 );
	let wrap = max( dot( nn, frame.sunDir ) * 0.5 + 0.5, 0.0 );
	let lightIn = frame.sunColor * ( ndl * 0.8 + wrap * 0.2 ) * 0.318 + frame.skyIrradiance * ( 0.55 + 0.45 * nn.y ) * 0.318;
	s.albedo = s.albedo * lightIn;`,
	} );

}

export class PhotoTrees {

	// records: { x, y, z, h, w, conifer } trees ( h = height, w = crown width, both metres ); rand(): 0..1
	constructor( data, records, rand ) {

		const n = records.length;
		this.count = n;
		const names = data.meta.trees;
		const geo = new THREE.BufferGeometry();
		geo.setAttribute( 'position', new THREE.Float32BufferAttribute( [ - 1, - 1, 0, 1, - 1, 0, 1, 1, 0, - 1, 1, 0 ], 3 ) );
		geo.setAttribute( 'normal', new THREE.Float32BufferAttribute( [ 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1 ], 3 ) );
		geo.setIndex( [ 0, 1, 2, 0, 2, 3 ] );
		geo.boundingSphere = new THREE.Sphere( new THREE.Vector3(), 1e7 );
		const buf = new THREE.InstancedInterleavedBuffer( new Float32Array( Math.max( n, 1 ) * 8 ), 8 );
		const iPos = new THREE.InterleavedBufferAttribute( buf, 4, 0 );
		const iDat = new THREE.InterleavedBufferAttribute( buf, 4, 4 );
		geo.setAttribute( 'iPos', iPos );
		geo.setAttribute( 'iDat', iDat );
		const cedar = [], broad = [];
		names.forEach( ( t, i ) => ( t.name.indexOf( 'cedar' ) === 0 ? cedar : broad ).push( i ) );
		for ( let i = 0; i < n; i ++ ) {

			const r = records[ i ];
			let set = r.conifer ? cedar : broad;
			if ( r.species ) { const named = set.filter( ( i ) => r.species.includes( names[ i ].name ) ); if ( named.length ) set = named; }
			const tile = set[ Math.min( set.length - 1, Math.floor( rand() * set.length ) ) ];
			const t = names[ tile ];
			// the cell is square and the tree fills hFrac of its height and wFrac of its width
			const side = r.h / t.hFrac;
			const ws = r.w ? Math.min( 3, r.w / ( t.wFrac * side ) ) : 1;
			buf.array.set( [ r.x, r.y, r.z, side, ( rand() < 0.5 ? 1 : - 1 ) * ws, tile, ( rand() - 0.5 ) * 0.5, rand() * 0.999 + Math.round( ( r.cut || 0 ) * 10 ) ], i * 8 );

		}

		this.material = makeMaterial( data );
		const m = this.mesh = new THREE.InstancedMesh( geo, this.material, Math.max( n, 1 ) );
		m.count = n;
		m.name = 'photo-trees';
		m.frustumCulled = false;
		m.castShadow = true;
		m.receiveShadow = false;
		m.matrixAutoUpdate = false;
		m.updateMatrix();

	}

}
