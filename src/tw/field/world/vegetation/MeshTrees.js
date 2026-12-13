import * as THREE from '../../../engine/index.js';
import { Material } from '../../../engine/render/Material.js';
import { Texture } from '../../../engine/gpu/Texture.js';
import { generateMipmaps } from '../../../engine/gpu/Mipmaps.js';
import { mulberry32 } from '../../util/Noise.js';
import { fitTree } from './TreePresets.js';

// Real 3D trees, grown from EZ-Tree's generator (TreeGen.js, MIT, see public/credits.txt). Nothing here turns
// with the camera: every tree is a fixed mesh with a yaw of its own, bark opaque and lit, leaves alpha-tested
// crossed quads in world space. Both cast shadows.
//
// The yard's own trees are grown one by one to the exact height, crown radius and trunk radius of yard_geo.js, so
// the rendered trunk stands where the collision circle is. Orchard and town trees share a few seeded variants per
// species, scaled per instance. Three levels of detail per mesh; each frame the camera moves, trees are re-binned
// by distance (the instance buffers hold only the trees of that level).
//
// Instance data: iPos = ( base xyz, scale ), iDat = ( yaw, hue turn rad, brightness, horizontal stretch ).
// Textures are procedural (bark tile, leaf atlas): no photographs, no third-party images.

const SINK = 0.03;
const NOMINAL = {
	spruce: { h: 12.5, crown: 3.4, trunk: 0.4 }, cypress: { h: 12, crown: 1.6, trunk: 0.24 }, oak: { h: 10, crown: 4.5, trunk: 0.42 },
	elm: { h: 10, crown: 4.2, trunk: 0.35 }, magnolia: { h: 6, crown: 2.8, trunk: 0.2 }, birch: { h: 7.5, crown: 2.1, trunk: 0.12 },
	walnut: { h: 9, crown: 2.8, trunk: 0.3 }, stone: { h: 4.6, crown: 1.9, trunk: 0.15 },
	// keep new species last: generic seeds use the key order
	smag: { h: 6, crown: 1.5, trunk: 0.09 },
};
const VARIANTS = 4;
// distance (m) where level 1 and level 2 take over; yard trees keep detail longer
const LOD_NEAR = { generic: [ 32, 105 ], exact: [ 60, 170 ] };
const HYST = 1.08;

// ---------------------------------------------------------------- textures

function mkTexture( label, w, h, data, sampler ) {

	const t = new Texture( { label, width: w, height: h, format: 'rgba8unorm', mips: true, usage: [ 'sample', 'copyDst' ], sampler, data } );
	t.getGPU();
	generateMipmaps( t );
	return t;

}

// tileable value noise, f in 0..1
function tnoise( x, y, px, py, seed ) {

	const x0 = Math.floor( x ), y0 = Math.floor( y );
	const fx = x - x0, fy = y - y0;
	const h = ( i, j ) => { i = ( ( i % px ) + px ) % px; j = ( ( j % py ) + py ) % py; const s = Math.sin( i * 127.1 + j * 311.7 + seed * 74.7 ) * 43758.5453; return s - Math.floor( s ); };
	const sx = fx * fx * ( 3 - 2 * fx ), sy = fy * fy * ( 3 - 2 * fy );
	const a = h( x0, y0 ), b = h( x0 + 1, y0 ), c = h( x0, y0 + 1 ), d = h( x0 + 1, y0 + 1 );
	return ( a + ( b - a ) * sx ) + ( ( c + ( d - c ) * sx ) - ( a + ( b - a ) * sx ) ) * sy;

}

// bark tile: R = furrowed bark shade, G = birch lenticel marks (1 = dark mark)
function barkTexture() {

	const S = 128, d = new Uint8Array( S * S * 4 );
	for ( let y = 0; y < S; y ++ ) for ( let x = 0; x < S; x ++ ) {

		const f = 0.55 * tnoise( x / S * 8, y / S * 2, 8, 2, 1 ) + 0.3 * tnoise( x / S * 16, y / S * 5, 16, 5, 2 ) + 0.15 * tnoise( x / S * 32, y / S * 16, 32, 16, 3 );
		const ridge = Math.abs( Math.sin( ( x / S * 8 + tnoise( x / S * 4, y / S * 2, 4, 2, 5 ) * 1.5 ) * Math.PI ) );
		const o = ( y * S + x ) * 4;
		d[ o ] = Math.round( 255 * Math.min( 1, 0.25 + 0.5 * f + 0.4 * ridge ) );
		const cell = tnoise( x / S * 3, y / S * 12, 3, 12, 9 ), dash = tnoise( x / S * 24, y / S * 12, 24, 12, 4 );
		d[ o + 1 ] = cell > 0.62 && dash > 0.35 ? 255 : 0;
		d[ o + 2 ] = 0; d[ o + 3 ] = 255;

	}

	return mkTexture( 'treeBark', S, S, d, 'linearRepeat' );

}

// leaf atlas 3 x 2 cells of 128 px: needle sprig, broad lobed cluster, small leaves, large oval leaves,
// birch triangles, stone fruit narrow leaves. Alpha = coverage; rgb = a gray shade tinted per tree.
function leafTexture() {

	const C = 128, cols = 3, rows = 2;
	const cv = new OffscreenCanvas( C * cols, C * rows );
	const g = cv.getContext( '2d', { willReadFrequently: true } );
	const rnd = mulberry32( 5 );
	const gray = ( v ) => { const k = Math.round( 255 * v ); return `rgb(${ k },${ k },${ k })`; };
	const cell = ( i, fn ) => { g.save(); g.translate( ( i % cols ) * C, Math.floor( i / cols ) * C ); g.beginPath(); g.rect( 0, 0, C, C ); g.clip(); fn(); g.restore(); };
	const leaf = ( x, y, ang, len, wid, shade ) => {

		g.save(); g.translate( x, y ); g.rotate( ang );
		g.fillStyle = gray( shade ); g.beginPath(); g.ellipse( 0, - len / 2, wid / 2, len / 2, 0, 0, Math.PI * 2 ); g.fill();
		g.strokeStyle = gray( shade * 0.85 ); g.lineWidth = 1.5; g.beginPath(); g.moveTo( 0, 0 ); g.lineTo( 0, - len * 0.95 ); g.stroke();
		g.restore();

	};

	cell( 0, () => { // spruce spray: a twig with side shoots, every stem bristling with short fine needles on all sides
		const needles = ( x0, y0, x1, y1, len ) => {

			const dx = x1 - x0, dy = y1 - y0, L = Math.hypot( dx, dy ), a = Math.atan2( dy, dx );
			g.lineCap = 'round';
			for ( let d = 0; d < L; d += 2.8 ) {

				const x = x0 + dx * d / L, y = y0 + dy * d / L, tip = 1 - 0.45 * d / L;
				for ( const s of [ - 1, 1 ] ) {

					const t = a + s * ( 0.55 + rnd() * 0.6 ), n = len * tip * ( 0.75 + rnd() * 0.4 );
					g.strokeStyle = gray( 0.3 + rnd() * 0.38 ); g.lineWidth = 1.0 + rnd() * 0.4;
					g.beginPath(); g.moveTo( x, y ); g.lineTo( x + Math.cos( t ) * n, y + Math.sin( t ) * n ); g.stroke();

				}

			}

		};
		g.strokeStyle = gray( 0.35 ); g.lineWidth = 2.2;
		g.beginPath(); g.moveTo( 64, 126 ); g.lineTo( 64, 8 ); g.stroke();
		const shoots = [];
		for ( let i = 0; i < 9; i ++ ) {

			const y = 116 - i * 11.5, l = 46 - i * 4;
			for ( const s of [ - 1, 1 ] ) shoots.push( [ 64, y, 64 + s * l * 0.82, y - l * 0.58 ] );

		}
		g.lineWidth = 1.4;
		for ( const [ x0, y0, x1, y1 ] of shoots ) { g.strokeStyle = gray( 0.38 ); g.beginPath(); g.moveTo( x0, y0 ); g.lineTo( x1, y1 ); g.stroke(); }
		for ( const [ x0, y0, x1, y1 ] of shoots ) needles( x0, y0, x1, y1, 9 );
		needles( 64, 126, 64, 8, 11 );
	} );
	cell( 1, () => { // broad lobed cluster fanned from the base
		for ( let i = 0; i < 9; i ++ ) leaf( 64, 124, ( i - 4 ) * 0.34 + ( rnd() - 0.5 ) * 0.2, 70 + rnd() * 34, 34 + rnd() * 10, 0.62 + rnd() * 0.35 );
		for ( let i = 0; i < 5; i ++ ) leaf( 64 + ( rnd() - 0.5 ) * 20, 100, ( rnd() - 0.5 ) * 1.4, 44, 26, 0.55 + rnd() * 0.3 );
	} );
	cell( 2, () => { // small leaves on twigs
		for ( let t = 0; t < 3; t ++ ) {

			const a = ( t - 1 ) * 0.5;
			for ( let i = 0; i < 6; i ++ ) {

				const d = 30 + i * 15, bx = 64 + Math.sin( a ) * d * 0.9, by = 126 - Math.cos( a ) * d * 0.9;
				for ( const s of [ - 1, 1 ] ) leaf( bx, by, a + s * 0.9, 28 + rnd() * 8, 19 + rnd() * 5, 0.6 + rnd() * 0.38 );

			}

		}
	} );
	cell( 3, () => { // large glossy oval leaves
		leaf( 64, 124, 0, 108, 52, 0.85 ); leaf( 64, 124, - 0.7, 92, 46, 0.7 ); leaf( 64, 124, 0.7, 92, 46, 0.76 ); leaf( 64, 110, - 1.3, 60, 32, 0.6 ); leaf( 64, 110, 1.3, 60, 32, 0.66 );
	} );
	cell( 4, () => { // birch: pointed small leaves, dense
		for ( let t = 0; t < 3; t ++ ) {

			const a = ( t - 1 ) * 0.45;
			for ( let i = 0; i < 6; i ++ ) {

				const d = 28 + i * 16, bx = 64 + Math.sin( a ) * d, by = 126 - Math.cos( a ) * d * 0.9;
				for ( const s of [ - 1, 1 ] ) leaf( bx, by, a + s * 0.8, 30, 24, 0.62 + rnd() * 0.36 );

			}

		}
	} );
	cell( 5, () => { // stone fruit: long narrow leaves
		for ( let i = 0; i < 11; i ++ ) leaf( 64, 124, ( i - 5 ) * 0.27 + ( rnd() - 0.5 ) * 0.1, 78 + rnd() * 30, 18 + rnd() * 5, 0.6 + rnd() * 0.38 );
	} );

	const img = g.getImageData( 0, 0, C * cols, C * rows );
	const d = img.data;
	for ( let i = 0; i < d.length; i += 4 ) if ( d[ i + 3 ] < 10 ) { d[ i ] = d[ i + 1 ] = d[ i + 2 ] = 170; }
	return mkTexture( 'treeLeaves', C * cols, C * rows, new Uint8Array( d.buffer, d.byteOffset, d.byteLength ), 'linearClamp' );

}

// ---------------------------------------------------------------- materials

const f = ( n ) => n.toFixed( 6 );
const VERT = /* wgsl */`
	let iPos = v.iPos;
	let iDat = v.iDat;
	let sc = iPos.w;
	let cy = cos( iDat.x );
	let sy = sin( iDat.x );
	let p = v.position;
	let lp = vec3f( p.x * iDat.w, p.y, p.z * iDat.w ) * sc;
	let ph = iPos.x * 0.37 + iPos.z * 0.53;
	let hh = max( lp.y, 0.0 );
	let sw = ( sin( frame.time * 0.8 + ph ) + 0.4 * sin( frame.time * 2.1 + ph * 3.0 ) ) * 0.0005 * hh * hh;
	let rp = vec3f( lp.x * cy + lp.z * sy, lp.y - ${ f( SINK ) }, - lp.x * sy + lp.z * cy );
	let nn = v.normal;
	v.useWorld = true;
	v.worldPos = iPos.xyz + rp + vec3f( sw, 0.0, sw * 0.6 );
	v.worldNormal = normalize( vec3f( nn.x * cy + nn.z * sy, nn.y, - nn.x * sy + nn.z * cy ) );
	o.vI = vec4f( iDat.y, iDat.z, ph, 0.0 );`;

const HUE = /* wgsl */`
	let k = vec3f( 0.57735 );
	let ca = cos( in.vs.vI.x );
	let sa = sin( in.vs.vI.x );`;

let _mats = null;
function materials() {

	if ( _mats ) return _mats;
	const bark = barkTexture(), leaf = leafTexture();
	const common = { attributes: { iPos: 'vec4f', iDat: 'vec4f' }, varyings: { vI: 'vec4f' }, vertexColors: true };
	const barkOf = ( birch ) => new Material( {
		...common, name: birch ? 'mesh-tree-birch' : 'mesh-tree-bark', textures: { treeBark: { texture: bark } }, roughness: 0.95,
		vertex: VERT,
		surface: /* wgsl */`
	let b = textureSample( treeBark, smpLinearRepeat, in.uv );
	${ birch
		? 's.albedo = in.color.rgb * ( 0.8 + 0.25 * b.r ) * mix( 1.0, 0.12, b.g ) * in.vs.vI.y;'
		: 's.albedo = in.color.rgb * ( 0.35 + 0.95 * b.r ) * in.vs.vI.y;' }
	s.roughness = 0.95;`,
	} );
	const barkM = barkOf( false ), birchM = barkOf( true );
	const leafM = new Material( {
		...common, name: 'mesh-tree-leaves', textures: { treeLeaves: { texture: leaf } }, side: 'double', alphaTest: 0.32, roughness: 0.8,
		vertex: VERT,
		surface: /* wgsl */`
	let t = textureSample( treeLeaves, smpLinearClamp, in.uv );
	s.alpha = t.a;
	s.normal = normalize( in.vs.normal );
	if ( t.a < 0.32 ) { discard; }${ HUE }
	var c = in.color.rgb * ( 0.45 + 0.9 * t.r );
	c = c * ca + cross( k, c ) * sa + k * dot( k, c ) * ( 1.0 - ca );
	s.albedo = max( c, vec3f( 0.0 ) ) * in.vs.vI.y;
	// atlas cell 3 (x < 1/3, lower row) is the magnolia's thick waxy leaf: glossier, and little light comes through it
	let waxy = select( 0.0, 1.0, in.uv.x < 0.334 && in.uv.y > 0.5 );
	s.roughness = mix( 0.8, 0.6, waxy );
	s.translucency = vec3f( 0.05, 0.09, 0.03 ) * in.vs.vI.y * mix( 1.0, 0.2, waxy );`,
		shadow: /* wgsl */`
	return textureSample( treeLeaves, smpLinearClamp, in.uv ).a > 0.32;`,
	} );
	_mats = { bark: barkM, birch: birchM, leaf: leafM };
	return _mats;

}

// ---------------------------------------------------------------- geometry and instance buffers

function geoOf( g, buf ) {

	const geo = new THREE.BufferGeometry();
	geo.setAttribute( 'position', new THREE.BufferAttribute( g.pos, 3 ) );
	geo.setAttribute( 'normal', new THREE.BufferAttribute( g.nor, 3 ) );
	geo.setAttribute( 'uv', new THREE.BufferAttribute( g.uv, 2 ) );
	geo.setAttribute( 'color', new THREE.BufferAttribute( g.col, 3 ) );
	geo.setIndex( new THREE.BufferAttribute( g.idx, 1 ) );
	geo.boundingSphere = new THREE.Sphere( new THREE.Vector3(), 1e7 );
	geo.setAttribute( 'iPos', new THREE.InterleavedBufferAttribute( buf, 4, 0 ) );
	geo.setAttribute( 'iDat', new THREE.InterleavedBufferAttribute( buf, 4, 4 ) );
	return geo;

}

function meshOf( geo, mat, name ) {

	const m = new THREE.Mesh( geo, mat );
	geo.instanceCount = 0;
	m.name = name;
	m.frustumCulled = false;
	m.castShadow = true;
	m.receiveShadow = true;
	m.matrixAutoUpdate = false;
	m.updateMatrix();
	return m;

}

export class MeshTrees {

	constructor() {

		this.group = new THREE.Group();
		this.group.name = 'MeshTrees';
		this.group.matrixAutoUpdate = false;
		this.cache = new Map(); // key -> { lods: [ { geo parts } ], exact }
		this.groups = []; // active: { key, lod: [ { buf, bark, leaf, n } ] , members: [] }
		this.records = [];
		this._cam = new THREE.Vector3( 1e9, 0, 0 );
		this._last = new THREE.Vector3( 1e9, 0, 0 );
		this.stats = { trees: 0, groups: 0, tris: 0 };

	}

	// records: { x, y, z, h, w, sp?, conifer?, trunk?, crownBase? } ( h = height, w = crown width, meters )
	setRecords( records ) {

		for ( const g of this.groups ) for ( const l of g.lod ) { this.group.remove( l.bark ); this.group.remove( l.leaf ); }
		this.groups = [];
		const mats = materials();
		const rnd = mulberry32( 77 );
		const byKey = new Map();
		const n = records.length;
		this.records = records;
		this.inst = new Float32Array( n * 8 );
		this.grp = new Array( n );
		this.lodOf = new Uint8Array( n ).fill( 255 );
		for ( let i = 0; i < n; i ++ ) {

			const r = records[ i ];
			const sp = r.sp && NOMINAL[ r.sp ] ? r.sp : r.conifer ? 'spruce' : 'oak';
			const exact = r.trunk > 0;
			const key = exact ? `${ sp }|${ r.h }|${ r.w }|${ r.trunk }|${ r.x.toFixed( 2 ) }|${ r.z.toFixed( 2 ) }` : `${ sp }#${ Math.floor( rnd() * VARIANTS ) }`;
			let g = byKey.get( key );
			if ( ! g ) {

				g = { key, sp, exact, members: [] };
				byKey.set( key, g );

			}

			g.members.push( i );
			const nom = NOMINAL[ sp ];
			const crown = r.w / 2;
			let s = 1, sxz = 1;
			if ( ! exact ) { s = r.h / nom.h; sxz = Math.min( 1.4, Math.max( 0.7, crown / ( nom.crown * s ) ) ); }
			this.grp[ i ] = g;
			this.inst.set( [ r.x, r.y, r.z, s, exact ? rnd() * 6.2832 : rnd() * 6.2832, ( rnd() - 0.5 ) * 0.5, 0.85 + rnd() * 0.3, sxz ], i * 8 );

		}

		for ( const g of byKey.values() ) {

			const nom = NOMINAL[ g.sp ];
			let parts = this.cache.get( g.key );
			if ( ! parts ) {

				const first = this.records[ g.members[ 0 ] ];
				const seed = g.exact ? 100 + Math.round( first.x * 31 + first.z * 17 ) : 7 + Object.keys( NOMINAL ).indexOf( g.sp ) * 101 + Number( g.key.split( '#' )[ 1 ] ) * 13;
				const fit = g.exact ? fitTree( g.sp, { h: first.h, crown: first.w / 2, trunk: first.trunk, seed } ) : fitTree( g.sp, { h: nom.h, crown: nom.crown, trunk: nom.trunk, seed } );
				parts = fit.lods;
				this.cache.set( g.key, parts );

			}

			g.lod = parts.map( ( p, k ) => {

				const cap = g.members.length;
				const buf = new THREE.InstancedInterleavedBuffer( new Float32Array( Math.max( cap, 1 ) * 8 ), 8 );
				const bark = meshOf( geoOf( p.bark, buf ), g.sp === 'birch' ? mats.birch : mats.bark, 'tree-bark' );
				const leaf = meshOf( geoOf( p.leaf, buf ), mats.leaf, 'tree-leaves' );
				bark.renderOrder = leaf.renderOrder = 1;
				if ( p.bark.idx.length ) this.group.add( bark );
				this.group.add( leaf );
				return { buf, bark, leaf, n: 0, tris: ( p.bark.idx.length + p.leaf.idx.length ) / 3 };

			} );
			this.groups.push( g );

		}

		this.stats = { trees: n, groups: this.groups.length };
		this._last.set( 1e9, 0, 0 );
		this._rebin( true );

	}

	update( camPos ) {

		this._cam.copy( camPos );
		if ( this._cam.distanceToSquared( this._last ) < 2.25 ) return;
		this._last.copy( this._cam );
		this._rebin( false );

	}

	_rebin( force ) {

		const R = this.records, n = R.length, cam = this._cam, lodOf = this.lodOf, inst = this.inst;
		let changed = force;
		for ( let i = 0; i < n; i ++ ) {

			const r = R[ i ];
			const d = Math.hypot( r.x - cam.x, r.y - cam.y, r.z - cam.z );
			const th = this.grp[ i ].exact ? LOD_NEAR.exact : LOD_NEAR.generic;
			const cur = lodOf[ i ];
			let l = d < th[ 0 ] ? 0 : d < th[ 1 ] ? 1 : 2;
			// hysteresis: stay on the current level inside the margin
			if ( cur !== 255 && l !== cur ) {

				const edge = th[ Math.min( l, cur ) ];
				if ( d > edge / HYST && d < edge * HYST ) l = cur;

			}

			if ( l !== cur ) { lodOf[ i ] = l; changed = true; }

		}

		if ( ! changed ) return;
		for ( const g of this.groups ) for ( const l of g.lod ) l.n = 0;
		for ( let i = 0; i < n; i ++ ) {

			const l = this.grp[ i ].lod[ lodOf[ i ] ];
			l.buf.array.set( inst.subarray( i * 8, i * 8 + 8 ), l.n * 8 );
			l.n ++;

		}

		let tris = 0;
		for ( const g of this.groups ) for ( const l of g.lod ) {

			l.buf.needsUpdate = true;
			l.bark.geometry.instanceCount = l.leaf.geometry.instanceCount = l.n;
			tris += l.n * l.tris;

		}

		this.stats.tris = tris;

	}

	dispose() {

		for ( const g of this.groups ) for ( const l of g.lod ) { this.group.remove( l.bark ); this.group.remove( l.leaf ); l.bark.geometry.dispose(); l.leaf.geometry.dispose(); }
		this.groups = [];

	}

}
