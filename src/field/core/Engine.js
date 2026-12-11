import { GPU } from '../../engine/gpu/GPU.js';
import { PerspectiveCamera } from '../../engine/scene/Camera.js';
import { Scene } from '../../engine/scene/Scene.js';
import { MeshRenderer } from '../../engine/render/MeshRenderer.js';
import { FrameUniforms } from '../../engine/render/Frame.js';

// Tidewater's core/Engine.js for a page that already owns the canvas: the Field is handed a canvas
// (the app shell, or a test page) instead of creating one in a container, and sizes the drawing
// buffer from the canvas's CSS size. Same public surface the rest of the stack reads: `width`,
// `height`, `camera`, `scene`, `meshRenderer`, `domElement`.
export class Engine {

	constructor( canvas ) {

		this.canvas = canvas;
		this.domElement = canvas;
		this.renderScale = 1; // device pixels per CSS pixel
		this.cssWidth = 0;
		this.cssHeight = 0;
		this.onResize = [];

	}

	async init() {

		const canvas = this.canvas;
		if ( ! GPU.device ) await GPU.init( { canvas } );
		else if ( GPU.canvas !== canvas ) {

			// a device made for another canvas: draw into this one
			GPU.canvas = canvas;
			GPU.context = canvas.getContext( 'webgpu' );
			GPU.context.configure( { device: GPU.device, format: GPU.format, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST } );

		}

		this.meshRenderer = new MeshRenderer();
		this.meshRenderer.syncPipelines = false; // compile in the background (Field.precompile waits for them)
		this.camera = new PerspectiveCamera( 55, 16 / 9, 0.05, 80000 );
		this.scene = new Scene();
		this.resize();

	}

	setRenderScale( s ) {

		this.renderScale = s;
		this.resize();

	}

	get width() {

		return this.canvas.width;

	}

	get height() {

		return this.canvas.height;

	}

	// w, h: CSS pixels (default: the canvas's laid-out size, else its attribute size)
	resize( w = 0, h = 0 ) {

		w = w || this.canvas.clientWidth || this.canvas.width || 1280;
		h = h || this.canvas.clientHeight || this.canvas.height || 720;
		this.cssWidth = w;
		this.cssHeight = h;
		const dpr = this.renderScale;
		this.canvas.width = Math.max( 1, Math.floor( w * dpr ) );
		this.canvas.height = Math.max( 1, Math.floor( h * dpr ) );
		this.camera.aspect = w / h;
		this.camera.updateProjectionMatrix();
		FrameUniforms.fields.outputResolution.value.set( this.canvas.width, this.canvas.height );
		for ( const f of this.onResize ) f( w, h );

	}

}
