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

export const FUR_MAX_LEN = 0.034; // m, a full-length (1.0) strand in fur_map

const VERTEX = /* wgsl */`
	let furH = f32( v.instance + 1u ) / mat.furShells;
	let furLen = v.aLen * mat.furMax * mat.furScale;
	let comb = normalize( v.aDir );
	v.position += normalize( v.normal * 1.0 + comb * mat.furComb ) * furLen * furH;
	o.vShell = furH;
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
	let uvS = in.uv * mat.furStrands;
	let cell = floor( uvS );
	let h1 = fract( sin( dot( cell, vec2f( 127.1, 311.7 ) ) ) * 43758.5453 );
	let h2 = fract( sin( dot( cell, vec2f( 269.5, 183.3 ) ) ) * 43758.5453 );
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
	let strandLen = fm.r * ( 0.55 + 0.45 * h1 ) * ( 0.8 + 0.3 * clump );
	let live = f32( h2 < fm.g );
	let local = fract( uvS ) - vec2f( 0.5, 0.5 );
	let rad = length( local ) * 2.0;
	let thick = mix( 0.8, 0.08, pow( H, 0.7 ) ) * ( 0.8 + 0.4 * clump );
	let rootLen = fm.r * mat.furMax;
	// the shell shows the strand while its height fraction is within the strand's share of the fur_map length
	let keep = live * f32( H * fm.r <= strandLen ) * f32( rad < thick ) * f32( fm.r > 0.01 );
	// taper: the share of strands still alive falls toward the tip, and grazing views drop the outer shells
	let Vg = normalize( in.V );
	let edge = 1.0 - clamp( abs( dot( normalize( s.normal ), Vg ) ), 0.0, 1.0 );
	let dither = fract( sin( dot( cell + vec2f( H * 7.3, H * 3.1 ), vec2f( 41.3, 289.1 ) ) ) * 43758.5 );
	let taper = f32( dither < 1.0 - 0.8 * pow( H, 1.6 ) );
	let grazing = f32( H <= 1.0 - 0.55 * edge * edge * ( 0.5 + h1 ) );
	s.alpha = keep * taper * grazing;
	// colour: root darker, tip lighter, per-strand tint
	let tint = 0.85 + 0.3 * h1;
	let ao = mix( mix( 1.0, 0.28, smoothstep( 0.04, 0.35, fm.r ) ), 1.0, pow( H, 0.7 ) );
	s.albedo = s.albedo * tint * ao * mix( 1.0, 1.18, H * H );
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
				furSpec: [ 'f32', 0.035 ], furSpecPower: [ 'f32', 90 ],
			},
			surface: SURFACE,
		} );
		mat.attributes = { ...mat.attributes, aLen: 'f32', aDir: 'vec3f' };
		mat.varyings = { vShell: 'f32', vDir: 'vec3f' };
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

		const n = d < 0.8 ? 32 : d < 2 ? 28 : d < 5 ? 22 : d < 14 ? 16 : 10;
		this.shells = Math.min( n, this.maxShells );
		this.mesh.count = this.enabled ? this.shells : 0;
		this.material.set( 'furShells', this.shells );

	}

	// wind in world m/s; the shells bend with it and with gravity
	setWind( v ) {

		this.wind.set( v.x, v.y || 0, v.z ).multiplyScalar( 0.05 );
		this.material.uniforms.furWind.value.copy( this.wind );

	}

	setEnabled( on ) {

		this.enabled = on;
		this.mesh.count = on ? this.shells : 0;

	}

}
