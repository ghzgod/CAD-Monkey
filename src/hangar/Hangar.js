// The hangar: a path traced inspection view of the imported rocket.
//
//   const hangar = new Hangar( canvas );
//   await hangar.init();
//   await hangar.setModel( model, { layout: 'assembled' } );   // 'display' | 'assembled' | 'flight'
//
// Two level acceleration: a BLAS per Part ( worker built, cached on the Part object ) and a TLAS over the part
// instances. setExplode / isolate / setPartTransform / setLayout only rebuild the TLAS.
// Events: 'converged' ( spp ), 'ready' ( stats ), 'frame' ( { ms, spp, moving } ).

import { GPU } from '../engine/gpu/GPU.js';
import { BlasBuilder, buildTLAS, rows3x4, invert3x4, transformBounds, intersectScene } from './bvh.js';
import { PathTracer } from './PathTracer.js';
import { OrbitCamera, attachCameraInput } from './camera.js';
import { loadHDR, proceduralStudio, prepareEnvironment } from './env.js';
import { MAT_STRIDE, packMaterial, toLinear, partBounds } from './materials.js';

// ---- column-major 4x4 helpers ----
const I4 = () => new Float32Array( [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ] );
function mul4( a, b ) {

	const o = new Float32Array( 16 );
	for ( let c = 0; c < 4; c ++ ) for ( let r = 0; r < 4; r ++ ) {

		let s = 0;
		for ( let k = 0; k < 4; k ++ ) s += a[ k * 4 + r ] * b[ c * 4 + k ];
		o[ c * 4 + r ] = s;

	}

	return o;

}

function translate4( x, y, z ) { const m = I4(); m[ 12 ] = x; m[ 13 ] = y; m[ 14 ] = z; return m; }

function rotateAbout4( pivot, axis, angle ) {

	const l = Math.hypot( ...axis ) || 1;
	const [ x, y, z ] = [ axis[ 0 ] / l, axis[ 1 ] / l, axis[ 2 ] / l ];
	const c = Math.cos( angle ), s = Math.sin( angle ), t = 1 - c;
	const R = new Float32Array( [
		t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0,
		t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
		t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0,
		0, 0, 0, 1 ] );
	return mul4( translate4( ...pivot ), mul4( R, translate4( - pivot[ 0 ], - pivot[ 1 ], - pivot[ 2 ] ) ) );

}

const AABB_EMPTY = () => [ Infinity, Infinity, Infinity, - Infinity, - Infinity, - Infinity ];

export class Hangar {

	/**
	 * @param {HTMLCanvasElement} canvas
	 * @param {{ autoStart?: boolean, targetSpp?: number, maxPixels?: number }} [opts]
	 */
	constructor( canvas, { autoStart = true, targetSpp = 1024, maxPixels = 3840 * 2160 } = {} ) {

		this.canvas = canvas;
		this.autoStart = autoStart;
		this.targetSpp = targetSpp;
		this.maxPixels = maxPixels;
		this.listeners = new Map();
		this.cam = new OrbitCamera();
		this.model = null;
		this.layout = 'display';
		this.mode = 'finished';
		this.explode = 0;
		this.isolated = null;
		this.sectionOn = false;
		this.highlighted = new Set();
		this.markers = { cg: null, cp: null };
		this.user = new Map();          // partId -> column-major part-to-world override
		this.overrides = { printed: new Map(), finished: new Map() };
		this.grade = { exposure: 1.3, tonemap: 0, envRotation: 4.7124, envIntensity: 1, bounces: 6, vignette: 0.16 };
		this.studio = { groundAlbedo: 0.6, backdropGain: 1.0 };
		this.quality = { motionScale: 0.5, motionSpp: 1, denoiseSigma: 2.2 };
		this.blas = new BlasBuilder();
		this.stats = { frameMs: 0, motionMs: 0, spp: 0, buildMs: 0, triangles: 0, gpuBytes: 0 };
		this._running = false;
		this._raf = 0;
		this._inflight = false;
		this._lastMove = - 1e9;
		this._sceneDirty = true;
		this._convergedFired = false;
		this._sppPerFrame = 2;
		this._msPerSpp = 12;
		this._t0 = performance.now();
		this._lastT = 0;
		this._lastKey = '';
		this._scale = 0.5;
		this._parts = [];
		this._slotPart = [];
		this._pickScene = null;
		this._disposeInput = null;
		this._ro = null;

	}

	// ---------------- events ----------------

	on( type, fn ) { if ( ! this.listeners.has( type ) ) this.listeners.set( type, new Set() ); this.listeners.get( type ).add( fn ); return () => this.off( type, fn ); }
	off( type, fn ) { this.listeners.get( type )?.delete( fn ); }
	emit( type, detail ) { for ( const fn of this.listeners.get( type ) || [] ) fn( detail ); }

	// ---------------- init ----------------

	/** hdriUrl: served from public/hdri ( the app root ) */
	async init( { hdriUrl = import.meta.env.BASE_URL + 'hdri/studio_small_09_2k.hdr' } = {} ) {

		if ( ! GPU.device ) await GPU.init( { canvas: this.canvas } );
		else if ( ! GPU.context ) { GPU.canvas = this.canvas; GPU.context = this.canvas.getContext( 'webgpu' ); GPU.format = navigator.gpu.getPreferredCanvasFormat(); GPU.context.configure( { device: GPU.device, format: GPU.format, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC } ); }
		this.context = GPU.context;
		this.format = GPU.format;
		try { this.context.configure( { device: GPU.device, format: GPU.format, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC } ); } catch ( _ ) { /* keep the engine's configuration */ }
		this.tracer = new PathTracer( { format: this.format } );
		let env;
		try { env = await loadHDR( hdriUrl ); this.hdri = 'studio_small_09_2k'; } catch ( e ) { console.warn( 'hangar: HDRI not loaded, using the procedural studio:', e.message ); env = proceduralStudio(); this.hdri = 'procedural'; }
		this.envInfo = prepareEnvironment( env );
		this.tracer.setEnvironment( this.envInfo );
		this.resize();
		this._disposeInput = attachCameraInput( this.canvas, this.cam, { onChange: () => this._kick() } );
		if ( typeof ResizeObserver !== 'undefined' ) { this._ro = new ResizeObserver( () => this.resize() ); this._ro.observe( this.canvas ); }
		if ( this.autoStart ) this.start();
		return this;

	}

	// ---------------- model ----------------

	/**
	 * @param {import('../contracts.js').RocketModel} model
	 * @param {{ layout?: 'display'|'assembled'|'flight' }} [opts]
	 */
	async setModel( model, { layout = 'display' } = {} ) {

		this.model = model;
		this.layout = layout;
		this.user.clear(); this.isolated = null; this.highlighted.clear();
		this._extra = null;
		await this._loadParts();

	}

	/**
	 * A virtual Part drawn with the model and not part of it ( the motor case sticking out of the mount ), or null. Camera, edits,
	 * isolate and highlights stay as they are.
	 */
	async setExtraPart( part ) {

		if ( part === ( this._extra || null ) ) return;
		this._extra = part || null;
		if ( this.model ) await this._loadParts( false );

	}

	async _loadParts( frame = true ) {

		const model = this.model;
		const ignored = new Set( model.ignored || [] );
		this._parts = model.parts.filter( ( p ) => ! ignored.has( p.id ) );
		if ( this._extra ) this._parts.push( this._extra );
		this._partById = new Map( this._parts.map( ( p, i ) => [ p.id, i ] ) );
		for ( const p of this._parts ) if ( p.meta && p.meta.paint && ! this.overrides.finished.has( p.id ) ) this.overrides.finished.set( p.id, { base: toLinear( p.meta.paint ) } );
		const t0 = performance.now();
		const blases = await this.blas.getAll( this._parts );
		this.stats.buildMs = performance.now() - t0;
		this.stats.triangles = blases.reduce( ( a, b ) => a + b.triCount, 0 );
		this._blases = blases;
		this._offsets = this.tracer.setGeometry( blases, this._parts.length );
		this.stats.gpuBytes = this.tracer.stats.bufferBytes + ( this.tracer.stats.targetBytes || 0 );
		this._layoutBaseDirty = true;
		this._rebuild();
		this.setMaterialsDirty();
		if ( ! frame ) return;
		this.frameModel();
		this.emit( 'ready', { ...this.stats, bvhWorkerMs: this.blas.stats.totalMs } );

	}

	/** how each part sits before explode: user override, else the layout matrix */
	_baseMatrix( part ) {

		const u = this.user.get( part.id );
		if ( u ) return u;
		if ( this.layout === 'display' ) return part.display;
		if ( this.layout === 'assembled' ) return part.assembled;
		const h = part.flight && part.flight.hinge;
		if ( h ) return mul4( rotateAbout4( h.pivot, h.axis, h.deployed - h.stowed ), part.assembled );
		return part.assembled;

	}

	_active( part ) {

		if ( this.layout === 'flight' && part.flight && part.flight.removed ) return false;
		if ( this.isolated !== null && part.id !== this.isolated ) return false;
		return true;

	}

	_rebuild() {

		if ( ! this._parts.length ) return;
		const parts = this._parts;
		// every part, even hidden ones, takes part in the ground and the explode axis so isolate does not move anything
		const base = parts.map( ( p ) => this._baseMatrix( p ) );
		const wb = parts.map( ( p, i ) => transformBounds( rows3x4( base[ i ] ), partBounds( p ) ) );
		const present = parts.map( ( p ) => this.layout !== 'flight' || ! ( p.flight && p.flight.removed ) );
		const all = AABB_EMPTY();
		parts.forEach( ( p, i ) => { if ( ! present[ i ] ) return; for ( let k = 0; k < 3; k ++ ) { all[ k ] = Math.min( all[ k ], wb[ i ][ k ] ); all[ 3 + k ] = Math.max( all[ 3 + k ], wb[ i ][ 3 + k ] ); } } );
		if ( ! isFinite( all[ 0 ] ) ) return;
		const ext = [ all[ 3 ] - all[ 0 ], all[ 4 ] - all[ 1 ], all[ 5 ] - all[ 2 ] ];
		const axis = this.layout === 'display' ? ( ext[ 0 ] >= ext[ 1 ] && ext[ 0 ] >= ext[ 2 ] ? 0 : ( ext[ 1 ] >= ext[ 2 ] ? 1 : 2 ) ) : 1;
		this.stackAxis = axis;
		const cs = wb.map( ( b ) => 0.5 * ( b[ axis ] + b[ 3 + axis ] ) );
		const cmin = Math.min( ...cs.filter( ( _, i ) => present[ i ] ) );
		const span = ext[ axis ];
		const off = cs.map( ( c ) => ( c - cmin ) * this.explode * 0.9 + 0 * span );
		const world = parts.map( ( p, i ) => {

			const m = new Float32Array( base[ i ] );
			m[ 12 + axis ] += off[ i ];
			return m;

		} );
		const active = [];
		const bounds = AABB_EMPTY();
		parts.forEach( ( p, i ) => {

			if ( ! present[ i ] || ! this._active( p ) ) return;
			const o2w = rows3x4( world[ i ] );
			const b = transformBounds( o2w, partBounds( p ) );
			for ( let k = 0; k < 3; k ++ ) { bounds[ k ] = Math.min( bounds[ k ], b[ k ] ); bounds[ 3 + k ] = Math.max( bounds[ 3 + k ], b[ 3 + k ] ); }
			active.push( { i, o2w, b } );

		} );
		this._active_n = active.length;
		// ground rests on the lowest point of the unexploded layout
		this._groundY = all[ 1 ] - 1e-4 * Math.max( ...ext );
		const ctr = [ 0.5 * ( all[ 0 ] + all[ 3 ] ), 0.5 * ( all[ 1 ] + all[ 4 ] ), 0.5 * ( all[ 2 ] + all[ 5 ] ) ];
		const R = 0.5 * Math.hypot( ...ext );
		this._sceneBounds = { centre: ctr, radius: Math.max( R, 1e-3 ), min: all.slice( 0, 3 ), max: all.slice( 3 ) };
		if ( ! active.length ) { this.tracer.setInstances( buildTLAS( [] ), [] ); this._slotPart = []; this._pickScene = null; return; }

		const tlas = buildTLAS( active.map( ( a ) => a.b ) );
		const inst = [];
		this._slotPart = [];
		const pick = { tlas, instances: [] };
		for ( let s = 0; s < tlas.order.length; s ++ ) {

			const a = active[ tlas.order[ s ] ];
			const w2o = invert3x4( a.o2w );
			const b = partBounds( parts[ a.i ] );
			inst.push( { o2w: a.o2w, w2o, nodeBase: this._offsets[ a.i ].nodeBase, triBase: this._offsets[ a.i ].triBase, mat: a.i, bmin: b.slice( 0, 3 ), bmax: b.slice( 3 ) } );
			this._slotPart.push( a.i );
			pick.instances.push( { blas: this._blases[ a.i ], w2o, o2w: a.o2w } );

		}

		this._pickScene = pick;
		this.tracer.setInstances( tlas, inst );
		this._applyHighlight();
		this._sceneDirty = true;
		this._convergedFired = false;
		if ( this.sectionOn ) this._updateSection();
		this._kick();

	}

	_updateSection() {

		const sb = this._sceneBounds;
		if ( ! sb ) return;
		const a = [ 0, 0, 0 ]; a[ this.stackAxis ?? 1 ] = 1;
		const n = a[ 2 ] === 1 ? [ 1, 0, 0 ] : [ 0, 0, 1 ];
		this._section = [ n[ 0 ], n[ 1 ], n[ 2 ], n[ 0 ] * sb.centre[ 0 ] + n[ 1 ] * sb.centre[ 1 ] + n[ 2 ] * sb.centre[ 2 ] ];

	}

	setMaterialsDirty() {

		if ( ! this._parts.length ) return;
		const out = new Float32Array( this._parts.length * MAT_STRIDE );
		const layer = this.model && this.model.spec && this.model.spec.print && this.model.spec.print.layerHeight;
		this._parts.forEach( ( p, i ) => packMaterial( out, i * MAT_STRIDE, p, this.mode, this.overrides[ this.mode ].get( p.id ) || null, { layerHeight: layer || 0.0002 } ) );
		this.tracer.setMaterials( out );
		this._sceneDirty = true;
		this._convergedFired = false;
		this._kick();

	}

	// ---------------- public state ----------------

	setExplode( t ) { this.explode = Math.max( 0, Math.min( 1, t ) ); this._rebuild(); }
	isolate( partId ) { this.isolated = partId || null; this._rebuild(); }
	setSection( on ) { this.sectionOn = !! on; if ( on ) this._updateSection(); this._sceneDirty = true; this._convergedFired = false; this._kick(); }
	setMode( mode ) { this.mode = mode === 'printed' ? 'printed' : 'finished'; this.setMaterialsDirty(); }
	setLayout( layout ) { this.layout = layout; this._rebuild(); this.frameModel(); }

	/** @param {string} partId @param {number[]|string} rgb sRGB, 0..1 or 0..255, or '#rrggbb' */
	setPartColor( partId, rgb ) {

		const o = this.overrides[ this.mode ].get( partId ) || {};
		o.base = toLinear( rgb );
		this.overrides[ this.mode ].set( partId, o );
		this.setMaterialsDirty();

	}

	/** finished mode editing: { metal, rough, coat, coatRough, heat, weave, sss } */
	setPartMaterial( partId, fields ) {

		const o = { ...( this.overrides[ this.mode ].get( partId ) || {} ), ...fields };
		this.overrides[ this.mode ].set( partId, o );
		this.setMaterialsDirty();

	}

	/** @param {string[]} partIds */
	highlight( partIds ) { this.highlighted = new Set( partIds || [] ); this._applyHighlight(); this._convergedFired = false; this._kick(); }

	_applyHighlight() {

		const slots = [];
		this._slotPart.forEach( ( pi, s ) => { if ( this.highlighted.has( this._parts[ pi ].id ) ) slots.push( s ); } );
		this.tracer.setHighlightSlots( slots );

	}

	/** station values: metres from the nose tip, aft positive ( null hides ) */
	setMarkers( { cg = null, cp = null } = {} ) { this.markers = { cg, cp }; this._kick(); }

	/** @param {string} partId @param {ArrayLike<number>} mat4 column-major part-to-world, replaces the layout matrix */
	setPartTransform( partId, mat4 ) {

		if ( mat4 ) this.user.set( partId, new Float32Array( mat4 ) ); else this.user.delete( partId );
		this._rebuild();

	}

	setExposure( e ) { this.grade.exposure = e; this._kick( true ); }
	setTonemap( name ) { this.grade.tonemap = name === 'aces' ? 1 : ( name === 'none' ? 2 : 0 ); this._kick( true ); }
	setEnvironmentRotation( rad ) { this.grade.envRotation = rad; this._sceneDirty = true; this._convergedFired = false; this._kick(); }

	frameModel() {

		if ( ! this._sceneBounds ) return;
		this.cam.frameBox( this._sceneBounds.min, this._sceneBounds.max, this.outW / this.outH );
		this._kick();

	}

	/** part id under each of the last frame's pixels according to the GPU id buffer ( slot + 1 ), for tests */
	async readIds() {

		const g = await this.tracer.readGuides();
		const W = this.tracer.W, H = this.tracer.H;
		return { width: W, height: H, at: ( x, y ) => { const id = g.u[ ( y * W + x ) * 4 + 3 ]; return id ? this._parts[ this._slotPart[ id - 1 ] ].id : null; } };

	}

	/** CSS pixel position on the canvas to a part id, or null */
	pick( x, y ) {

		if ( ! this._pickScene ) return null;
		const r = this.canvas.getBoundingClientRect();
		const w = r.width || this.canvas.width, h = r.height || this.canvas.height;
		const nx = ( x / w ) * 2 - 1, ny = 1 - ( y / h ) * 2;
		const { o, d } = this.cam.ray( nx, ny, w / h );
		let clip = null;
		if ( this.sectionOn && this._section ) { const s = this._section; clip = ( px, py, pz ) => s[ 0 ] * px + s[ 1 ] * py + s[ 2 ] * pz <= s[ 3 ]; }
		const hit = intersectScene( this._pickScene, o[ 0 ], o[ 1 ], o[ 2 ], d[ 0 ], d[ 1 ], d[ 2 ], Infinity, clip );
		return hit ? this._parts[ this._slotPart[ hit.slot ] ].id : null;

	}

	resize() {

		const dpr = Math.min( window.devicePixelRatio || 1, 2 );
		let w = Math.max( 1, Math.round( ( this.canvas.clientWidth || this.canvas.width ) * dpr ) );
		let h = Math.max( 1, Math.round( ( this.canvas.clientHeight || this.canvas.height ) * dpr ) );
		const px = w * h;
		if ( px > this.maxPixels ) { const k = Math.sqrt( this.maxPixels / px ); w = Math.floor( w * k ); h = Math.floor( h * k ); }
		if ( this.canvas.width !== w || this.canvas.height !== h ) { this.canvas.width = w; this.canvas.height = h; }
		this.outW = w; this.outH = h;
		if ( this.tracer ) this.tracer.resize( w, h );
		this._sceneDirty = true;
		this._convergedFired = false;
		this._kick();

	}

	// ---------------- loop ----------------

	start() { if ( this._running ) return; this._running = true; this._lastT = performance.now(); const tick = ( t ) => { if ( ! this._running ) return; this._raf = requestAnimationFrame( tick ); this._frame( t ); }; this._raf = requestAnimationFrame( tick ); }
	stop() { this._running = false; cancelAnimationFrame( this._raf ); }

	/** wake the loop after a change; `gradeOnly` keeps the accumulation ( exposure and tonemap are applied at display ) */
	_kick( gradeOnly = false ) {

		this._idle = false;
		if ( gradeOnly ) this._displayDirty = true;

	}

	_camKey() { const b = this.cam; return [ ...b.target, b.yaw, b.pitch, b.dist, this.outW, this.outH ].map( ( v ) => v.toFixed( 5 ) ).join( ',' ); }

	_sceneParams() {

		const sb = this._sceneBounds;
		const up = this.envInfo.upRadiance;
		const gA = this.studio.groundAlbedo;
		const bd = up.map( ( v ) => v * gA * this.grade.envIntensity * this.studio.backdropGain );
		return { centre: sb.centre, radius: sb.radius, groundY: this._groundY, groundAlbedo: gA, backdrop: bd, section: this.sectionOn ? this._section : null, fadeStart: 2.2, fadeEnd: 6.5 };

	}

	_markerPx() {

		const out = [];
		const sb = this._sceneBounds;
		const len = this.model && this.model.spec && this.model.spec.length;
		const show = this.layout !== 'display' && len;
		const aspect = this.outW / this.outH;
		[ [ this.markers.cg, 0 ], [ this.markers.cp, 1 ] ].forEach( ( [ s, type ] ) => {

			if ( s == null || ! show || ! sb ) { out.push( [ 0, 0, 0, type ] ); return; }
			const p = this.cam.project( [ 0, len - s + ( this.explode * 0 ), 0 ], aspect );
			if ( ! p ) { out.push( [ 0, 0, 0, type ] ); return; }
			out.push( [ ( p[ 0 ] * 0.5 + 0.5 ) * this.outW, ( 0.5 - p[ 1 ] * 0.5 ) * this.outH, 1, type ] );

		} );
		return out;

	}

	_opts( { motion, spp, denoise, target, width, height } ) {

		return {
			camera: { ...this.cam.basis(), aspect: this.outW / this.outH },
			width, height, spp, motion, denoise,
			scene: this._sceneParams(),
			grade: { ...this.grade, denoiseSigma: this.quality.denoiseSigma },
			target,
			display: { outW: this.outW, outH: this.outH, time: ( performance.now() - this._t0 ) / 1000, markers: this._markerPx(), markerRadius: Math.max( 8, Math.round( this.outH / 90 ) ), rimWidth: Math.max( 1.5, this.outH / 540 ) },
		};

	}

	_denoiseWeight( spp ) { const t = Math.max( 0, Math.min( 1, ( spp - 4 ) / 124 ) ); return 1 - t * t * ( 3 - 2 * t ); }

	_frame( now ) {

		if ( ! this.tracer || ! this._sceneBounds || ! this.tracer.env ) return;
		if ( this._inflight ) return;
		const dt = Math.min( ( now - this._lastT ) / 1000, 0.1 );
		this._lastT = now;
		const moved = this.cam.update( dt );
		const key = this._camKey();
		const camChanged = moved || key !== this._lastKey;
		this._lastKey = key;
		if ( camChanged ) this._lastMove = now;
		const moving = now - this._lastMove < 160;
		if ( this._idle && ! camChanged && ! this._sceneDirty && ! this._displayDirty && ! this.highlighted.size ) return;
		const tr = this.tracer;
		if ( camChanged || this._sceneDirty ) { tr.resetAccumulation(); this._sceneDirty = false; this._convergedFired = false; }
		this._displayDirty = false;
		this._idle = false;
		const view = this.context.getCurrentTexture().createView();
		let o;
		if ( moving ) {

			const s = this._scale;
			const w = Math.max( 64, Math.round( this.outW * s ) ), h = Math.max( 64, Math.round( this.outH * s ) );
			o = this._opts( { motion: true, spp: this.quality.motionSpp, denoise: 1, target: view, width: w, height: h } );
			tr.resetAccumulation();

		} else if ( tr.sampleCount >= this.targetSpp ) {

			o = this._opts( { motion: false, spp: 0, denoise: 0, target: view, width: this.outW, height: this.outH } );
			if ( ! this._convergedFired ) { this._convergedFired = true; this.stats.spp = tr.sampleCount; this.emit( 'converged', tr.sampleCount ); }
			if ( ! this.highlighted.size ) this._idle = true;

		} else {

			const spp = Math.max( 1, Math.min( this.targetSpp - tr.sampleCount, this._sppPerFrame ) );
			o = this._opts( { motion: false, spp, denoise: this._denoiseWeight( tr.sampleCount + spp ), target: view, width: this.outW, height: this.outH } );

		}

		const t0 = performance.now();
		this._inflight = true;
		if ( ! tr.render( o ) ) { this._inflight = false; return; }
		tr.idle().then( () => {

			const ms = performance.now() - t0;
			this._inflight = false;
			if ( o.spp > 0 ) {

				if ( moving ) {

					this.stats.motionMs = this.stats.motionMs ? this.stats.motionMs * 0.7 + ms * 0.3 : ms;
					// resolution follows the 28 ms budget so interaction stays smooth on any device
					if ( ms > 28 ) this._scale = Math.max( 0.2, this._scale * 0.92 );
					else if ( ms < 18 ) this._scale = Math.min( 1, this._scale * 1.04 );

				} else {

					this.stats.frameMs = ms;
					this._msPerSpp = Math.max( 0.5, ms / o.spp );
					this._sppPerFrame = Math.max( 1, Math.min( 64, Math.floor( 22 / this._msPerSpp ) ) );
					this.stats.spp = tr.sampleCount;

				}

				this.emit( 'frame', { ms, spp: tr.sampleCount, moving } );

			}

		} );

	}

	// ---------------- synchronous stepping ( tests, thumbnails ) ----------------

	/**
	 * Render frames now and wait for the GPU. Stops the animation loop. Returns the GPU wall time of the last frame in ms.
	 * @param {{ frames?: number, spp?: number, motion?: boolean, scale?: number, target?: GPUTextureView|null }} [o]
	 */
	async step( { frames = 1, spp = 1, motion = false, scale = 1, target = undefined, reset = false } = {} ) {

		this.stop();
		while ( this._inflight ) await new Promise( ( r ) => setTimeout( r, 1 ) );
		const tr = this.tracer;
		if ( reset || this._sceneDirty ) { tr.resetAccumulation(); this._sceneDirty = false; }
		let ms = 0;
		for ( let i = 0; i < frames; i ++ ) {

			const view = target === undefined ? this.context.getCurrentTexture().createView() : target;
			const w = Math.max( 16, Math.round( this.outW * scale ) ), h = Math.max( 16, Math.round( this.outH * scale ) );
			const o = this._opts( { motion, spp, denoise: motion ? 1 : this._denoiseWeight( tr.sampleCount + spp ), target: view, width: w, height: h } );
			const t0 = performance.now();
			if ( ! tr.render( o ) ) throw new Error( 'hangar: render not ready' );
			await tr.idle();
			ms = performance.now() - t0;

		}

		this.stats.spp = tr.sampleCount;
		if ( tr.sampleCount >= this.targetSpp && ! this._convergedFired ) { this._convergedFired = true; this.emit( 'converged', tr.sampleCount ); }
		return ms;

	}

	/** Render to the screen until `spp` samples have accumulated ( chunks sized to ~40 ms ). */
	async accumulate( spp, { chunk = 0 } = {} ) {

		const tr = this.tracer;
		tr.resetAccumulation();
		this._sceneDirty = false;
		let per = chunk || 1, ms = 0;
		while ( tr.sampleCount < spp ) {

			const n = Math.min( per, spp - tr.sampleCount );
			ms = await this.step( { frames: 1, spp: n } );
			if ( ! chunk ) per = Math.max( 1, Math.min( 64, Math.floor( per * 40 / Math.max( ms, 1 ) ) ) );

		}

		return tr.sampleCount;

	}

	/** RGBA8 pixels of the current display ( no tracing ) */
	async capture() {

		const d = GPU.device, W = this.outW, H = this.outH;
		const tex = d.createTexture( { size: [ W, H ], format: this.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC } );
		const tr = this.tracer;
		const o = this._opts( { motion: false, spp: 0, denoise: tr.sampleCount < 128 ? this._denoiseWeight( tr.sampleCount ) : 0, target: tex.createView(), width: tr.W || W, height: tr.H || H } );
		tr.render( o );
		const bpr = Math.ceil( W * 4 / 256 ) * 256;
		const buf = d.createBuffer( { size: bpr * H, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST } );
		const enc = d.createCommandEncoder();
		enc.copyTextureToBuffer( { texture: tex }, { buffer: buf, bytesPerRow: bpr }, [ W, H ] );
		d.queue.submit( [ enc.finish() ] );
		await buf.mapAsync( GPUMapMode.READ );
		const src = new Uint8Array( buf.getMappedRange() );
		const out = new Uint8ClampedArray( W * H * 4 );
		const bgra = this.format.startsWith( 'bgra' );
		for ( let y = 0; y < H; y ++ ) for ( let x = 0; x < W; x ++ ) {

			const s = y * bpr + x * 4, t = ( y * W + x ) * 4;
			out[ t ] = src[ s + ( bgra ? 2 : 0 ) ]; out[ t + 1 ] = src[ s + 1 ]; out[ t + 2 ] = src[ s + ( bgra ? 0 : 2 ) ]; out[ t + 3 ] = 255;

		}

		buf.unmap(); buf.destroy(); tex.destroy();
		return { width: W, height: H, data: out };

	}

	dispose() {

		this.stop();
		if ( this._disposeInput ) this._disposeInput();
		if ( this._ro ) this._ro.disconnect();
		this.blas.dispose();
		if ( this.tracer ) this.tracer.dispose();
		this.listeners.clear();

	}

}
