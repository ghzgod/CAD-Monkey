import { ShaderModule } from '../../../engine/gpu/Shader.js';
import { LAWN, DITCH, orchardFloorBoxes } from '../../../../yard_geo.js';

// The yard lawn's field ditch and the bare orchard floor round it, as WGSL. Same shapes and numbers as
// yard_geo.js (lawnSd, ditchDepth, orchardFloorSd), written from its constants so the two cannot drift.
// The ditch is far narrower than the 2 m height texels, so it is not baked into the grid: terrainHeightAt
// (TerrainGPU), the grass blades' base (GrassField), the terrain normal (Terrain) and TerrainData.heightAt
// (the monkey, the plants) all subtract the same analytic depth.
//   terDitchDepth( xz ) -> meters dug at xz, 0 outside the ditch
//   terDitchSlope( xz ) -> d depth / d xz, for the terrain normal
//   terLawnSd( xz ) -> signed distance to the lawn edge (negative on the lawn)
//   terOrchardFloor( xz ) -> 0..1, bare dirt weight (1 past the ditch's outer lip inside an orchard block)

const f = ( v ) => v.toFixed( 4 );
const BOXES = orchardFloorBoxes.map( ( [ x0, x1, y0, y1 ] ) => `	d = min( d, ygBox( p, ${ f( x0 ) }, ${ f( x1 ) }, ${ f( y0 ) }, ${ f( y1 ) } ) );` ).join( '\n' );

const WGSL = /* wgsl */`
fn ygBox( p: vec2f, x0: f32, x1: f32, y0: f32, y1: f32 ) -> f32 {
	return max( max( x0 - p.x, p.x - x1 ), max( y0 - p.y, p.y - y1 ) );
}
// p = ( X east, Y north ) in the app frame
fn terLawnSdP( p: vec2f ) -> f32 {
	let c = vec2f( ${ f( ( LAWN.x0 + LAWN.x1 ) / 2 ) }, ${ f( ( LAWN.y0 + LAWN.y1 ) / 2 ) } );
	let hs = vec2f( ${ f( ( LAWN.x1 - LAWN.x0 ) / 2 ) }, ${ f( ( LAWN.y1 - LAWN.y0 ) / 2 ) } );
	let q = abs( p - c ) - hs + ${ f( LAWN.r ) };
	return length( max( q, vec2f( 0.0 ) ) ) + min( max( q.x, q.y ), 0.0 ) - ${ f( LAWN.r ) };
}
fn terLawnSd( xz: vec2f ) -> f32 {
	return terLawnSdP( vec2f( xz.x, -xz.y ) );
}
fn terDitchDepth( xz: vec2f ) -> f32 {
	let p = vec2f( xz.x, -xz.y );
	let d = abs( terLawnSdP( p ) );
	if ( d >= ${ f( DITCH.half ) } ) { return 0.0; }
	let on = select( smoothstep( 12.0, 17.0, p.y ), smoothstep( -36.0, -30.0, p.y ), p.x < ${ f( ( LAWN.x0 + LAWN.x1 ) / 2 ) } );
	return ${ f( DITCH.depth ) } * 0.5 * ( 1.0 + cos( 3.14159265 * d / ${ f( DITCH.half ) } ) ) * on;
}
fn terDitchSlope( xz: vec2f ) -> vec2f {
	let e = 0.12;
	return vec2f(
		terDitchDepth( xz + vec2f( e, 0.0 ) ) - terDitchDepth( xz - vec2f( e, 0.0 ) ),
		terDitchDepth( xz + vec2f( 0.0, e ) ) - terDitchDepth( xz - vec2f( 0.0, e ) )
	) / ( 2.0 * e );
}
fn terOrchardFloor( xz: vec2f ) -> f32 {
	let p = vec2f( xz.x, -xz.y );
	var d = 1e3;
${ BOXES }
	return smoothstep( 0.1, 1.0, terLawnSdP( p ) ) * ( 1.0 - smoothstep( -0.5, 0.5, d ) );
}
`;

let mod = null;
export function ditchModule() {

	if ( ! mod ) mod = new ShaderModule( { name: 'yardDitch', code: WGSL } );
	return mod;

}
