// GPU side of the hangar: buffers for the two-level BVH, the megakernel, the a-trous denoiser and the display pass.
// Plain WebGPU on the engine's device ( GPU.device ). One compute dispatch per frame traces `spp` paths per pixel
// and folds them into a running mean ( rgba32float storage ); albedo / normal / depth guides ride along.
//
// Buffers
//   nodes   [ TLAS region ( 2 * instance capacity nodes ) | BLAS nodes of every part ]   32 bytes per node
//   tris    every part's triangles in leaf order, 48 bytes per triangle ( 3 x vec4u: xyz bits, packed normal )
//   insts   36 u32 per instance: w2o 3 rows, o2w 3 rows, ( nodeBase, triBase, material index, 0 ), bounds min, bounds max
// A move, an explode or an isolate rewrites only the TLAS region and `insts`.

import { GPU } from '../engine/gpu/GPU.js';
import { PARAMS, TRAVERSE, QUERY, TRACE } from './trace.wgsl.js';
import { DENOISE, DISPLAY } from './post.wgsl.js';
import { MAT_STRIDE } from './materials.js';

const PARAM_FLOATS = 4 * 12;
const DEN_FLOATS = 4 * 6;
const DISP_FLOATS = 4 * 6;
const STORAGE = GPUBufferUsage.STORAGE;

export class PathTracer {

	constructor( { format } = {} ) {

		this.device = GPU.device;
		this.format = format || GPU.format || 'bgra8unorm';
		this.W = 0; this.H = 0; // internal size
		this.maxW = 0; this.maxH = 0;
		this.sampleCount = 0;
		this.frameIndex = 0;
		this.stats = { nodeBytes: 0, triBytes: 0, bufferBytes: 0 };
		this.instCount = 0;
		this.tlasCap = 2;
		this._pipelines = {};
		this._buildPipelines();
		this.params = new Float32Array( PARAM_FLOATS );
		this.paramsU = new Uint32Array( this.params.buffer );
		this.paramBuf = this.device.createBuffer( { label: 'hangar params', size: PARAM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST } );
		this.denBufs = [ 0, 1, 2, 3 ].map( ( i ) => this.device.createBuffer( { label: 'hangar den uniform ' + i, size: DEN_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST } ) );
		this.dispBuf = this.device.createBuffer( { label: 'hangar display uniform', size: DISP_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST } );
		this.mats = this.device.createBuffer( { label: 'hangar mats', size: 16 * 5, usage: STORAGE | GPUBufferUsage.COPY_DST } );
		this.hlMask = this.device.createBuffer( { label: 'hangar highlight mask', size: 16, usage: STORAGE | GPUBufferUsage.COPY_DST } );
		this.hlCap = 4;
		this.nodes = this.device.createBuffer( { label: 'hangar nodes', size: 64, usage: STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC } );
		this.tris = this.device.createBuffer( { label: 'hangar tris', size: 64, usage: STORAGE | GPUBufferUsage.COPY_DST } );
		this.insts = this.device.createBuffer( { label: 'hangar insts', size: 16 * 9, usage: STORAGE | GPUBufferUsage.COPY_DST } );
		this.envTab = this.device.createBuffer( { label: 'hangar env tables', size: 16, usage: STORAGE | GPUBufferUsage.COPY_DST } );
		this.envTex = null;
		this.envSampler = this.device.createSampler( { magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'clamp-to-edge' } );
		this.env = null;
		this._traceBG = null; this._displayBG = null;

	}

	_buildPipelines() {

		const d = this.device;
		const mk = ( label, code, entry ) => d.createComputePipeline( { label, layout: 'auto', compute: { module: d.createShaderModule( { label, code } ), entryPoint: entry } } );
		this._pipelines.trace = mk( 'hangar trace', PARAMS + TRAVERSE + TRACE, 'main' );
		this._pipelines.query = mk( 'hangar query', PARAMS + TRAVERSE + QUERY, 'main' );
		this._pipelines.prep = mk( 'hangar denoise prep', DENOISE, 'prep' );
		this._pipelines.atrous = mk( 'hangar denoise atrous', DENOISE, 'atrous' );
		this._pipelines.display = null;

	}

	_displayPipeline() {

		if ( this._pipelines.display ) return this._pipelines.display;
		const d = this.device;
		const fmt = this.format;
		const module = d.createShaderModule( { label: 'hangar display', code: DISPLAY } );
		this._pipelines.display = d.createRenderPipeline( {
			label: 'hangar display', layout: 'auto',
			vertex: { module, entryPoint: 'vs' }, fragment: { module, entryPoint: 'fs', targets: [ { format: fmt } ] }, primitive: { topology: 'triangle-list' },
		} );
		return this._pipelines.display;

	}

	// ---------------- environment ----------------

	setEnvironment( prepared ) {

		const d = this.device;
		const { width, height, half, tables } = prepared;
		if ( this.envTex ) this.envTex.destroy();
		this.envTex = d.createTexture( { label: 'hangar hdri', size: [ width, height ], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST } );
		d.queue.writeTexture( { texture: this.envTex }, half, { bytesPerRow: width * 8 }, [ width, height ] );
		this.envTab.destroy();
		this.envTab = d.createBuffer( { label: 'hangar env tables', size: tables.byteLength, usage: STORAGE | GPUBufferUsage.COPY_DST } );
		d.queue.writeBuffer( this.envTab, 0, tables );
		this.env = prepared;
		this._traceBG = null;
		this.resetAccumulation();

	}

	// ---------------- geometry ----------------

	/**
	 * Upload every part's BLAS. Returns [ { nodeBase, triBase } ] per BLAS ( nodeBase counts the TLAS region ).
	 * @param {{ nodes: Uint32Array, nodeCount: number, tris: Uint32Array, triCount: number }[]} blases
	 * @param {number} instanceCapacity  largest number of instances the TLAS will ever hold
	 */
	setGeometry( blases, instanceCapacity ) {

		const d = this.device;
		this.tlasCap = Math.max( 2, 2 * instanceCapacity );
		let nodeTotal = this.tlasCap, triTotal = 0;
		const offsets = [];
		for ( const b of blases ) { offsets.push( { nodeBase: nodeTotal, triBase: triTotal } ); nodeTotal += b.nodeCount; triTotal += b.triCount; }
		const nodeBytes = Math.max( 64, nodeTotal * 32 ), triBytes = Math.max( 64, triTotal * 48 );
		const maxBind = d.limits.maxStorageBufferBindingSize, maxBuf = d.limits.maxBufferSize;
		if ( nodeBytes > maxBind || triBytes > maxBind || triBytes > maxBuf ) throw new Error( `hangar: geometry needs ${ ( triBytes / 1048576 ).toFixed( 0 ) } MB triangles and ${ ( nodeBytes / 1048576 ).toFixed( 0 ) } MB nodes, device allows ${ ( maxBind / 1048576 ).toFixed( 0 ) } MB per binding` );
		this.nodes.destroy(); this.tris.destroy();
		this.nodes = d.createBuffer( { label: 'hangar nodes', size: nodeBytes, usage: STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, mappedAtCreation: true } );
		this.tris = d.createBuffer( { label: 'hangar tris', size: triBytes, usage: STORAGE | GPUBufferUsage.COPY_DST, mappedAtCreation: true } );
		const nm = new Uint32Array( this.nodes.getMappedRange() ), tm = new Uint32Array( this.tris.getMappedRange() );
		blases.forEach( ( b, i ) => {

			const o = offsets[ i ];
			// child indices and leaf triangle ranges stay relative to the part; the shader adds nodeBase / triBase
			nm.set( b.nodes.subarray( 0, b.nodeCount * 8 ), o.nodeBase * 8 );
			tm.set( b.tris.subarray( 0, b.triCount * 12 ), o.triBase * 12 );

		} );
		this.nodes.unmap(); this.tris.unmap();
		this.stats.nodeBytes = nodeBytes; this.stats.triBytes = triBytes;
		this.stats.bufferBytes = nodeBytes + triBytes;
		this.triTotal = triTotal;
		this._traceBG = null;
		return offsets;

	}

	/**
	 * Write the TLAS and the instance table. `instances` is in TLAS leaf order.
	 * @param {{ nodes: Uint32Array, nodeCount: number }} tlas
	 * @param {{ o2w: Float32Array, w2o: Float32Array, nodeBase: number, triBase: number, mat: number, bmin: number[], bmax: number[] }[]} instances
	 */
	setInstances( tlas, instances ) {

		const d = this.device;
		if ( tlas.nodeCount > this.tlasCap ) throw new Error( 'hangar: TLAS larger than reserved' );
		d.queue.writeBuffer( this.nodes, 0, tlas.nodes );
		const n = Math.max( 1, instances.length );
		if ( this.insts.size < n * 144 ) {

			this.insts.destroy();
			this.insts = d.createBuffer( { label: 'hangar insts', size: n * 144, usage: STORAGE | GPUBufferUsage.COPY_DST } );
			this._traceBG = null;

		}

		const u = new Uint32Array( n * 36 ), f = new Float32Array( u.buffer );
		instances.forEach( ( it, i ) => {

			const o = i * 36;
			for ( let k = 0; k < 3; k ++ ) for ( let c = 0; c < 4; c ++ ) { f[ o + k * 4 + c ] = it.w2o[ k * 4 + c ]; f[ o + 12 + k * 4 + c ] = it.o2w[ k * 4 + c ]; }
			u[ o + 24 ] = it.nodeBase; u[ o + 25 ] = it.triBase; u[ o + 26 ] = it.mat; u[ o + 27 ] = 0;
			f[ o + 28 ] = it.bmin[ 0 ]; f[ o + 29 ] = it.bmin[ 1 ]; f[ o + 30 ] = it.bmin[ 2 ]; f[ o + 31 ] = 0;
			f[ o + 32 ] = it.bmax[ 0 ]; f[ o + 33 ] = it.bmax[ 1 ]; f[ o + 34 ] = it.bmax[ 2 ]; f[ o + 35 ] = 0;

		} );
		d.queue.writeBuffer( this.insts, 0, u );
		this.instCount = instances.length;
		this.resetAccumulation();

	}

	setMaterials( f32 ) {

		const need = Math.max( 80, f32.byteLength );
		if ( this.mats.size < need ) { this.mats.destroy(); this.mats = this.device.createBuffer( { label: 'hangar mats', size: need, usage: STORAGE | GPUBufferUsage.COPY_DST } ); this._traceBG = null; }
		this.device.queue.writeBuffer( this.mats, 0, f32 );
		this.resetAccumulation();

	}

	/** ids: instance slots ( leaf order ) to highlight */
	setHighlightSlots( slots ) {

		const n = Math.max( 4, this.instCount + 2 );
		if ( n > this.hlCap ) {

			this.hlMask.destroy();
			this.hlCap = n;
			this.hlMask = this.device.createBuffer( { label: 'hangar highlight mask', size: n * 4, usage: STORAGE | GPUBufferUsage.COPY_DST } );
			this._displayBG = null;

		}

		const a = new Uint32Array( this.hlCap );
		for ( const s of slots ) a[ s + 1 ] = 1;
		this.device.queue.writeBuffer( this.hlMask, 0, a );
		this.hasHighlight = slots.length > 0;

	}

	// ---------------- targets ----------------

	resize( maxW, maxH ) {

		if ( maxW === this.maxW && maxH === this.maxH ) return;
		this.maxW = maxW; this.maxH = maxH;
		const d = this.device;
		const bytes = maxW * maxH * 16;
		for ( const k of [ 'accum', 'gAlb', 'gNrm', 'denA', 'denB' ] ) if ( this[ k ] ) this[ k ].destroy();
		const mk = ( label ) => d.createBuffer( { label, size: bytes, usage: STORAGE | GPUBufferUsage.COPY_SRC } );
		this.accum = mk( 'hangar accum' ); this.gAlb = mk( 'hangar albedo' ); this.gNrm = mk( 'hangar normal' );
		this.denA = mk( 'hangar den A' ); this.denB = mk( 'hangar den B' );
		this.stats.targetBytes = bytes * 5;
		this._traceBG = null; this._displayBG = null; this._denBG = null;
		this.resetAccumulation();

	}

	resetAccumulation() {

		this.sampleCount = 0;
		this.converged = false;

	}

	_bindGroups() {

		const d = this.device, p = this._pipelines;
		if ( ! this._traceBG && this.envTex && this.accum ) {

			this._traceBG = d.createBindGroup( { layout: p.trace.getBindGroupLayout( 0 ), entries: [
				{ binding: 0, resource: { buffer: this.paramBuf } }, { binding: 1, resource: { buffer: this.nodes } }, { binding: 2, resource: { buffer: this.tris } },
				{ binding: 3, resource: { buffer: this.insts } }, { binding: 4, resource: { buffer: this.mats } }, { binding: 5, resource: { buffer: this.envTab } },
				{ binding: 6, resource: this.envTex.createView() }, { binding: 7, resource: this.envSampler },
				{ binding: 8, resource: { buffer: this.accum } }, { binding: 9, resource: { buffer: this.gAlb } }, { binding: 10, resource: { buffer: this.gNrm } },
			] } );

		}

		if ( ! this._denBG && this.accum ) {

			const src = [ this.denA, this.denB, this.denA, this.denB ], dst = [ this.denB, this.denA, this.denB, this.denA ];
			this._prepBG = d.createBindGroup( { layout: p.prep.getBindGroupLayout( 0 ), entries: [
				{ binding: 0, resource: { buffer: this.denBufs[ 0 ] } }, { binding: 2, resource: { buffer: this.denA } },
				{ binding: 3, resource: { buffer: this.accum } }, { binding: 4, resource: { buffer: this.gAlb } }, { binding: 5, resource: { buffer: this.gNrm } },
			] } );
			this._denBG = [ 0, 1, 2, 3 ].map( ( i ) => d.createBindGroup( { layout: p.atrous.getBindGroupLayout( 0 ), entries: [
				{ binding: 0, resource: { buffer: this.denBufs[ i ] } }, { binding: 1, resource: { buffer: src[ i ] } }, { binding: 2, resource: { buffer: dst[ i ] } },
				{ binding: 4, resource: { buffer: this.gAlb } }, { binding: 5, resource: { buffer: this.gNrm } },
			] } ) );

		}

		if ( ! this._displayBG && this.accum ) {

			this._displayBG = d.createBindGroup( { layout: this._displayPipeline().getBindGroupLayout( 0 ), entries: [
				{ binding: 0, resource: { buffer: this.dispBuf } }, { binding: 1, resource: { buffer: this.accum } }, { binding: 2, resource: { buffer: this.denA } },
				{ binding: 3, resource: { buffer: this.gAlb } }, { binding: 4, resource: { buffer: this.hlMask } },
			] } );

		}

	}

	// ---------------- frame ----------------

	/**
	 * @param {Object} o
	 * @param {{ pos: number[], right: number[], up: number[], fwd: number[], tanHalf: number, aspect: number }} o.camera
	 * @param {number} o.width,o.height   internal resolution for this frame ( <= resize() size )
	 * @param {number} o.spp              samples per pixel in this dispatch
	 * @param {boolean} o.motion          1 spp, no jitter, denoiser on
	 * @param {number} o.denoise          0..1 display blend of the denoised image
	 * @param {Object} o.scene            { centre, radius, groundY, groundAlbedo, section: [ nx, ny, nz, d ] | null, backdrop: [ r, g, b ] }
	 * @param {Object} o.grade            { exposure, tonemap, envRotation, envIntensity, bounces }
	 * @param {GPUTextureView|null} o.target  canvas view; null skips the display pass
	 * @param {{ out: number[], markers: Array, time: number, hl: boolean }} o.display
	 */
	render( o ) {

		const d = this.device;
		if ( ! this.env || ! this.accum ) return false;
		const { camera: c, scene: s, grade: g } = o;
		const W = o.width, H = o.height;
		if ( W !== this.W || H !== this.H ) { this.W = W; this.H = H; this.resetAccumulation(); this._sizeChanged = true; }
		this._bindGroups();
		if ( ! this._traceBG ) return false;

		const P = this.params, U = this.paramsU;
		const put = ( i, a, w = 0 ) => { P[ i ] = a[ 0 ]; P[ i + 1 ] = a[ 1 ]; P[ i + 2 ] = a[ 2 ]; P[ i + 3 ] = w; };
		put( 0, c.pos, c.tanHalf );
		const rx = c.right.map( ( v ) => v * c.tanHalf * c.aspect );
		put( 4, rx, 2 * c.tanHalf / H );
		put( 8, c.up.map( ( v ) => v * c.tanHalf ) );
		put( 12, c.fwd );
		P[ 16 ] = W; P[ 17 ] = H; P[ 18 ] = 1 / W; P[ 19 ] = 1 / H;
		const flags = ( s.section ? 1 : 0 ) | ( o.motion ? 2 : 0 ) | ( o.writeIds === false ? 0 : 4 );
		U[ 20 ] = ( ++ this.frameIndex ) >>> 0; U[ 21 ] = g.bounces || 6; U[ 22 ] = o.spp; U[ 23 ] = flags;
		U[ 24 ] = this.env.width; U[ 25 ] = this.env.height; U[ 26 ] = this.sampleCount; U[ 27 ] = 0;
		P[ 28 ] = g.envRotation || 0; P[ 29 ] = g.envIntensity ?? 1; P[ 30 ] = s.groundY; P[ 31 ] = s.groundAlbedo ?? 0.8;
		put( 32, s.centre, s.radius );
		put( 36, s.backdrop, s.fadeStart ?? 2.5 );
		const sec = s.section || [ 0, 0, 1, 0 ];
		P[ 40 ] = sec[ 0 ]; P[ 41 ] = sec[ 1 ]; P[ 42 ] = sec[ 2 ]; P[ 43 ] = sec[ 3 ];
		P[ 44 ] = s.radius * 2e-5; P[ 45 ] = g.fireflyClamp ?? 24; P[ 46 ] = s.fadeEnd ?? 7; P[ 47 ] = 0;
		d.queue.writeBuffer( this.paramBuf, 0, P );

		const enc = GPU.getEncoder();
		const gx = Math.ceil( W / 8 ), gy = Math.ceil( H / 8 );
		if ( o.spp > 0 ) {

			const pass = enc.beginComputePass( { label: 'hangar trace' } );
			pass.setPipeline( this._pipelines.trace ); pass.setBindGroup( 0, this._traceBG ); pass.dispatchWorkgroups( gx, gy );
			pass.end();
			this.sampleCount += o.spp;

		}

		const wd = o.denoise;
		if ( wd > 0.001 && o.spp > 0 ) {

			const dp = new Float32Array( DEN_FLOATS );
			dp.set( c.pos, 0 ); dp[ 3 ] = c.tanHalf;
			dp.set( rx, 4 ); dp[ 7 ] = 2 * c.tanHalf / H;
			dp.set( c.up.map( ( v ) => v * c.tanHalf ), 8 );
			dp.set( c.fwd, 12 );
			dp[ 16 ] = W; dp[ 17 ] = H; dp[ 18 ] = 1 / W; dp[ 19 ] = 1 / H;
			const sigma = g.denoiseSigma ?? 2.2;
			for ( let i = 0; i < 4; i ++ ) {

				dp[ 20 ] = 1 << i; dp[ 21 ] = sigma; dp[ 22 ] = 24; dp[ 23 ] = 3;
				d.queue.writeBuffer( this.denBufs[ i ], 0, dp );

			}

			const pass = enc.beginComputePass( { label: 'hangar denoise' } );
			pass.setPipeline( this._pipelines.prep ); pass.setBindGroup( 0, this._prepBG ); pass.dispatchWorkgroups( gx, gy );
			pass.setPipeline( this._pipelines.atrous );
			for ( let i = 0; i < 4; i ++ ) { pass.setBindGroup( 0, this._denBG[ i ] ); pass.dispatchWorkgroups( gx, gy ); }
			pass.end();

		}

		if ( o.target && this._displayBG ) {

			const du = new Float32Array( DISP_FLOATS );
			const dsp = o.display;
			du.set( [ dsp.outW, dsp.outH, W, H ], 0 );
			du.set( [ g.exposure ?? 1, wd, g.tonemap ?? 0, dsp.time || 0 ], 4 );
			du.set( [ ...( dsp.hlColor || [ 1, 0.62, 0.12 ] ), 0.5 + 0.5 * Math.sin( ( dsp.time || 0 ) * 4 ) ], 8 );
			const m0 = dsp.markers[ 0 ] || [ 0, 0, 0, 0 ], m1 = dsp.markers[ 1 ] || [ 0, 0, 0, 1 ];
			du.set( m0, 12 ); du.set( m1, 16 );
			du.set( [ dsp.markerRadius || 11, dsp.rimWidth || 2, this.hasHighlight ? 1 : 0, g.vignette ?? 0.18 ], 20 );
			d.queue.writeBuffer( this.dispBuf, 0, du );
			const pass = enc.beginRenderPass( { colorAttachments: [ { view: o.target, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } } ] } );
			pass.setPipeline( this._displayPipeline() ); pass.setBindGroup( 0, this._displayBG ); pass.draw( 3 );
			pass.end();

		}

		GPU.submit();
		return true;

	}

	/** Resolves when the GPU has finished everything submitted so far. */
	idle() {

		return this.device.queue.onSubmittedWorkDone();

	}

	// ---------------- tests ----------------

	/** Closest hit for rays [ ox oy oz tmax dx dy dz 0 ] * n through the scene. Returns Float32Array 4 per ray ( t, inst, tri, kind ) as bit patterns in u32 view. */
	async queryRays( rays, scene ) {

		const d = this.device;
		const n = rays.length / 8;
		const rb = d.createBuffer( { size: rays.byteLength, usage: STORAGE | GPUBufferUsage.COPY_DST } );
		const ob = d.createBuffer( { size: n * 16, usage: STORAGE | GPUBufferUsage.COPY_SRC } );
		const rd = d.createBuffer( { size: n * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST } );
		d.queue.writeBuffer( rb, 0, rays );
		const P = new Float32Array( PARAM_FLOATS ), U = new Uint32Array( P.buffer );
		U[ 20 ] = n; U[ 23 ] = scene && scene.section ? 1 : 0;
		P[ 30 ] = - 1e9;
		if ( scene && scene.section ) { P.set( scene.section, 40 ); }
		const pb = d.createBuffer( { size: P.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST } );
		d.queue.writeBuffer( pb, 0, P );
		const bg = d.createBindGroup( { layout: this._pipelines.query.getBindGroupLayout( 0 ), entries: [
			{ binding: 0, resource: { buffer: pb } }, { binding: 1, resource: { buffer: this.nodes } }, { binding: 2, resource: { buffer: this.tris } },
			{ binding: 3, resource: { buffer: this.insts } }, { binding: 4, resource: { buffer: rb } }, { binding: 5, resource: { buffer: ob } },
		] } );
		const enc = d.createCommandEncoder();
		const pass = enc.beginComputePass();
		pass.setPipeline( this._pipelines.query ); pass.setBindGroup( 0, bg ); pass.dispatchWorkgroups( Math.ceil( n / 64 ) );
		pass.end();
		enc.copyBufferToBuffer( ob, 0, rd, 0, n * 16 );
		d.queue.submit( [ enc.finish() ] );
		await rd.mapAsync( GPUMapMode.READ );
		const out = rd.getMappedRange().slice( 0 );
		rd.unmap();
		for ( const b of [ rb, ob, rd, pb ] ) b.destroy();
		return { f: new Float32Array( out ), u: new Uint32Array( out ) };

	}

	async readAccum() {

		const d = this.device;
		const bytes = this.W * this.H * 16;
		const rd = d.createBuffer( { size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST } );
		const enc = d.createCommandEncoder();
		enc.copyBufferToBuffer( this.accum, 0, rd, 0, bytes );
		d.queue.submit( [ enc.finish() ] );
		await rd.mapAsync( GPUMapMode.READ );
		const out = new Float32Array( rd.getMappedRange().slice( 0 ) );
		rd.unmap(); rd.destroy();
		return out;

	}

	/** albedo guide ( rgb, id bits in w ) of the last frame */
	async readGuides() {

		const d = this.device;
		const bytes = this.W * this.H * 16;
		const rd = d.createBuffer( { size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST } );
		const enc = d.createCommandEncoder();
		enc.copyBufferToBuffer( this.gAlb, 0, rd, 0, bytes );
		d.queue.submit( [ enc.finish() ] );
		await rd.mapAsync( GPUMapMode.READ );
		const buf = rd.getMappedRange().slice( 0 );
		rd.unmap(); rd.destroy();
		return { f: new Float32Array( buf ), u: new Uint32Array( buf ) };

	}

	dispose() {

		for ( const k of [ 'accum', 'gAlb', 'gNrm', 'denA', 'denB', 'nodes', 'tris', 'insts', 'mats', 'envTab', 'hlMask', 'paramBuf', 'dispBuf' ] ) if ( this[ k ] ) this[ k ].destroy();
		for ( const b of this.denBufs ) b.destroy();
		if ( this.envTex ) this.envTex.destroy();

	}

}
