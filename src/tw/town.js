// The town around the launch field on the GPU: static merged meshes, one per ( block, material kind ), drawn by the
// same item shader as the yard so walls, roofs, glass and asphalt are lit, shadowed and hazed like everything else.
//
//   field.town = await createTown( field )          one call in TwField.init(), after the items are made
//   field.town.group / .stats / .blocks             the scene node, the triangle and mesh counts, the per-block meshes
//
// Data and collision live in the pure module ../town.js ( townSolids, townRoofAt ... ), re-exported here with the
// tree list townTrees ( [ { x, y, kind, h, crown } ] ) for whoever wires vegetation.
//
// Level of detail, by distance from the camera to a block: windows, doors and lane markings stop at 600 m and 450 m,
// rail ties at 120 m, the full walls and roofs stop at 1.2 km where one plain prism per building takes over. Roads,
// rails and canals stay. Frustum culling is the engine's, per block mesh ( a block is 300 m square ). Only the walls
// and roofs cast shadows ( the sun cascades reach 400 m ), so the shadow passes never see windows or roads.

import { Mesh, BufferGeometry, Float32BufferAttribute, Group } from './engine/index.js';
import { Material } from './engine/render/Material.js';
import { LAYERS } from './field/core/SceneRenderer.js';
import { loadTown, setTownGround, townInfo } from '../town.js';
import { buildTownGeometry, BLOCK } from './town_geo.js';

export { townTrees, townSolids, townRoofAt, townSolidsNear, townSolidAt, townBlocked, townInfo, loadTown, parseTown, setTownGround } from '../town.js';

// metres from the camera to a block's edge past which each kind of mesh is skipped, and the range it starts at
const RANGE = { detail: [ 0, 600 ], marks: [ 0, 450 ], ties: [ 0, 120 ], main: [ 0, 1200 ], simple: [ 1200, Infinity ], always: [ 0, Infinity ] };
const DISCARD = /\n[^\n]*if \( in\.P\.y < - 0\.01[^\n]*\n/;

// a copy of an item material that takes per-vertex paint, and does not discard what is under y = 0 ( the town stands
// on rolling ground, the yard's items do not )
function derive( src, name, extra = {} ) {

	const tex = src.bindings.facadeTex.texture;
	return new Material( {
		name, side: src.side, textures: { facadeTex: tex }, varyings: src.varyings, vertex: src.vertex,
		surface: src.surface.replace( DISCARD, '\n' ), vertexColors: true, ...extra,
	} );

}

export class Town {

	constructor( field ) {

		this.field = field;
		this.group = new Group();
		this.group.matrixAutoUpdate = false;
		const src = field.items.materials.opaque;
		this.materials = {
			solid: derive( src, 'town-solid' ),
			flat: derive( src, 'town-flat', { depthBias: 3, depthBiasSlopeScale: 2 } ),
		};
		this.blocks = [];
		this.stats = null;
		this.visible = 0;

	}

	build() {

		const t0 = performance.now();
		const ground = ( x, y ) => this.field.terrainData.heightAt( x, - y );
		setTownGround( ground );
		const { blocks, stats } = buildTownGeometry( ground );
		const cam = this.field.camera;
		const e = cam.matrixWorld.elements;
		const rad = BLOCK * 0.72;
		for ( const blk of blocks ) {

			const bx = blk.cx, bz = - blk.cy;
			const entry = { i: blk.i, j: blk.j, meshes: [] };
			for ( const buf of blk.bufs.values() ) {

				if ( buf.tris === 0 ) continue;
				const d = buf.finish();
				const g = new BufferGeometry();
				g.setAttribute( 'position', new Float32BufferAttribute( d.position, 3 ) );
				g.setAttribute( 'normal', new Float32BufferAttribute( d.normal, 3 ) );
				g.setAttribute( 'color', new Float32BufferAttribute( d.color, 3 ) );
				const flat = buf.lod === 'always' || buf.lod === 'marks' || buf.lod === 'ties';
				const mesh = new Mesh( g, flat ? this.materials.flat : this.materials.solid );
				mesh.name = 'town ' + buf.name;
				mesh.drawParams = [ buf.kind, 0, 1 ];
				mesh.castShadow = buf.cast;
				mesh.receiveShadow = true;
				mesh.matrixAutoUpdate = false;
				mesh.staticVelocity = true;
				mesh.layers.set( LAYERS.OPAQUE );
				const [ near, far ] = RANGE[ buf.lod ] || RANGE.main;
				if ( far !== Infinity || near > 0 ) {

					// the main camera, not the pass camera: the sun cascades render through their own
					mesh.onBeforeRender = () => {

						const d = Math.hypot( e[ 12 ] - bx, e[ 13 ], e[ 14 ] - bz ) - rad;
						mesh.visible = d >= near && d < far;

					};

				}

				this.group.add( mesh );
				entry.meshes.push( mesh );

			}

			this.blocks.push( entry );

		}

		this.stats = { ...stats, buildMs: Math.round( performance.now() - t0 ), ...townInfo.counts };
		return this;

	}

}

// Fetch town.json and put the town in the scene. Resolves null ( and the field stays as it was ) if it cannot.
export async function createTown( field ) {

	try {

		const base = ( import.meta.env && import.meta.env.BASE_URL ) || './';
		await loadTown( base + 'town.json' );
		const town = new Town( field );
		town.build();
		field.scene.add( town.group );
		return town;

	} catch ( e ) {

		console.warn( 'town not built', e );
		return null;

	}

}
