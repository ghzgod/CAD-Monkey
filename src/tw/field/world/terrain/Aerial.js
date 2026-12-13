import { Texture } from '../../../engine/gpu/Texture.js';
import { generateMipmaps } from '../../../engine/gpu/Mipmaps.js';
import { ShaderModule } from '../../../engine/gpu/Shader.js';
import { commonModule } from '../../../engine/render/wgsl/common.js';
import { walkLine, WALK_W, bedPoly } from '../../../../yard_geo.js';
import { ditchModule } from './Ditch.js';

// the shed walk's center line, handed to WGSL as a constant array
const BED_PTS = bedPoly.map( ( [ x, y ] ) => `vec2f( ${ x.toFixed( 3 ) }, ${ y.toFixed( 3 ) } )` ).join( ', ' );
const WALK_PTS = walkLine.map( ( [ x, y ] ) => `vec2f( ${ x.toFixed( 3 ) }, ${ y.toFixed( 3 ) } )` ).join( ', ' );

// Ground data of the launch yard:
//   area.jpg      the area orthophoto (farmland, orchards, roads), 2100 m square, seen beyond the yard
//   brushed_concrete the drive, path and patio surface
//   ground/*         ambientCG Grass004 (albedo, normal, roughness) and Poly Haven grass_path_2 (soil)
export const AERIAL = { near: 2100, far: 16800 };

let loaded = null;

async function decode( url ) {

	const r = await fetch( url );
	if ( ! r.ok ) throw new Error( `${ url }: ${ r.status }` );
	return createImageBitmap( await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' } );

}

function pixels( bmp, w = bmp.width, h = bmp.height ) {

	const c = new OffscreenCanvas( w, h );
	const g = c.getContext( '2d', { willReadFrequently: true } );
	g.imageSmoothingQuality = 'high';
	g.drawImage( bmp, 0, 0, w, h );
	return g.getImageData( 0, 0, w, h ).data;

}

function makeTexture( label, w, h, data, sampler ) {

	const t = new Texture( { label, width: w, height: h, format: 'rgba8unorm', mips: true, usage: [ 'sample', 'copyDst' ], ...( sampler ? { sampler } : {} ), data: new Uint8Array( data.buffer, data.byteOffset, data.byteLength ) } );
	t.getGPU();
	generateMipmaps( t );
	return t;

}

// Fetch and decode every captured asset once. Resolves { near, concrete, grass, norms, soil, trees }.
export function loadAerial( base = ( ( import.meta.env && import.meta.env.BASE_URL ) || '/' ) + 'field' ) {

	if ( loaded ) return loaded;
	loaded = ( async () => {

		const root = ( import.meta.env && import.meta.env.BASE_URL ) || '/';
		const [ lo, cc, gc, gr, gn, sc, sn, tA, tH, tMeta ] = await Promise.all( [
			decode( `${ root }area.jpg` ), decode( `${ root }brushed_concrete.jpg` ),
			decode( `${ base }/ground/grass_color.jpg` ), decode( `${ base }/ground/grass_rough.jpg` ), decode( `${ base }/ground/grass_normal.jpg` ),
			decode( `${ base }/ground/soil_color.jpg` ), decode( `${ base }/ground/soil_normal.jpg` ),
			decode( `${ base }/trees/trees_albedo.jpg` ), decode( `${ base }/trees/trees_hint.png` ), fetch( `${ base }/trees/trees.json` ).then( ( r ) => r.json() ),
		] );

		const near = makeTexture( 'aerialNear', lo.width, lo.height, pixels( lo ), 'linearRepeat' );
		const concrete = makeTexture( 'groundConcrete', cc.width, cc.height, pixels( cc ), 'linearRepeat' );

		// grass albedo (rgb) + roughness (a)
		const S = gc.width;
		const col = pixels( gc ), rou = pixels( gr, S, S ), gnor = pixels( gn, S, S ), snor = pixels( sn, S, S );
		const ga = new Uint8Array( S * S * 4 );
		for ( let i = 0; i < S * S; i ++ ) { ga[ i * 4 ] = col[ i * 4 ]; ga[ i * 4 + 1 ] = col[ i * 4 + 1 ]; ga[ i * 4 + 2 ] = col[ i * 4 + 2 ]; ga[ i * 4 + 3 ] = rou[ i * 4 ]; }
		// grass normal xy (rg) and soil normal xy (ba)
		const nn = new Uint8Array( S * S * 4 );
		for ( let i = 0; i < S * S; i ++ ) { nn[ i * 4 ] = gnor[ i * 4 ]; nn[ i * 4 + 1 ] = gnor[ i * 4 + 1 ]; nn[ i * 4 + 2 ] = snor[ i * 4 ]; nn[ i * 4 + 3 ] = snor[ i * 4 + 1 ]; }
		const grass = makeTexture( 'groundGrass', S, S, ga, 'aniso4Repeat' );
		const norms = makeTexture( 'groundNormals', S, S, nn, 'aniso4Repeat' );
		const soil = makeTexture( 'groundSoil', S, S, pixels( sc, S, S ), 'aniso4Repeat' );

		// generated tree impostor atlas: albedo (rgb), hint (r,g = normal xy, b = coverage)
		const trees = { albedo: makeTexture( 'treeAlbedo', tA.width, tA.height, pixels( tA ), 'linearClamp' ), hint: makeTexture( 'treeHint', tH.width, tH.height, pixels( tH ), 'linearClamp' ), meta: tMeta };

		return { near, concrete, grass, norms, soil, trees };

	} )();
	return loaded;

}

const AERIAL_WGSL = /* wgsl */`
// image center in world meters: the doorway origin sits at uv ( .5418, .4807 ) of the photograph
const AERIAL_CENTRE: vec2f = vec2f( -87.7, 40.5 );
const LAWN_LINEAR: vec3f = vec3f( 0.062, 0.118, 0.030 );

fn terFarmland( xz: vec2f, lod: f32 ) -> vec3f {
	let n = textureSampleLevel( terrainAerialNearTex, smpLinearRepeat, ( xz - AERIAL_CENTRE ) / ${ AERIAL.near.toFixed( 1 ) } + 0.5, lod ).rgb;
	let f = textureSampleLevel( terrainAerialNearTex, smpLinearRepeat, ( xz - AERIAL_CENTRE ) / ${ AERIAL.far.toFixed( 1 ) } + 0.5, lod ).rgb;
	let dq = abs( xz - AERIAL_CENTRE );
	let wf = smoothstep( 650.0, 1000.0, max( dq.x, dq.y ) );
	return pow( mix( n, f, wf ), vec3f( 2.2 ) );
}

// lawn in the yard, the photograph beyond (blended by range and by viewer altitude)
fn terAerialMix( xz: vec2f, lod: f32 ) -> vec3f {
	let farm = terFarmland( xz, lod );
	let range = length( xz - frame.cameraPos.xz );
	let alt = max( frame.cameraPos.y, 0.0 );
	let k = max( smoothstep( 110.0, 260.0, range ), smoothstep( 40.0, 160.0, alt ) );
	let lawn = LAWN_LINEAR * ( 0.85 + 0.3 * clamp( dot( farm, vec3f( 0.33 ) ) / 0.1, 0.0, 1.5 ) );
	return mix( lawn, farm, k );
}

fn terAerial( xz: vec2f ) -> vec3f {
	return terAerialMix( xz, 1.0 );
}

fn terAerialLod( xz: vec2f, lod: f32 ) -> vec3f {
	return terAerialMix( xz, lod );
}

// flat features of the yard (same shapes as decals.js; X east, Y north = -z)
fn decBox( p: vec2f, x0: f32, x1: f32, y0: f32, y1: f32 ) -> f32 {
	return max( max( x0 - p.x, p.x - x1 ), max( y0 - p.y, p.y - y1 ) );
}
fn decRing( p: vec2f, c: vec2f, R: f32, w: f32 ) -> f32 {
	return abs( length( p - c ) - R ) - w;
}
fn decConcrete( p: vec2f ) -> f32 {
	var d = max( max( decRing( p, vec2f( 6.0, -36.0 ), 20.7, 2.0 ), p.x - 6.0 ), max( -39.5 - p.y, p.y + 12.5 ) );
	d = min( d, decBox( p, 6.0, 14.5, -17.3, -13.3 ) );
	d = min( d, max( max( decRing( p, vec2f( 14.5, -7.0 ), 8.3, 2.0 ), 14.5 - p.x ), p.y + 7.0 ) );
	d = min( d, decBox( p, 16.9, 26.5, -7.0, 9.3 ) );
	d = min( d, decBox( p, -0.75, 1.75, -14.6, 1.0 ) );
	d = min( d, decBox( p, -12.25, 16.25, 19.6, 21.8 ) );
	d = min( d, decBox( p, 13.7, 16.25, 19.17, 19.6 ) );
	d = min( d, decBox( p, 15.5, 17.2, 16.8, 19.6 ) );
	d = min( d, decBox( p, 16.2, 19.9, 18.4, 21.8 ) );
	return min( d, decWalk( p ).x );
}
// one concrete for the whole yard: the walks, the apron, the porch slab and (items.js kind 23) every step, riser and slab mesh
fn terConcrete( xz: vec2f ) -> vec3f {
	return ( pow( vec3f( 0.47, 0.46, 0.44 ), vec3f( 2.2 ) ) + pow( textureSample( terrainConcreteTex, smpLinearRepeat, xz / 1.84 ).rgb, vec3f( 2.2 ) ) * 0.4 ) * 0.9;
}
// the drive's black asphalt starts north of the garage apron: the pale concrete in front of both doors runs east out to the
// dirt edge, and the seam lines up with the north face of the wide brick return at y 7.64 (p26 marks 1 to 3); the walk round
// the bed (p26 marks 4 to 6, the patio's concrete strip) stays concrete. Same shape as decals.js driveAsphalt
fn decDriveAsphalt( p: vec2f ) -> f32 {
	return max( decBox( p, 16.9, 26.5, 7.64, 9.3 ), 17.55 - 0.014 * pow( p.y - 10.7, 2.0 ) + 1.49 - p.x );
}
// the dark asphalt apron under the solar carport, east of the patio's concrete strip (same box as decals.js carportAsphalt)
fn decAsphalt( p: vec2f ) -> f32 {
	return decBox( p, 30.0, 34.4, 8.4, 18.0 );
}
// the curved walk to the shed: x = signed distance to its edge, y = distance along it (for the slab joints)
const WALK_N = ${ walkLine.length }u;
const WALK = array<vec2f, ${ walkLine.length }>( ${ WALK_PTS } );
fn decWalk( p: vec2f ) -> vec2f {
	if ( p.x < 17.0 || p.x > 26.5 || p.y < 18.0 || p.y > 34.0 ) { return vec2f( 1e3, 0.0 ); }
	var best = 1e9;
	var along = 0.0;
	var run = 0.0;
	for ( var i = 0u; i < WALK_N - 1u; i++ ) {
		let a = WALK[ i ];
		let e = WALK[ i + 1u ] - a;
		let l = length( e );
		let t = clamp( dot( p - a, e ) / ( l * l ), 0.0, 1.0 );
		let q = length( p - a - t * e );
		if ( q < best ) { best = q; along = run + t * l; }
		run += l;
	}
	return vec2f( best - ${ WALK_W / 2 }, along );
}
// the flower bed behind the curved edging north of the shed walk (yard_geo.js bedPoly): signed distance, negative inside
const BED_N = ${ bedPoly.length }u;
const BED = array<vec2f, ${ bedPoly.length }>( ${ BED_PTS } );
fn decBed( p: vec2f ) -> f32 {
	if ( p.x < 17.5 || p.x > 24.5 || p.y < 32.5 || p.y > 40.0 ) { return 1e3; }
	var d = 1e9;
	var s = 1.0;
	var j = BED_N - 1u;
	for ( var i = 0u; i < BED_N; i++ ) {
		let a = BED[ j ];
		let e = BED[ i ] - a;
		let w = p - a;
		d = min( d, length( w - e * clamp( dot( w, e ) / dot( e, e ), 0.0, 1.0 ) ) );
		if ( ( a.y > p.y ) != ( BED[ i ].y > p.y ) && p.x < a.x + e.x * ( p.y - a.y ) / e.y ) { s = - s; }
		j = i;
	}
	return s * d;
}
// ground with the yard's flat features painted on: rgb = color (linear), a = coverage
fn terDecal( xz: vec2f, ground: vec3f ) -> vec4f {
	let p = vec2f( xz.x, -xz.y );
	let aa = max( fwidth( p.x ) + fwidth( p.y ), 0.004 );
	var c = ground;
	var cover = 0.0;
	// green turf over the whole yard lawn (yard_geo.js LAWN): one even floor under the blades, no paler patches where the
	// four aerial-read boxes ( west strip, south lawn, drive island, back lawn ) left gaps in front of the house
	let lw = min( min( min( decBox( p, -26.0, -9.0, -37.0, 8.0 ), decBox( p, -12.0, 24.0, -38.0, -12.5 ) ), min( decBox( p, 3.5, 17.5, -13.0, 0.5 ), decBox( p, -23.0, 2.0, 19.5, 40.0 ) ) ), terLawnSdP( p ) );
	let turf = pow( vec3f( 0.20, 0.33, 0.12 ), vec3f( 2.2 ) ) * ( 0.9 + 0.2 * hash21( floor( p * 3.0 ) ) );
	// the turf keeps the ground's own blade texture and its dry and clover tints ( its ratio to the plain lawn color ), so the
	// floor between the blades reads as dense short grass rather than one flat green
	let turfV = turf * clamp( ground / LAWN_LINEAR, vec3f( 0.3 ), vec3f( 3.0 ) );
	c = mix( c, turfV, ( 1.0 - smoothstep( -0.8, 1.2, lw ) ) * 0.85 );
	// The county road is only painted where the mapped road runs: it ends at x = 233 in the east and hands over to the town ribbon past x = -330 in the west
	let rdOff = 100.0 * ( 1.0 - smoothstep( -334.0, -330.0, p.x ) * ( 1.0 - smoothstep( 233.4, 235.0, p.x ) ) );
	let gr = min( abs( p.y + 43.0 ) - 4.2 + rdOff, decBox( p, 26.0, 37.0, -43.0, 11.0 ) );
	let gk = 1.0 - smoothstep( -aa, aa, min( gr, decBox( p, 37.2, 51.2, -16.2, -9.8 ) ) );
	let gravel = pow( vec3f( 0.52, 0.49, 0.42 ), vec3f( 2.2 ) ) * ( 0.88 + 0.2 * hash21( floor( p * 9.0 ) ) );
	c = mix( c, gravel + ground * 0.12, gk );
	let dirtK = 1.0 - smoothstep( -aa, aa, decBox( p, 37.2, 51.2, -16.2, -9.8 ) );
	c = mix( c, pow( vec3f( 0.42, 0.33, 0.24 ), vec3f( 2.2 ) ) * ( 0.8 + 0.4 * hash21( floor( p * 5.0 ) ) ), dirtK * 0.75 );
	cover = max( cover, gk );
	let ar = abs( p.y + 43.0 ) - 3.5 + rdOff;
	let ak = 1.0 - smoothstep( -aa, aa, ar );
	let asphalt = pow( vec3f( 0.47, 0.46, 0.43 ), vec3f( 2.2 ) ) * ( 0.9 + 0.2 * hash21( floor( p * 22.0 ) ) );
	c = mix( c, asphalt, ak );
	cover = max( cover, ak );
	let cr = decConcrete( p );
	let ck = 1.0 - smoothstep( -aa, aa, cr );
	// control joints run straight across each slab (p28 marks 1 to 3): radial on the two drive curves, across the straight run
	// at x 14.5 and 9.6 (where the curve starts and the next joint the photo shows), up the garage apron to the asphalt seam,
	// every 1.5 m on the front walk, the back walk and the shed walk
	let wk = decWalk( p );
	var ju = p.y * 0.25;
	if ( p.x < 6.0 && p.y < -12.5 ) { ju = 20.7 * atan2( 6.0 - p.x, p.y + 36.0 ) / 4.9; }
	if ( p.x >= 6.0 && p.x < 14.5 && p.y < -12.5 ) { ju = ( 14.5 - p.x ) / 4.9; }
	if ( p.x >= 14.5 && p.y < -7.0 ) { ju = atan2( p.x - 14.5, - 7.0 - p.y ) / 0.7854; }
	if ( p.x > 16.9 && p.y >= -7.0 && p.y < 9.3 ) { ju = ( p.y + 7.0 ) / 3.66; }
	if ( p.x > -0.75 && p.x < 1.75 && p.y > -12.5 && p.y < 1.0 ) { ju = p.y / 1.5; }
	if ( p.y > 19.6 && p.y < 21.8 && p.x > -12.25 && p.x < 16.25 ) { ju = ( p.x + 12.25 ) / 1.5 + 0.5; }
	if ( wk.x < 0.0 ) { ju = wk.y / 1.5 + 0.5; }
	// a thin dark saw cut at each whole ju, antialiased by its screen width; 0.55 is the slab's own shade
	let jd = min( fract( ju ), 1.0 - fract( ju ) );
	let jl = 1.0 - smoothstep( 0.004, 0.004 + 1.5 * fwidth( ju ), jd );
	let joint = 0.55 * ( 1.0 - 0.4 * jl );
	let conc = terConcrete( xz ) * joint;
	c = mix( c, conc, ck );
	cover = max( cover, ck );
	// bark mulch bed under the garden arbor (u13): dark brown chips with pale and dark flecks, no grass
	let mk = 1.0 - smoothstep( -aa, aa, decBox( p, 4.0, 7.7, 33.7, 36.0 ) );
	let chip = hash21( floor( p * 30.0 ) );
	let mulch = pow( vec3f( 0.34, 0.24, 0.17 ), vec3f( 2.2 ) ) * ( 0.55 + 0.8 * chip ) + vec3f( 0.03, 0.025, 0.02 ) * step( 0.9, hash21( floor( p * 47.0 ) + 3.7 ) );
	c = mix( c, mulch, mk );
	cover = max( cover, mk );
	// the flower bed: dark turned soil with a few pale clods, no grass
	let bk = 1.0 - smoothstep( -aa, aa, decBed( p ) );
	let soil = pow( vec3f( 0.27, 0.21, 0.16 ), vec3f( 2.2 ) ) * ( 0.6 + 0.6 * hash21( floor( p * 18.0 ) ) );
	c = mix( c, soil, bk );
	cover = max( cover, bk );
	let pr = decBox( p, 17.15, 30.7, 7.72, 18.6 );
	let pk = 1.0 - smoothstep( -aa, aa, pr );
	// the walk along the bed's block wall is the same jointed concrete as the back walk and the drive (photos 26, 56); its
	// asphalt edge keeps the bed's gentle bow and runs on straight north past the bed's closing curl to the corner slab
	let edge = 17.55 - 0.014 * pow( p.y - 10.7, 2.0 );
	let stone = pow( textureSample( terrainConcreteTex, smpLinearRepeat, xz / 1.84 ).rgb, vec3f( 2.2 ) );
	// worn black asphalt: near-black binder with a fine aggregate of pale and dark flecks and a faint gray weathering
	let agg = hash21( floor( p * 64.0 ) );
	let agg2 = hash21( floor( p * 23.0 ) + 9.1 );
	let dark = vec3f( 0.021, 0.022, 0.024 ) * ( 0.8 + 0.5 * agg2 ) + stone * 0.045 + vec3f( 0.05 ) * step( 0.95, agg ) + vec3f( 0.012 ) * step( 0.78, agg );
	c = mix( c, select( dark, conc, p.x < edge + 1.49 ), pk );
	cover = max( cover, pk );
	let ak2 = 1.0 - smoothstep( -aa, aa, decAsphalt( p ) );
	c = mix( c, dark, ak2 );
	cover = max( cover, ak2 );
	let dk2 = 1.0 - smoothstep( -aa, aa, decDriveAsphalt( p ) );
	c = mix( c, dark, dk2 );
	cover = max( cover, dk2 );
	return vec4f( c, cover );
}

// the photoscanned ground sets: returns albedo (linear) and roughness in a; normals via terGroundNormal
fn terGrassTex( uv: vec2f ) -> vec4f {
	let t = textureSample( terrainGrassTex, smpAniso4Repeat, uv );
	return vec4f( pow( t.rgb, vec3f( 2.2 ) ), t.a );
}
fn terSoilTex( uv: vec2f ) -> vec3f {
	return pow( textureSample( terrainSoilTex, smpAniso4Repeat, uv ).rgb, vec3f( 2.2 ) );
}
// tangent-space xy of the grass (xy) and soil (zw) normal maps, in [-1, 1]
fn terGroundNormals( uvGrass: vec2f, uvSoil: vec2f ) -> vec4f {
	let a = textureSample( terrainGroundNormTex, smpAniso4Repeat, uvGrass ).rg;
	let b = textureSample( terrainGroundNormTex, smpAniso4Repeat, uvSoil ).ba;
	return vec4f( a * 2.0 - 1.0, b * 2.0 - 1.0 );
}
`;

let mod = null;
export function aerialModule() {

	if ( mod ) return mod;
	if ( ! loaded ) throw new Error( 'loadAerial() must resolve before the terrain is built' );
	const d = loaded.__value;
	mod = new ShaderModule( {
		name: 'terrainAerial',
		deps: [ commonModule, ditchModule() ],
		bindings: {
			terrainAerialNearTex: { texture: d.near },
			terrainConcreteTex: { texture: d.concrete },
			terrainGrassTex: { texture: d.grass },
			terrainGroundNormTex: { texture: d.norms },
			terrainSoilTex: { texture: d.soil },
		},
		code: AERIAL_WGSL,
	} );
	return mod;

}

export async function prepareAerial() {

	const d = await loadAerial();
	loaded.__value = d;
	return d;

}

// tree and shrub sites read off the near orthophoto (valid after prepareAerial())
export function getAerialSites() {

	return { trees: [], shrubs: [] };

}

// the generated tree impostor atlas ( { albedo, hint, meta } ), once loadAerial() has resolved
export function getAerialTrees() {

	return loaded && loaded.__value ? loaded.__value.trees : null;

}
