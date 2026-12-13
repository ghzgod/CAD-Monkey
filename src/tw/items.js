import { InstancedMesh, BufferGeometry, Float32BufferAttribute, InstancedBufferAttribute, Group } from './engine/index.js';
import { Material } from './engine/render/Material.js';
import { Texture } from './engine/gpu/Texture.js';
import { generateMipmaps } from './engine/gpu/Mipmaps.js';
import { LAYERS } from './field/core/SceneRenderer.js';

// The app's mesh list (kind, color, alpha, matrix per item) drawn by the lit engine. Items stay in their own
// z-up local space; the matrix handed to the engine carries the z-up to y-up turn (x, y, z) -> (x, z, -y), so
// vertex positions and flat normals are the app's own. One InstancedMesh per (geometry, kind, alpha): the
// geometry is uploaded once per `p` array, instances are written only when a matrix changed.
//
// Kinds (see scene.wgsl): 0 painted plastic, 3 unlit paint, 4 fur, 5 smoke puff, 6 and 16 brick, 7 roof tile,
// 8 12 13 15 glass and blinds, 9 leaf mass, 10 plaster, 11 wood, 14 tinted stone, 17 white trim, 23 concrete (one
// albedo for every slab, step and riser: the same formula as the ground's concrete decals, Aerial.js terConcrete).

const FACADE = [ 'brick_wall_001', 'grey_roof_01', 'white_stucco', 'fine_grained_wood', 'brushed_concrete' ];

export async function loadFacade( root ) {

	const images = await Promise.all( FACADE.map( async ( n ) => createImageBitmap( await ( await fetch( `${ root }${ n }.jpg` ) ).blob(), { colorSpaceConversion: 'none' } ) ) );
	const w = 1024, h = 1024, layer = w * h * 4;
	const data = new Uint8Array( layer * images.length );
	const c = new OffscreenCanvas( w, h ).getContext( '2d', { willReadFrequently: true } );
	images.forEach( ( im, i ) => {

		c.drawImage( im, 0, 0, w, h );
		data.set( c.getImageData( 0, 0, w, h ).data, i * layer );
		im.close();

	} );
	const t = new Texture( { label: 'facade', width: w, height: h, depth: images.length, dimension: '2d-array', format: 'rgba8unorm', mips: true, usage: [ 'sample', 'copyDst' ], sampler: 'aniso4Repeat', data } );
	t.getGPU();
	generateMipmaps( t );
	return t;

}

const SURFACE = ( transparent ) => /* wgsl */`
	let kind = in.vs.vKind;
	let paint = max( in.color.rgb, vec3f( 0.0 ) );
	let L = in.vs.vLocal;
	// face normal turned toward the viewer, in the app's z-up frame for the texture projections
	var Nw = in.N;
	if ( dot( Nw, in.V ) < 0.0 ) { Nw = - Nw; }
	let Nz = vec3f( Nw.x, - Nw.z, Nw.y );
	let Pz = vec3f( in.P.x, - in.P.z, in.P.y );
	let Vz = vec3f( in.V.x, - in.V.z, in.V.y );
	let dist = length( frame.cameraPos - in.P );
	let sunZ = vec3f( frame.sunDir.x, - frame.sunDir.z, frame.sunDir.y );
	let diff = max( 0.0, dot( Nw, frame.sunDir ) );
	let rim = pow( 1.0 - abs( dot( Nw, in.V ) ), 3.0 );
	let grain = interleavedGradientNoise( in.pixel ) - 0.5;
	if ( in.P.y < - 0.01 && kind != 3.0 && kind != 5.0 ) { discard; }

	let uv = vec2f( select( Pz.x, Pz.y, abs( Nz.x ) > 0.7 ), - Pz.z );
	// meters per pixel on the facade, for the brick joints and screen weave to fade out before they alias
	let mpp = max( length( fwidth( uv ) ), 1e-4 );
	var layer = 0;
	var tuv = uv / vec2f( 1.73, 1.15 );
	if ( kind == 7.0 ) {
		layer = 1;
		tuv = vec2f( select( Pz.x, Pz.y, abs( Nz.x ) > abs( Nz.y ) ) * 0.21, - Pz.z * 1.35 );
	} else if ( kind == 10.0 || kind == 11.0 || kind == 14.0 || kind == 23.0 ) {
		layer = select( 2, select( 3, 4, kind == 14.0 || kind == 23.0 ), kind != 10.0 );
		tuv = select( uv, Pz.xy, abs( Nz.z ) > 0.65 ) / 1.84;
	}
	let tex = textureSample( facadeTex, smpAniso4Repeat, tuv, layer ).rgb;

	let paintD = pow( paint, vec3f( 0.4545 ) );
	var col = paintD;
	var rough = 0.45;
	var spec = 1.0;
	var emis = vec3f( 0.0 );
	var alpha = in.vs.vAlpha;
	var lit = true;
	if ( kind == 6.0 || kind == 16.0 ) {
		// running-bond modular brick ( 203 x 68 mm with the joint ), each brick its own fired color: the front blend is
		// red-orange with about one cream brick in four, the garage and pillar blend is cream with red mixed in
		let zc = - uv.y / 0.0677;
		let row = floor( zc );
		let su = uv.x / 0.2032 + 0.5 * ( row - 2.0 * floor( row * 0.5 ) );
		// integer hash per brick ( a sin hash loses precision at these coordinates and paints diagonal streaks )
		let ci = vec2i( i32( floor( su ) ), i32( row ) );
		var hh = ( bitcast<u32>( ci.x ) * 2376512323u ) ^ ( bitcast<u32>( ci.y ) * 3625457729u );
		hh = ( hh ^ ( hh >> 16u ) ) * 2146121005u;
		hh = ( hh ^ ( hh >> 15u ) ) * 2221713035u;
		hh = hh ^ ( hh >> 16u );
		let h1 = f32( hh & 0xffffu ) / 65536.0;
		let h2 = f32( ( hh >> 16u ) & 0xffu ) / 256.0;
		let h3 = f32( hh >> 24u ) / 256.0;
		// Filtered per axis: at a grazing angle one pixel spans many bricks along the wall but a fraction of one up it,
		// so a single isotropic footprint keeps the per-brick colors long after they alias into pixel noise.
		let pu = max( fwidth( uv.x ), 1e-5 );
		let pz = max( fwidth( uv.y ), 1e-5 );
		let du = min( fract( su ), 1.0 - fract( su ) ) * 0.2032;
		let dz = min( fract( zc ), 1.0 - fract( zc ) ) * 0.0677;
		// a joint narrower than a pixel becomes its mortar share of the wall in that axis (9.6 mm of each brick module)
		let jU = mix( 1.0 - smoothstep( 0.0048 - pu * 0.5, 0.0048 + pu * 0.5, du ), 0.0096 / 0.2032, smoothstep( 0.003, 0.01, pu ) );
		let jZ = mix( 1.0 - smoothstep( 0.0048 - pz * 0.5, 0.0048 + pz * 0.5, dz ), 0.0096 / 0.0677, smoothstep( 0.003, 0.01, pz ) );
		let joint = 1.0 - ( 1.0 - jU ) * ( 1.0 - jZ );
		let cream = select( 0.2, 0.78, kind == 16.0 );
		let flash = select( 0.5, 0.72, kind == 16.0 );
		let red = mix( vec3f( 0.56, 0.26, 0.18 ), vec3f( 0.70, 0.38, 0.26 ), h2 ) * mix( 0.8, 1.05, h3 );
		let pale = mix( vec3f( 0.74, 0.67, 0.57 ), vec3f( 0.88, 0.83, 0.74 ), h2 );
		// fine grain fades first, then each brick's own color fades to the blend's average once a brick is under
		// about three pixels in either axis (the average of the formula below, so the fade never shifts the tone)
		let bricksPerPx = max( pu / 0.2032, pz / 0.0677 );
		let grain = 0.08 * perlin3( Pz * 13.0 ) + 0.05 * perlin3( Pz * 41.0 ) * ( 1.0 - smoothstep( 0.05, 0.15, bricksPerPx ) );
		// a pale brick is often only partly flashed: some red still shows through it
		let face = mix( red, pale, select( 0.0, flash + ( 1.0 - flash ) * h3, h1 < cream ) ) * ( 0.93 + grain );
		let redAvg = vec3f( 0.63, 0.32, 0.22 ) * 0.925;
		let faceAvg = mix( redAvg, mix( redAvg, vec3f( 0.81, 0.75, 0.655 ), flash + ( 1.0 - flash ) * 0.5 ), cream ) * 0.93;
		let mortar = vec3f( 0.74, 0.72, 0.68 );
		col = mix( mix( face, faceAvg, smoothstep( 0.18, 0.5, bricksPerPx ) ), mortar, joint );
		rough = 0.88; spec = 0.35;
	} else if ( kind == 7.0 ) {
		// heavy hand-split shakes, weathered to charcoal (r51, p46): 0.25 m courses measured up the slope, shakes of
		// uneven width with dark keyways between them, a pale worn butt along each course and the deep shadow the next
		// course's butt throws on it; past a few pixels per course the pattern fades to its own average
		let sinA = max( sqrt( max( 0.0, 1.0 - Nz.z * Nz.z ) ), 0.08 );
		let along = select( Pz.x, Pz.y, abs( Nz.x ) > abs( Nz.y ) );
		let sc = Pz.z / sinA / 0.25;
		let row = floor( sc );
		let fr = fract( sc );
		var hr = bitcast<u32>( i32( row ) ) * 2654435761u;
		hr = ( hr ^ ( hr >> 15u ) ) * 2246822519u;
		let ro = f32( hr & 0xffffu ) / 65536.0;
		let su = along / 0.21 + ro * 7.0;
		let ci = vec2i( i32( floor( su ) ), i32( row ) );
		var hh = ( bitcast<u32>( ci.x ) * 2376512323u ) ^ ( bitcast<u32>( ci.y ) * 3625457729u );
		hh = ( hh ^ ( hh >> 16u ) ) * 2146121005u;
		hh = ( hh ^ ( hh >> 15u ) ) * 2221713035u;
		hh = hh ^ ( hh >> 16u );
		let h1 = f32( hh & 0xffffu ) / 65536.0;
		let h2 = f32( ( hh >> 16u ) & 0xffu ) / 256.0;
		// a split shake's edge wanders: the keyway sits at a per-shake offset inside the cell
		let fu = fract( su + ( h2 - 0.5 ) * 0.35 * fr );
		let texL = dot( tex, vec3f( 0.3, 0.59, 0.11 ) );
		let shake = vec3f( 0.205, 0.198, 0.19 ) * mix( 0.72, 1.22, h1 ) * ( 0.8 + 0.45 * texL ) * ( 1.0 + 0.12 * ( fr - 0.5 ) );
		let butt = 1.0 - smoothstep( 0.0, 0.07, fr );
		let shadow = smoothstep( 0.68, 1.0, fr );
		let key = 1.0 - smoothstep( 0.0, 0.045, min( fu, 1.0 - fu ) );
		var sh = shake + vec3f( 0.2, 0.2, 0.19 ) * butt * mix( 0.6, 1.0, h2 );
		sh = sh * ( 1.0 - 0.6 * shadow ) * ( 1.0 - 0.65 * key );
		let avg = vec3f( 0.205, 0.198, 0.19 ) * 0.82;
		col = mix( sh, avg, smoothstep( 0.12, 0.45, max( fwidth( sc ), fwidth( su ) * 0.5 ) ) );
		rough = 0.9; spec = 0.3;
	} else if ( kind == 10.0 || kind == 11.0 || kind == 14.0 ) {
		let ratio = select( 1.21, select( 3.75, 2.0, kind == 14.0 ), kind != 10.0 );
		let texL = vec3f( dot( tex, vec3f( 0.3, 0.59, 0.11 ) ) );
		col = paintD * mix( vec3f( 1.0 ), mix( texL, tex, 0.15 ) * ratio, 0.73 );
		if ( kind == 10.0 ) { col = col * ( 1.0 - 0.17 * smoothstep( 2.85, 3.55, Pz.z % 3.6 ) ); }
		rough = select( 0.85, 0.6, kind == 11.0 ); spec = 0.4;
	} else if ( kind == 23.0 ) {
		// concrete: the paint color is ignored; the same gray and the same brushed texture as the ground decals (1.84 m tile)
		let cl = ( pow( vec3f( 0.47, 0.46, 0.44 ), vec3f( 2.2 ) ) + pow( tex, vec3f( 2.2 ) ) * 0.4 ) * 0.9;
		col = pow( cl, vec3f( 0.4545 ) );
		rough = 0.85; spec = 0.4;
	} else if ( kind == 17.0 ) {
		rough = 0.5;
	} else if ( kind == 8.0 || kind == 12.0 || kind == 13.0 || kind == 15.0 ) {
		let blinds = 0.72 + 0.08 * sin( uv.x * 128.0 ) + 0.05 * cos( uv.x * 49.0 );
		col = select( vec3f( 0.13, 0.161, 0.183 ), vec3f( 0.79, 0.78, 0.70 ) * blinds, kind == 12.0 || ( kind == 13.0 && L.z > 0.43 ) );
		col = col * select( 0.55, 0.85, kind == 12.0 );
		rough = 0.06; spec = 2.0;
		if ( kind == 15.0 ) {
			let shade = step( 0.73, fract( Pz.z * 21.0 ) );
			col = mix( vec3f( 0.05 ), vec3f( 0.42, 0.41, 0.38 ) * 0.7, shade * 0.67 );
			rough = mix( 0.08, 0.6, shade * 0.67 ); spec = mix( 3.0, 0.5, shade );
		}
	} else if ( kind == 19.0 ) {
		// dark solar screen over the glass: matte charcoal mesh, a fine vertical weave up close, a soft sheen at grazing angles
		col = vec3f( 0.13, 0.132, 0.135 ) * ( 1.0 + 0.12 * sin( uv.x * 900.0 ) * ( 1.0 - smoothstep( 0.0008, 0.002, mpp ) ) );
		rough = 0.5; spec = 0.7;
	} else if ( kind == 9.0 ) {
		let leaf = perlin3( Pz * 8.0 ) + perlin3( Pz * 2.0 ) * 0.57;
		col = paintD * clamp( 0.61 + leaf * 0.5 + L.z * 0.19, 0.2, 1.4 );
		if ( leaf < - 0.28 + rim * 0.36 && dist < 65.0 ) { discard; }
		rough = 0.8; spec = 0.4;
	} else if ( kind == 18.0 ) {
		// leaf shell: soft sheen, light shining through the blade on the sun side
		let back = pow( max( 0.0, dot( - Nw, frame.sunDir ) ), 1.5 );
		col = paintD * ( 0.78 + 0.5 * back ) * ( 0.9 + 0.2 * L.z );
		rough = 0.62; spec = 0.35;
	} else if ( kind == 20.0 ) {
		// gelcoat / enamel: clearcoat sheen
		rough = 0.22; spec = 1.6;
	} else if ( kind == 21.0 ) {
		// glazed ceramic
		rough = 0.18; spec = 1.4;
	} else if ( kind == 22.0 ) {
		// rubber
		rough = 0.9; spec = 0.2;
	} else if ( kind == 3.0 ) {
		lit = false;
	}

	if ( kind == 5.0 ) {
		let q = normalize( L + vec3f( 1e-5 ) );
		let f = clamp( dot( Vz, q ), 0.0, 1.0 );
		var o = 0.0;
		for ( var j = 0; j < 7; j ++ ) {
			let point = L * 2.0 + Vz * ( f * f32( j ) * 0.34 );
			o += 0.22 * max( 0.0, 0.8 + perlin3( point * 1.9 + frame.time * 0.12 ) - length( point ) * 0.34 );
		}
		alpha = alpha * min( 1.0, o ) * f;
		rough = 1.0; spec = 0.0;
	}
	// shaded masonry and paint pick up the sky and lawn bounce; warm them back toward the color they are painted
	if ( kind == 6.0 || kind == 16.0 || kind == 11.0 ) { col = col * mix( vec3f( 1.0 ), vec3f( 1.18, 1.0, 0.84 ), 1.0 - smoothstep( 0.0, 0.35, diff ) ); }
	if ( ( kind == 10.0 || kind == 17.0 ) && Nw.y > - 0.5 ) { col = col * mix( vec3f( 1.0 ), select( vec3f( 1.12, 1.02, 0.93 ), vec3f( 1.08, 1.0, 0.95 ), kind == 17.0 ), 1.0 - smoothstep( 0.0, 0.35, diff ) ); }
	col = col + vec3f( grain * 0.02 ) * select( 0.0, 1.0, kind >= 6.0 && kind != 9.0 );

	s.albedo = select( vec3f( 0.0 ), pow( max( col, vec3f( 0.0 ) ), vec3f( 2.2 ) ), lit );
	s.emissive = select( pow( paint, vec3f( 2.2 ) ) * 1.15, vec3f( 0.0 ), lit );
	// a stucco ceiling under the porch roof is lit by the sunlit deck and lawn just past its edge, finer than the 4 m
	// bounce map resolves (p13: the soffit reads pale); stands in for that local bounce on down-facing plaster
	if ( kind == 10.0 ) { s.emissive = s.emissive + s.albedo * vec3f( dot( frame.sunColor, vec3f( 0.2126, 0.7152, 0.0722 ) ) ) * ( 0.03 * smoothstep( 0.5, 0.95, - Nw.y ) ); }
	s.roughness = rough;
	s.specularIntensity = select( 0.0, spec, lit );
	s.normal = Nw;
	${ transparent ? 's.alpha = alpha;' : 's.alpha = 1.0;' }
`;

const VERTEX = /* wgsl */`
	o.vLocal = v.position;
	o.vKind = draw.params.y;
	o.vAlpha = draw.params.w;`;

export function makeItemMaterials( facade ) {

	const common = {
		side: 'double',
		textures: { facadeTex: facade },
		varyings: { vLocal: 'vec3f', vKind: 'f32', vAlpha: 'f32' },
		vertex: VERTEX,
		vertexColors: false,
	};
	const opaque = new Material( { name: 'app-opaque', ...common, surface: SURFACE( false ) } );
	const glass = new Material( { name: 'app-translucent', ...common, transparent: true, depthWrite: false, surface: SURFACE( true ) } );
	return { opaque, glass };

}

const flat = new WeakMap();
let nextId = 0;

function geometryOf( p ) {

	let g = flat.get( p );
	if ( g ) return g;
	const n = Math.floor( p.length / 9 );
	const nrm = new Float32Array( n * 9 );
	if ( p.normals && p.normals.length === p.length ) nrm.set( p.normals ); else
	for ( let i = 0; i < n; i ++ ) {

		const o = i * 9;
		const ax = p[ o + 3 ] - p[ o ], ay = p[ o + 4 ] - p[ o + 1 ], az = p[ o + 5 ] - p[ o + 2 ];
		const bx = p[ o + 6 ] - p[ o ], by = p[ o + 7 ] - p[ o + 1 ], bz = p[ o + 8 ] - p[ o + 2 ];
		let x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx;
		const l = Math.hypot( x, y, z );
		if ( l > 1e-20 ) { x /= l; y /= l; z /= l; } else { x = 0; y = 0; z = 1; }
		for ( let k = 0; k < 3; k ++ ) { nrm[ o + k * 3 ] = x; nrm[ o + k * 3 + 1 ] = y; nrm[ o + k * 3 + 2 ] = z; }

	}

	g = new BufferGeometry();
	g.setAttribute( 'position', new Float32BufferAttribute( p, 3 ) );
	g.setAttribute( 'normal', new Float32BufferAttribute( nrm, 3 ) );
	g.userData.item = ++ nextId;
	flat.set( p, g );
	return g;

}

const hex = new Map();
function linear( c ) {

	let v = hex.get( c );
	if ( ! v ) {

		const m = c.slice( 1 ).match( /../g ).map( ( a ) => Math.pow( parseInt( a, 16 ) / 255, 2.2 ) );
		hex.set( c, v = m );

	}

	return v;

}

const SPAN = 64;

export class Items {

	constructor( scene, facade ) {

		this.group = new Group();
		this.group.matrixAutoUpdate = false;
		scene.add( this.group );
		this.materials = makeItemMaterials( facade );
		this.buckets = new Map();
		this.byGeometry = new Map();
		this.frame = 0;
		this.count = 0;

	}

	// list: the app's items; origin: the floating origin ( z-up ), added back so everything is absolute.
	// An item flagged `stable` never changes its matrix, color or kind, so a bucket whose members are the same
	// stable objects as last frame (and the origin held) has nothing to rewrite.
	update( list, origin ) {

		this.frame ++;
		const used = this._used || ( this._used = [] );
		used.length = 0;
		const ox = origin[ 0 ], oy = origin[ 1 ], oz = origin[ 2 ];
		let total = 0;
		for ( const it of list ) {

			let b = it.stable && it.bucketOf === this ? it.bucket : null;
			if ( ! b ) {

			const p = it.p;
			if ( ! p || p.length < 9 || it.kind === 2 ) continue;
			const kind = it.kind || 0, alpha = it.alpha ?? 1;
			const geometry = geometryOf( p );
			let byKind = this.byGeometry.get( geometry );
			if ( ! byKind ) this.byGeometry.set( geometry, byKind = new Map() );
			const bk = kind + alpha * 0.5; // kind is a whole number, alpha / 2 is in ( 0, 0.5 ]
			b = byKind.get( bk );
			if ( ! b ) {

				const mat = alpha < 1 || kind === 5 ? this.materials.glass : this.materials.opaque;
				b = { key: geometry.userData.item + '|' + kind + '|' + alpha, geometry, material: mat, kind, alpha, cap: 0, mesh: null, arr: null, color: null, n: 0, moving: true, seen: 0, items: [], last: [], ox: NaN, oy: NaN, oz: NaN };
				byKind.set( bk, b );
				this.buckets.set( b.key, b );

			}

			if ( it.stable ) { it.bucket = b; it.bucketOf = this; }

			}

			if ( b.seen !== this.frame ) { b.seen = this.frame; b.items.length = 0; used.push( b ); }
			b.items.push( it );
			total ++;

		}

		for ( const b of used ) this._fill( b, ox, oy, oz );
		for ( const b of this.buckets.values() ) if ( b.seen !== this.frame && b.mesh ) b.mesh.visible = false;
		this.count = total;

	}

	_fill( b, ox, oy, oz ) {

		const items = b.items, n = items.length;
		if ( n > b.cap ) {

			const cap = Math.max( 8, 1 << Math.ceil( Math.log2( n ) ) );
			if ( b.mesh ) { this.group.remove( b.mesh ); }
			const mesh = new InstancedMesh( b.geometry, b.material, 1 );
			mesh.instanceMatrix = new InstancedBufferAttribute( new Float32Array( cap * 32 ), 32 );
			mesh.instanceColor = new InstancedBufferAttribute( new Float32Array( cap * 3 ).fill( 1 ), 3 );
			mesh.frustumCulled = false;
			mesh.castShadow = b.alpha >= 1 && b.kind !== 5 && b.kind !== 3;
			mesh.receiveShadow = true;
			mesh.drawParams = [ b.kind, 0, b.alpha ];
			mesh.layers.set( b.material.transparent ? LAYERS.TRANSPARENT : LAYERS.OPAQUE );
			mesh.matrixAutoUpdate = false;
			this.group.add( mesh );
			b.mesh = mesh;
			b.arr = mesh.instanceMatrix.array;
			b.col = mesh.instanceColor.array;
			b.cap = cap;
			b.moving = true;
			b.fresh = true;

		}

		const mesh = b.mesh, arr = b.arr, col = b.col;
		mesh.visible = true;
		mesh.count = n;
		if ( ! b.fresh && ! b.moving && n === b.n && ox === b.ox && oy === b.oy && oz === b.oz ) {

			const last = b.last;
			let same = true;
			for ( let i = 0; i < n; i ++ ) {

				const it = items[ i ];
				if ( it !== last[ i ] || ! it.stable ) { same = false; break; }

			}

			if ( same ) return;

		}

		b.ox = ox; b.oy = oy; b.oz = oz;
		b.last.length = 0;
		for ( let i = 0; i < n; i ++ ) b.last.push( items[ i ] );
		let changed = b.fresh || n !== b.n;
		const t = this._t || ( this._t = new Float32Array( 16 ) );
		// pass 1: did anything move
		for ( let i = 0; i < n && ! changed; i ++ ) {

			convert( items[ i ].matrix.elements, ox, oy, oz, t );
			const o = i * 32;
			for ( let k = 0; k < 16; k ++ ) if ( arr[ o + k ] !== t[ k ] ) { changed = true; break; }

		}

		if ( changed || b.moving ) {

			for ( let i = 0; i < n; i ++ ) {

				const o = i * 32;
				if ( b.fresh || i >= b.n ) {

					convert( items[ i ].matrix.elements, ox, oy, oz, t );
					for ( let k = 0; k < 16; k ++ ) { arr[ o + k ] = t[ k ]; arr[ o + 16 + k ] = t[ k ]; }

				} else {

					for ( let k = 0; k < 16; k ++ ) arr[ o + 16 + k ] = arr[ o + k ];
					convert( items[ i ].matrix.elements, ox, oy, oz, t );
					for ( let k = 0; k < 16; k ++ ) arr[ o + k ] = t[ k ];

				}

				const c = linear( items[ i ].color );
				col[ i * 3 ] = c[ 0 ]; col[ i * 3 + 1 ] = c[ 1 ]; col[ i * 3 + 2 ] = c[ 2 ];

			}

			mesh.instanceMatrix.needsUpdate = true;
			mesh.instanceColor.needsUpdate = true;
			b.moving = changed;

		}

		b.n = n;
		b.fresh = false;

	}

}

// out = C * ( M with its translation moved by the origin ): column-major, C = ( x, y, z ) -> ( x, z, - y )
function convert( e, ox, oy, oz, out ) {

	for ( let c = 0; c < 4; c ++ ) {

		const o = c * 4;
		let x = e[ o ], y = e[ o + 1 ], z = e[ o + 2 ];
		if ( c === 3 ) { x += ox; y += oy; z += oz; }
		out[ o ] = x; out[ o + 1 ] = z; out[ o + 2 ] = - y; out[ o + 3 ] = e[ o + 3 ];

	}

}
