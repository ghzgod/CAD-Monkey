// The slicer viewport: a crisp rasterised view of the imported rocket, like the Prepare tab of a slicer.
// Raw WebGPU on the engine's device. 4x MSAA forward pass, screen space edge lines, outlines, no temporal accumulation:
// two frames at one camera are identical. A drop-in for the Hangar API the UI uses.
import { GPU } from '../engine/gpu/GPU.js';
import { defaultFinished, defaultFilament } from '../hangar/materials.js';
import { PART_WGSL, PLATE_WGSL, POST_WGSL } from './shaders.js';
import { SlicerCamera, attachCameraInput } from './camera.js';
import { I4, mul4, rotateAbout4, invertAffine, transformBox, EMPTY_BOX, unionBox, localBounds, hexToLinear } from './mat.js';
import { castRay } from './picking.js';
import { fixMesh } from './shapes.js';
import { clusterMotorsMesh } from '../import/cluster.js';
import { Callout, SEVERITY, freeRect } from './callout.js';

const FRAME_FLOATS = 84, PART_FLOATS = 28;
const BG = { dark: [ '#2A2E34', '#1B1E22' ], light: [ '#E9EBEE', '#CDD1D6' ] };
const srgb = ( hex ) => { const h = hex.replace( '#', '' ); return [ parseInt( h.slice( 0, 2 ), 16 ) / 255, parseInt( h.slice( 2, 4 ), 16 ) / 255, parseInt( h.slice( 4, 6 ), 16 ) / 255 ]; };
const easeOut = ( t ) => 1 - Math.pow( 1 - t, 3 );
const GHOST_ALPHA = 0.25;
const FIX_COLOUR = hexToLinear( '#FF5B1F' );

export class SlicerView {

	constructor( canvas, { autoStart = true, maxPixels = 3840 * 2160 } = {} ) {

		this.canvas = canvas;
		this.autoStart = autoStart;
		this.maxPixels = maxPixels;
		this.listeners = new Map();
		this.cam = new SlicerCamera();
		this.model = null;
		this.layout = 'display';
		this.mode = 'finished';
		this.explode = 0;
		this.isolated = null;
		this.sectionOn = false;
		this.highlighted = new Set();
		this.selected = null;
		this.hover = null;
		this.markers = { cg: null, cp: null };
		this.user = new Map();
		this.overrides = { printed: new Map(), finished: new Map() };
		this.stats = { frameMs: 0, triangles: 0, gpuBytes: 0, buildMs: 0 };
		this.focus = null;
		this._focusT = 1;
		this._parts = [];
		this._slotPart = [];
		this._ent = [];
		this._geo = new Map();
		this._shift = [ 0, 0, 0 ];
		this._plate = { half: 0.128, y: 0 };
		this._sceneBounds = null;
		this._filament = null;
		this._running = false;
		this._dirty = true;
		this._partsDirty = true;
		this._lastT = 0;
		this._raf = 0;
		this._cleanups = [];
		this.dpr = 1;
		this.callout = null;

	}

	// ---------------- events ----------------

	on( type, fn ) { if ( ! this.listeners.has( type ) ) this.listeners.set( type, new Set() ); this.listeners.get( type ).add( fn ); return () => this.off( type, fn ); }
	off( type, fn ) { this.listeners.get( type )?.delete( fn ); }
	emit( type, detail ) { for ( const fn of this.listeners.get( type ) || [] ) fn( detail ); }

	// ---------------- init ----------------

	async init() {

		if ( ! GPU.device ) await GPU.init( { canvas: this.canvas } );
		else if ( ! GPU.context ) { GPU.canvas = this.canvas; GPU.context = this.canvas.getContext( 'webgpu' ); GPU.format = navigator.gpu.getPreferredCanvasFormat(); }
		const d = this.device = GPU.device;
		this.context = this.canvas.getContext( 'webgpu' );
		this.format = GPU.format || navigator.gpu.getPreferredCanvasFormat();
		this.context.configure( { device: d, format: this.format, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC } );
		this.frameBuf = d.createBuffer( { size: FRAME_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST } );
		this.frameData = new Float32Array( FRAME_FLOATS );
		this._partCap = 0;
		this._growParts( 64 );
		this.bgl0 = d.createBindGroupLayout( { entries: [
			{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
			{ binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } } ] } );
		this.bgl1 = d.createBindGroupLayout( { entries: [ 0, 1, 2 ].map( ( binding ) => ( { binding, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } } ) ) } );
		this.layout0 = d.createPipelineLayout( { bindGroupLayouts: [ this.bgl0 ] } );
		this.layoutPost = d.createPipelineLayout( { bindGroupLayouts: [ this.bgl0, this.bgl1 ] } );
		this.modPart = d.createShaderModule( { code: PART_WGSL } );
		this.modPlate = d.createShaderModule( { code: PLATE_WGSL } );
		this.modPost = d.createShaderModule( { code: POST_WGSL } );
		this._pipes = new Map();
		this._bindParts();
		const mq = typeof matchMedia === 'function' ? matchMedia( '(prefers-reduced-motion: reduce)' ) : null;
		this.cam.reducedMotion = !! ( mq && mq.matches );
		// the app asks for "frame the model in the free area" through cam.frame( centre, radius, margin ): answer with the panel aware fit
		this.cam.frame = () => this.frameModel();
		this.callout = new Callout( { onClose: () => this.clearFocus(), onFix: ( e ) => this.emit( 'fix', e ) } );
		this._loadFilaments();
		this.resize();
		this._wire();
		if ( this.autoStart ) this.start();
		return this;

	}

	async _loadFilaments() {

		try {

			const r = await fetch( import.meta.env.BASE_URL + 'data/filaments.json' );
			const j = await r.json();
			this.filaments = ( j.materials || j ).reduce( ( m, f ) => { if ( f.name && f.color ) m[ f.name ] = f.color; return m; }, {} );

		} catch ( _ ) { this.filaments = {}; }

	}

	/** the filament colour for "as printed" on parts the user has not coloured: a name from data/filaments.json, or a hex */
	setFilament( nameOrHex ) {

		const hex = nameOrHex && ( this.filaments && this.filaments[ nameOrHex ] || ( /^#/.test( nameOrHex ) ? nameOrHex : null ) );
		this._filament = hex ? hexToLinear( hex ) : null;
		this.setMaterialsDirty();

	}

	_wire() {

		const c = this.canvas;
		const aspect = () => this.outW / this.outH;
		const ndcOf = ( e ) => { const r = c.getBoundingClientRect(); return [ ( e.clientX - r.left ), ( e.clientY - r.top ) ]; };
		this._cleanups.push( attachCameraInput( c, this.cam, {
			onChange: () => { this._autoFrame = false; this._kick(); },
			aspect,
			onClick: ( e ) => {

				const [ x, y ] = ndcOf( e );
				const id = this.pick( x, y );
				this.emit( 'pick', { id, x, y } );
				if ( ! id && this.focus ) this.clearFocus();

			},
			onDouble: async ( e ) => {

				const [ x, y ] = ndcOf( e );
				const id = await this.pickAsync( x, y );
				if ( id ) this.frameParts( [ id ] );

			},
			onMove: ( e ) => this._hoverAt( e )
		} ) );
		const key = ( e ) => this._key( e );
		window.addEventListener( 'keydown', key );
		this._cleanups.push( () => window.removeEventListener( 'keydown', key ) );
		const over = ( e ) => { if ( ! this.model ) return; e.preventDefault(); e.stopPropagation(); };
		const drop = ( e ) => {

			if ( ! this.model ) return;
			e.preventDefault(); e.stopPropagation();
			const files = Array.from( e.dataTransfer ? e.dataTransfer.files : [] );
			if ( files.length ) this.emit( 'add', { files } );

		};
		c.addEventListener( 'dragover', over ); c.addEventListener( 'dragenter', over ); c.addEventListener( 'drop', drop );
		this._cleanups.push( () => { c.removeEventListener( 'dragover', over ); c.removeEventListener( 'dragenter', over ); c.removeEventListener( 'drop', drop ); } );
		if ( typeof ResizeObserver !== 'undefined' ) { const ro = new ResizeObserver( () => this.resize() ); ro.observe( c ); this._cleanups.push( () => ro.disconnect() ); }
		const mo = new MutationObserver( () => this._kick() );
		mo.observe( document.documentElement, { attributes: true, attributeFilter: [ 'data-theme' ] } );
		this._cleanups.push( () => mo.disconnect() );
		const rs = () => { if ( this.focus ) this._kick(); };
		window.addEventListener( 'resize', rs );
		this._cleanups.push( () => window.removeEventListener( 'resize', rs ) );

	}

	_key( e ) {

		if ( e.metaKey || e.ctrlKey || e.altKey ) return;
		const t = e.target;
		if ( t && ( /^(INPUT|TEXTAREA|SELECT)$/.test( t.tagName ) || t.isContentEditable ) ) return;
		if ( getComputedStyle( this.canvas ).visibility === 'hidden' ) return;
		const screen = document.body.dataset.screen;
		if ( screen && screen !== 'hangar' ) return;
		const k = e.key;
		if ( k >= '0' && k <= '3' ) { this.setView( + k ); e.preventDefault(); }
		else if ( k === 'f' || k === 'F' ) { this.frameModel(); e.preventDefault(); }
		else if ( ( k === 'Delete' || k === 'Backspace' ) && this.selected ) { this.emit( 'remove', { id: this.selected } ); e.preventDefault(); }
		else if ( k === 'Escape' && this.focus ) { this.clearFocus(); }

	}

	// ---------------- gpu resources ----------------

	_growParts( n ) {

		const d = this.device;
		if ( this._partCap >= n ) return;
		if ( this.partsBuf ) this.partsBuf.destroy();
		this._partCap = Math.max( n, this._partCap * 2 );
		this.partsBuf = d.createBuffer( { size: this._partCap * PART_FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST } );
		this.partsData = new Float32Array( this._partCap * PART_FLOATS );
		this._partsDirty = true;
		if ( this.bgl0 ) this._bindParts();

	}

	_bindParts() {

		this.bg0 = this.device.createBindGroup( { layout: this.bgl0, entries: [ { binding: 0, resource: { buffer: this.frameBuf } }, { binding: 1, resource: { buffer: this.partsBuf } } ] } );

	}

	_pipe( kind, section ) {

		const key = kind + ( section ? '+s' : '' );
		let p = this._pipes.get( key );
		if ( p ) return p;
		const d = this.device;
		const bufs = [ { arrayStride: 12, attributes: [ { shaderLocation: 0, offset: 0, format: 'float32x3' } ] }, { arrayStride: 12, attributes: [ { shaderLocation: 1, offset: 0, format: 'float32x3' } ] } ];
		const consts = { SECTION: section ? 1 : 0 };
		const vertex = { module: this.modPart, entryPoint: 'vs', buffers: bufs };
		const prim = { topology: 'triangle-list', cullMode: 'none' };
		const premul = { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' } };
		const maxb = { color: { srcFactor: 'one', dstFactor: 'one', operation: 'max' }, alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'max' } };
		if ( kind === 'opaque' ) p = d.createRenderPipeline( { layout: this.layout0, vertex, primitive: prim, multisample: { count: 4 },
			fragment: { module: this.modPart, entryPoint: 'fs', constants: consts, targets: [ { format: 'rgba8unorm' }, { format: 'rgba16float' } ] },
			depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' } } );
		else if ( kind === 'ghost' ) p = d.createRenderPipeline( { layout: this.layout0, vertex, primitive: prim, multisample: { count: 4 },
			fragment: { module: this.modPart, entryPoint: 'fsGhost', constants: consts, targets: [ { format: 'rgba8unorm', blend: premul }, { format: 'rgba16float', writeMask: 0 } ] },
			depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater' } } );
		else if ( kind === 'mask' ) p = d.createRenderPipeline( { layout: this.layout0, vertex, primitive: prim,
			fragment: { module: this.modPart, entryPoint: 'fsMask', constants: consts, targets: [ { format: 'rgba8unorm', blend: maxb } ] } } );
		else if ( kind === 'id' ) p = d.createRenderPipeline( { layout: this.layout0, vertex, primitive: prim,
			fragment: { module: this.modPart, entryPoint: 'fsId', constants: consts, targets: [ { format: 'r32uint' } ] },
			depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' } } );
		else if ( kind === 'plate' ) p = d.createRenderPipeline( { layout: this.layout0, vertex: { module: this.modPlate, entryPoint: 'vs' }, primitive: { topology: 'triangle-list', cullMode: 'none' }, multisample: { count: 4 },
			fragment: { module: this.modPlate, entryPoint: 'fs', targets: [ { format: 'rgba8unorm' }, { format: 'rgba16float' } ] },
			depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' } } );
		else p = d.createRenderPipeline( { layout: this.layoutPost, vertex: { module: this.modPost, entryPoint: 'vs' }, fragment: { module: this.modPost, entryPoint: 'fs', targets: [ { format: this.format } ] } } );
		this._pipes.set( key, p );
		return p;

	}

	_geoFor( part ) {

		let g = this._geo.get( part.positions );
		if ( g ) { g.used = true; return g; }
		const d = this.device;
		const up = ( arr, usage ) => {

			const b = d.createBuffer( { size: Math.max( 16, Math.ceil( arr.byteLength / 4 ) * 4 ), usage: usage | GPUBufferUsage.COPY_DST, mappedAtCreation: true } );
			new arr.constructor( b.getMappedRange() ).set( arr );
			b.unmap();
			return b;

		};

		let idx = part.indices;
		if ( ! idx ) { idx = new Uint32Array( part.positions.length / 3 ); for ( let i = 0; i < idx.length; i ++ ) idx[ i ] = i; }
		else if ( ! ( idx instanceof Uint32Array ) ) idx = Uint32Array.from( idx );
		const nor = part.normals && part.normals.length === part.positions.length ? part.normals : new Float32Array( part.positions.length ).fill( 0.57735 );
		g = { pos: up( part.positions, GPUBufferUsage.VERTEX ), nor: up( nor, GPUBufferUsage.VERTEX ), idx: up( idx, GPUBufferUsage.INDEX ), count: idx.length, used: true, bytes: part.positions.byteLength + nor.byteLength + idx.byteLength };
		this._geo.set( part.positions, g );
		return g;

	}

	_sweepGeo() {

		for ( const [ k, g ] of this._geo ) { if ( ! g.used ) { g.pos.destroy(); g.nor.destroy(); g.idx.destroy(); this._geo.delete( k ); } }
		for ( const g of this._geo.values() ) g.used = false;

	}

	_targets() {

		const d = this.device, W = this.outW, H = this.outH;
		if ( this._tex && this._tex.W === W && this._tex.H === H ) return;
		if ( this._tex ) for ( const k of [ 'msc', 'msn', 'dep', 'col', 'nd', 'mask', 'idTex', 'idDep' ] ) this._tex[ k ]?.destroy();
		const RA = GPUTextureUsage.RENDER_ATTACHMENT, TB = GPUTextureUsage.TEXTURE_BINDING;
		const t = { W, H };
		t.msc = d.createTexture( { size: [ W, H ], format: 'rgba8unorm', sampleCount: 4, usage: RA } );
		t.msn = d.createTexture( { size: [ W, H ], format: 'rgba16float', sampleCount: 4, usage: RA } );
		t.dep = d.createTexture( { size: [ W, H ], format: 'depth32float', sampleCount: 4, usage: RA } );
		t.col = d.createTexture( { size: [ W, H ], format: 'rgba8unorm', usage: RA | TB } );
		t.nd = d.createTexture( { size: [ W, H ], format: 'rgba16float', usage: RA | TB } );
		t.mask = d.createTexture( { size: [ W, H ], format: 'rgba8unorm', usage: RA | TB } );
		this._tex = t;
		this.bg1 = d.createBindGroup( { layout: this.bgl1, entries: [ t.col, t.nd, t.mask ].map( ( x, binding ) => ( { binding, resource: x.createView() } ) ) } );
		this._views = { msc: t.msc.createView(), msn: t.msn.createView(), dep: t.dep.createView(), col: t.col.createView(), nd: t.nd.createView(), mask: t.mask.createView() };
		this._idReady = false;

	}

	resize() {

		if ( ! this.device ) return;
		const dpr = Math.min( window.devicePixelRatio || 1, 2 );
		let w = Math.max( 1, Math.round( ( this.canvas.clientWidth || this.canvas.width ) * dpr ) );
		let h = Math.max( 1, Math.round( ( this.canvas.clientHeight || this.canvas.height ) * dpr ) );
		const px = w * h;
		if ( px > this.maxPixels ) { const k = Math.sqrt( this.maxPixels / px ); w = Math.floor( w * k ); h = Math.floor( h * k ); }
		if ( this.canvas.width !== w || this.canvas.height !== h ) { this.canvas.width = w; this.canvas.height = h; }
		this.outW = w; this.outH = h;
		this.dpr = w / Math.max( 1, this.canvas.clientWidth || w );
		this._targets();
		const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
		const changed = cw !== this._cssW || ch !== this._cssH;
		this._cssW = cw; this._cssH = ch;
		if ( changed && this._sceneBounds && ! this.focus && ! this.cam.dragging ) this.frameModel();
		this._kick();

	}

	// ---------------- model and layout ----------------

	async setModel( model, { layout = 'display' } = {} ) {

		this._dropFocus( true );
		this.model = model;
		this.layout = layout;
		this.user.clear(); this.isolated = null; this.highlighted.clear(); this.selected = null; this.hover = null;
		this._loadParts( true );

	}

	/** a virtual part drawn with the rocket ( the motor case sticking out of a short mount ), or null; the view and edits stay */
	async setExtraPart( part ) {

		if ( ( part || null ) === ( this._extra || null ) ) return;
		this._extra = part || null;
		if ( this.model ) this._loadParts( false );

	}

	_loadParts( frame ) {

		const model = this.model;
		const ignored = new Set( model.ignored || [] );
		this._parts = model.parts.filter( ( p ) => ! ignored.has( p.id ) );
		if ( this._extra ) this._parts.push( this._extra );
		this._partById = new Map( this._parts.map( ( p, i ) => [ p.id, i ] ) );
		// the model's own paint job is its finished colour until she recolours the part
		for ( const p of this._parts ) if ( p.meta && p.meta.paint && ! this.overrides.finished.has( p.id ) ) this.overrides.finished.set( p.id, { base: hexToLinear( p.meta.paint ) } );
		const t0 = performance.now();
		let tri = 0, bytes = 0;
		for ( const p of this._parts ) { const g = this._geoFor( p ); tri += g.count / 3; bytes += g.bytes; }
		this._sweepGeo();
		this._growParts( this._parts.length + 2 );
		this.stats = { ...this.stats, triangles: tri, gpuBytes: bytes, buildMs: performance.now() - t0 };
		this._rebuild();
		this.setMaterialsDirty();
		if ( frame ) { this.frameModel(); this.emit( 'ready', { ...this.stats } ); }

	}

	_layoutMatrix( part ) {

		if ( this.layout === 'display' ) return part.display;
		if ( this.layout === 'assembled' ) return part.assembled;
		const h = part.flight && part.flight.hinge;
		if ( h ) return mul4( rotateAbout4( h.pivot, h.axis, h.deployed - h.stowed ), part.assembled );
		return part.assembled;

	}

	_baseMatrix( part ) { return this.user.get( part.id ) || this._layoutMatrix( part ); }

	_isPresent( p ) { return ! ( ( p.meta && p.meta.virtual && this.layout === 'display' ) ||  this.layout === 'flight' && ( ( p.flight && p.flight.removed ) || ( this._ownMountGone && ( p.role === 'mount' || ( p.meta && p.meta.placeKind === 'mount-ring' ) ) ) ) ); }

	_isActive( p ) { return this._isPresent( p ) && ( this.isolated === null || p.id === this.isolated ); }

	_rebuild() {

		const parts = this._parts, n = parts.length;
		if ( ! n ) { this._ent = []; this._slotPart = []; this._sceneBounds = null; this._kick(); return; }
		const lb = parts.map( localBounds );
		const base = parts.map( ( p ) => this._baseMatrix( p ) );
		const lay = parts.map( ( p ) => this._layoutMatrix( p ) );
		const present = parts.map( ( p ) => this._isPresent( p ) );
		const wb = parts.map( ( p, i ) => transformBox( base[ i ], lb[ i ] ) );
		const wl = parts.map( ( p, i ) => transformBox( lay[ i ], lb[ i ] ) );
		const all = EMPTY_BOX(), allL = EMPTY_BOX();
		for ( let i = 0; i < n; i ++ ) if ( present[ i ] ) { unionBox( all, wb[ i ] ); unionBox( allL, wl[ i ] ); }
		if ( ! isFinite( all[ 0 ] ) ) return;
		const ext = [ all[ 3 ] - all[ 0 ], all[ 4 ] - all[ 1 ], all[ 5 ] - all[ 2 ] ];
		const extL = [ allL[ 3 ] - allL[ 0 ], allL[ 4 ] - allL[ 1 ], allL[ 5 ] - allL[ 2 ] ];
		const axis = this.layout === 'display' ? ( ext[ 0 ] >= ext[ 1 ] && ext[ 0 ] >= ext[ 2 ] ? 0 : ( ext[ 1 ] >= ext[ 2 ] ? 1 : 2 ) ) : 1;
		this.stackAxis = axis;
		// the shift that rests the lowest present part on the plate and centres the footprint ( layout matrices only, so nudging a part moves nothing else )
		const sx = this.layout === 'display' ? - 0.5 * ( allL[ 0 ] + allL[ 3 ] ) : 0;
		const sz = this.layout === 'display' ? - 0.5 * ( allL[ 2 ] + allL[ 5 ] ) : 0;
		const sy = - allL[ 1 ];
		this._shift = [ sx, sy, sz ];
		const foot = Math.max( extL[ 0 ], extL[ 2 ] );
		const side = Math.max( 0.256, Math.ceil( foot / 0.256 - 1e-9 ) * 0.256 );
		const cs = wb.map( ( b ) => 0.5 * ( b[ axis ] + b[ 3 + axis ] ) );
		const cmin = Math.min( ...cs.filter( ( _, i ) => present[ i ] ) );
		// the focus pull-apart: parts on the nose side of the joint go up, the rest go down
		const F = this.focus, L = this.model && this.model.spec ? this.model.spec.length : 0;
		const pull = F && F.joint ? F.gap * easeOut( this._focusT ) : 0;
		this._plate = { half: side / 2, y: - pull };
		const ent = [], slot = [], bounds = EMPTY_BOX();
		for ( let i = 0; i < n; i ++ ) {

			const m = new Float32Array( base[ i ] );
			m[ 12 + axis ] += ( cs[ i ] - cmin ) * this.explode * 0.9;
			m[ 12 ] += sx; m[ 13 ] += sy; m[ 14 ] += sz;
			if ( pull ) { const st = L - 0.5 * ( wl[ i ][ 1 ] + wl[ i ][ 4 ] ); m[ 13 ] += st < F.jointS ? pull : - pull; }
			const box = transformBox( m, lb[ i ] );
			const active = present[ i ] && this._isActive( parts[ i ] );
			if ( present[ i ] ) unionBox( bounds, box );
			ent.push( { index: i, part: parts[ i ], world: m, inv: invertAffine( m ), box, active, ghost: false, geo: null } );
			if ( active ) slot.push( i );

		}

		this._ent = ent;
		this._slotPart = slot;
		const c = [ ( bounds[ 0 ] + bounds[ 3 ] ) / 2, ( bounds[ 1 ] + bounds[ 4 ] ) / 2, ( bounds[ 2 ] + bounds[ 5 ] ) / 2 ];
		this._sceneBounds = { centre: c, radius: Math.max( 0.5 * Math.hypot( bounds[ 3 ] - bounds[ 0 ], bounds[ 4 ] - bounds[ 1 ], bounds[ 5 ] - bounds[ 2 ] ), 1e-3 ), min: bounds.slice( 0, 3 ), max: bounds.slice( 3 ) };
		this._updateSection();
		this._buildVirtual();
		this._buildApplied();
		this._partsDirty = true;
		this._kick();

	}

	sceneBounds() { return this._sceneBounds; }

	_updateSection() {

		const sb = this._sceneBounds;
		if ( ! sb ) return;
		const n = ( this.stackAxis ?? 1 ) === 2 ? [ 1, 0, 0 ] : [ 0, 0, 1 ];
		this._section = [ n[ 0 ], n[ 1 ], n[ 2 ], n[ 0 ] * sb.centre[ 0 ] + n[ 1 ] * sb.centre[ 1 ] + n[ 2 ] * sb.centre[ 2 ] ];

	}

	setExplode( t ) { this.explode = Math.max( 0, Math.min( 1, t ) ); this._rebuild(); }
	isolate( partId ) { this.isolated = partId || null; this._rebuild(); }
	setSection( on ) { this.sectionOn = !! on; if ( on ) this._updateSection(); this._kick(); }
	setMode( mode ) { this.mode = mode === 'printed' ? 'printed' : 'finished'; this.setMaterialsDirty(); }
	setLayout( layout ) { this._dropFocus( true ); this.layout = layout; this._rebuild(); this.frameModel(); }
	setMarkers( { cg = null, cp = null } = {} ) { this.markers = { cg, cp }; this._kick(); }
	setMaterialsDirty() { this._partsDirty = true; this._kick(); }
	setPartTransform( partId, mat4 ) { if ( mat4 ) this.user.set( partId, new Float32Array( mat4 ) ); else this.user.delete( partId ); this._rebuild(); }

	setPartColor( partId, rgb ) {

		const o = this.overrides[ this.mode ].get( partId ) || {};
		const lin = ( c ) => ( c <= 0.04045 ? c / 12.92 : Math.pow( ( c + 0.055 ) / 1.055, 2.4 ) );
		if ( typeof rgb === 'string' ) o.base = hexToLinear( rgb );
		else { const s = Math.max( rgb[ 0 ], rgb[ 1 ], rgb[ 2 ] ) > 1.0001 ? 255 : 1; o.base = [ lin( rgb[ 0 ] / s ), lin( rgb[ 1 ] / s ), lin( rgb[ 2 ] / s ) ]; }
		this.overrides[ this.mode ].set( partId, o );
		this.setMaterialsDirty();

	}

	setPartMaterial( partId, fields ) {

		this.overrides[ this.mode ].set( partId, { ...( this.overrides[ this.mode ].get( partId ) || {} ), ...fields } );
		this.setMaterialsDirty();

	}

	/**
	 * One id is the selection ( orange outline and tint ); several ids, or kind 'problem', are problem parts ( yellow );
	 * an empty list clears both, and ends a problem focus ( that is how a fix applied is seen ).
	 */
	highlight( partIds, kind = null ) {

		const ids = partIds || [];
		if ( ! ids.length ) { this.selected = null; this.highlighted = new Set(); if ( this.focus ) { this.clearFocus(); return; } }
		else if ( ids.length === 1 && kind !== 'problem' ) { this.selected = ids[ 0 ]; this.highlighted = new Set(); }
		else { this.selected = null; this.highlighted = new Set( ids ); }
		this._partsDirty = true;
		this._kick();

	}

	// ---------------- problem focus ----------------

	/** zoom to the part of the rocket a problem is about, pull the stack apart there, ghost the rest, show the fix */
	focusProblem( problem, model = this.model ) {

		const f = problem && problem.focus;
		const spec = model && model.spec;
		if ( ! f || ! spec || ! spec.length || model !== this.model ) { this.highlight( ( problem && problem.partIds ) || [], 'problem' ); return false; }
		const before = this.focus ? this.focus.before : { target: [ ...this.cam.target ], dist: this.cam.dist, yaw: this.cam.yaw, pitch: this.cam.pitch, w: this._cssW, h: this._cssH, layout: this.layout, auto: !! this._autoFrame };
		this._dropFocus( true );
		this._autoFrame = false;
		// on a phone the open sheet covers the rocket: fold it away through its own tab so the focus can be seen
		if ( innerWidth < 700 && document.body.dataset.sheet ) { const t = document.querySelector( '#phone-tabs button.on' ); if ( t ) t.click(); }
		const L = spec.length, d = 2 * spec.refRadius;
		const jointOn = f.joint !== null && f.joint !== undefined && isFinite( f.jointS );
		this._focusLayout = this.layout === 'display' ? 'display' : null;
		if ( this.layout === 'display' ) this.layout = 'assembled';
		const ids = new Set( f.partIds || [] );
		this.focus = { problem, ids, f, joint: jointOn, jointS: f.jointS, gap: 0.6 * d, colour: srgb( SEVERITY[ problem.severity ] || SEVERITY.warn ), virtual: null, L, d, before };
		this._focusT = this.cam.reducedMotion ? 1 : 0;
		this.selected = null; this.highlighted = new Set();
		this._rebuild();
		const anchorS = jointOn ? f.jointS : 0.5 * ( f.s0 + f.s1 );
		this.focus.anchor = [ this._shift[ 0 ], L - anchorS + this._shift[ 1 ], this._shift[ 2 ] ];
		const mid = [ this._shift[ 0 ], L - 0.5 * ( f.s0 + f.s1 ) + this._shift[ 1 ], this._shift[ 2 ] ]; // the camera centres the whole span, the callout points at the joint
		const span = Math.max( f.s1 - f.s0, 0.6 * d ) + ( jointOn ? 2 * this.focus.gap : 0 );
		const th = this.cam.tanHalf, aspect = this.outW / this.outH;
		const freeNow = freeRect(), phoneNow = innerWidth < 700;
		const share = phoneNow ? Math.min( 0.6, 0.95 * ( freeNow.y1 - freeNow.y0 - 140 ) / innerHeight ) : 0.6; // the sheet callout takes the bottom 140 px
		const dist = Math.max( span / share / ( 2 * th ), d * 1.4 );
		const pitch = Math.max( 0.08, Math.min( this.cam.pitch, 0.38 ) );
		const yaw = this.cam.yaw;
		// slide the target so the focus point lands in the free part of the viewport, clear of the panels and the callout
		const free = freeRect(), W = innerWidth, H = innerHeight;
		const phone = W < 700;
		const fx = phone ? W / 2 : free.x0 + ( free.x1 - free.x0 ) * 0.34;
		const fy = phone ? free.y0 + ( free.y1 - 140 - free.y0 ) * 0.5 : ( free.y0 + free.y1 ) / 2;
		const nx = fx / W * 2 - 1, ny = 1 - fy / H * 2;
		const tmp = new SlicerCamera(); tmp.yaw = yaw; tmp.pitch = pitch; tmp.dist = dist;
		const b = tmp.basis();
		const ox = nx * th * aspect * dist, oy = ny * th * dist;
		const a = mid;
		const target = [ a[ 0 ] - b.right[ 0 ] * ox - b.up[ 0 ] * oy, a[ 1 ] - b.right[ 1 ] * ox - b.up[ 1 ] * oy, a[ 2 ] - b.right[ 2 ] * ox - b.up[ 2 ] * oy ];
		this.cam._limits( this._sceneBounds.radius );
		this.cam.animateTo( { target, dist, yaw, pitch }, 450 );
		this.focus.pose = { target, dist, yaw, pitch };
		this.callout.show( problem, model.problems ? model.problems.indexOf( problem ) : - 1, model );
		this._kick();
		this.emit( 'focus', { problem } );
		return true;

	}

	_dropFocus( silent ) {

		if ( ! this.focus ) return;
		if ( this._focusLayout === 'display' ) this.layout = 'display';
		this._focusLayout = null;
		this.focus = null;
		this._focusT = 1;
		if ( this.callout ) this.callout.hide();
		this._virtual = null;
		if ( ! silent ) { this._rebuild(); this.emit( 'focusclear', {} ); }

	}

	/** end the focus and ease the camera back to where it was ( or re-frame when the window changed size meanwhile ) */
	clearFocus() {

		if ( ! this.focus ) return;
		const b = this.focus.before;
		this._dropFocus( false );
		this._partsDirty = true;
		if ( b.w === this._cssW && b.h === this._cssH ) { this.cam.animateTo( { target: b.target, dist: b.dist, yaw: b.yaw, pitch: b.pitch }, 450 ); this._autoFrame = b.auto; } else this.frameModel();
		this._kick();

	}

	/** an applied cluster mount in the Flight layout: the printed mount and its motor casings, drawn solid */
	_buildApplied() {

		const d = this.device;
		for ( const a of this._applied || [] ) { a.geo.pos.destroy(); a.geo.nor.destroy(); a.geo.idx.destroy(); }
		this._applied = [];
		const cf = this.layout === 'flight' && this.model && ( this.model.fixes || [] ).find( ( f ) => f.kind === 'cluster' );
		if ( ! cf || ! this.model.spec ) return;
		const L = this.model.spec.length;
		const up = ( arr, usage ) => { const b = d.createBuffer( { size: Math.max( 16, arr.byteLength ), usage: usage | GPUBufferUsage.COPY_DST, mappedAtCreation: true } ); new arr.constructor( b.getMappedRange() ).set( arr ); b.unmap(); return b; };
		const m = I4();
		m[ 12 ] = this._shift[ 0 ]; m[ 13 ] = this._shift[ 1 ]; m[ 14 ] = this._shift[ 2 ];
		const colours = [ defaultFinished( 'mount' ).base, [ 0.30, 0.17, 0.08 ] ];
		[ fixMesh( cf, this.model.spec ), clusterMotorsMesh( cf.params, L ) ].forEach( ( mesh, i ) => {

			const geo = { pos: up( mesh.positions, GPUBufferUsage.VERTEX ), nor: up( mesh.normals, GPUBufferUsage.VERTEX ), idx: up( mesh.indices, GPUBufferUsage.INDEX ), count: mesh.indices.length };
			this._applied.push( { geo, world: m, colour: colours[ i ] } );

		} );

	}

	/** the mesh of what the fix would add, as one more translucent part */
	_buildVirtual() {

		this._virtual = null;
		const F = this.focus;
		if ( ! F || ! F.problem.fix ) return;
		const mesh = fixMesh( F.problem.fix, this.model.spec );
		if ( ! mesh ) return;
		if ( ! F.mesh || F.mesh.src !== F.problem.fix ) {

			const d = this.device;
			const up = ( arr, usage ) => { const b = d.createBuffer( { size: Math.max( 16, arr.byteLength ), usage: usage | GPUBufferUsage.COPY_DST, mappedAtCreation: true } ); new arr.constructor( b.getMappedRange() ).set( arr ); b.unmap(); return b; };
			F.mesh = { src: F.problem.fix, geo: { pos: up( mesh.positions, GPUBufferUsage.VERTEX ), nor: up( mesh.normals, GPUBufferUsage.VERTEX ), idx: up( mesh.indices, GPUBufferUsage.INDEX ), count: mesh.indices.length }, part: mesh, bounds: localBounds( mesh ) };

		}

		const b = F.mesh.bounds, L = F.L;
		const cy = 0.5 * ( b[ 1 ] + b[ 4 ] );
		const m = I4();
		m[ 12 ] = this._shift[ 0 ]; m[ 13 ] = this._shift[ 1 ]; m[ 14 ] = this._shift[ 2 ];
		if ( F.joint ) m[ 13 ] += ( L - cy < F.jointS ? 1 : - 1 ) * F.gap * easeOut( this._focusT );
		this._virtual = { geo: F.mesh.geo, world: m };

	}

	// ---------------- per-frame data ----------------

	_colorOf( p ) {

		const ov = this.overrides[ this.mode ].get( p.id );
		if ( ov && ov.base ) return ov.base;
		if ( this.mode === 'printed' ) return this._filament || defaultFilament( p.role );
		return defaultFinished( p.role ).base;

	}

	_writeParts() {

		const n = this._ent.length, a = this.partsData;
		this._growParts( n + 4 );
		const F = this.focus, ghostOn = !! ( F && F.ids.size );
		for ( let i = 0; i < n; i ++ ) {

			const e = this._ent[ i ], o = i * PART_FLOATS, id = e.part.id;
			a.set( e.world, o );
			const c = this._colorOf( e.part );
			const sel = id === this.selected;
			e.ghost = ghostOn && ! F.ids.has( id );
			a[ o + 16 ] = c[ 0 ]; a[ o + 17 ] = c[ 1 ]; a[ o + 18 ] = c[ 2 ]; a[ o + 19 ] = 1;
			a[ o + 20 ] = sel ? 1 : 0; a[ o + 21 ] = e.ghost ? GHOST_ALPHA : 1; a[ o + 22 ] = 0; a[ o + 23 ] = 0;
			a[ o + 24 ] = sel ? 1 : 0; a[ o + 25 ] = id === this.hover ? 1 : 0;
			a[ o + 26 ] = ( this.highlighted.has( id ) || ( F && F.ids.has( id ) ) ) ? 1 : 0; a[ o + 27 ] = 1;

		}

		if ( this._virtual ) {

			const o = n * PART_FLOATS;
			a.set( this._virtual.world, o );
			a[ o + 16 ] = FIX_COLOUR[ 0 ]; a[ o + 17 ] = FIX_COLOUR[ 1 ]; a[ o + 18 ] = FIX_COLOUR[ 2 ]; a[ o + 19 ] = 1;
			a[ o + 20 ] = 0; a[ o + 21 ] = 0.35; a[ o + 22 ] = 0; a[ o + 23 ] = 0; a[ o + 24 ] = 0; a[ o + 25 ] = 0; a[ o + 26 ] = 0; a[ o + 27 ] = 1;

		}

		( this._applied || [] ).forEach( ( e, i ) => {

			const o = ( n + 1 + i ) * PART_FLOATS;
			a.set( e.world, o );
			a[ o + 16 ] = e.colour[ 0 ]; a[ o + 17 ] = e.colour[ 1 ]; a[ o + 18 ] = e.colour[ 2 ]; a[ o + 19 ] = 1;
			a[ o + 20 ] = 0; a[ o + 21 ] = 1; a[ o + 22 ] = 0; a[ o + 23 ] = 0; a[ o + 24 ] = 0; a[ o + 25 ] = 0; a[ o + 26 ] = 0; a[ o + 27 ] = 1;

		} );
		this.device.queue.writeBuffer( this.partsBuf, 0, a, 0, ( n + 1 + ( this._applied || [] ).length ) * PART_FLOATS );
		this._partsDirty = false;

	}

	_theme() { return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'; }

	_markerPx() {

		const len = this.model && this.model.spec && this.model.spec.length;
		const show = this.layout !== 'display' && len && this._sceneBounds;
		const aspect = this.outW / this.outH;
		return [ [ this.markers.cg, 0 ], [ this.markers.cp, 1 ] ].map( ( [ s, type ] ) => {

			if ( s == null || ! show ) return [ 0, 0, 0, type ];
			const p = this.cam.project( [ this._shift[ 0 ], len - s + this._shift[ 1 ], this._shift[ 2 ] ], aspect );
			if ( ! p ) return [ 0, 0, 0, type ];
			return [ ( p[ 0 ] * 0.5 + 0.5 ) * this.outW, ( 0.5 - p[ 1 ] * 0.5 ) * this.outH, 1, type ];

		} );

	}

	_writeFrame() {

		const f = this.frameData, cam = this.cam, aspect = this.outW / this.outH;
		const view = cam.view(), proj = cam.projection( aspect );
		f.set( mul4( proj, view ), 0 );
		f.set( view, 16 );
		const b = cam.basis();
		f.set( [ ...b.pos, 0 ], 32 );
		f.set( this.sectionOn && this._section ? this._section : [ 0, 0, 0, 1e9 ], 36 );
		f.set( [ this.outW, this.outH, 1 / this.outW, 1 / this.outH ], 40 );
		const light = this._theme() === 'light';
		f.set( [ light ? 1 : 0, this.dpr, this._plate.half, this._plate.y ], 44 );
		f.set( [ ...( this.focus ? this.focus.colour : srgb( '#F2BE22' ) ), 0 ], 48 );
		const bg = BG[ this._theme() ];
		f.set( [ ...srgb( bg[ 0 ] ), 1 ], 52 );
		f.set( [ ...srgb( bg[ 1 ] ), 1 ], 56 );
		f.set( light ? [ 0.16, 0.17, 0.19, 0.62 ] : [ 0.045, 0.05, 0.058, 0.6 ], 60 );
		f.set( light ? [ 0.80, 0.81, 0.83, 0.30 ] : [ 0.225, 0.218, 0.21, 0.34 ], 64 );
		f.set( [ 0.55, 0.85, 0.28, 0 ], 68 );
		const mk = this._markerPx();
		f.set( mk[ 0 ], 72 ); f.set( mk[ 1 ], 76 );
		f.set( [ 11 * this.dpr, 2.4 * this.dpr, 1.5 * this.dpr, 2.4 * this.dpr ], 80 );
		this.device.queue.writeBuffer( this.frameBuf, 0, f );

	}

	_kick() { this._dirty = true; }

	// ---------------- rendering ----------------

	_draw( pass, list, virtual = false ) {

		for ( const e of list ) {

			const g = e.geo || ( e.geo = this._geoFor( e.part ) );
			pass.setVertexBuffer( 0, g.pos ); pass.setVertexBuffer( 1, g.nor ); pass.setIndexBuffer( g.idx, 'uint32' );
			pass.drawIndexed( g.count, 1, 0, 0, e.index );

		}

		if ( virtual && this._virtual ) {

			const g = this._virtual.geo;
			pass.setVertexBuffer( 0, g.pos ); pass.setVertexBuffer( 1, g.nor ); pass.setIndexBuffer( g.idx, 'uint32' );
			pass.drawIndexed( g.count, 1, 0, 0, this._ent.length );

		}

	}

	_render( targetView ) {

		const d = this.device, sec = this.sectionOn && !! this._section;
		this._targets();
		if ( this._partsDirty ) this._writeParts();
		this._writeFrame();
		const live = this._ent.filter( ( e ) => e.active );
		const solid = live.filter( ( e ) => ! e.ghost ), ghost = live.filter( ( e ) => e.ghost );
		const v = this._views;
		const enc = d.createCommandEncoder();
		const A = enc.beginRenderPass( {
			colorAttachments: [
				{ view: v.msc, resolveTarget: v.col, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'discard' },
				{ view: v.msn, resolveTarget: v.nd, clearValue: { r: 0, g: 0, b: 0, a: 60000 }, loadOp: 'clear', storeOp: 'discard' } ],
			depthStencilAttachment: { view: v.dep, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' } } );
		A.setBindGroup( 0, this.bg0 );
		A.setPipeline( this._pipe( 'plate', false ) );
		A.draw( 6 );
		A.setPipeline( this._pipe( 'opaque', sec ) );
		this._draw( A, solid );
		( this._applied || [] ).forEach( ( e, i ) => {

			A.setVertexBuffer( 0, e.geo.pos ); A.setVertexBuffer( 1, e.geo.nor ); A.setIndexBuffer( e.geo.idx, 'uint32' );
			A.drawIndexed( e.geo.count, 1, 0, 0, this._ent.length + 1 + i );

		} );
		if ( ghost.length || this._virtual ) { A.setPipeline( this._pipe( 'ghost', sec ) ); this._draw( A, ghost, true ); }
		A.end();
		const flagged = live.filter( ( e ) => e.part.id === this.selected || e.part.id === this.hover || this.highlighted.has( e.part.id ) || ( this.focus && this.focus.ids.has( e.part.id ) ) );
		const M = enc.beginRenderPass( { colorAttachments: [ { view: v.mask, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' } ] } );
		if ( flagged.length ) { M.setBindGroup( 0, this.bg0 ); M.setPipeline( this._pipe( 'mask', sec ) ); this._draw( M, flagged ); }
		M.end();
		const P = enc.beginRenderPass( { colorAttachments: [ { view: targetView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' } ] } );
		P.setPipeline( this._pipe( 'post', false ) );
		P.setBindGroup( 0, this.bg0 ); P.setBindGroup( 1, this.bg1 );
		P.draw( 3 );
		P.end();
		d.queue.submit( [ enc.finish() ] );

	}

	_renderCanvas() { this._render( this.context.getCurrentTexture().createView() ); }

	/** render now ( tests, screenshots ) and resolve when the GPU is done */
	async redraw() {

		if ( ! this.device ) return;
		this.cam.update( 0 );
		this._renderCanvas();
		this._afterRender();
		await this.device.queue.onSubmittedWorkDone();

	}

	_afterRender() { this._dirty = false; this._updateCallout(); }

	_updateCallout() {

		if ( ! this.focus || ! this.callout || ! this.callout.visible ) return;
		const p = this.cam.project( this.focus.anchor, this.outW / this.outH );
		if ( ! p ) return;
		const r = this.canvas.getBoundingClientRect();
		this.callout.place( r.left + ( p[ 0 ] * 0.5 + 0.5 ) * r.width, r.top + ( 0.5 - p[ 1 ] * 0.5 ) * r.height );

	}

	start() {

		if ( this._running ) return;
		this._running = true;
		this._lastT = performance.now();
		const tick = ( t ) => {

			if ( ! this._running ) return;
			this._raf = requestAnimationFrame( tick );
			if ( this._autoFrame && this._sceneBounds && ! this.focus ) { const fr = freeRect(); if ( [ fr.x0, fr.y0, fr.x1, fr.y1 ].map( Math.round ).join() !== this._freeKey && this._freeKey ) this.frameModel(); }
			const dt = Math.min( 0.1, Math.max( 0, ( t - this._lastT ) / 1000 ) );
			this._lastT = t;
			let changed = this.cam.update( dt );
			if ( this.focus && this._focusT < 1 ) { this._focusT = Math.min( 1, this._focusT + dt / 0.45 ); this._rebuild(); changed = true; }
			if ( ! changed && ! this._dirty ) return;
			const t0 = performance.now();
			this._renderCanvas();
			this._afterRender();
			this.stats.frameMs = performance.now() - t0;
			if ( ! this.cam.busy && ! ( this.focus && this._focusT < 1 ) ) this.emit( 'converged', {} );

		};

		this._raf = requestAnimationFrame( tick );

	}

	stop() { this._running = false; cancelAnimationFrame( this._raf ); }

	/** ms per frame while orbiting, with the GPU awaited at the end */
	async benchmark( frames = 60, step = 0.02 ) {

		await this.device.queue.onSubmittedWorkDone();
		const t0 = performance.now();
		for ( let i = 0; i < frames; i ++ ) { this.cam.orbit( step, 0 ); this.cam.update( 0 ); this._renderCanvas(); }
		await this.device.queue.onSubmittedWorkDone();
		const ms = ( performance.now() - t0 ) / frames;
		this._dirty = true;
		return { msPerFrame: ms, fps: 1000 / ms };

	}

	// ---------------- camera helpers ----------------

	/** fit the whole model in the part of the screen the top bar, panels and dock leave free */
	frameModel() {

		if ( ! this._sceneBounds ) return;
		const sb = this._sceneBounds, cam = this.cam;
		const r = this.canvas.getBoundingClientRect(), W = r.width || this.outW, H = r.height || this.outH;
		const fr = freeRect();
		const x0 = Math.max( r.left, fr.x0 ), x1 = Math.min( r.left + W, fr.x1 ), y0 = Math.max( r.top, fr.y0 ), y1 = Math.min( r.top + H, fr.y1 );
		const ok = x1 - x0 > 80 && y1 - y0 > 80;
		const fx = ok ? ( x1 - x0 ) / W : 1, fy = ok ? ( y1 - y0 ) / H : 1;
		const aspect = this.outW / this.outH;
		cam.frameBox( sb.min, sb.max, aspect, 1.1, fx, fy );
		this._autoFrame = true;
		this._freeKey = [ fr.x0, fr.y0, fr.x1, fr.y1 ].map( Math.round ).join();
		if ( ok ) {

			// slide the target so the model's centre sits in the middle of the free rectangle
			const nx = ( ( x0 + x1 ) / 2 - r.left ) / W * 2 - 1, ny = 1 - ( ( y0 + y1 ) / 2 - r.top ) / H * 2;
			const b = cam.basis(), th = b.tanHalf;
			const ox = nx * th * aspect * cam.dist, oy = ny * th * cam.dist;
			for ( let i = 0; i < 3; i ++ ) cam.target[ i ] -= b.right[ i ] * ox + b.up[ i ] * oy;

		}

		this._kick();

	}

	setView( i ) { this._autoFrame = false; this.cam.setView( i ); this._kick(); this.emit( 'view', { index: i } ); }

	/** ease the camera onto some parts */
	frameParts( ids ) {

		const box = EMPTY_BOX();
		for ( const e of this._ent ) if ( ids.includes( e.part.id ) ) unionBox( box, e.box );
		if ( ! isFinite( box[ 0 ] ) ) return;
		const c = [ ( box[ 0 ] + box[ 3 ] ) / 2, ( box[ 1 ] + box[ 4 ] ) / 2, ( box[ 2 ] + box[ 5 ] ) / 2 ];
		const R = 0.5 * Math.hypot( box[ 3 ] - box[ 0 ], box[ 4 ] - box[ 1 ], box[ 5 ] - box[ 2 ] );
		this.cam._limits( this._sceneBounds ? this._sceneBounds.radius : R );
		this.cam.animateTo( { target: c, dist: R * 1.25 / Math.sin( this.cam.fov * Math.PI / 360 ) }, 350 );
		this._kick();

	}

	// ---------------- picking ----------------

	/** CSS pixel position on the canvas to a part id, or null. Synchronous, no BVH. */
	pick( x, y ) {

		if ( ! this._ent.length ) return null;
		const r = this.canvas.getBoundingClientRect();
		const w = r.width || this.canvas.width, h = r.height || this.canvas.height;
		const { o, d } = this.cam.ray( ( x / w ) * 2 - 1, 1 - ( y / h ) * 2, w / h );
		const hit = castRay( this._ent.filter( ( e ) => e.active ), o, d, this.sectionOn && this._section ? this._section : null );
		return hit ? this._ent[ hit.index ].part.id : null;

	}

	/** the same through the GPU id buffer ( what is drawn ), used for hover and double click */
	async pickAsync( x, y ) {

		if ( ! this._ent.length || ! this.device ) return null;
		const d = this.device, t = this._tex;
		const r = this.canvas.getBoundingClientRect();
		const px = Math.max( 0, Math.min( t.W - 1, Math.floor( x / ( r.width || t.W ) * t.W ) ) ), py = Math.max( 0, Math.min( t.H - 1, Math.floor( y / ( r.height || t.H ) * t.H ) ) );
		if ( ! this._idReady ) {

			t.idTex?.destroy(); t.idDep?.destroy();
			t.idTex = d.createTexture( { size: [ t.W, t.H ], format: 'r32uint', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC } );
			t.idDep = d.createTexture( { size: [ t.W, t.H ], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT } );
			this._idReady = true;

		}

		if ( this._partsDirty ) this._writeParts();
		this._writeFrame();
		const sec = this.sectionOn && !! this._section;
		const enc = d.createCommandEncoder();
		const p = enc.beginRenderPass( {
			colorAttachments: [ { view: t.idTex.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' } ],
			depthStencilAttachment: { view: t.idDep.createView(), depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' } } );
		p.setScissorRect( px, py, 1, 1 );
		p.setBindGroup( 0, this.bg0 );
		p.setPipeline( this._pipe( 'id', sec ) );
		this._draw( p, this._ent.filter( ( e ) => e.active ) );
		p.end();
		const buf = d.createBuffer( { size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST } );
		enc.copyTextureToBuffer( { texture: t.idTex, origin: [ px, py ] }, { buffer: buf, bytesPerRow: 256 }, [ 1, 1 ] );
		d.queue.submit( [ enc.finish() ] );
		await buf.mapAsync( GPUMapMode.READ );
		const v = new Uint32Array( buf.getMappedRange() )[ 0 ];
		buf.unmap(); buf.destroy();
		return v ? this._ent[ v - 1 ].part.id : null;

	}

	_hoverAt( e ) {

		const now = performance.now();
		if ( this._hoverBusy || now - ( this._hoverT || 0 ) < 70 || this.cam.dragging ) return;
		this._hoverT = now; this._hoverBusy = true;
		const r = this.canvas.getBoundingClientRect();
		this.pickAsync( e.clientX - r.left, e.clientY - r.top ).then( ( id ) => {

			this._hoverBusy = false;
			if ( id === this.hover ) return;
			this.hover = id; this._partsDirty = true; this._kick();
			this.canvas.style.cursor = id ? 'pointer' : '';
			this.emit( 'hover', { id } );

		} ).catch( () => { this._hoverBusy = false; } );

	}

	// ---------------- capture and teardown ----------------

	async capture() {

		const d = this.device, W = this.outW, H = this.outH;
		const tex = d.createTexture( { size: [ W, H ], format: this.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC } );
		this._render( tex.createView() );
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
		for ( const c of this._cleanups ) c();
		this._cleanups = [];
		if ( this.callout ) this.callout.dispose();
		for ( const g of this._geo.values() ) { g.pos.destroy(); g.nor.destroy(); g.idx.destroy(); }
		this._geo.clear();
		this.listeners.clear();

	}

}
