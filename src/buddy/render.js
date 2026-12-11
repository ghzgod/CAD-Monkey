import { GPU } from '../engine/gpu/GPU.js';
import { RenderTarget, Texture } from '../engine/gpu/Texture.js';
import { ShadowUniforms, setShadowMap } from '../engine/render/wgsl/lighting.js';
import { Vector3, Vector4, Color } from '../engine/math/index.js';
import { Scene, OrthographicCamera } from '../engine/scene/index.js';
import { MeshRenderer } from '../engine/render/MeshRenderer.js';
import { FullscreenPass } from '../engine/render/FullscreenPass.js';
import { createViewUniforms, setFrameCamera } from '../engine/render/Frame.js';
import { SCENE_FORMATS, DEPTH_FORMAT } from '../engine/render/SceneRenderer.js';
import { Monkey } from '../monkey/Monkey.js';

// The overlay renderer: one full-viewport transparent canvas, but the monkey is drawn only into a small
// box around him (an offscreen target of about 2.4 x 3.4 body heights), composited into the canvas with a
// viewport. Pixel mapping is exact: world x = ( px - vw / 2 ) / ppm, world y = ( vh / 2 - py ) / ppm.

// The engine owns one device (GPU.init replaces it). The field screen calls GPU.init later, so a second call
// is turned into "reuse the device, point the context at the new canvas": nothing the buddy built goes stale.
export function installSharedDevice() {

	if ( GPU.__buddyShared ) return;
	GPU.__buddyShared = true;
	const orig = GPU.init.bind( GPU );
	GPU.init = async function ( opts = {} ) {

		if ( ! GPU.device ) return orig( opts );
		const { canvas, headless } = opts;
		if ( canvas && ! headless ) {

			GPU.canvas = canvas;
			GPU.context = canvas.getContext( 'webgpu' );
			GPU.format = navigator.gpu.getPreferredCanvasFormat();
			GPU.context.configure( { device: GPU.device, format: GPU.format, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST } );

		}

		return GPU;

	};

}

// theme -> light rig. A soft key from the upper left plus a cool or warm fill.
const RIGS = {
	dark: { sun: [ 3.4, 3.2, 2.9 ], sky: [ 0.55, 0.62, 0.8 ], exposure: 0.62, shadow: 0.5 },
	light: { sun: [ 3.8, 3.5, 3.1 ], sky: [ 0.85, 0.8, 0.72 ], exposure: 0.6, shadow: 0.3 },
};
const SUN_DIR = new Vector3( - 0.55, 0.62, 0.56 ).normalize();

const COMPOSITE = /* wgsl */`
fn fragment( in: FSIn ) -> vec4f {
	let src = textureSampleLevel( srcTex, smpLinearClamp, in.uv, 0.0 );
	// the target is supersampled: the linear fetch averages a 2 x 2 block, so rgb arrives already weighted by coverage
	let a0 = clamp( src.a, 0.0, 1.0 );
	let c = ( src.rgb / max( a0, 0.001 ) ) * frame.exposure;
	let m = clamp( ( c * ( 2.51 * c + 0.03 ) ) / ( c * ( 2.43 * c + 0.59 ) + 0.14 ), vec3f( 0.0 ), vec3f( 1.0 ) );
	var col = pow( m, vec3f( 1.0 / 2.2 ) );
	var a = clamp( src.a, 0.0, 1.0 );
	let px = in.uv * frame.outputResolution;
	// contact shadow: a soft ellipse under the feet ( debug = centre x, centre y, radius x, radius y; pad0 = opacity )
	let e = ( px - frame.debug.xy ) / max( frame.debug.zw, vec2f( 1.0 ) );
	let sh = ( 1.0 - smoothstep( 0.0, 1.0, length( e ) ) ) * frame.pad0;
	// eyelids: the eyes are painted on the skin, so a blink repaints each eye with the forehead beside it
	let blink = frame.waterAbsorption.x;
	var lid = 0.0;
	if ( blink > 0.01 ) {
		for ( var i = 0; i < 2; i = i + 1 ) {
			var ec = frame.waterScattering.xy;
			if ( i == 1 ) { ec = frame.waterAbsorption.yz; }
			let d = ( px - ec ) / vec2f( frame.waterScattering.z * 1.5, frame.waterScattering.z * 1.25 );
			lid = max( lid, 1.0 - smoothstep( 0.8, 1.0, length( d ) ) );
		}
		let off = vec2f( 0.0, - frame.waterScattering.z * 2.4 ) / frame.outputResolution;
		let skin = textureSampleLevel( srcTex, smpLinearClamp, in.uv + off, 0.0 );
		let sc = pow( clamp( ( skin.rgb / max( skin.a, 0.001 ) ) * frame.exposure, vec3f( 0.0 ), vec3f( 1.0 ) ), vec3f( 1.0 / 2.2 ) );
		col = mix( col, sc * 0.9, lid * blink * 0.92 * step( 0.5, a ) );
	}
	// premultiplied: the monkey over his shadow
	let sa = sh * ( 1.0 - a );
	let outA = a + sa;
	return vec4f( col * a, outA );
}`;

export class BuddyRenderer {

	constructor( canvas ) {

		this.canvas = canvas;
		this.ready = false;
		this.theme = 'dark';
		this.ss = 1.5; // supersampling of the offscreen target: smooth edges at any device pixel ratio
		this.bodyPx = 96;
		this.ppm = 240;
		this.vw = 1; this.vh = 1; this.dpr = 1;
		this.box = { x: 0, y: 0, w: 1, h: 1 };
		this.stats = { gpuMs: null, cpuMs: 0, frames: 0, timestamps: false };
		this.eyePx = null;
		this.blink = 0;
		this.shadow = { sx: 0, sy: 0, spread: 0, x: 0, y: 0, rx: 1, ry: 1, a: 0 };
		this._eyeRest = null;

	}

	async init( { skinned = 10 } = {} ) {

		installSharedDevice();
		if ( ! GPU.device ) await GPU.init( { canvas: null } );
		GPU.format = navigator.gpu.getPreferredCanvasFormat();
		this.format = GPU.format;
		this.ctx = this.canvas.getContext( 'webgpu' );
		this.ctx.configure( { device: GPU.device, format: this.format, alphaMode: 'premultiplied', usage: GPUTextureUsage.RENDER_ATTACHMENT } );
		// the lit materials bind a sun shadow map. Nothing here casts one: give them a 4 px stand-in unless the
		// field already made the real one, and switch the sampling off around every frame of ours.
		if ( ! ( ShadowUniforms.fields.count.value > 0 ) ) { this.shadowTex = new Texture( { label: 'buddyShadow', width: 4, height: 4, depth: 1, dimension: '2d-array', format: 'depth32float', usage: [ 'sample', 'render' ] } ); setShadowMap( this.shadowTex ); }
		this.mr = new MeshRenderer();
		this.mr.syncPipelines = true;
		this.scene = new Scene();
		this.camera = new OrthographicCamera( - 1, 1, 1, - 1, 0.1, 20 );
		this.camera.position.set( 0, 0, 5 );
		this.camera.updateMatrixWorld( true );
		this.block = createViewUniforms( 'buddyFrame' );
		const pack = this.block.onBeforePack;
		this.block.onBeforePack = () => {

			pack();
			const F = this.block.fields;
			const rig = RIGS[ this.theme ] || RIGS.dark;
			F.sunDir.value = SUN_DIR.clone();
			F.sunColor.value = new Color( ...rig.sun );
			F.skyIrradiance.value = new Color( ...rig.sky );
			F.horizonColor.value = new Color( ...rig.sky );
			F.exposure.value = rig.exposure;
			F.night.value = 0; F.cameraUnderwater.value = 0; F.envIntensity.value = 1; F.seaLevel.value = - 1000; F.cameraWaterHeight.value = - 1000;
			F.outputResolution.value.set( this.box.w, this.box.h );
			F.debug.value = new Vector4( this.shadow.x, this.shadow.y, this.shadow.rx, this.shadow.ry );
			F.pad0.value = this.shadow.a;
			F.waterAbsorption.value = new Vector3( this.blink, this.eyePx ? this.eyePx[ 1 ].x : 0, this.eyePx ? this.eyePx[ 1 ].y : 0 );
			F.waterScattering.value = new Vector3( this.eyePx ? this.eyePx[ 0 ].x : 0, this.eyePx ? this.eyePx[ 0 ].y : 0, this.eyePx ? this.eyePx.r : 1 );

		};

		this.rt = null;
		this.field = {
			scene: this.scene, camera: null, timeScale: 1, updates: [], terrainData: { heightAt: () => 0 },
			addUpdate( fn ) { this.updates.push( fn ); return () => { this.updates.splice( this.updates.indexOf( fn ), 1 ); }; },
		};
		this.monkey = new Monkey( this.field );
		await this.monkey.load( undefined, { furShells: skinned } );
		this.monkey.fur.setDistance( 8 ); // 10 shells: at 96 px tall the rest are invisible, and the overlay stays under 2 ms
		this.monkey.root.visible = true;
		this._initEyes();
		this.composite = null;
		this._initTimestamps();
		this.ready = true;
		return this;

	}

	// eye centres ( rest pose, model space ) ride the head joint
	async _initEyes() {

		try {

			const hc = await ( await fetch( import.meta.env.BASE_URL + 'models/monkey/head_check.json' ) ).json();
			const m = this.monkey.model;
			const headNode = m.gltf.nodes.findIndex( ( n ) => n.name === 'head' );
			this._eyeRest = { joint: m.skin.joints.indexOf( headNode ), pts: hc.eyes.map( ( e ) => e.center ), radius: hc.eyes[ 0 ].radius };

		} catch ( e ) { this._eyeRest = null; }

	}

	_initTimestamps() {

		const d = GPU.device;
		if ( ! GPU.hasTimestamp ) return;
		this.qs = d.createQuerySet( { type: 'timestamp', count: 4 } );
		this.qBuf = d.createBuffer( { size: 32, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC } );
		this.qRead = d.createBuffer( { size: 32, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ } );
		this.qBusy = false;
		this.stats.timestamps = true;

	}

	setTheme( t ) {

		this.theme = t === 'light' ? 'light' : 'dark';

	}

	resize( vw, vh, bodyPx, dpr ) {

		this.vw = vw; this.vh = vh; this.bodyPx = bodyPx; this.dpr = dpr;
		this.ppm = bodyPx / 0.4;
		const cw = Math.max( 1, Math.round( vw * dpr ) ), ch = Math.max( 1, Math.round( vh * dpr ) );
		if ( this.canvas.width !== cw || this.canvas.height !== ch ) { this.canvas.width = cw; this.canvas.height = ch; }
		// the box, in canvas pixels
		const bw = Math.round( bodyPx * 2.6 * dpr ), bh = Math.round( bodyPx * 3.4 * dpr );
		this.box.w = bw; this.box.h = bh;
		const ss = this.ss;
		if ( ! this.rt ) this.rt = new RenderTarget( Math.round( bw * ss ), Math.round( bh * ss ), { colors: SCENE_FORMATS.map( ( f, i ) => ( { format: f, name: 'c' + i } ) ), depth: DEPTH_FORMAT, label: 'buddy' } );
		else this.rt.setSize( Math.round( bw * ss ), Math.round( bh * ss ) );
		this.composite = null;

	}

	_composite() {

		if ( this.composite ) return this.composite;
		this.composite = new FullscreenPass( {
			label: 'buddy composite', colorFormats: [ this.format ],
			bindings: { srcTex: { texture: () => this.rt.textures[ 0 ] } },
			code: COMPOSITE,
		} );
		return this.composite;

	}

	// feet at ( fx, fy ) in CSS pixels ( y down ), shadow on the surface at sy
	place( fx, fy ) {

		const r = this.monkey.root;
		r.position.set( ( fx - this.vw / 2 ) / this.ppm, ( this.vh / 2 - fy ) / this.ppm, 0 );

	}

	// the projected eye positions in box-local pixels
	_updateEyes() {

		const e = this._eyeRest;
		if ( ! e || e.joint < 0 ) { this.eyePx = null; return; }
		const m = this.monkey.model, D = m.jointData, o = e.joint * 16;
		const out = [];
		for ( const p of e.pts ) {

			// joint matrix ( column major ) * rest point -> model space, then the model's group transform
			const x = D[ o ] * p[ 0 ] + D[ o + 4 ] * p[ 1 ] + D[ o + 8 ] * p[ 2 ] + D[ o + 12 ];
			const y = D[ o + 1 ] * p[ 0 ] + D[ o + 5 ] * p[ 1 ] + D[ o + 9 ] * p[ 2 ] + D[ o + 13 ];
			const z = D[ o + 2 ] * p[ 0 ] + D[ o + 6 ] * p[ 1 ] + D[ o + 10 ] * p[ 2 ] + D[ o + 14 ];
			const v = new Vector3( x, y, z ).applyMatrix4( m.group.matrixWorld );
			out.push( { x: ( v.x - this.camera.left ) * this.ppm * this.dpr, y: ( this.camera.top - v.y ) * this.ppm * this.dpr } );

		}

		out.r = e.radius * this.ppm * this.dpr;
		this.eyePx = out;

	}

	// one frame. dt: seconds of animation to advance ( 0 = redraw only ). Returns false when nothing was drawn.
	frame( dt ) {

		if ( ! this.ready || ! this.rt ) return false;
		const t0 = performance.now();
		const { vw, vh, ppm, dpr } = this;
		const root = this.monkey.root;
		// the box follows the feet, snapped to whole canvas pixels
		const fx = root.position.x * ppm + vw / 2, fy = vh / 2 - root.position.y * ppm;
		const bw = this.box.w / dpr, bh = this.box.h / dpr;
		const bx = Math.round( Math.min( Math.max( 0, fx - bw / 2 ), Math.max( 0, vw - bw ) ) * dpr ) / dpr;
		const by = Math.round( Math.min( Math.max( 0, fy - bh * 0.76 ), Math.max( 0, vh - bh ) ) * dpr ) / dpr;
		this.box.x = bx; this.box.y = by;
		const cam = this.camera;
		cam.left = ( bx - vw / 2 ) / ppm; cam.right = ( bx + bw - vw / 2 ) / ppm;
		cam.top = ( vh / 2 - by ) / ppm; cam.bottom = ( vh / 2 - by - bh ) / ppm;
		cam.updateProjectionMatrix();
		cam.updateMatrixWorld( true );
		// animation
		for ( const fn of this.field.updates.slice() ) fn( dt, this.field );
		root.updateMatrixWorld( true );
		this._updateEyes();
		// shadow under the feet, in box pixels
		const s = this.shadow;
		s.x = ( this.shadow.sx - bx ) * dpr; s.y = ( this.shadow.sy - by ) * dpr;
		s.rx = this.bodyPx * 0.34 * dpr * ( 1 + this.shadow.spread * 0.5 ); s.ry = this.bodyPx * 0.07 * dpr * ( 1 + this.shadow.spread * 0.5 );
		s.a = ( RIGS[ this.theme ] || RIGS.dark ).shadow * Math.max( 0, 1 - this.shadow.spread );

		GPU.beginFrame();
		const shadowOn = ShadowUniforms.fields.enabled.value;
		ShadowUniforms.fields.enabled.value = 0;
		setFrameCamera( cam, Math.round( this.box.w * this.ss ), Math.round( this.box.h * this.ss ), { block: this.block } );
		const rt = this.rt;
		const enc = GPU.getEncoder();
		const tsMain = this.qs ? { querySet: this.qs, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } : undefined;
		this.mr.render( this.scene, {
			label: 'buddy main', kind: 'main', camera: cam, frameBlock: this.block, layerMask: 1,
			colorViews: rt.textures.map( ( t ) => t.view() ), colorFormats: rt.formats,
			depthView: rt.depthTexture.view(), depthFormat: DEPTH_FORMAT,
			clearColors: [ [ 0, 0, 0, 0 ], [ 0, 0, 0, 0 ], [ 0, 0, 0, 0 ] ], clearDepth: 0, timestampWrites: tsMain,
		} );
		ShadowUniforms.fields.enabled.value = shadowOn;
		const pass = this._composite();
		pass.timestampWrites = this.qs ? { querySet: this.qs, beginningOfPassWriteIndex: 2, endOfPassWriteIndex: 3 } : null;
		// the clear covers the whole canvas, the draw only the box
		const view = this.ctx.getCurrentTexture().createView();
		pass.render( { colorViews: [ view ], clear: [ 0, 0, 0, 0 ], viewport: [ Math.round( bx * dpr ), Math.round( by * dpr ), this.box.w, this.box.h, 0, 1 ], frameBlock: this.block } );
		if ( this.qs && ! this.qBusy ) {

			enc.resolveQuerySet( this.qs, 0, 4, this.qBuf, 0 );
			enc.copyBufferToBuffer( this.qBuf, 0, this.qRead, 0, 32 );
			this.qBusy = true;

		}

		const wantRead = this.qBusy && ! this._reading;
		GPU.submit();
		if ( wantRead ) {

			this._reading = true;
			this.qRead.mapAsync( GPUMapMode.READ ).then( () => {

				const t = new BigUint64Array( this.qRead.getMappedRange().slice( 0 ) );
				this.qRead.unmap();
				const main = Number( t[ 1 ] - t[ 0 ] ) / 1e6, comp = Number( t[ 3 ] - t[ 2 ] ) / 1e6;
				if ( main >= 0 && comp >= 0 && main < 1000 ) { this.stats.gpuMs = main + comp; this.stats.gpuMain = main; this.stats.gpuComp = comp; this.stats.samples = ( this.stats.samples || [] ).concat( main + comp ).slice( - 240 ); }
				this.qBusy = false; this._reading = false;

			} ).catch( () => { this.qBusy = false; this._reading = false; } );

		}

		this.stats.frames ++;
		this.stats.cpuMs = performance.now() - t0;
		return true;

	}

	// give back what the renderer owns ( the offscreen target, the stand-in shadow map, the model )
	dispose() {

		try { if ( this.monkey ) this.monkey.dispose(); } catch ( e ) { /* half built */ }
		for ( const o of [ this.rt, this.qs ] ) { try { if ( o && o.destroy ) o.destroy(); } catch ( e ) { /* already gone */ } }
		this.rt = null;

	}

	clear() {

		if ( ! this.ready ) return;
		const enc = GPU.getEncoder();
		const p = enc.beginRenderPass( { colorAttachments: [ { view: this.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [ 0, 0, 0, 0 ] } ] } );
		p.end();
		GPU.submit();

	}

}
