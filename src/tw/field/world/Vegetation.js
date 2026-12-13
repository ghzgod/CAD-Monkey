import * as THREE from '../../engine/index.js';
import { G } from '../core/Globals.js';
import { smoothstep, Noise2D } from '../util/Noise.js';
import { GrassField } from './vegetation/GrassField.js';
import { uCamPos, uGustOffset } from './vegetation/VegNodes.js';
import { MeshTrees } from './vegetation/MeshTrees.js';
import { grassKeep } from '../../../yard_geo.js';

// Yard vegetation: the camera-following grass field and real 3D procedural trees (MeshTrees) at the positions the
// app places its trees ( records: { x, y, z, h, w, sp, trunk }, world meters ). The grass mask carries
// the layout of the sward:
//   R  mown turf (short lawn around the pad)      G  meadow grass (knee high)
//   B  seed heads on tall stems                   A  clover leaves and wildflowers

const MASK_TEXEL = 1;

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
			// the orchard floor is bare dirt, the yard's ditch lightly grassed (yard_geo.js grassKeep); X east, Y north = -z
			const gk = grassKeep( x, - z );
			const keep = ( 1 - track * 0.92 ) * ( 1 - hedge * 0.8 ) * gk;
			const patch = N.noise( x / 9, z / 9 ) * 0.6 + N2.noise( x / 2.7, z / 2.7 ) * 0.4;
			const dens = ( 0.82 + 0.18 * smoothstep( - 0.5, 0.4, patch ) );
			const meadow = Math.min( 1, ( 1 - mown ) * 2.4 ) * keep * dens;
			const seeds = ( 1 - mown ) * keep * 0.1 * smoothstep( 0.0, 0.6, N3.noise( x / 14, z / 14 ) );
			const flowerPatch = smoothstep( 0.25, 0.7, N3.noise( x / 11 + 40, z / 11 ) ) * 0.16 + smoothstep( 0.55, 0.8, N2.noise( x / 4 + 9, z / 4 ) ) * 0.06;
			const clover = ( 1 - track ) * gk * ( flowerPatch * ( 1 - mown * 0.6 ) + mown * 0.025 );
			data[ o ] = Math.round( 255 * mown * ( 1 - track ) * gk * 0.97 );
			data[ o + 1 ] = Math.round( 255 * meadow );
			data[ o + 2 ] = Math.round( 255 * seeds );
			data[ o + 3 ] = Math.round( 255 * clover );

		}

	}

	return { data, res };

}

export class Vegetation {

	constructor( { scene, terrain, trees = [] } ) {

		this.scene = scene;
		this.terrain = terrain;
		this.group = new THREE.Group();
		this.group.name = 'Vegetation';
		this.group.matrixAutoUpdate = false;
		const t0 = performance.now();
		const mask = buildMeadowMask( terrain );
		this.timings = {};
		this.meshTrees = new MeshTrees();
		this.group.add( this.meshTrees.group );
		this.setTrees( trees );
		this.grass = new GrassField( { terrain, mask } );
		for ( const m of this.grass.meshes ) this.group.add( m );
		this.group.updateMatrixWorld( true );
		scene.add( this.group );
		this._camPos = new THREE.Vector3();
		this.timings.total = performance.now() - t0;

	}

	setTrees( records ) {

		this.meshTrees.setRecords( records );

	}

	update( dt, camera ) {

		camera.updateMatrixWorld();
		const p = camera.getWorldPosition( this._camPos );
		uCamPos.value.copy( p );
		const wd = G.windDir.value;
		const speed = 0.7 * G.windSpeed.value + 1.5;
		uGustOffset.value.x += wd.x * speed * dt;
		uGustOffset.value.y += wd.y * speed * dt;
		this.meshTrees.update( p );
		this.grass.update( camera );

	}

	dispose() {

		this.scene.remove( this.group );
		this.meshTrees.dispose();
		this.grass.dispose();

	}

}
