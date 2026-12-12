import { Vector3 } from '../engine/math/index.js';
import { InstancedMesh } from '../engine/scene/Mesh.js';
import { BufferAttribute } from '../engine/geometry/BufferAttribute.js';
import { BufferGeometry } from '../engine/geometry/BufferGeometry.js';
import { Texture } from '../engine/gpu/Texture.js';
import { generateMipmaps } from '../engine/gpu/Mipmaps.js';
import { skinnedMaterial } from '../engine/render/Skinning.js';
import { decodeImage } from '../engine/loaders/GLTF.js';

// Shell fur over the skinned capuchin (after piellardj/fur-threejs: N shells, each an inflated copy
// of the skin; a strand is a cell of a hashed UV grid that is visible while the shell height is under
// that strand's length, tapering to a tip). The shells ride the engine's skinning (the same vertex
// hook as the skin), so they follow every animation and the IK.
//
// Baked inputs (public/models/monkey/):
//   fur_map.png  R = strand length (0..1 of MAX_LEN), G = density, B = clump / curl phase
//   fur_dir.png  RGB = comb direction in the rest pose, object space (x, y, z) * 0.5 + 0.5
// They are sampled per vertex at load (length, comb direction -> vertex attributes aLen, aDir) and per
// pixel in the fragment (density, length, clump). Rest-pose directions are skinned with the vertex.
//
// Shading: Kajiya-Kay anisotropic highlight along the strand tangent for the sun, a root-to-tip ambient
// occlusion ramp, a lighter tip, and a soft rim. Gravity and wind bend the shells (quadratic in shell
// height, so the roots stay put).

export const FUR_MAX_LEN = 0.046; // m, a full-length (1.0) strand in fur_map

const VERTEX = /* wgsl */`
	let furH = f32( v.instance + 1u ) / mat.furShells;
	// level of detail by projected size: metres to pixels at this vertex (orthographic or perspective), so the
	// fur never stands more than about a pixel off the skin once the monkey is small on screen
	let wp0 = ( v.model * vec4f( v.position, 1.0 ) ).xyz;
	let vz = ( frame.view * vec4f( wp0, 1.0 ) ).z;
	let ppm = abs( frame.proj[ 0 ][ 0 ] ) * frame.outputResolution.x * 0.5 * select( 1.0 / max( 0.05, - vz ), 1.0, frame.proj[ 3 ][ 3 ] > 0.5 );
	let lodLen = min( 1.0, mix( 1.4 / ( ppm * mat.furMax ), 1.0, smoothstep( 50.0, 160.0, ppm ) ) );
	let furLen = v.aLen * mat.furMax * mat.furScale * lodLen;
	let comb = normalize( v.aDir );
	// space helmet: everything near the head is held inside the shell while it is worn
	// (model space, rest pose: x, up, forward)
	let hcen = vec3f( 0.0, 0.298, 0.2205 );
	let hax = vec3f( 0.0, 1.0, 0.0 );
	let hdep = 0.059;
	// dome: a sphere of 56 mm over the head with a straight skirt below it (axis hax, depth hdep below the centre)
	let tt = clamp( dot( v.position - hcen, hax ), - hdep, 0.0 );
	let hd0 = distance( v.position, hcen + hax * tt );
	var furLenH = furLen;
	if ( mat.furHelmet > 0.5 && hd0 < 0.080 ) { furLenH = min( furLenH, max( 0.0, 0.056 - hd0 ) ); }
	v.position += normalize( v.normal * 1.0 + comb * mat.furComb ) * furLenH * furH;
	o.vShell = furH;
	o.vP = ppm;
	o.vK = clamp( furLenH / max( v.aLen * mat.furMax * mat.furScale, 1e-5 ), 0.15, 1.0 );
`;
const VERTEX_POST = /* wgsl */`
	let furDirW = normalize( ( lm * vec4f( comb, 0.0 ) ).xyz );
	o.vDir = furDirW;
	let furBend = furH * furH * furLen;
	let furMove = vec3f( 0.0, - mat.furGravity, 0.0 ) + mat.furWind;
	v.worldPos += furMove * furBend;
	v.prevWorldPos += furMove * furBend;
`;

// hash helpers and the strand test, then Kajiya-Kay lighting added as emission
const SURFACE = /* wgsl */`
	let fm = textureSample( chFur, smpAnisoRepeat, in.uv );
	let H = in.vs.vShell;
	// slow clumping noise: neighbouring strands share a tuft height and width
	let cp = in.uv * mat.furStrands * 0.11;
	let ci = floor( cp ); let cf = fract( cp ); let cu = cf * cf * ( 3.0 - 2.0 * cf );
	let c00 = fract( sin( dot( ci, vec2f( 12.9, 78.2 ) ) ) * 43758.5 );
	let c10 = fract( sin( dot( ci + vec2f( 1.0, 0.0 ), vec2f( 12.9, 78.2 ) ) ) * 43758.5 );
	let c01 = fract( sin( dot( ci + vec2f( 0.0, 1.0 ), vec2f( 12.9, 78.2 ) ) ) * 43758.5 );
	let c11 = fract( sin( dot( ci + vec2f( 1.0, 1.0 ), vec2f( 12.9, 78.2 ) ) ) * 43758.5 );
	let clump = mix( mix( c00, c10, cu.x ), mix( c01, c11, cu.x ), cu.y );
	// smooth warp of the strand grid breaks the straight comb lines; density jitter follows the clump noise
	let warp = vec2f( mix( c00, c11, cu.x ) - 0.5, mix( c10, c01, cu.y ) - 0.5 ) * 3.2;
	let uv0 = in.uv * mat.furStrands + warp;
	// far off a strand is under a pixel wide and the strand grid only aliases: the shell becomes a clean solid coat
	// (no dither, no flyaways) of the same length and colour
	// ( from about 140 px per metre up the coat is strands: a monkey a few metres off reads furry, not painted )
	let solid = f32( in.vs.vP < 140.0 );
	// per-strand tilt: the root cell picks a random lean, and the lookup cell is shifted back along it with shell height
	let cell0 = floor( uv0 );
	let t1 = fract( sin( dot( cell0, vec2f( 57.3, 141.7 ) ) ) * 43758.5453 );
	let t2 = fract( sin( dot( cell0, vec2f( 231.1, 19.9 ) ) ) * 43758.5453 );
	let uvS = uv0 - ( vec2f( t1, t2 ) - 0.5 ) * 1.7 * H * in.vs.vK;
	let cell = floor( uvS );
	let h1 = fract( sin( dot( cell, vec2f( 127.1, 311.7 ) ) ) * 43758.5453 );
	let h2 = fract( sin( dot( cell, vec2f( 269.5, 183.3 ) ) ) * 43758.5453 );
	let h3 = fract( sin( dot( cell, vec2f( 91.7, 53.3 ) ) ) * 43758.5453 );
	let h4 = fract( sin( dot( cell, vec2f( 17.3, 211.9 ) ) ) * 43758.5453 );
	// flyaway strands: only in the wisp zone (fur_map B), a sparse share that is longer, thinner and fainter
	// fur_map B: below 0.5 the flyaway zone (head frame), from 0.5 up the buff share of the body collar
	let wz = select( fm.b * 2.0, 0.0, fm.b >= 0.5 );
	let cm = select( 0.0, ( fm.b - 0.5 ) * 2.0, fm.b >= 0.5 );
	let isWisp = f32( h3 < 0.16 ) * f32( wz > 0.05 ) * ( 1.0 - solid );
	let lenLim = mix( 1.0, 0.4, wz * ( 1.0 - isWisp ) );
	let strandLen = 0.85 * ( 0.7 + 0.6 * h1 ) * ( 0.9 + 0.2 * clump ) * lenLim;
	let live = f32( h2 < fm.g * ( 0.72 + 0.5 * clump ) * ( 0.85 + 0.3 * h4 ) );
	let local = fract( uvS ) - vec2f( 0.5, 0.5 ) - ( vec2f( h1, h4 ) - 0.5 ) * 0.5;
	let rad = length( local ) * 2.0;
	// strands far off are drawn a little thicker so each still covers a pixel and the coat does not shimmer
	let thick = mix( 0.8, 0.08, pow( H, 0.7 ) ) * ( 0.8 + 0.4 * clump ) * mix( 1.0, 0.5, isWisp ) * mix( 1.7, 1.0, smoothstep( 200.0, 900.0, in.vs.vP ) );
	// the shell shows the strand while its height fraction is within the strand's share of the fur_map length
	let keepStrand = live * f32( H <= strandLen ) * f32( rad < thick ) * f32( fm.r > 0.01 );
	let keepSolid = f32( H <= 0.8 * mix( 1.0, 0.4, wz ) ) * f32( fm.r > 0.01 ) * f32( fm.g > 0.25 );
	let keep = select( keepStrand, keepSolid, solid > 0.5 );
	// taper: the share of strands still alive falls toward the tip, and grazing views drop the outer shells
	let Vg = normalize( in.V );
	let edge = 1.0 - clamp( abs( dot( normalize( s.normal ), Vg ) ), 0.0, 1.0 );
	let dither = fract( sin( dot( cell + vec2f( H * 7.3, H * 3.1 ), vec2f( 41.3, 289.1 ) ) ) * 43758.5 );
	let taper = f32( dither < 1.0 - 0.8 * pow( H, 1.6 ) );
	let grazing = f32( H <= 1.0 - 0.55 * edge * edge * ( 0.5 + h1 ) );
	// wisps are fainter: a share of their shells drops out
	let wispFade = mix( 1.0, f32( dither < 0.6 ), isWisp );
	s.alpha = select( keep * taper * grazing * wispFade, keep, solid > 0.5 );
	// colour: root darker, tip lighter, per-strand tint
	let tint = 0.85 + 0.3 * h1;
	let ao = mix( mix( 1.0, 0.28, smoothstep( 0.04, 0.35, fm.r ) ), 1.0, pow( H, 0.7 ) );
	s.albedo = s.albedo * tint * ao * mix( 1.0, 1.18, H * H );
	s.albedo = mix( s.albedo, vec3f( 0.95, 0.9, 0.8 ), 0.45 * isWisp );
	// collar transition: each strand takes pure buff or pure brown by a noise threshold, so the edge reads as mixed fur
	let h5 = fract( sin( dot( cell, vec2f( 5.7, 171.3 ) ) ) * 43758.5453 );
	let pickBuff = select( f32( mix( h5, clump, 0.3 ) < cm ), cm, solid > 0.5 );
	let mixAmt = clamp( 4.0 * cm * ( 1.0 - cm ), 0.0, 1.0 );
	let strandCol = mix( vec3f( 0.102, 0.043, 0.019 ), vec3f( 0.608, 0.462, 0.270 ), pickBuff ) * tint * ao * mix( 1.0, 1.18, H * H );
	s.albedo = mix( s.albedo, strandCol, mixAmt );
	s.roughness = 0.75;
	s.metalness = 0.0;
	// Kajiya-Kay: highlight from the strand tangent
	let Tn = normalize( in.vs.vDir );
	let Nn = normalize( s.normal );
	let Tp = normalize( Tn - Nn * dot( Tn, Nn ) + Tn * 0.4 );
	let Ld = normalize( frame.sunDir );
	let Vd = normalize( in.V );
	let Hh = normalize( Ld + Vd );
	let tdh = dot( Tp, Hh );
	let sinTH = sqrt( max( 0.0, 1.0 - tdh * tdh ) );
	let kk = pow( sinTH, mat.furSpecPower ) * 0.5 + pow( sinTH, mat.furSpecPower * 0.18 ) * 0.12;
	let sunUp = clamp( dot( Nn, Ld ) * 1.6 + 0.35, 0.0, 1.0 );
	s.emissive += frame.sunColor * kk * sunUp * mat.furSpec * ( 0.25 + 0.75 * H ) * f32( keep > 0.5 );
	// soft rim
	let rim = pow( 1.0 - clamp( dot( Nn, Vd ), 0.0, 1.0 ), 3.0 );
	s.emissive += s.albedo * rim * 0.06 * H;
`;

async function loadPixels( url ) {

	const res = await fetch( url );
	if ( ! res.ok ) throw new Error( 'Fur: ' + url + ' ' + res.status );
	return decodeImage( new Uint8Array( await res.arrayBuffer() ), 'image/png' );

}

function sampleRGBA( px, u, v ) {

	// bilinear, repeat
	const W = px.width, H = px.height;
	let x = ( u - Math.floor( u ) ) * W - 0.5, y = ( v - Math.floor( v ) ) * H - 0.5;
	const x0 = Math.floor( x ), y0 = Math.floor( y ), fx = x - x0, fy = y - y0;
	const out = [ 0, 0, 0, 0 ];
	for ( let k = 0; k < 4; k ++ ) {

		const g = ( xx, yy ) => px.data[ ( ( ( yy % H ) + H ) % H * W + ( ( xx % W ) + W ) % W ) * 4 + k ];
		out[ k ] = ( ( g( x0, y0 ) * ( 1 - fx ) + g( x0 + 1, y0 ) * fx ) * ( 1 - fy ) + ( g( x0, y0 + 1 ) * ( 1 - fx ) + g( x0 + 1, y0 + 1 ) * fx ) * fy ) / 255;

	}

	return out;

}

export class Fur {

	// model: SkinnedModel (its first mesh is the skin). Options: baseUrl of the baked maps.
	static async create( model, { baseUrl = import.meta.env.BASE_URL + 'models/monkey/', shells = 32 } = {} ) {

		const fur = new Fur( model, shells );
		await fur._init( baseUrl );
		return fur;

	}

	constructor( model, shells ) {

		this.model = model;
		this.maxShells = shells;
		this.shells = shells;
		this.mesh = null;
		this.wind = new Vector3();
		this.gravity = 0.55;
		this.enabled = true;

	}

	async _init( baseUrl ) {

		const [ furPx, dirPx ] = await Promise.all( [ loadPixels( baseUrl + 'fur_map.png' ), loadPixels( baseUrl + 'fur_dir.png' ) ] );
		const src = this.model.meshes.find( ( m ) => m.material.name.includes( 'Capuchin' ) ) || this.model.meshes[ 0 ];
		const sg = src.geometry;
		const n = sg.attributes.position.count;
		const uv = sg.attributes.uv.array;
		const aLen = new Float32Array( n ), aDir = new Float32Array( n * 3 );
		for ( let i = 0; i < n; i ++ ) {

			const f = sampleRGBA( furPx, uv[ i * 2 ], uv[ i * 2 + 1 ] );
			const d = sampleRGBA( dirPx, uv[ i * 2 ], uv[ i * 2 + 1 ] );
			aLen[ i ] = f[ 0 ];
			// object space (Blender, Z up, facing -Y) -> glTF space (x, z, -y)
			const bx = d[ 0 ] * 2 - 1, by = d[ 1 ] * 2 - 1, bz = d[ 2 ] * 2 - 1;
			aDir[ i * 3 ] = bx; aDir[ i * 3 + 1 ] = bz; aDir[ i * 3 + 2 ] = - by;

		}

		const geo = new BufferGeometry();
		for ( const k of Object.keys( sg.attributes ) ) geo.setAttribute( k, sg.attributes[ k ] );
		geo.setAttribute( 'aLen', new BufferAttribute( aLen, 1 ) );
		geo.setAttribute( 'aDir', new BufferAttribute( aDir, 3 ) );
		geo.setIndex( sg.index );
		geo.computeBoundingSphere();

		const tex = new Texture( { label: 'furMap', width: furPx.width, height: furPx.height, format: 'rgba8unorm', data: furPx.data, mips: true, usage: [ 'sample', 'copyDst' ], sampler: 'anisoRepeat' } );
		tex.getGPU();
		generateMipmaps( tex );

		const base = src.material;
		const albedo = base.bindings.chAlbedo ? base.bindings.chAlbedo.texture : null;
		const mat = skinnedMaterial( {
			name: 'skinned-fur',
			joints: this.model.joints,
			jointBuffer: this.model.jointBuffer,
			textures: { albedo },
			roughness: 0.75, metalness: 0,
			uniforms: {
				furShells: [ 'f32', this.shells ], furMax: [ 'f32', FUR_MAX_LEN ], furScale: [ 'f32', 1 ], furComb: [ 'f32', 0.5 ],
				furGravity: [ 'f32', 0.5 ], furWind: [ 'vec3f', this.wind ], furStrands: [ 'f32', 520 ],
				furSpec: [ 'f32', 0.035 ], furSpecPower: [ 'f32', 90 ], furHelmet: [ 'f32', 1 ],
			},
			surface: SURFACE,
		} );
		mat.attributes = { ...mat.attributes, aLen: 'f32', aDir: 'vec3f' };
		mat.varyings = { vShell: 'f32', vK: 'f32', vP: 'f32', vDir: 'vec3f' };
		mat.vertex = VERTEX + mat.vertex + VERTEX_POST;
		mat.bindings.chFur = { texture: tex };
		mat.alphaTest = 0.5;
		mat.underwaterLighting = 'lite';
		this.material = mat;

		const mesh = new InstancedMesh( geo, mat, this.maxShells );
		mesh.name = 'fur';
		mesh.frustumCulled = false;
		mesh.castShadow = false;
		mesh.receiveShadow = true;
		this.mesh = mesh;
		this.model.group.add( mesh );

	}

	// distance (m) from the camera picks the shell count: 32 close, 16 far; beyond cullDistance the skin alone
	setDistance( d ) {

		const n = d < 1 ? 32 : d < 3 ? 28 : d < 8 ? 24 : d < 20 ? 18 : 12;
		this.shells = Math.min( n, this.maxShells );
		this.mesh.count = this.enabled ? this.shells : 0;
		this.material.set( 'furShells', this.shells );

	}

	// wind in world m/s; the shells bend with it and with gravity
	setWind( v ) {

		this.wind.set( v.x, v.y || 0, v.z ).multiplyScalar( 0.05 );
		this.material.uniforms.furWind.value.copy( this.wind );

	}

	// the fur is held inside the helmet shell only while the helmet is on his head
	setHelmet( on ) {

		this.material.set( 'furHelmet', on ? 1 : 0 );

	}

	setEnabled( on ) {

		this.enabled = on;
		this.mesh.count = on ? this.shells : 0;

	}

}
