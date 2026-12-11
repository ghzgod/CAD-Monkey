import * as THREE from '../../engine/index.js';
import { G } from '../core/Globals.js';
import { mulberry32, smoothstep, Noise2D } from '../util/Noise.js';
import { VegType } from './vegetation/InstanceLOD.js';
import { GrassField } from './vegetation/GrassField.js';
import { uCamPos, uGustOffset } from './vegetation/VegNodes.js';
import { buildCanopyNear, buildTreeNear, buildShrubNear, lobeVariantGeometry, LOBE_TABLE, TREE_VARIANTS, SHRUB_VARIANTS } from './vegetation/PlantGeometry.js';
import { createCanopyMaterial, createCanopyBakeMaterials, impostorColor, uCanopyNear } from './vegetation/VegMaterials.js';
import { ImpostorAtlas, buildImpostorQuad } from './vegetation/Impostors.js';
import { LeafAtlas } from './vegetation/LeafTextures.js';
import { WORLD } from './WorldLayout.js';
import { getAerialSites, getAerialTrees } from './terrain/Aerial.js';
import { PhotoTrees } from './vegetation/PhotoTrees.js';

// Meadow vegetation, ported from Tidewater's Vegetation.js: the instanced canopy trees and shrubs
// (near geometry, octahedral impostors beyond) and the camera-following grass field. The island's
// palms, ferns, bananas and broadleaf understory are dropped; placement is the launch field's own:
// hedgerows (shrub line with a tree every few metres), lone field-edge trees and a few copses,
// kept clear of the pad lawn and the farm track. The grass mask carries the layout of the sward:
//   R  mown turf (short lawn around the pad)      G  meadow grass (knee high)
//   B  seed heads on tall stems                   A  clover leaves and wildflowers

const variantOf = ( seed, isShrub ) => `vegVariantOf( ${ seed }, ${ isShrub } )`;
const TREE_NEAR = 70;
const SHRUB_NEAR = 45;
const CANOPY_FAR = [ 2600, 2800 ];
const TAU = Math.PI * 2;
const MASK_TEXEL = 1;

function axisSphere( geometry ) {

	const p = geometry.attributes.position;
	const v = new THREE.Vector3();
	let y0 = Infinity, y1 = - Infinity;
	for ( let i = 0; i < p.count; i ++ ) { v.fromBufferAttribute( p, i ); y0 = Math.min( y0, v.y ); y1 = Math.max( y1, v.y ); }
	const center = new THREE.Vector3( 0, ( y0 + y1 ) * 0.5, 0 );
	let r = 0, rh = 0;
	for ( let i = 0; i < p.count; i ++ ) { v.fromBufferAttribute( p, i ); r = Math.max( r, v.distanceTo( center ) ); rh = Math.max( rh, Math.hypot( v.x, v.z ) ); }
	return { center, radius: r * 1.02, rh: rh * 1.03, hv: ( y1 - y0 ) * 0.5 * 1.03 };

}

// where plants may stand: not on the pad lawn, the track or inside a hedge gap
function allowed( td, x, z, { lawn = 34, track = 3.4 } = {} ) {

	if ( Math.hypot( x, z ) < lawn ) return false;
	if ( td.pathDistance( x, z ) < track * 0.5 ) return false;
	if ( Math.abs( x ) > td.size * 0.5 - 40 || Math.abs( z ) > td.size * 0.5 - 40 ) return false;
	return true;

}

export function scatterMeadow( td, seed = 5 ) {

	const rand = mulberry32( seed );
	const trees = [], shrubs = [];
	const tree = ( x, z, s ) => {

		const sy = 0.82 + rand() * 0.3;
		const yaw = rand() * TAU;
		trees.push( { x, y: td.heightAt( x, z ) - 0.15, z, s, sy, yaw, la: yaw, l: sy, H: 12.5 * s * sy, seed: rand() } );

	};

	const shrub = ( x, z, s ) => {

		const sy = 0.7 + rand() * 0.6;
		const yaw = rand() * TAU;
		shrubs.push( { x, y: td.heightAt( x, z ) - 0.08 * s, z, s, sy, yaw, la: yaw, l: - sy, H: 1.6 * s * sy, seed: rand() } );

	};

	// trees and shrubs where the orthophoto shows canopy (windbreaks, creek lines, farmsteads)
	const sites = getAerialSites();
	for ( const [ x, z, s ] of sites.trees ) if ( allowed( td, x, z, { lawn: 30 } ) ) tree( x, z, s );
	for ( const [ x, z, s ] of sites.shrubs ) if ( allowed( td, x, z, { lawn: 30 } ) ) shrub( x, z, s );

	return { trees, shrubs };

}

export function buildMeadowMask( td, seed = 5 ) {

	const res = Math.round( td.size / MASK_TEXEL );
	const texel = td.size / res;
	const data = new Uint8Array( res * res * 4 );
	const N = new Noise2D( seed + 11 ), N2 = new Noise2D( seed + 12 ), N3 = new Noise2D( seed + 13 );
	for ( let j = 0; j < res; j ++ ) {

		const z = td.origin + ( j + 0.5 ) * texel;
		for ( let i = 0; i < res; i ++ ) {

			const x = td.origin + ( i + 0.5 ) * texel;
			const o = ( j * res + i ) * 4;
			const mown = td.mownAt( x, z );
			const pd = td.pathDistance( x, z );
			const hd = td.hedgeDistance( x, z );
			// the track bed is bare gravel with grass on the verge and a strip down the middle
			const track = smoothstep( 0.9, - 0.2, pd );
			const hedge = smoothstep( 1.9, 0.9, hd );
			const keep = ( 1 - track * 0.92 ) * ( 1 - hedge * 0.8 );
			const patch = N.noise( x / 9, z / 9 ) * 0.6 + N2.noise( x / 2.7, z / 2.7 ) * 0.4;
			const dens = ( 0.82 + 0.18 * smoothstep( - 0.5, 0.4, patch ) );
			const meadow = Math.min( 1, ( 1 - mown ) * 2.4 ) * keep * dens;
			const seeds = ( 1 - mown ) * keep * 0.1 * smoothstep( 0.0, 0.6, N3.noise( x / 14, z / 14 ) );
			const flowerPatch = smoothstep( 0.25, 0.7, N3.noise( x / 11 + 40, z / 11 ) ) * 0.16 + smoothstep( 0.55, 0.8, N2.noise( x / 4 + 9, z / 4 ) ) * 0.06;
			const clover = ( 1 - track ) * ( flowerPatch * ( 1 - mown * 0.6 ) + mown * 0.025 );
			data[ o ] = Math.round( 255 * mown * ( 1 - track ) * 0.97 );
			data[ o + 1 ] = Math.round( 255 * meadow );
			data[ o + 2 ] = Math.round( 255 * seeds );
			data[ o + 3 ] = Math.round( 255 * clover );

		}

	}

	return { data, res };

}

export class Vegetation {

	constructor( { scene, terrain } ) {

		this.scene = scene;
		this.terrain = terrain;
		this.group = new THREE.Group();
		this.group.name = 'Vegetation';
		this.group.matrixAutoUpdate = false;
		const t0 = performance.now();
		const recs = this.records = scatterMeadow( terrain );
		const mask = buildMeadowMask( terrain );
		this.timings = { scatter: performance.now() - t0 };

		this.leafAtlas = new LeafAtlas();
		const canopyMat = createCanopyMaterial( this.leafAtlas );
		uCanopyNear.value.set( TREE_NEAR, SHRUB_NEAR );
		const canopy = buildCanopyNear();
		const treeGeo = buildTreeNear().geometry, shrubGeo = buildShrubNear().geometry;
		const treeVariants = [], shrubVariants = [];
		for ( let v = 0; v < TREE_VARIANTS; v ++ ) treeVariants.push( lobeVariantGeometry( treeGeo, LOBE_TABLE, v * 8 ) );
		for ( let v = 0; v < SHRUB_VARIANTS; v ++ ) shrubVariants.push( lobeVariantGeometry( shrubGeo, LOBE_TABLE, ( TREE_VARIANTS + v ) * 8 ) );
		this.atlas = new ImpostorAtlas( [
			{ variants: treeVariants, ...axisSphere( treeGeo ) },
			{ variants: shrubVariants, ...axisSphere( shrubGeo ) },
		], createCanopyBakeMaterials( this.leafAtlas ) );
		const impostorMat = this.atlas.createMaterial( {
			isGroup1: ( iDat ) => `${ iDat }.y < 0.0`,
			variantOf: ( seed, isShrub ) => variantOf( seed, isShrub ),
			colorOf: ( { seed, cr, leaf, bright, isGroup1 } ) => `${ impostorColor }( ${ seed }, ${ cr }, ${ leaf }, ${ bright }, ${ isGroup1 } )`,
			nearDist: ( isShrub ) => `select( vegParams.canopyNear.x, vegParams.canopyNear.y, ${ isShrub } )`,
		} );
		this.materials = [ canopyMat, impostorMat ];
		this.types = [];
		const canopyRecs = [
			...recs.shrubs.map( ( r ) => ( { ...r, qr: SHRUB_NEAR + 10 } ) ),
		];
		this.canopy = new VegType( 'canopy', canopyRecs, {
			nearRange: TREE_NEAR, margin: 10, sortNear: true, sortFar: true, farRefresh: 16,
			near: [ { geometry: canopy.geometry, material: canopyMat, castShadow: true, name: 'veg-canopy' } ],
			far: { parts: [ { geometry: buildImpostorQuad(), material: impostorMat, name: 'veg-canopy-far' } ], fade: CANOPY_FAR },
		} );
		this.types.push( this.canopy );
		for ( const m of this.canopy.meshes ) { this.group.add( m ); m.renderOrder = 1; }
		for ( const m of this.canopy.far.meshes ) m.renderOrder = 2;
		// trees: photographic impostor cards (the procedural crowns above stay as the shrub set)
		const treeData = getAerialTrees();
		if ( treeData ) {

			const rr = mulberry32( 77 );
			this.photoTrees = new PhotoTrees( treeData, recs.trees.map( ( r ) => ( { x: r.x, y: r.y, z: r.z, h: 15 * r.s * r.sy * ( 0.9 + rr() * 0.5 ) } ) ), rr );
			this.photoTrees.mesh.renderOrder = 1;
			this.group.add( this.photoTrees.mesh );

		}

		this.renderer = true;
		this.grass = new GrassField( { terrain, mask } );
		for ( const m of this.grass.meshes ) this.group.add( m );
		this.group.updateMatrixWorld( true );
		scene.add( this.group );
		this._camPos = new THREE.Vector3();
		this.timings.total = performance.now() - t0;

	}

	update( dt, camera ) {

		if ( this.renderer && ! this.atlas.baked ) {

			this.leafAtlas.bake( this.renderer );
			this.atlas.bake( this.renderer );

		}

		camera.updateMatrixWorld();
		const p = camera.getWorldPosition( this._camPos );
		uCamPos.value.copy( p );
		const wd = G.windDir.value;
		const speed = 0.7 * G.windSpeed.value + 1.5;
		uGustOffset.value.x += wd.x * speed * dt;
		uGustOffset.value.y += wd.y * speed * dt;
		let a = null, b = null, da = 0, db = 0;
		for ( const t of this.types ) {

			const d = t.overdue( p );
			if ( d > t.margin - t.refreshDistance ) t.update( p, true );
			else if ( d > da ) { b = a; db = da; a = t; da = d; } else if ( d > db ) { b = t; db = d; }

		}

		if ( a ) a.update( p, true );
		if ( b ) b.update( p, true );
		this.grass.update( camera );

	}

	dispose() {

		this.scene.remove( this.group );
		for ( const t of this.types ) for ( const m of t.meshes ) m.geometry.dispose();
		for ( const m of this.materials ) m.dispose();
		this.atlas.rtA.dispose(); this.leafAtlas.rt.dispose(); this.atlas.rtB.dispose(); this.atlas.depth.destroy();
		this.grass.dispose();

	}

}
