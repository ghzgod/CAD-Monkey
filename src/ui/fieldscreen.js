// The second half of the app: the pad, the launch, the flight and the result.
//
//   enter( model, spec, launch )   fade from the hangar to the field, put the rocket on the pad, monkey does the prep
//   arming key -> simulate in a worker -> countdown -> ignition -> playback -> result card
//
// The physics runs in a worker from the moment the user arms, so the result is waiting at ignition. Nothing here
// feeds back into the physics: playback reads FlightResult.samples, the thermal visual reads FlightResult.thermal.

import { Field } from '../field/Field.js';
import { RocketActor } from '../field/RocketActor.js';
import { createCanopy } from '../field/Chute.js';
import { Monkey } from '../monkey/Monkey.js';
import { S, SAMPLE_STRIDE } from '../physics/sample.js';
import { Vector3, Quaternion, Matrix4 } from '../engine/math/index.js';
import { toLinear } from '../hangar/materials.js';
import * as sound from '../audio/ui.js';
import { FlightAudio } from '../audio/flight.js';
import { HeatFX } from './heat.js';
import { icon } from './icons.js';
import { esc, clamp } from './util.js';
import { FILAMENT_COLOURS, chuteMass, randomSeed, motorName, defaultEnv } from './launch.js';

// rain falls from a near-overcast deck: under RAIN_MIN_CLOUD cover there is no rain, and switching rain on brings the cloud to RAIN_CLOUD
const RAIN_MIN_CLOUD = 0.7, RAIN_CLOUD = 0.85;

const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
const COMPASS = [ 'north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west' ];
const compass = ( rad ) => COMPASS[ Math.round( ( ( rad % ( 2 * Math.PI ) + 2 * Math.PI ) % ( 2 * Math.PI ) ) / ( Math.PI / 4 ) ) % 8 ];
const GUSTS = [ [ 0.15, 'Calm' ], [ 0.35, 'Light' ], [ 0.6, 'Moderate' ], [ 1.01, 'Strong' ] ];
const gustName = ( g ) => GUSTS.find( ( x ) => g < x[ 0 ] )[ 1 ];
const clock = ( h ) => { const m = Math.round( h * 60 ), hh = Math.floor( m / 60 ) % 24, mm = m % 60; return ( ( hh + 11 ) % 12 + 1 ) + ':' + String( mm ).padStart( 2, '0' ) + ( hh < 12 ? ' am' : ' pm' ); };
const dateOf = ( doy ) => new Date( 2026, 0, Math.round( doy ) ).toLocaleDateString( 'en-US', { month: 'long', day: 'numeric', year: 'numeric' } );

const FAIL = {
	flutter: 'Fin flutter', mountSoftening: 'Motor mount softened', motorKickout: 'Motor kicked out', buckling: 'Body buckled', couplerShear: 'Coupler sheared',
	unstable: 'Unstable flight', noDeploy: 'Parachute never opened', landingDamage: 'Landing damage', cato: 'Motor failed on the pad',
};
const EVENT_TEXT = {
	ignition: () => 'Ignition', burnout: () => 'Burnout', apogee: ( e, c ) => 'Top at ' + Math.round( c.apogee ) + ' m', ejection: () => 'Ejection charge',
	deploy: () => 'Parachute open', monkeyRelease: () => 'Monkey lets go', landing: () => 'Touchdown',
};

const zeroScale = () => new Matrix4().makeScale( 1e-4, 1e-4, 1e-4 );

export class FieldScreen {

	constructor( app ) {

		this.app = app;
		this.root = null;
		this.canvas = null;
		this.field = null;
		this.monkey = null;
		this.audio = new FlightAudio();
		this.heat = null;
		this.phase = 'none'; // loading, prep, ready, armed, countdown, flight, result
		this.steps = [];
		this.model = null; this.spec = null; this.launch = null;
		this.debris = null;
		this.prepped = false;
		this.fx = [];
		this.result = null;
		this.simPromise = null;
		this.simMs = 0;
		this.hud = { alt: 0, speed: 0, accel: 0 };
		this.log = [];
		this._s = { pos: new Vector3(), vel: new Vector3(), q: new Quaternion(), thrust: 0, chute: 0, burning: false };
		this._frame = 0;
		this.build();

	}

	// ------------------------------------------------------------------ markup

	build() {

		const host = document.getElementById( 'field-ui' );
		this.root = host;
		const slider = ( id, label, min, max, step, val, out ) => `<div class="slider"><div class="top-line"><span>${ label }</span><b id="${ id }-v">${ out }</b></div><input type="range" id="${ id }" min="${ min }" max="${ max }" step="${ step }" value="${ val }"></div>`;
		host.innerHTML = `
	<div class="cam" id="f-cam"></div>
	<div class="status" id="f-status" hidden><span id="f-status-t"></span><button class="btn sm" id="f-hurry">Skip ahead</button></div>
	<div class="toast" id="f-toast" hidden></div>

	<div class="slab cond st-pad" id="f-cond">
		<div class="head"><h2>Conditions</h2><button class="btn" id="w-random" style="margin-left:auto;height:28px;padding:0 10px">${ icon( 'i-dice' ) }Random day</button></div>
		<section>
			${ slider( 'w-hour', 'Time of day', 5, 21, 0.05, 16.67, '' ) }
			<div class="field-row"><span class="lbl">Date</span><span class="val" id="w-date"></span></div>
			<div class="field-row"><span class="lbl">Latitude</span><span class="val" id="w-lat"></span></div>
		</section>
		<section>
			${ slider( 'w-cloud', 'Clouds', 0, 100, 1, 20, '' ) }
			${ slider( 'w-wind', 'Wind at 10 m', 0, 14, 0.5, 4, '' ) }
			${ slider( 'w-dir', 'Wind from', 0, 359, 1, 270, '' ) }
			${ slider( 'w-gust', 'Gusts', 0, 100, 1, 25, '' ) }
			<div class="field-row"><span class="lbl">Temperature</span><span class="val" id="w-temp"></span></div>
			<div class="field-row"><span class="lbl">Humidity</span><span class="val" id="w-hum"></span></div>
			<div class="field-row"><span class="lbl">Rain</span><span class="toggle"><input type="checkbox" id="w-rain"><i></i></span></div>
		</section>
	</div>

	<div class="slab plan st-pad" id="f-plan">
		<section><h3 id="f-motor-h">Motor</h3><div class="motors" id="f-motors"></div></section>
		<section>
			<h3>Recovery</h3>
			<div class="field-row"><span class="lbl">Parachute opens</span><div class="seg-ctl" id="f-deploy"><label><input type="radio" name="fdp" value="ejection"><span>On ejection</span></label><label><input type="radio" name="fdp" value="apogee"><span>At the top</span></label></div></div>
			<div class="field-row"><span class="lbl">Parachute</span><select class="sel" id="f-chute"></select></div>
		</section>
		<section>
			<h3>Monkey</h3>
			<div class="field-row"><span class="lbl">Ride on the rocket</span><span class="toggle"><input type="checkbox" id="f-ride"><i></i></span></div>
			<div class="field-row"><span class="lbl">Comes down with</span><div class="seg-ctl" id="f-canopy"><label><input type="radio" name="fcn" value="umbrella"><span>Umbrella</span></label><label><input type="radio" name="fcn" value="parachute"><span>Parachute</span></label></div></div>
		</section>
	</div>

	<div class="tabs st-pad" id="f-tabs"><button class="btn" data-sheet="cond">Conditions</button><button class="btn" data-sheet="plan">Motor and monkey</button></div>

	<div class="slab dock armwrap st-pad" id="f-dock">
		<div class="lcd"><span class="n" data-ghost="888" id="lcd-top">0</span><span class="u">Forecast top, m</span></div>
		<div class="lcd"><span class="n" data-ghost="88" id="lcd-count">10</span><span class="u">Countdown, s</span></div>
		<div class="arm">
			<div><div class="lamp"></div><label class="keysw" aria-label="Arming key"><input type="checkbox" id="key" disabled><span class="k"></span></label><div class="lbl" id="key-lbl">Turn to arm</div></div>
			<div class="launchwell"><button class="dome" id="dome">Launch</button><div class="cover" id="cover"></div></div>
		</div>
	</div>

	<div class="slab tele st-fly" id="f-tele">
		<div class="head"><h2>Flight</h2><span class="sub" id="t-seed"></span></div>
		<div class="lcds">
			<div class="lcd big"><span class="n" data-ghost="8888" id="t-alt">0</span><span class="u">Altitude, m</span></div>
			<div class="lcd"><span class="n" data-ghost="888" id="t-spd">0</span><span class="u">Speed, m/s</span></div>
			<div class="lcd"><span class="n" data-ghost="88.8" id="t-acc">0</span><span class="u">Accel, m/s²</span></div>
		</div>
		<div class="events" id="t-events"></div>
		<div class="monkeyline" id="t-monkey" hidden></div>
	</div>
	<div class="slab scrub st-fly" id="f-scrub">
		<button class="btn" id="s-1x" style="height:30px">1×</button>
		<button class="btn" id="s-q" style="height:30px">¼×</button>
		<div class="track" id="s-track"><b id="s-fill"></b></div>
		<span class="t" id="s-time"></span>
	</div>

	<div class="dim st-res"></div>
	<div class="slab center result st-res" id="f-result">
		<div class="hero"><span class="letter" id="r-grade">-</span><div><h2 id="r-title"></h2><div class="seed" id="r-sub"></div><div class="seed" id="r-rate"></div></div></div>
		<div class="pair" id="r-pair"></div>
		<div id="r-fails"></div>
		<div class="ok" id="r-monkey" hidden></div>
		<div class="actions">
			<button class="btn primary" id="r-again">${ icon( 'i-replay' ) }Fly again</button>
			<button class="btn" id="r-seed">${ icon( 'i-dice' ) }New seed</button>
			<button class="btn" id="r-back">${ icon( 'i-back' ) }Back to the hangar</button>
		</div>
	</div>`;
		this.q = ( id ) => host.querySelector( '#' + id );
		const fade = document.createElement( 'div' );
		fade.id = 'fade'; fade.innerHTML = '<span id="fade-t">Setting up the field</span>';
		document.body.appendChild( fade );
		this.fade = fade;
		this.wire();

	}

	wire() {

		const q = this.q;
		const env = () => this.launch.env;
		const on = ( id, ev, fn ) => q( id ).addEventListener( ev, fn );
		const weather = ( fn ) => ( e ) => { if ( this.locked() ) return; fn( e ); this.applyWeather(); };
		on( 'w-hour', 'input', weather( ( e ) => { env().sun.hour = +e.target.value; } ) );
		on( 'w-cloud', 'input', weather( ( e ) => { env().cloud = +e.target.value / 100; if ( env().cloud < RAIN_MIN_CLOUD ) env().rain = 0; } ) );
		on( 'w-wind', 'input', weather( ( e ) => { env().windSpeed = +e.target.value; } ) );
		on( 'w-dir', 'input', weather( ( e ) => { env().windFrom = +e.target.value * Math.PI / 180; } ) );
		on( 'w-gust', 'input', weather( ( e ) => { env().gustiness = +e.target.value / 100; } ) );
		on( 'w-rain', 'change', weather( ( e ) => { env().rain = e.target.checked ? 0.7 : 0; if ( env().rain ) env().cloud = Math.max( env().cloud, RAIN_CLOUD ); sound.click( e.target.checked ); } ) );
		on( 'w-random', 'click', weather( () => {

			const e = env(), r = Math.random;
			e.sun.hour = 7 + r() * 12; e.cloud = Math.round( r() * r() * 100 ) / 100 + ( r() < 0.2 ? 0.5 : 0 ); e.cloud = clamp( e.cloud, 0, 1 );
			e.windSpeed = Math.round( r() * r() * 11 * 2 ) / 2; e.windFrom = r() * 2 * Math.PI; e.gustiness = Math.round( r() * 60 ) / 100;
			e.rain = r() < 0.15 ? 0.7 : 0; if ( e.rain ) e.cloud = Math.max( e.cloud, RAIN_CLOUD ); sound.tick();

		} ) );

		this.on( 'f-motors', 'click', ( e ) => { const m = e.target.closest( '.motor' ); if ( ! m || this.locked() ) return; sound.tick(); this.setMotor( m.dataset.id ); } );
		this.on( 'f-deploy', 'change', ( e ) => { if ( this.locked() ) return; sound.click( true ); this.launch.deploy = e.target.value; this.launch.delay = e.target.value === 'apogee' ? 0 : this.delayFor( this.launch.motorId ); this.recompute(); } );
		on( 'f-chute', 'change', ( e ) => { if ( this.locked() ) return; this.launch.parachute.diameter = +e.target.value; this.launch.parachute.mass = chuteMass( +e.target.value ); sound.tick(); this.recompute(); } );
		on( 'f-ride', 'change', ( e ) => { if ( this.locked() ) return; this.launch.monkey.ride = e.target.checked; sound.click( e.target.checked ); this.syncPlan(); } );
		this.on( 'f-canopy', 'change', ( e ) => { if ( this.locked() ) return; this.launch.monkey.canopy = e.target.value; sound.click( true ); } );

		on( 'key', 'change', ( e ) => this.onKey( e.target.checked ) );
		on( 'dome', 'click', () => this.onDome() );
		on( 'f-hurry', 'click', () => { sound.tick(); this.hurry = true; if ( this.field ) this.field.setTimeScale( 8 ); this.q( 'f-hurry' ).hidden = true; } );
		on( 's-1x', 'click', () => { sound.tick(); this.setSpeed( 1 ); } );
		on( 's-q', 'click', () => { sound.tick(); this.setSpeed( 0.25 ); } );
		on( 'r-again', 'click', () => { sound.tick(); this.again( false ); } );
		on( 'r-seed', 'click', () => { sound.tick(); this.again( true ); } );
		on( 'r-back', 'click', () => { sound.tick(); this.leave(); } );
		on( 'f-tabs', 'click', ( e ) => {

			const b = e.target.closest( 'button' ); if ( ! b ) return;
			sound.tick();
			const s = b.dataset.sheet;
			this.sheet = this.sheet === s ? null : s;
			if ( this.sheet ) document.body.dataset.fsheet = this.sheet; else delete document.body.dataset.fsheet;
			for ( const x of this.root.querySelectorAll( '#f-tabs button' ) ) x.classList.toggle( 'on', x.dataset.sheet === this.sheet );

		} );

	}

	on( id, ev, fn ) { this.q( id ).addEventListener( ev, fn ); }

	locked() { return this.phase !== 'prep' && this.phase !== 'ready'; }

	// ------------------------------------------------------------------ entering the field

	async enter( model, spec, launch ) {

		const app = this.app;
		app.begin();
		try {

			this.phase = 'loading';
			this.model = model; this.spec = spec || model.spec; this.launch = launch;
			this.fade.classList.add( 'on' );
			await sleep( 420 );
			if ( app.hangar ) app.hangar.stop();
			app.setScreen( 'pad' );
			this.showUI();
			await this.ensureField();
			await this.setup();
			this.fade.classList.remove( 'on' );

		} finally { app.done(); }
		this.beginPrep();

	}

	showUI() {

		if ( ! this.canvas ) {

			const c = document.createElement( 'canvas' );
			c.id = 'field';
			document.getElementById( 'stage' ).after( c );
			this.canvas = c;

		}

		this.canvas.style.display = 'block';

	}

	async ensureField() {

		if ( this.field ) { this.field.resize(); this.field.start(); return; }
		const field = this.field = new Field( this.canvas );
		await field.init( this.launch.env );
		field.resize();
		this.heat = new HeatFX( field );
		field.addUpdate( ( dt ) => this.frame( dt ) );
		field.on( 'camera', ( n ) => this.drawCamera( n ) );
		field.on( 'autotrack', () => this.drawCamera( field.cameras.name ) );
		field.on( 'ignition', ( e ) => this.onEvent( e ) );
		for ( const t of [ 'railExit', 'burnout', 'apogee', 'ejection', 'deploy', 'monkeyRelease', 'landing' ] ) field.on( t, ( e ) => this.onEvent( e ) );
		field.on( 'end', () => this.onEnd() );
		const monkey = this.monkey = new Monkey( field );
		monkey.setCanopyFactory( createCanopy );
		await monkey.load();
		field.start();
		window.cadMonkey.field = field;
		window.cadMonkey.monkey = monkey;
		new ResizeObserver( () => { if ( this.canvas.style.display !== 'none' ) field.resize(); } ).observe( this.canvas );

	}

	/** put the rocket, the weather and the plan panels in their starting state */
	async setup() {

		const { field, model, spec } = this;
		const app = this.app;
		this.fx = []; this.result = null; this.simPromise = null; this.armed = false; this.hurry = false;
		this.steps = []; this.log = [];
		field.setTimeScale( 1 );
		field.stop();
		if ( this.debris ) { this.debris.dispose(); this.debris = null; }
		this.heat.reset();
		// which prep this rocket gets: the Falcon has hinged legs and a twist-off engine section, others just the motor
		const legs = model.parts.filter( ( p ) => p.flight && p.flight.hinge && ! p.flight.removed );
		const engine = legs.length ? model.parts.find( ( p ) => p.flight && p.flight.removed ) : null;
		this.legs = legs; this.engine = engine || null;
		let shown = model;
		if ( engine ) shown = { ...model, parts: model.parts.map( ( p ) => ( p === engine ? { ...p, flight: { ...p.flight, removed: false } } : p ) ) };
		field.rocket.setMode( app.mode );
		field.setRocket( shown );
		this.tint();
		if ( engine ) for ( const l of legs ) field.rocket.setPartPose( l.id, new Matrix4().fromArray( l.assembled ) ); // stowed
		this.prepped = false;
		const meta = this.motorMeta();
		field.pad.setMotorDiameter( meta ? Math.round( meta.diameter * 1000 ) : 18 );
		field.setEnvironment( this.launch.env );
		this.groundCam();
		this.audio.setEnvironment( this.launch.env );
		const m = this.monkey;
		m.clearCanopy(); m.letGoOfRocket();
		m.placeAt( 1.1, 1.4, Math.PI );
		m.play( 'idle' );
		this.q( 'key' ).checked = false; this.q( 'key' ).disabled = true;
		this.q( 'lcd-count' ).textContent = '10';
		this.q( 'f-toast' ).hidden = true;
		this.syncWeather(); this.syncPlan(); this.recompute();
		document.body.dataset.fphase = 'prep';

	}

	/** the hangar's colours on the field's materials: the filament colour as printed, and any part the user coloured */
	tint() {

		const { app, field } = this;
		if ( ! app.hangar ) return;
		const mode = app.mode;
		const fil = toLinear( FILAMENT_COLOURS[ app.print.filament ] || '#cccccc' );
		for ( const [ id, e ] of field.rocket.parts ) {

			const o = app.hangar.overrides[ mode ].get( id );
			const base = o && o.base ? o.base : ( mode === 'printed' ? fil : null );
			if ( base ) e.mat.uniforms.color.value.setRGB( base[ 0 ], base[ 1 ], base[ 2 ] );

		}

	}

	/** the pad camera: low, 2 m off to the side, so the rocket and the monkey's hands fill the view */
	groundCam() {

		const { field } = this;
		field.setCamera( 'ground' );
		const c = field.pad.controllerPosition(), n = Math.hypot( c.x, c.z ) || 1;
		field.cameras.ground.pos.set( - c.z / n * 2.2, 0.62, c.x / n * 2.2 );
		field.cameras.autoTrack = true;
		this.drawCamera( 'ground' );

	}

	motorMeta( id = this.launch && this.launch.motorId ) { return this.app.motors.find( ( m ) => m.id === id ) || null; }

	delayFor( id ) {

		const m = this.motorMeta( id );
		if ( ! m || ! m.delays.length ) return 0;
		const want = this.launch.delay;
		return m.delays.reduce( ( a, b ) => ( Math.abs( b - want ) < Math.abs( a - want ) ? b : a ), m.delays[ 0 ] );

	}

	// ------------------------------------------------------------------ pad prep, the monkey's hands

	async beginPrep() {

		const { field, monkey, model } = this;
		const token = this.token = ( this.token || 0 ) + 1;
		this.phase = 'prep';
		this.setStatus( this.legs.length ? 'Monkey is getting the rocket ready' : 'Monkey is loading the motor' );
		const L = model.spec.length;
		const mount = model.spec.mount;
		const yAft = mount ? L - mount.sAft : 0;
		const meta = this.motorMeta();
		const opts = {
			legs: this.engine ? this.legs : [], engineSection: this.engine,
			motorSlot: { position: [ 0, yAft, 0 ], length: meta ? meta.length : 0.07, diameter: meta ? meta.diameter : 0.018 },
			igniter: { position: [ 0, Math.max( 0, yAft - 0.004 ), 0 ] },
			rocketActor: field.rocket,
			onStep: ( s ) => {

				this.steps.push( s );
				if ( s === 'engineSectionDown' ) this.dropEngine();
				if ( s === 'igniterClipped' ) this.audio.fizz( field.pad.clipPositions()[ 0 ] || field.pad.rodBase() );
				const text = s.startsWith( 'leg:' ) ? 'Unfolding a landing leg' : { engineSection: 'Twisting the engine section off', engineSectionDown: 'Engine section set on the grass', motor: 'Sliding the motor in', igniter: 'Clipping the igniter', igniterClipped: 'Igniter clipped', done: '' }[ s ];
				if ( text !== undefined ) this.setStatus( text );

			},
		};
		await monkey.wander( { points: 1, radius: 1.4, minRadius: 0.8 } ).catch( () => {} );
		if ( token !== this.token ) return;
		await monkey.prepPad( opts );
		if ( token !== this.token ) return;
		this.prepped = true;
		await monkey.goToController( field.pad.controller );
		if ( token !== this.token ) return;
		this.setStatus( '' );
		this.phase = 'ready';
		document.body.dataset.fphase = 'ready';
		this.q( 'key' ).disabled = false;
		this.q( 'key-lbl' ).textContent = 'Turn to arm';
		this.q( 'f-hurry' ).hidden = false;
		field.setTimeScale( 1 );

	}

	/** the engine section stays where the monkey put it: it moves to its own actor so the rocket can fly without it */
	dropEngine() {

		const { field, engine, model } = this;
		if ( ! engine || this.debris ) return;
		const actor = field.rocket;
		const W = actor.partWorldMatrix( engine.id );
		if ( ! W ) return;
		const A = new Matrix4().fromArray( engine.assembled );
		const G = W.clone().multiply( A.clone().invert() );
		const p = new Vector3(), q = new Quaternion(), s = new Vector3();
		G.decompose( p, q, s );
		const d = new RocketActor( field );
		d.mode = actor.mode;
		d.setRocket( { ...model, parts: [ { ...engine, flight: { ...engine.flight, removed: false, hinge: null } } ] } );
		d.setPose( p, q );
		this.debris = d;
		if ( actor.parts.get( engine.id ) ) { const mat = actor.parts.get( engine.id ).mat, c = d.parts.get( engine.id ).mat; c.uniforms.color.value.copy( mat.uniforms.color.value ); }
		actor.setPartPose( engine.id, zeroScale() );

	}

	setStatus( t ) {

		const s = this.q( 'f-status' );
		s.hidden = ! t;
		this.q( 'f-status-t' ).textContent = t || '';

	}

	// ------------------------------------------------------------------ weather and plan panels

	syncWeather() {

		const e = this.launch.env, q = this.q;
		q( 'w-hour' ).value = e.sun.hour; q( 'w-cloud' ).value = Math.round( e.cloud * 100 ); q( 'w-wind' ).value = e.windSpeed;
		q( 'w-dir' ).value = Math.round( ( ( e.windFrom * 180 / Math.PI ) % 360 + 360 ) % 360 ); q( 'w-gust' ).value = Math.round( e.gustiness * 100 ); q( 'w-rain' ).checked = e.rain > 0.05;
		q( 'w-hour-v' ).textContent = clock( e.sun.hour ); q( 'w-cloud-v' ).textContent = Math.round( e.cloud * 100 ) + '%';
		q( 'w-wind-v' ).textContent = e.windSpeed.toFixed( 1 ) + ' m/s'; q( 'w-dir-v' ).textContent = 'from the ' + compass( e.windFrom );
		q( 'w-gust-v' ).textContent = gustName( e.gustiness );
		q( 'w-date' ).textContent = dateOf( e.sun.dayOfYear );
		q( 'w-lat' ).textContent = Math.abs( e.sun.latitude ).toFixed( 1 ) + '° ' + ( e.sun.latitude >= 0 ? 'N' : 'S' );
		q( 'w-temp' ).textContent = Math.round( e.temperature - 273.15 ) + ' °C'; q( 'w-hum' ).textContent = Math.round( e.humidity * 100 ) + '%';

	}

	/** one set of values drives the field and launch.env, which is the same object the physics receives */
	applyWeather() {

		const e = this.launch.env;
		if ( e.rain && e.cloud < RAIN_MIN_CLOUD ) e.rain = 0; // no rain out of a mostly clear sky
		this.syncWeather();
		this.field.setEnvironment( this.launch.env );
		this.audio.setEnvironment( this.launch.env );
		this.recompute();

	}

	syncPlan() {

		const { launch, q } = this;
		const motors = this.app.motors;
		const m = this.motorMeta();
		q( 'f-motor-h' ).textContent = m ? `Motor, fits the ${ Math.round( m.diameter * 1000 ) } mm mount` : 'Motor';
		q( 'f-motors' ).innerHTML = motors.map( ( x ) => `<div class="motor${ x.id === launch.motorId ? ' on' : '' }" data-id="${ esc( x.id ) }" role="button" tabindex="0"><b>${ esc( motorName( x ) ) }</b><span class="d">${ x.totalImpulse.toFixed( 1 ) } Ns</span><span class="d" data-top="${ esc( x.id ) }"></span></div>` ).join( '' );
		for ( const r of this.root.querySelectorAll( '#f-deploy input' ) ) r.checked = r.value === launch.deploy;
		for ( const r of this.root.querySelectorAll( '#f-canopy input' ) ) r.checked = r.value === launch.monkey.canopy;
		q( 'f-ride' ).checked = launch.monkey.ride;
		const sizes = [ 0.3, 0.45, 0.6, 0.75, 0.9 ];
		if ( ! sizes.includes( launch.parachute.diameter ) ) sizes.push( launch.parachute.diameter );
		sizes.sort( ( a, b ) => a - b );
		q( 'f-chute' ).innerHTML = sizes.map( ( d ) => `<option value="${ d }"${ d === launch.parachute.diameter ? ' selected' : '' }>${ Math.round( d * 100 ) } cm nylon</option>` ).join( '' );
		this.fillForecasts();

	}

	/** forecast top for each motor in the list, from the physics' quick estimate */
	fillForecasts() {

		const token = ( this._fc = ( this._fc || 0 ) + 1 );
		const app = this.app;
		( async () => {

			for ( const x of app.motors.slice( 0, 60 ) ) {

				if ( token !== this._fc ) return;
				try {

					await app.physics.prepare( x.id );
					const r = app.physics.rate( this.spec, { ...this.launch, motorId: x.id, delay: x.delays.length ? x.delays[ Math.floor( x.delays.length / 2 ) ] : 0 } );
					const el = this.root.querySelector( `[data-top="${ CSS.escape( x.id ) }"]` );
					if ( el && r && r.estimate ) el.textContent = Math.round( r.estimate.apogee ) + ' m';

				} catch ( _ ) { /* leave blank */ }

			}

		} )();

	}

	setMotor( id ) {

		const m = this.motorMeta( id );
		if ( ! m ) return;
		this.launch.motorId = id;
		this.launch.delay = this.launch.deploy === 'apogee' ? 0 : this.delayFor( id );
		this.app.L.motorId = id; this.app.L.delay = this.launch.delay;
		this.field.pad.setMotorDiameter( Math.round( m.diameter * 1000 ) );
		for ( const el of this.root.querySelectorAll( '#f-motors .motor' ) ) el.classList.toggle( 'on', el.dataset.id === id );
		this.q( 'f-motor-h' ).textContent = `Motor, fits the ${ Math.round( m.diameter * 1000 ) } mm mount`;
		this.recompute();

	}

	/** the forecast top on the dock: the physics' quick estimate for the current motor and weather */
	async recompute() {

		const token = ( this._rc = ( this._rc || 0 ) + 1 );
		try {

			await this.app.physics.prepare( this.launch.motorId );
			if ( token !== this._rc ) return;
			const r = this.app.physics.rate( this.spec, this.launch );
			this.q( 'lcd-top' ).textContent = r && r.estimate ? String( Math.round( r.estimate.apogee ) ) : '0';

		} catch ( _ ) { this.q( 'lcd-top' ).textContent = '0'; }

	}

	// ------------------------------------------------------------------ arming and the launch

	onKey( on ) {

		sound.keyTurn( on ); setTimeout( () => sound.coverFlip( on ), 120 );
		if ( on && this.phase === 'ready' ) {

			this.phase = 'armed';
			document.body.dataset.fphase = 'armed';
			this.startSim();
			this.sparks();

		} else if ( ! on && ( this.phase === 'armed' ) ) {

			this.phase = 'ready';
			document.body.dataset.fphase = 'ready';
			this.simPromise = null;
			this.stopSparks();

		}

	}

	/** the physics starts when the user arms, in the worker: the result is ready by ignition */
	startSim() {

		const t0 = performance.now();
		const launch = JSON.parse( JSON.stringify( this.launch ) );
		this.simLaunch = launch;
		this.simPromise = this.app.physics.simulate( this.spec, launch ).then( ( r ) => { this.simMs = performance.now() - t0; return r; } );
		this.simPromise.catch( ( e ) => console.error( 'simulate failed', e ) );

	}

	sparks() {

		this.stopSparks();
		const { field } = this;
		const fire = () => { for ( const c of field.pad.clipPositions() ) field.plume.igniterSpark( c ); this.audio.fizz( field.pad.clipPositions()[ 0 ] || field.pad.rodBase() ); };
		fire();
		this._sparkTimer = setInterval( fire, 1400 );

	}

	stopSparks() { clearInterval( this._sparkTimer ); this._sparkTimer = 0; }

	async onDome() {

		if ( this.phase !== 'armed' ) return;
		const token = this.token;
		this.phase = 'countdown';
		document.body.dataset.fphase = 'countdown';
		sound.thunk();
		const { field, monkey, launch } = this;
		const ride = !! launch.monkey.ride;
		this.setStatus( 'Monkey is pressing the button' );
		await monkey.launch( field.pad.controller );
		if ( token !== this.token ) return;
		// the countdown: he has to get on the rocket before it goes
		const N = ride ? 10 : 5;
		const start = field.time;
		let gripped = ! ride;
		if ( ride ) monkey.ride( ( t ) => this.gripFrame( t ), { radius: Math.max( 0.018, this.spec.refRadius ), clock: () => this.rideClock() } ).then( () => { gripped = true; } ).catch( ( e ) => console.error( 'ride', e ) );
		this.setStatus( ride ? 'Monkey is climbing on' : '' );
		const tick = () => ( field.time - start ) * field.timeScale;
		let left = N;
		await new Promise( ( resolve ) => {

			const off = field.addUpdate( () => {

				left = Math.max( 0, N - ( field.time - start ) * Math.max( 1, field.timeScale ) );
				this.q( 'lcd-count' ).textContent = String( Math.ceil( left ) );
				if ( left <= 0 && gripped ) { off(); resolve(); }

			} );

		} );
		void tick;
		this.q( 'lcd-count' ).textContent = '0';
		this.setStatus( '' );
		this.stopSparks();
		let result;
		try { result = await this.simPromise; } catch ( e ) { this.setStatus( 'The flight could not be computed: ' + e.message ); return; }
		if ( token !== this.token ) return;
		this.startFlight( result );

	}

	// ------------------------------------------------------------------ playback

	/** interpolated sample at flight time t into out */
	sample( r, t, out = this._s ) {

		const n = Math.floor( r.samples.length / SAMPLE_STRIDE );
		const f = clamp( t / r.dt, 0, n - 1.001 ), i = Math.floor( f ), k = f - i;
		const a = i * SAMPLE_STRIDE, b = a + SAMPLE_STRIDE, d = r.samples;
		const L = ( o ) => d[ a + o ] + ( d[ b + o ] - d[ a + o ] ) * k;
		out.pos.set( L( S.x ), L( S.y ), L( S.z ) );
		out.vel.set( L( S.vx ), L( S.vy ), L( S.vz ) );
		out.q.set( d[ a + S.qx ], d[ a + S.qy ], d[ a + S.qz ], d[ a + S.qw ] ).slerp( new Quaternion( d[ b + S.qx ], d[ b + S.qy ], d[ b + S.qz ], d[ b + S.qw ] ), k );
		out.thrust = L( S.thrust ); out.chute = L( S.chute ); out.burning = d[ a + S.burning ] > 0.5;
		return out;

	}

	rideClock() {

		const F = this.field.flight;
		return F ? F.t : 0;

	}

	/** where the monkey grips: on the controller side of the body, a little above the middle. Predicts one frame ahead. */
	gripFrame() {

		const { field, spec } = this;
		const F = field.flight;
		let pos, q;
		if ( F ) {

			const s = this.sample( F.result, Math.min( F.duration, F.t + ( 1 / 60 ) * field.timeScale ) );
			pos = s.pos.clone(); q = s.q.clone();

		} else { pos = field.rocket.group.position.clone(); q = field.rocket.group.quaternion.clone(); }

		const L = spec.length;
		const h = clamp( L * 0.5, 0.42, Math.max( 0.42, L - 0.15 ) );
		const axis = new Vector3( 0, 1, 0 ).applyQuaternion( q );
		const c = field.pad.controllerPosition();
		const away = new Vector3( c.x, 0, c.z ).normalize();
		void away; // the onboard camera sits on the rocket's +X side and looks out and down: he grips the -X side so he stays behind it, never a black blob under the lens
		const th = Math.PI / 2;
		const mq = q.clone().multiply( new Quaternion().setFromAxisAngle( new Vector3( 0, 1, 0 ), th ) );
		return { position: pos.addScaledVector( axis, h ), quaternion: mq, radius: Math.max( 0.018, spec.refRadius ) };

	}

	startFlight( result ) {

		const { field, monkey, launch, model } = this;
		this.result = result;
		this.phase = 'flight';
		document.body.dataset.fphase = 'flight';
		this.app.setScreen( 'fly' );
		this.events = [];
		this.t0 = performance.now();
		this.seenFail = 0;
		const meta = this.motorMeta();
		const L = { parachute: { diameter: launch.parachute.diameter }, motorDiameterMm: meta ? Math.round( meta.diameter * 1000 ) : 18, monkey: launch.monkey };
		// the monkey is the real one: the field's own canopy rig stays out of it
		const forField = { ...result, monkey: null };
		this.fx = this.planFailures( result );
		const fil = this.app.physics.filaments && this.app.physics.filaments.materials ? this.app.physics.filaments.materials[ this.app.print.filament ] : null;
		this.heat.setup( result, { tg: fil ? fil.tg : 333, hdt: fil ? fil.hdt : 330 } );
		this.drawEvents();
		this.q( 't-seed' ).textContent = 'Seed ' + launch.seed;
		this.drawTrack( result );
		this.speed = 1; field.setTimeScale( 1 );
		this.q( 't-monkey' ).hidden = ! ( launch.monkey.ride && result.monkey );
		this.monkeyText = 'holding';
		field.play( forField, L );
		this.drawCamera( field.cameras.name );
		this.result = result;
		this.rideDone = null;
		if ( launch.monkey.ride && result.monkey ) {

			const m = result.monkey;
			const off = field.on( 'monkeyRelease', () => {

				off();
				this.monkeyText = 'falling';
				this.rideDone = monkey.fly( m, { canopy: launch.monkey.canopy, clock: () => ( field.flight ? field.flight.t : m.tLanding ), home: new Vector3( 0, 0, 0 ), keepCanopy: true } ).catch( ( e ) => console.error( 'monkey fly', e ) );

			} );

		} else if ( ! launch.monkey.ride ) { monkey.turnTo( 0, 0, 0.3 ); }

		void model;

	}

	onEvent( e ) {

		const r = this.result;
		if ( ! r ) return;
		const f = EVENT_TEXT[ e.type ];
		let text = f ? f( e, { apogee: r.summary.apogee } ) : e.type;
		if ( e.type === 'railExit' ) text = 'Off the rod at ' + Math.round( r.summary.railExitSpeed ) + ' m/s';
		this.events.push( { t: e.t, text } );
		this.drawEvents();
		const s = this._s;
		if ( e.type === 'ejection' || ( e.type === 'deploy' && ! r.events.some( ( x ) => x.type === 'ejection' ) ) ) this.audio.pop( this.field.rocket.group.position.clone().addScaledVector( new Vector3( 0, 1, 0 ).applyQuaternion( this.field.rocket.group.quaternion ), this.spec.length * 0.85 ) );
		if ( e.type === 'landing' ) this.audio.thud( this.field.rocket.group.position, 0.7 );
		if ( e.type === 'ignition' ) this.audio.fizz( this.field.pad.rodBase() );
		void s;

	}

	onEnd() {

		if ( this.phase !== 'flight' ) return;
		this.phase = 'ending';
		( async () => {

			const token = this.token;
			if ( this.rideDone ) await Promise.race( [ this.rideDone, sleep( 6000 / Math.max( 1, this.field.timeScale ) ) ] );
			else if ( ! this.launch.monkey.ride ) { this.monkey.celebrate( 1.5 ); await sleep( 800 ); }
			await sleep( 600 );
			if ( token !== this.token ) return;
			this.showResult();

		} )();

	}

	setSpeed( s ) {

		this.speed = s;
		this.field.setTimeScale( s );
		this.q( 's-1x' ).classList.toggle( 'on', s === 1 ); this.q( 's-q' ).classList.toggle( 'on', s !== 1 );

	}

	// ------------------------------------------------------------------ per frame

	frame( dt ) {

		this._frame ++;
		const field = this.field;
		const cam = field.camera.position;
		this.audio.setListener( cam );
		const F = field.flight;
		if ( this.phase === 'prep' || this.phase === 'ready' || this.phase === 'armed' || this.phase === 'countdown' ) {

			if ( this.phase === 'prep' && this.hurry ) field.setTimeScale( 8 );
			this.audio.ambience( dt );
			this.audio.roar( 0, 1, field.rocket.group.position );

		}

		if ( ! F || ! this.result ) return;
		const r = this.result;
		const s = this.sample( r, F.t );
		const ground = field.terrainData.heightAt( s.pos.x, s.pos.z );
		const alt = Math.max( 0, s.pos.y - ground );
		const h = 0.05;
		const a = this.sample( r, Math.min( F.duration, F.t + h ), { pos: new Vector3(), vel: new Vector3(), q: new Quaternion() } ), b = this.sample( r, Math.max( 0, F.t - h ), { pos: new Vector3(), vel: new Vector3(), q: new Quaternion() } );
		const acc = ( a.vel.y - b.vel.y ) / ( 2 * h );
		this.hud = { alt, speed: s.vel.length(), accel: acc, t: F.t };
		this.audio.ambience( dt );
		let tmax = 1; if ( ! this._tmax || this._tmaxFor !== r ) { let m = 1; const n = Math.floor( r.samples.length / SAMPLE_STRIDE ); for ( let i = 0; i < n; i ++ ) m = Math.max( m, r.samples[ i * SAMPLE_STRIDE + S.thrust ] ); this._tmax = m; this._tmaxFor = r; } tmax = this._tmax;
		this.audio.roar( s.burning || s.thrust > 0.5 ? s.thrust : 0, tmax, field.rocket.group.position );
		if ( this._frame % 2 === 0 ) this.drawHud();
		this.heat.update( F.t );
		this.runFailures( F.t );
		this.runMonkeyText( F.t );

	}

	drawHud() {

		const h = this.hud, q = this.q;
		const set = ( id, v ) => { const el = q( id ); if ( el.textContent !== v ) el.textContent = v; };
		set( 't-alt', String( Math.round( h.alt ) ) ); set( 't-spd', String( Math.round( h.speed ) ) ); set( 't-acc', h.accel.toFixed( 1 ) );
		const dur = this.field.flight ? this.field.flight.duration : 0;
		set( 's-time', h.t.toFixed( 2 ) + ' of ' + dur.toFixed( 1 ) + ' s' );
		this.q( 's-fill' ).style.width = ( dur ? clamp( h.t / dur, 0, 1 ) * 100 : 0 ) + '%';

	}

	drawEvents() {

		const list = this.events.slice( - 5 );
		this.q( 't-events' ).innerHTML = list.map( ( e, i ) => `<div class="${ e.fail ? 'bad' : '' }${ i === list.length - 1 ? ' now' : '' }"><span>${ e.t.toFixed( 2 ) } s</span>${ esc( e.text ) }</div>` ).join( '' );

	}

	drawTrack( r ) {

		const dur = ( Math.floor( r.samples.length / SAMPLE_STRIDE ) - 1 ) * r.dt;
		const tr = this.q( 's-track' );
		for ( const i of tr.querySelectorAll( 'i' ) ) i.remove();
		for ( const e of r.events ) { if ( e.type === 'railExit' ) continue; const i = document.createElement( 'i' ); i.style.left = ( e.t / dur * 100 ) + '%'; i.title = e.type; tr.appendChild( i ); }

	}

	runMonkeyText( t ) {

		const el = this.q( 't-monkey' );
		if ( el.hidden ) return;
		const m = this.result.monkey;
		if ( ! m ) return;
		const reason = m.reason === 'apogee' ? 'at the top' : ( m.reason === 'hypoxia' ? 'when the air gets thin' : 'on the ground' );
		let head, sub;
		if ( t < m.tRelease ) { head = 'Monkey is holding on'; sub = 'Lets go ' + reason; } else if ( t < m.tCanopy ) { head = 'Monkey let go'; sub = 'Falling, canopy not open yet'; } else if ( t < m.tLanding ) { head = 'Monkey is under the ' + this.launch.monkey.canopy; sub = 'Drifting down'; } else { head = 'Monkey landed'; sub = Math.round( Math.hypot( m.landing[ 0 ], m.landing[ 2 ] ?? m.landing[ 1 ] ) ) + ' m from the pad'; }
		const html = `<b>${ esc( head ) }</b>${ esc( sub ) }`;
		if ( el.dataset.h !== html ) { el.innerHTML = html; el.dataset.h = html; }

	}

	drawCamera( name ) {

		const c = this.field.cameras;
		const hint = name === 'onboard' ? '' : ( name === 'chase' ? ', drag to look' : ', drag to look' );
		this.q( 'f-cam' ).innerHTML = `Camera <b>${ name }</b>${ hint }. <kbd>C</kbd> to switch` + ( name === 'ground' ? `, <kbd>T</kbd> ${ c.autoTrack ? 'tracking' : 'free' }` : '' );

	}

	// ------------------------------------------------------------------ failures you can see

	planFailures( r ) {

		const out = [];
		const evt = ( type ) => r.events.find( ( e ) => e.type === type );
		for ( const f of r.failures || [] ) {

			let t = f.t;
			if ( f.type === 'noDeploy' ) t = ( evt( 'ejection' ) || evt( 'apogee' ) || { t } ).t;
			out.push( { f, t, done: false, started: false } );

		}

		return out.sort( ( a, b ) => a.t - b.t );

	}

	runFailures( t ) {

		const { field } = this;
		for ( const x of this.fx ) {

			const f = x.f;
			if ( f.type === 'flutter' && ! x.done ) this.flutter( x, t );
			if ( x.done || t < x.t ) continue;
			x.done = true;
			this.events.push( { t, text: FAIL[ f.type ] || f.type, fail: true } );
			this.drawEvents();
			this.toast( ( FAIL[ f.type ] || f.type ) + ( f.message ? ': ' + f.message : '' ) );
			const pos = field.rocket.group.position.clone();
			const axis = new Vector3( 0, 1, 0 ).applyQuaternion( field.rocket.group.quaternion );
			if ( f.type === 'motorKickout' ) this.kickout( pos, axis );
			else if ( f.type === 'buckling' || f.type === 'couplerShear' ) { this.bend( f, 0.13 ); field.smoke.puff( pos.clone().addScaledVector( axis, ( this.spec.length - ( f.s ?? this.spec.length * 0.5 ) ) ), 0.8 ); }
			else if ( f.type === 'landingDamage' ) { this.bend( f, 0.2 ); field.smoke.puff( pos.clone().addScaledVector( axis, this.spec.length * 0.8 ), 0.6 ); }
			else if ( f.type === 'cato' ) { for ( let i = 0; i < 8; i ++ ) field.plume.igniterSpark( pos.clone().add( new Vector3( ( Math.random() - 0.5 ) * 0.1, 0.05, ( Math.random() - 0.5 ) * 0.1 ) ) ); field.smoke.puff( pos, 1.4 ); this.audio.pop( pos ); }
			else if ( f.type === 'flutter' ) { for ( const id of f.partIds ) { const e = field.rocket.parts.get( id ); if ( e ) field.rocket.setPartPose( id, zeroScale() ); } field.smoke.puff( pos.clone().addScaledVector( axis, this.spec.length * 0.15 ), 0.5 ); }
			else if ( f.type === 'unstable' ) field.smoke.puff( pos.clone().addScaledVector( axis, this.spec.length * 0.5 ), 0.5 );

		}

	}

	/** a fin shakes for half a second before it goes */
	flutter( x, t ) {

		const { field } = this;
		const t0 = x.t - 0.5;
		if ( t < t0 || t >= x.t ) return;
		const k = ( t - t0 ) / 0.5, amp = 0.05 + 0.17 * k;
		for ( const id of x.f.partIds ) {

			const e = field.rocket.parts.get( id );
			if ( ! e ) continue;
			const c = e.part.centroid || [ 0, 0, 0 ];
			const A = new Matrix4().fromArray( e.part.assembled );
			const cm = new Vector3().fromArray( c ).applyMatrix4( A );
			const radial = new Vector3( cm.x, 0, cm.z ); if ( radial.lengthSq() < 1e-9 ) radial.set( 1, 0, 0 );
			const tang = new Vector3( - radial.z, 0, radial.x ).normalize();
			const R = new Matrix4().makeRotationAxis( tang, Math.sin( t * 110 ) * amp );
			const Tp = new Matrix4().makeTranslation( cm.x, cm.y, cm.z ), Tn = new Matrix4().makeTranslation( - cm.x, - cm.y, - cm.z );
			field.rocket.setPartPose( id, Tp.multiply( R ).multiply( Tn ).multiply( A ) );

		}

	}

	/** parts forward of the break kink over about the break station */
	bend( f, ang ) {

		const { field, spec } = this;
		const yb = f.s !== undefined ? spec.length - f.s : spec.length * 0.6;
		const dir = f.angle || 0;
		const axisR = new Vector3( - Math.sin( dir ), 0, Math.cos( dir ) );
		const R = new Matrix4().makeRotationAxis( axisR, ang );
		const Tp = new Matrix4().makeTranslation( 0, yb, 0 ), Tn = new Matrix4().makeTranslation( 0, - yb, 0 );
		const M = Tp.multiply( R ).multiply( Tn );
		const ids = f.partIds && f.partIds.length ? f.partIds : null;
		for ( const [ id, e ] of field.rocket.parts ) {

			const A = new Matrix4().fromArray( e.part.assembled );
			const forward = A.elements[ 13 ] >= yb - 0.02;
			if ( ids ? ( ids.includes( id ) || forward ) : forward ) field.rocket.setPartPose( id, M.clone().multiply( A ) );

		}

	}

	/** the motor slides out of the aft end, tumbles and lands on the grass */
	kickout( pos, axis ) {

		const { field, monkey } = this;
		const meta = this.motorMeta();
		const prop = monkey.motorProp;
		if ( ! prop ) return;
		const world = prop.getWorldPosition( new Vector3() );
		prop.parent.remove( prop );
		field.scene.add( prop );
		prop.position.copy( world );
		const v = axis.clone().multiplyScalar( - 6 ).add( new Vector3( ( Math.random() - 0.5 ) * 2, 0, ( Math.random() - 0.5 ) * 2 ) );
		const flight = field.flight;
		const t0 = flight ? flight.t : 0;
		let last = t0;
		const off = field.addUpdate( () => {

			const F = field.flight; if ( ! F ) { off(); return; }
			const dt = Math.max( 0, F.t - last ); last = F.t;
			v.y -= 9.81 * dt; prop.position.addScaledVector( v, dt );
			prop.rotation.x += 6 * dt; prop.rotation.z += 4 * dt;
			const g = field.terrainData.heightAt( prop.position.x, prop.position.z ) + ( meta ? meta.diameter / 2 : 0.01 );
			if ( prop.position.y <= g ) { prop.position.y = g; off(); }

		} );
		field.smoke.puff( pos, 0.6 );

	}

	toast( text ) {

		const el = this.q( 'f-toast' );
		el.textContent = text; el.hidden = false;
		clearTimeout( this._toastT );
		this._toastT = setTimeout( () => { el.hidden = true; }, 5000 );

	}

	// ------------------------------------------------------------------ the result

	showResult() {

		const r = this.result, q = this.q, launch = this.launch;
		this.phase = 'result';
		document.body.dataset.fphase = 'result';
		this.audio.roar( 0, 1, new Vector3() );
		const sum = r.summary, fails = r.failures || [];
		const grade = r.rating ? r.rating.grade : '-';
		const bad = fails.some( ( f ) => [ 'cato', 'noDeploy', 'unstable' ].includes( f.type ) );
		const title = fails.some( ( f ) => f.type === 'cato' ) ? 'Lost it on the pad' : ( fails.some( ( f ) => f.type === 'noDeploy' ) ? 'Came down hard' : ( fails.some( ( f ) => f.type === 'unstable' ) ? 'Flew sideways' : ( fails.length ? 'Flew, came home bent' : 'Clean flight' ) ) );
		const meta = this.motorMeta();
		const g = q( 'r-grade' ); g.textContent = grade; g.className = 'letter ' + ( grade === 'A' || grade === 'B' ? 'good' : ( grade === 'C' ? 'mid' : 'bad' ) );
		q( 'r-title' ).textContent = title;
		q( 'r-sub' ).textContent = `${ meta ? motorName( meta ) : launch.motorId } in ${ this.app.print.filament }, seed ${ launch.seed }`;
		q( 'r-rate' ).textContent = r.rating ? `Post-flight rating ${ Math.round( r.rating.overall ) } of 100` : '';
		const lx = sum.landing[ 0 ], lz = sum.landing[ 2 ] ?? sum.landing[ 1 ];
		const bearing = Math.atan2( lx, - lz );
		q( 'r-pair' ).innerHTML = [ [ 'Top', Math.round( sum.apogee ) + ' m' ], [ 'Fastest', Math.round( sum.maxSpeed ) + ' m/s' ], [ 'Flight', sum.flightTime.toFixed( 1 ) + ' s' ], [ 'Landed', Math.round( sum.landingDistance ) + ' m ' + compass( bearing ) ] ]
			.map( ( [ k, v ] ) => `<div><span>${ k }</span><b>${ esc( v ) }</b></div>` ).join( '' );
		q( 'r-fails' ).innerHTML = fails.map( ( f ) => `<div class="fail"><b>${ esc( FAIL[ f.type ] || f.type ) } at ${ f.t.toFixed( 1 ) } s</b>${ esc( f.message || '' ) }</div>` ).join( '' )
			|| `<div class="ok"><b>Nothing broke</b>${ esc( ( r.rating && r.rating.notes && r.rating.notes[ 0 ] ) || 'It flew the way the numbers said it would.' ) }</div>`;
		const mk = q( 'r-monkey' );
		if ( launch.monkey.ride && r.monkey ) {

			const m = r.monkey, n = Math.floor( m.samples.length / 7 );
			const ci = clamp( Math.round( ( m.tCanopy - m.tRelease ) / m.dt ), 0, n - 1 );
			const reason = m.reason === 'apogee' ? 'at the top' : ( m.reason === 'hypoxia' ? 'when the air got thin' : 'on the ground' );
			const d = Math.hypot( m.landing[ 0 ], m.landing[ 2 ] ?? m.landing[ 1 ] );
			mk.hidden = false;
			mk.innerHTML = `<b>Monkey let go ${ reason }</b>${ esc( launch.monkey.canopy === 'umbrella' ? 'Umbrella' : 'Parachute' ) } open at ${ Math.round( m.samples[ ci * 7 + 1 ] ) } m, landed ${ Math.round( d ) } m from the pad.`;
			this.monkeySummary = { reason: m.reason, canopyAlt: m.samples[ ci * 7 + 1 ], landed: d };

		} else { mk.hidden = true; }

		void bad;
		this.app.setScreen( 'result' );

	}

	/** Fly again: back on the pad, same or a new seed. The monkey walks back to the controller. */
	async again( newSeed ) {

		const token = this.token = ( this.token || 0 ) + 1;
		if ( newSeed ) { this.launch.seed = randomSeed(); this.app.L.seed = this.launch.seed; }
		const { field, monkey, model } = this;
		this.fade.classList.add( 'on' ); this.q( 'fade-t' ); document.getElementById( 'fade-t' ).textContent = 'Back to the pad';
		await sleep( 380 );
		field.stop();
		this.heat.reset();
		this.fx = []; this.result = null; this.simPromise = null; this.hurry = false;
		monkey.clearCanopy(); monkey.letGoOfRocket();
		field.setTimeScale( 1 );
		field.setRocket( model ); // flight layout: legs out, engine section gone, as the prep left it
		this.tint();
		this.app.setScreen( 'pad' );
		document.body.dataset.fphase = 'ready';
		monkey.placeAt( 1.1, 1.4, Math.PI );
		if ( ! this.debris && this.engine ) { /* first time through skipped prep: nothing to show */ }
		this.q( 'key' ).checked = false; this.q( 'key' ).disabled = true;
		this.q( 'lcd-count' ).textContent = '10';
		this.q( 'f-toast' ).hidden = true;
		this.groundCam();
		this.phase = 'ready';
		await sleep( 100 );
		this.fade.classList.remove( 'on' );
		if ( token !== this.token ) return;
		await monkey.goToController( field.pad.controller );
		if ( token === this.token && this.phase === 'ready' ) this.q( 'key' ).disabled = false;

	}

	/** back to the hangar */
	async leave() {

		const app = this.app;
		this.token = ( this.token || 0 ) + 1;
		this.stopSparks();
		this.fade.classList.add( 'on' ); document.getElementById( 'fade-t' ).textContent = 'Back to the hangar';
		await sleep( 420 );
		this.audio.hush();
		if ( this.field ) { this.field.stop(); this.field.stopLoop(); }
		if ( this.heat ) this.heat.reset();
		this.canvas.style.display = 'none';
		delete document.body.dataset.fphase; delete document.body.dataset.fsheet;
		this.phase = 'none';
		app.setScreen( 'hangar' );
		if ( app.hangar ) { app.hangar.start(); app.hangar.resize(); app.frameView(); }
		await sleep( 60 );
		this.fade.classList.remove( 'on' );
		document.getElementById( 'fade-t' ).textContent = 'Setting up the field';

	}

	/** a compact, serialisable view for the tests */
	snapshot() {

		const f = this.field;
		const cam = f ? f.camera : null;
		const finite = ( a ) => a.every( ( x ) => Number.isFinite( x ) );
		return {
			phase: this.phase, steps: this.steps, prepped: this.prepped,
			debris: this.debris ? this.debris.group.position.toArray() : null, engineId: this.engine ? this.engine.id : null, legs: this.legs ? this.legs.length : 0,
			camera: f ? f.cameras.name : null, cameraFinite: cam ? finite( [ ...cam.position.toArray(), ...cam.quaternion.toArray(), cam.fov ] ) && finite( Array.from( cam.matrixWorld.elements ) ) : null,
			rocket: f ? { pos: f.rocket.group.position.toArray(), q: f.rocket.group.quaternion.toArray() } : null,
			hud: this.hud, events: ( this.events || [] ).map( ( e ) => e.text ), simMs: this.simMs,
			heat: this.heat ? { active: this.heat.active, k: this.heat.k, peak: this.heat.curve ? this.heat.curve.peak : 0 } : null,
			audio: this.audio.log.slice( - 40 ), monkey: this.monkeySummary || null,
			seed: this.launch ? this.launch.seed : null, flightT: f && f.flight ? f.flight.t : null, duration: f && f.flight ? f.flight.duration : null,
			frameMs: f ? f._frameMs : null, scale: f ? f.quality.scale : null,
		};

	}

}
