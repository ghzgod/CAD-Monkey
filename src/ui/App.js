// The hangar flow: drop, inspect, assemble, rate, pick a motor, then "To the pad".
import { SlicerView } from '../viewer/SlicerView.js';
import { defaultFinished, defaultPrinted, toLinear } from '../hangar/materials.js';
import { saveLastFiles, loadLastFiles, clearLastFiles } from './lastfile.js';
import { getSetting, setSetting } from './settings.js';
import { importFiles, reassemble, setPartAssembled, setFlightState, deriveSpec, saveConfig, configOf, applyConfig, problemKey } from '../import/index.js';
import { DEFAULT_PRINT } from '../import/mass.js';
import { createPhysics } from '../physics/index.js';
import { getMotorLibrary } from '../physics/simulate.js';
import * as sound from '../audio/ui.js';
import { SPRITE, icon } from './icons.js';
import { $, $$, esc, clamp, fmtInt, DEG } from './util.js';
import { thrustToWeight } from './motorlist.js';
import { overhangOf } from '../physics/motor.js';
import { motorCasePart } from '../import/motorcase.js';
import { loadPrefs, savePrefs } from './launchPrefs.js';
import { buildLaunch, validateLaunch, defaultEnv, randomSeed, motorName, chuteFor, FILAMENT_COLOURS, GUIDES } from './launch.js';
import { clusterLabel, clusterMesh, binaryStl } from '../import/cluster.js';
import { aftY, isStackPart, nudged, snapPoints, snapTo, rotationStep, rotated, flipped } from './assembly.js';

const ROLE = { nose: 'Nose cone', body: 'Body tube', transition: 'Transition', coupler: 'Coupler', ring: 'Centering ring', mount: 'Motor mount', fin: 'Fin', fincan: 'Fin can', lug: 'Launch lug', leg: 'Landing leg', gridfin: 'Grid fin', engine: 'Engine section', cover: 'Cover', decor: 'Decoration', unknown: 'Unknown part' };
const STAGES = [ [ 'parse', 'Reading triangles' ], [ 'weld', 'Joining the mesh' ], [ 'group', 'Separate pieces' ], [ 'analyse', 'Measuring parts' ], [ 'assemble', 'Fitting parts together' ], [ 'check', 'Checking it can fly' ] ];
const CATS = [ [ 'stability', 'Stability' ], [ 'structure', 'Structure' ], [ 'heat', 'Heat' ], [ 'recovery', 'Recovery' ], [ 'performance', 'Performance' ] ];
const FIL_ORDER = [ 'PLA', 'PETG', 'ABS', 'ASA', 'PC', 'PLA-CF', 'PETG-CF', 'PA-CF', 'TPU' ];
const LAYERS = [ 0.1, 0.12, 0.16, 0.2, 0.24, 0.28, 0.32 ];

const toHex = ( lin ) => '#' + lin.map( ( c ) => { const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow( c, 1 / 2.4 ) - 0.055; return Math.round( clamp( s, 0, 1 ) * 255 ).toString( 16 ).padStart( 2, '0' ); } ).join( '' );
const gradeClass = ( g ) => ( g === 'A' || g === 'B' ? '' : ( g === 'C' ? 'w' : 'n' ) );
const barClass = ( v ) => ( v >= 60 ? '' : ( v >= 35 ? 'w' : 'n' ) );
const radio = ( name, val, text, checked ) => `<label><input type="radio" name="${ name }" value="${ val }"${ checked ? ' checked' : '' }><span>${ text }</span></label>`;
const toggle = ( id, checked ) => `<span class="toggle"><input type="checkbox" id="${ id }"${ checked ? ' checked' : '' }><i></i></span>`;
const slider = ( id, label, min, max, step, val, out ) => `<div class="slider"><div class="top-line"><span>${ label }</span><b id="${ id }-v">${ out }</b></div><input type="range" id="${ id }" min="${ min }" max="${ max }" step="${ step }" value="${ val }"></div>`;

export class App {

	constructor( root, canvas ) {

		this.root = root; this.canvas = canvas;
		this.pending = 0; this.version = 0;
		window.cadMonkey = window.cadMonkey || {};
		window.cadMonkey.state = { version: 0 };
		window.cadMonkey.idle = () => this.idle();
		this.screen = 'drop';
		this.model = null; this.physics = null; this.hangar = null;
		this.print = { ...DEFAULT_PRINT };
		this.layout = 'assembled'; this.mode = 'finished';
		this.markersOn = true;
		this.leftTab = 'parts'; this.rightTab = 'build'; this.sheet = null;
		this.selected = null; this.isolated = null; this.selectedProblem = -1;
		this.edited = new Set();           // part ids whose printed colour the user set
		this.rating = null; this.stab = null; this.rateMs = 0; this.deriveMs = 0;
		this.motors = []; this.curves = new Map();
		this.undo = []; this.redo = []; this.placing = false; this.initialConfig = null;
		this.progress = new Map(); this.currentStage = null;
		this.L = { motorId: null, delay: 5, deploy: 'ejection', chuteD: 0.45, chuteCd: 0.75, chuteTouched: false, guide: 'rod', railLen: GUIDES.rod.length, railAngle: 0.05, railHeading: 0, ride: !! getSetting( 'ride' ), canopy: 'umbrella', seed: randomSeed(), env: defaultEnv() };
		this.theme = ( () => { try { return localStorage.getItem( 'cadmonkey.theme' ) || 'dark'; } catch ( _ ) { return 'dark'; } } )();
		document.documentElement.dataset.theme = this.theme;
		this.build();
		this.wire();

	}

	// ------------------------------------------------------------------ settle signal

	/** run fn after ms; a newer call with the same key replaces it. Counts as pending until it has finished. */
	defer( key, ms, fn ) {

		this._timers = this._timers || {};
		if ( this._timers[ key ] ) { clearTimeout( this._timers[ key ] ); this.pending --; }
		this.pending ++;
		this._timers[ key ] = setTimeout( async () => { this._timers[ key ] = 0; try { await fn(); } finally { this.done(); } }, ms );

	}

	begin() { this.pending ++; }

	done() { this.pending = Math.max( 0, this.pending - 1 ); this.version ++; window.cadMonkey.state.version = this.version; }

	/** resolves when no import, rate, timer or hangar rebuild is pending */
	idle() {

		return new Promise( ( resolve ) => { const t = () => ( this.pending === 0 ? resolve() : setTimeout( t, 20 ) ); t(); } );

	}

	// ------------------------------------------------------------------ boot

	async init() {

		// a refresh reopens the last rocket: show its parse screen at once instead of the drop zone
		const last = await loadLastFiles().catch( () => null );
		if ( last ) { this.q( 'fname' ).textContent = last.map( ( f ) => f.name ).join( ', ' ); this.setScreen( 'parse' ); }
		this.physics = await createPhysics( { dataUrl: import.meta.env.BASE_URL + 'data' } );
		this.filaments = this.physics.filaments.materials || this.physics.filaments;
		try {

			this.hangar = new SlicerView( this.canvas );
			await this.hangar.init( { hdriUrl: import.meta.env.BASE_URL + 'hdri/studio_small_09_2k.hdr' } );
			this.hangar.on( 'ready', ( s ) => { this.stats = s; } );

		} catch ( e ) {

			console.warn( 'hangar unavailable:', e.message );
			this.hangar = null;
			this.gpuError = e.message;

		}

		this.ready = true;
		if ( last ) this.open( last, { restored: true } );

	}

	// ------------------------------------------------------------------ markup

	build() {

		const fil = FIL_ORDER.map( ( k ) => `<option value="${ k }">${ k }</option>` ).join( '' );
		const lay = LAYERS.map( ( v ) => `<option value="${ v }"${ v === 0.2 ? ' selected' : '' }>${ v.toFixed( 2 ) } mm</option>` ).join( '' );
		this.root.innerHTML = `${ SPRITE }
<div class="world hangar"></div>
<div class="top">
	<a class="brand" id="b-home" href="${ import.meta.env.BASE_URL }" title="Back to the start page"><img src="${ import.meta.env.BASE_URL }logo.svg" alt="" width="26" height="26"><b>CAD Monkey</b><span id="fname"></span></a>
	<div class="tools">
		<button class="ibtn wide" id="b-open" aria-label="Open rocket" title="Open another rocket file">${ icon( 'i-open' ) }<span>Open rocket</span></button>
		<button class="ibtn" id="b-settings" aria-label="Settings" title="Settings" aria-expanded="false" aria-controls="settings">${ icon( 'i-gear' ) }</button>
		<button class="ibtn" id="b-sound" aria-label="Sound" title="Sound">${ icon( 'i-vol' ) }</button>
		<button class="ibtn" id="b-theme" aria-label="Theme" title="Theme">${ icon( 'i-moon' ) }</button>
	</div>
</div>
<div class="scrim" id="settings-scrim" hidden>
	<div class="slab settings" id="settings" role="dialog" aria-modal="true" aria-labelledby="settings-h">
		<header><h2 id="settings-h">Settings</h2><button class="ibtn" id="s-close" aria-label="Close settings">${ icon( 'i-x' ) }</button></header>
		<section>
			<div class="field-row"><label class="lbl" for="s-monkey">Monkey</label><span class="toggle"><input type="checkbox" id="s-monkey"><i></i></span></div>
			<p class="hint">Hangs around every page and the launch field. He never touches the rocket.</p>
		</section>
		<section>
			<div class="field-row"><label class="lbl" for="s-sound">Sound effects</label><span class="row-end"><button class="btn sm" id="s-test" type="button">Test</button><span class="toggle"><input type="checkbox" id="s-sound"><i></i></span></span></div>
			<p class="hint" id="s-test-out" aria-live="polite"></p>
		</section>
		<section>
			<div class="field-row"><span class="lbl" id="s-theme-l">Theme</span><div class="seg-ctl" id="s-theme" role="radiogroup" aria-labelledby="s-theme-l"><label><input type="radio" name="s-theme" value="dark"><span>Dark</span></label><label><input type="radio" name="s-theme" value="light"><span>Light</span></label></div></div>
		</section>
		<footer><span class="unsaved" id="s-unsaved" hidden>Unsaved changes</span><button class="btn" id="s-cancel" type="button">Cancel</button><button class="btn primary" id="s-save" type="button">Save</button></footer>
	</div>
</div>

<section class="scr scr-drop">
	<div class="slab center drop"><div class="zone" id="zone">
		${ icon( 'i-box' ).replace( '<svg', '<svg class="big"' ) }
		<h1>Drop a rocket here</h1>
		<p>STL, 3MF or OBJ. Drop every part at once, or one file with all of them.</p>
		<div class="drop-actions"><button class="btn primary" id="choose">Choose files</button><button class="btn" id="sample">Try a sample rocket</button><button class="btn" id="resume" hidden></button></div>
		<input type="file" id="file" multiple accept=".stl,.3mf,.obj,model/stl" hidden>
	</div></div>
</section>

<section class="scr scr-parse">
	<div class="slab center parse"><div class="head"><h2>Reading the rocket</h2><span class="sub" id="parse-size"></span></div>
	<ul class="steps" id="steps"></ul><div class="prog"><b id="prog"></b></div></div>
</section>

<section class="scr scr-error">
	<div class="slab center err"><div class="head"><h2>That file didn't open</h2></div>
	<div class="body"><p id="err-msg"></p><button class="btn primary" id="err-again">Choose another file</button></div></div>
</section>

<section class="scr scr-hangar">
	<div class="slab parts" id="left">
		<div class="head"><div class="seg-ctl" id="left-tabs">${ radio( 'lt', 'parts', 'Parts', true ) }${ radio( 'lt', 'problems', 'Can it fly?', false ) }</div><span class="sub" id="left-sub"></span></div>
		<div class="scroll" id="left-body"></div>
		<div class="foot" id="left-foot"></div>
	</div>

	<div class="slab insp" id="right">
		<div class="tabsw"><div class="seg-ctl wide" id="right-tabs">${ radio( 'rt', 'build', 'Build', true ) }${ radio( 'rt', 'launch', 'Launch', false ) }</div></div>
		<div id="p-build">
			<section id="sec-sel" hidden></section>
			<section>
				<h3>View</h3>
				<div class="seg-ctl wide" id="s-layout">${ radio( 'ly', 'display', 'Display', false ) }${ radio( 'ly', 'assembled', 'Assembled', true ) }${ radio( 'ly', 'flight', 'Flight', false ) }</div>
				<div class="seg-ctl wide" id="s-mode" style="margin-top:8px">${ radio( 'md', 'printed', 'As printed', false ) }${ radio( 'md', 'finished', 'Finished', true ) }</div>
				${ slider( 'explode', 'Explode', 0, 100, 1, 0, '0%' ) }
				<div class="field-row"><span class="lbl">Cut in half</span>${ toggle( 'section', false ) }</div>
				<div class="field-row"><span class="lbl">Balance and pressure points</span>${ toggle( 'markers', true ) }</div>
			</section>
			<section id="sec-flight"><h3>Flight setup</h3><div id="flight-body"></div></section>
			<section>
				<h3>Print</h3>
				<div class="field-row"><span class="lbl">Filament</span><select class="sel" id="p-fil">${ fil }</select></div>
				<div class="field-row"><span class="lbl">Layer height</span><select class="sel" id="p-layer">${ lay }</select></div>
				<div class="field-row"><span class="lbl">Walls</span><span class="seedrow"><button class="btn sm" id="walls-dn" aria-label="Fewer walls">-</button><span class="val" id="walls-v">3</span><button class="btn sm" id="walls-up" aria-label="More walls">+</button></span></div>
				${ slider( 'infill', 'Infill', 0, 100, 5, 15, '15%' ) }
				<div class="rate-ms" id="rate-ms"></div>
			</section>
			<section><h3>Rocket, ready to fly</h3><div class="pair" id="facts"></div></section>
		</div>
		<div id="p-launch" hidden>
			<section><h3 id="motor-h">Motor</h3><div class="motors" id="motors"></div></section>
			<section>
				<h3>Recovery</h3>
				<div class="field-row"><span class="lbl">Parachute opens</span><div class="seg-ctl" id="s-deploy">${ radio( 'dp', 'ejection', 'On ejection', true ) }${ radio( 'dp', 'apogee', 'At the top', false ) }</div></div>
				<div class="field-row" id="row-delay"><span class="lbl">Ejection delay</span><select class="sel" id="delay"></select></div>
				${ slider( 'chuted', 'Parachute diameter', 20, 120, 5, 45, '45 cm' ) }
				${ slider( 'chutecd', 'Parachute Cd', 0.5, 2.2, 0.05, 0.75, '0.75' ) }
			</section>
			<section>
				<h3>Launch guide</h3>
				<div class="field-row"><span class="lbl">Guide</span><div class="seg-ctl" id="s-guide">${ radio( 'gd', 'rod', 'Rod', true ) }${ radio( 'gd', 'rail', 'Rail', false ) }</div></div>
				<div class="field-row"><span class="lbl">Length, m</span><input class="num" type="number" id="raillen" min="0.3" max="6" step="0.01" value="0.91"></div>
				${ slider( 'railangle', 'Tilt from vertical', 0, 15, 1, 3, '3°' ) }
			</section>
			<section>
				<h3>Monkey</h3>
				<div class="field-row"><span class="lbl">Ride on the rocket</span>${ toggle( 'ride', !! getSetting( 'ride' ) ) }</div>
				<div class="field-row"><span class="lbl">Comes down with</span><div class="seg-ctl" id="s-canopy">${ radio( 'cn', 'umbrella', 'Umbrella', true ) }${ radio( 'cn', 'parachute', 'Parachute', false ) }</div></div>
			</section>
			<section>
				<h3>Seed</h3>
				<div class="field-row"><span class="lbl">Same seed, same flight</span><span class="seedrow"><input class="num" type="number" id="seed" min="0" max="4294967295" step="1"><button class="btn sm" id="reroll" aria-label="Reroll the seed">${ icon( 'i-dice' ) }</button></span></div>
			</section>
		</div>
	</div>

	<div class="tabs" id="phone-tabs"><button class="btn" data-sheet="parts" id="t-parts">Parts</button><button class="btn" data-sheet="build" id="t-build">Build</button><button class="btn" data-sheet="launch" id="t-launch">Launch</button></div>

	<div class="slab dock" id="dock">
		<div class="grade"><span class="g" id="g-letter">-</span>
			<div class="bars" id="bars">${ CATS.map( ( [ k, n ] ) => `<span>${ n }</span><i><b id="bar-${ k }" style="width:0"></b></i><em id="num-${ k }">0</em>` ).join( '' ) }</div>
		</div>
		<div class="note" id="g-note"></div>
		<div class="arm"><button class="gobtn" id="go"><b id="go-t">To the pad</b><span id="go-s">Pick a motor and the weather</span></button></div>
	</div>

	<div class="slab asmbar" id="asmbar">
		<button class="btn" id="a-undo" aria-label="Undo">${ icon( 'i-undo' ) }</button>
		<button class="btn" id="a-redo" aria-label="Redo">${ icon( 'i-redo' ) }</button>
		<span class="grp2"><select class="sel" id="a-snap" aria-label="Snap to"></select></span>
		<span class="grp2"><button class="btn" id="a-dn10" title="Tailward 10 mm">-10</button><button class="btn" id="a-dn1" title="Tailward 1 mm">-1</button><span class="pos" id="a-pos"></span><button class="btn" id="a-up1" title="Noseward 1 mm">+1</button><button class="btn" id="a-up10" title="Noseward 10 mm">+10</button></span>
		<span class="grp2"><button class="btn" id="a-rot">${ icon( 'i-rot' ) }<span id="a-rot-t">Rotate</span></button><button class="btn" id="a-flip">${ icon( 'i-flip' ) }Flip</button></span>
		<span class="msg" id="a-msg">Pick a part from the list.</span>
		<button class="btn" id="a-orig">Original layout</button>
		<button class="btn" id="a-layout">Show file layout</button>
		<button class="btn primary" id="a-done">Done placing</button>
	</div>
</section>

<section class="scr scr-field" id="field-ui"></section>`;
		this.q = ( id ) => this.root.querySelector( '#' + id );
		this.setSoundIcon();
		this.renderSteps();

	}

	// ------------------------------------------------------------------ events

	wire() {

		const q = this.q;
		// first gesture unlocks audio ( audio/ui.js listens on the window too )
		q( 'choose' ).addEventListener( 'click', () => { sound.tick(); q( 'file' ).click(); } );
		q( 'sample' ).addEventListener( 'click', () => { sound.tick(); this.openSample(); } );
		q( 'err-again' ).addEventListener( 'click', () => { sound.tick(); q( 'file' ).click(); } );
		q( 'b-open' ).addEventListener( 'click', () => { sound.tick(); q( 'file' ).click(); } );
		// the brand is the way home: back to the drop page from any screen (the field stops), with a way back to the open rocket
		q( 'b-home' ).addEventListener( 'click', ( e ) => {

			e.preventDefault();
			if ( this.screen === 'drop' || this.screen === 'parse' ) return; // a file mid-read finishes first
			sound.tick();
			const r = q( 'resume' );
			r.hidden = ! this.model;
			if ( this.model ) r.textContent = 'Back to ' + ( q( 'fname' ).textContent || 'the rocket' );
			this.setScreen( 'drop' );

		} );
		q( 'resume' ).addEventListener( 'click', () => { sound.tick(); this.setScreen( 'hangar' ); } );
		q( 'file' ).addEventListener( 'change', ( e ) => { const f = Array.from( e.target.files ); e.target.value = ''; if ( f.length ) this.open( f ); } );
		const zone = q( 'zone' );
		window.addEventListener( 'dragover', ( e ) => { e.preventDefault(); zone.classList.add( 'over' ); } );
		window.addEventListener( 'dragleave', ( e ) => { if ( ! e.relatedTarget ) zone.classList.remove( 'over' ); } );
		window.addEventListener( 'drop', ( e ) => { e.preventDefault(); zone.classList.remove( 'over' ); const f = Array.from( e.dataTransfer ? e.dataTransfer.files : [] ); if ( f.length ) this.open( f ); } );

		q( 'b-sound' ).addEventListener( 'click', () => { sound.setMuted( ! sound.isMuted() ); this.setSoundIcon(); sound.click( true ); } );
		q( 'b-theme' ).addEventListener( 'click', () => this.setTheme( this.theme === 'dark' ? 'light' : 'dark' ) );
		this.wireSettings();

		this.on( 'left-tabs', 'change', ( e ) => { this.leftTab = e.target.value; sound.click( true ); this.renderLeft(); } );
		this.on( 'right-tabs', 'change', ( e ) => { this.rightTab = e.target.value; sound.click( true ); this.showRight(); } );
		this.on( 'phone-tabs', 'click', ( e ) => {

			const b = e.target.closest( 'button' ); if ( ! b ) return;
			const s = b.dataset.sheet;
			sound.tick();
			this.sheet = this.sheet === s ? null : s;
			if ( s === 'build' || s === 'launch' ) { this.rightTab = s; this.showRight(); }
			this.syncSheet();

		} );

		this.on( 's-layout', 'change', ( e ) => { sound.click( true ); this.setLayout( e.target.value ); } );
		this.on( 's-mode', 'change', ( e ) => { sound.click( true ); this.setMode( e.target.value ); } );
		q( 'explode' ).addEventListener( 'input', ( e ) => { const v = + e.target.value; q( 'explode-v' ).textContent = v + '%'; if ( this.hangar ) this.hangar.setExplode( v / 100 ); } );
		q( 'section' ).addEventListener( 'change', ( e ) => { sound.click( e.target.checked ); if ( this.hangar ) this.hangar.setSection( e.target.checked ); } );
		q( 'markers' ).addEventListener( 'change', ( e ) => { sound.click( e.target.checked ); this.markersOn = e.target.checked; this.applyMarkers(); } );

		q( 'p-fil' ).addEventListener( 'change', ( e ) => { sound.click( true ); this.print.filament = e.target.value; this.onPrint(); } );
		q( 'p-layer' ).addEventListener( 'change', ( e ) => { sound.click( true ); this.print.layerHeight = + e.target.value / 1000; this.onPrint(); } );
		q( 'walls-dn' ).addEventListener( 'click', () => { sound.tick(); this.print.walls = Math.max( 1, this.print.walls - 1 ); this.onPrint(); } );
		q( 'walls-up' ).addEventListener( 'click', () => { sound.tick(); this.print.walls = Math.min( 8, this.print.walls + 1 ); this.onPrint(); } );
		q( 'infill' ).addEventListener( 'input', ( e ) => { this.print.infill = + e.target.value / 100; q( 'infill-v' ).textContent = e.target.value + '%'; this.onPrint(); } );

		// launch panel
		this.on( 's-deploy', 'change', ( e ) => { sound.click( true ); this.L.deploy = e.target.value; this.remember( { deploy: this.L.deploy } ); this.syncLaunch(); this.scheduleRate(); } );
		q( 'delay' ).addEventListener( 'change', ( e ) => { this.L.delay = + e.target.value; this.remember( { delay: this.L.delay } ); this.scheduleRate(); } );
		q( 'chuted' ).addEventListener( 'input', ( e ) => { this.L.chuteD = + e.target.value / 100; this.L.chuteTouched = true; this.remember( { chuteD: this.L.chuteD, chuteCd: this.L.chuteCd } ); q( 'chuted-v' ).textContent = e.target.value + ' cm'; this.scheduleRate(); } );
		q( 'chutecd' ).addEventListener( 'input', ( e ) => { this.L.chuteCd = + e.target.value; this.L.chuteTouched = true; this.remember( { chuteD: this.L.chuteD, chuteCd: this.L.chuteCd } ); q( 'chutecd-v' ).textContent = ( + e.target.value ).toFixed( 2 ); this.scheduleRate(); } );
		this.on( 's-guide', 'change', ( e ) => { sound.click( true ); this.L.guide = e.target.value; this.L.railLen = GUIDES[ e.target.value ].length; q( 'raillen' ).value = this.L.railLen; } );
		q( 'raillen' ).addEventListener( 'change', ( e ) => { this.L.railLen = clamp( + e.target.value || 0.91, 0.3, 6 ); e.target.value = this.L.railLen; } );
		q( 'railangle' ).addEventListener( 'input', ( e ) => { this.L.railAngle = + e.target.value * DEG; q( 'railangle-v' ).textContent = e.target.value + '°'; } );
		q( 'ride' ).addEventListener( 'change', ( e ) => { sound.click( e.target.checked ); this.L.ride = e.target.checked; setSetting( 'ride', e.target.checked ); } );
		this.on( 's-canopy', 'change', ( e ) => { sound.click( true ); this.L.canopy = e.target.value; } );
		q( 'seed' ).addEventListener( 'change', ( e ) => { this.L.seed = clamp( Math.floor( + e.target.value || 0 ), 0, 0xFFFFFFFF ) >>> 0; e.target.value = this.L.seed; } );
		q( 'reroll' ).addEventListener( 'click', () => { sound.tick(); this.L.seed = randomSeed(); q( 'seed' ).value = this.L.seed; } );
		this.on( 'motors', 'click', ( e ) => { const m = e.target.closest( '.motor' ); if ( m ) { sound.click( true ); this.setMotor( m.dataset.id ); } } );

		q( 'go' ).addEventListener( 'click', () => { sound.thunk(); this.goToPad(); } );

		// left panel and flight setup: delegated
		this.on( 'left-body', 'click', ( e ) => this.onLeftClick( e ) );
		this.on( 'left-foot', 'click', ( e ) => this.onLeftClick( e ) );
		this.on( 'flight-body', 'change', ( e ) => this.onFlightChange( e ) );
		this.on( 'flight-body', 'input', ( e ) => this.onFlightInput( e ) );
		this.on( 'sec-sel', 'click', ( e ) => this.onSelClick( e ) );
		this.on( 'sec-sel', 'input', ( e ) => this.onSelInput( e ) );

		// manual assembly bar
		q( 'a-undo' ).addEventListener( 'click', () => this.stepHistory( this.undo, this.redo ) );
		q( 'a-redo' ).addEventListener( 'click', () => this.stepHistory( this.redo, this.undo ) );
		q( 'a-snap' ).addEventListener( 'change', ( e ) => { const i = + e.target.value; e.target.value = ''; if ( i >= 0 && this.snaps && this.snaps[ i ] ) this.manual( ( p ) => snapTo( p, this.snaps[ i ].y ), 'Snapped.' ); } );
		for ( const [ id, d ] of [ [ 'a-dn10', - 0.01 ], [ 'a-dn1', - 0.001 ], [ 'a-up1', 0.001 ], [ 'a-up10', 0.01 ] ] ) q( id ).addEventListener( 'click', () => this.manual( ( p ) => nudged( p, d ), null ) );
		q( 'a-rot' ).addEventListener( 'click', () => this.manual( ( p ) => rotated( p, rotationStep( p ) ), null ) );
		q( 'a-flip' ).addEventListener( 'click', () => this.manual( ( p ) => flipped( p ), 'Turned end for end.' ) );
		q( 'a-orig' ).addEventListener( 'click', () => this.originalLayout() );
		q( 'a-layout' ).addEventListener( 'click', () => { const d = this.layout === 'display'; this.setLayout( d ? 'assembled' : 'display' ); q( 'a-layout' ).textContent = d ? 'Show file layout' : 'Show assembled'; } );
		q( 'a-done' ).addEventListener( 'click', () => this.endPlacing() );

		// picking: a click that did not drag
		let down = null;
		this.canvas.addEventListener( 'pointerdown', ( e ) => { down = { x: e.clientX, y: e.clientY }; } );
		this.canvas.addEventListener( 'pointerup', ( e ) => {

			if ( ! down || ! this.hangar || this.screen !== 'hangar' ) return;
			if ( Math.hypot( e.clientX - down.x, e.clientY - down.y ) > 4 ) return;
			const r = this.canvas.getBoundingClientRect();
			const id = this.hangar.pick( e.clientX - r.left, e.clientY - r.top );
			if ( id && id !== 'motor-case' ) this.select( id, true );

		} );

		sound.onMuteChange( () => this.setSoundIcon() );

	}

	on( id, ev, fn ) { this.q( id ).addEventListener( ev, fn ); }

	// Settings: a centred modal over a scrim. Edits are a draft until Save; Cancel, X, Esc or a click outside
	// close it, except that a click outside with unsaved changes calls them out instead of throwing them away.
	// Whether it is open survives a reload.
	wireSettings() {

		const q = this.q, scrim = q( 'settings-scrim' ), sb = q( 'b-settings' );
		const saved = () => ( { monkey: !! getSetting( 'monkey' ), sound: ! sound.isMuted(), theme: this.theme } );
		let draft = null;
		const read = () => ( { monkey: q( 's-monkey' ).checked, sound: q( 's-sound' ).checked, theme: scrim.querySelector( 'input[name="s-theme"]:checked' ).value } );
		const fill = ( v ) => { q( 's-monkey' ).checked = v.monkey; q( 's-sound' ).checked = v.sound; scrim.querySelector( `input[name="s-theme"][value="${ v.theme }"]` ).checked = true; };
		const dirty = () => { const a = read(), b = draft; return a.monkey !== b.monkey || a.sound !== b.sound || a.theme !== b.theme; };
		const mark = () => { const d = dirty(); q( 's-unsaved' ).hidden = ! d; q( 's-unsaved' ).classList.remove( 'call' ); q( 's-save' ).disabled = ! d; };
		const remember = ( on ) => { try { sessionStorage.setItem( 'cadmonkey.settingsOpen', on ? '1' : '0' ); } catch ( _ ) { /* no storage */ } };
		const open = () => { draft = saved(); fill( draft ); q( 's-test-out' ).textContent = ''; mark(); scrim.hidden = false; sb.setAttribute( 'aria-expanded', 'true' ); remember( true ); q( 's-close' ).focus(); };
		const close = () => { scrim.hidden = true; sb.setAttribute( 'aria-expanded', 'false' ); remember( false ); sb.focus(); };
		const save = () => {

			const v = read();
			if ( v.monkey !== !! getSetting( 'monkey' ) ) setSetting( 'monkey', v.monkey );
			if ( v.sound === sound.isMuted() ) { sound.setMuted( ! v.sound ); this.setSoundIcon(); }
			if ( v.theme !== this.theme ) this.setTheme( v.theme );
			sound.click( true );
			close();

		};
		sb.addEventListener( 'click', () => { sound.tick(); if ( scrim.hidden ) open(); else close(); } );
		q( 's-close' ).addEventListener( 'click', close );
		q( 's-cancel' ).addEventListener( 'click', close );
		q( 's-save' ).addEventListener( 'click', save );
		scrim.addEventListener( 'change', mark );
		scrim.addEventListener( 'pointerdown', ( e ) => {

			if ( e.target !== scrim ) return;
			if ( dirty() ) { const u = q( 's-unsaved' ); u.classList.remove( 'call' ); void u.offsetWidth; u.classList.add( 'call' ); } else close();

		} );
		document.addEventListener( 'keydown', ( e ) => { if ( e.key === 'Escape' && ! scrim.hidden ) { e.stopPropagation(); close(); } }, true );
		scrim.addEventListener( 'keydown', ( e ) => {

			if ( e.key !== 'Tab' ) return; // keep focus inside the dialog
			const f = [ ...scrim.querySelectorAll( 'button:not([disabled]), input' ) ].filter( ( el ) => el.offsetParent !== null );
			const first = f[ 0 ], last = f[ f.length - 1 ];
			if ( e.shiftKey && document.activeElement === first ) { e.preventDefault(); last.focus(); } else if ( ! e.shiftKey && document.activeElement === last ) { e.preventDefault(); first.focus(); }

		} );
		// the test plays a click through the same path every UI sound takes and says whether it was heard
		q( 's-test' ).addEventListener( 'click', () => {

			const out = q( 's-test-out' );
			if ( ! q( 's-sound' ).checked ) { out.textContent = 'Sound effects are off. Switch them on to test.'; out.dataset.state = 'warn'; return; }
			const wasMuted = sound.isMuted();
			if ( wasMuted ) sound.setMuted( false );
			sound.click( true );
			const ok = sound.isLive();
			if ( wasMuted ) sound.setMuted( true );
			out.textContent = ok ? 'Pass: you should have heard a click.' : 'Fail: the browser is blocking audio. Click anywhere on the page, then test again.';
			out.dataset.state = ok ? 'pass' : 'fail';

		} );
		let reopen = false;
		try { reopen = sessionStorage.getItem( 'cadmonkey.settingsOpen' ) === '1'; } catch ( _ ) { /* no storage */ }
		if ( reopen ) open();

	}

	setSoundIcon() { const b = this.q( 'b-sound' ); if ( b ) b.innerHTML = icon( sound.isMuted() ? 'i-mute' : 'i-vol' ); }

	setTheme( t ) {

		this.theme = t; document.documentElement.dataset.theme = t;
		try { localStorage.setItem( 'cadmonkey.theme', t ); } catch ( _ ) { /* no storage */ }
		this.q( 'b-theme' ).innerHTML = icon( t === 'dark' ? 'i-moon' : 'i-sun' );
		sound.click( t === 'light' );

	}

	setScreen( s ) {

		// leaving for any screen that is not the field's own stops its loop, sim and sound at once (a dropped file, the sample button)
		if ( this.fieldScreen && s !== 'pad' && s !== 'fly' && s !== 'result' ) this.fieldScreen.halt();
		this.screen = s;
		document.body.dataset.screen = s;
		if ( s !== 'hangar' ) document.body.dataset.asm = '0';
		else document.body.dataset.asm = this.placing ? '1' : '0';
		if ( s === 'hangar' && this.hangar ) { this.hangar.start(); this.hangar.resize(); } // start is a no-op while it runs

	}

	// ------------------------------------------------------------------ opening files

	renderSteps() {

		const list = STAGES.map( ( [ k, name ] ) => [ k, name ] );
		const seen = [ ...this.progress.keys() ];
		for ( const k of seen ) if ( ! list.some( ( s ) => s[ 0 ] === k ) ) list.splice( list.length - 1, 0, [ k, k ] );
		const cur = list.findIndex( ( s ) => s[ 0 ] === this.currentStage );
		this.q( 'steps' ).innerHTML = list.map( ( [ k, name ], i ) => {

			const done = this.currentStage === 'done' || ( cur >= 0 && i < cur ), now = i === cur && this.currentStage !== 'done';
			const f = this.progress.get( k );
			const cls = done ? 'done' : ( now ? 'now' : 'wait' );
			const em = now && f !== undefined ? Math.round( f * 100 ) + '%' : '';
			return `<li class="${ cls }">${ icon( done ? 'i-check' : ( now ? 'i-load' : 'i-dot' ) ) }${ name }<em>${ em }</em></li>`;

		} ).join( '' );
		const idx = this.currentStage === 'done' ? list.length : Math.max( 0, cur ) + ( this.progress.get( this.currentStage ) || 0 );
		this.q( 'prog' ).style.width = Math.round( 100 * idx / list.length ) + '%';

	}

	/** the bundled rocket goes through the same import path as a dropped file */
	async openSample() {

		try {

			const res = await fetch( new URL( 'samples/sample_rocket.stl', new URL( import.meta.env.BASE_URL, document.baseURI ) ) );
			if ( ! res.ok ) throw new Error( 'HTTP ' + res.status );
			const blob = await res.blob();
			await this.open( [ new File( [ blob ], 'sample_rocket.stl', { type: 'model/stl' } ) ] );

		} catch ( e ) { this.q( 'err-msg' ).textContent = 'The sample rocket did not load: ' + e.message + '.'; this.setScreen( 'error' ); }

	}

	async open( files, { restored = false } = {} ) {

		this.begin();
		try { await this.openInner( files, restored ); } finally { this.done(); }

	}

	async openInner( files, restored = false ) {

		if ( ! this.ready ) await this.readyPromise;
		sound.tick();
		this.progress = new Map(); this.currentStage = 'parse';
		const bytes = files.reduce( ( a, f ) => a + ( f.size || 0 ), 0 );
		this.q( 'parse-size' ).textContent = bytes > 1e6 ? ( bytes / 1e6 ).toFixed( 0 ) + ' MB' : Math.max( 1, Math.round( bytes / 1e3 ) ) + ' kB';
		this.renderSteps();
		this.setScreen( 'parse' );
		this.q( 'fname' ).textContent = files.map( ( f ) => f.name ).join( ', ' );
		this.events = [];
		try {

			const model = await importFiles( files, { onProgress: ( e ) => {

				this.events.push( e.stage );
				this.currentStage = e.stage; this.progress.set( e.stage, e.fraction );
				this.renderSteps();

			} } );
			this.currentStage = 'check'; this.progress.set( 'check', 0.5 ); this.renderSteps();
			await new Promise( ( r ) => requestAnimationFrame( r ) );
			if ( ! model.parts || ! model.parts.length ) throw new Error( 'No solid shapes were found in ' + files.map( ( f ) => f.name ).join( ', ' ) );
			await this.loadModel( model );
			this.currentStage = 'done'; this.renderSteps();
			this.setScreen( 'hangar' );
			this.q( 'fname' ).textContent = model.fileName;
			if ( ! restored ) saveLastFiles( files ).catch( ( err ) => console.warn( 'could not keep the file for next time:', err.message ) );

		} catch ( e ) {

			console.error( e );
			if ( restored ) clearLastFiles().catch( () => {} );
			this.q( 'err-msg' ).textContent = String( e && e.message || e ) + '. Choose another file, or export it as STL.';
			this.setScreen( 'error' );

		}

	}

	async loadModel( model ) {

		this.model = model;
		this.restoreLaunch( model );
		this.print = { ...DEFAULT_PRINT };
		this.edited.clear(); this.undo = []; this.redo = []; this.selected = null; this.isolated = null; this.selectedProblem = -1; this.placing = false;
		this.initialConfig = configOf( model );
		const flightState = model.parts.some( ( p ) => p.flight && ( p.flight.removed || p.flight.hinge ) );
		this.layout = flightState ? 'flight' : 'assembled';
		this.mode = 'finished';
		this.syncControls();
		if ( this.hangar ) {

			this.hangar.overrides.printed.clear(); this.hangar.overrides.finished.clear();
			this.hangar.setMode( 'finished' );
			this.hangar.setExplode( 0 ); this.hangar.setSection( false );
			await this.hangar.setModel( model, { layout: this.layout } );
			this.frameView();

		}

		this.leftTab = model.problems.some( ( p ) => p.severity === 'block' ) ? 'problems' : 'parts';
		this.afterSpec( true );
		await this.runRate();

	}

	/** write the user's launch choices for the open model; only what the user touched is stored */
	remember( patch ) { if ( this.model ) savePrefs( this.model.fileHash, patch ); }

	/**
	 * Launch choices belong to one model: start from the automatic ones, then lay the saved choices for this file over them.
	 * The chute stays automatic (sized for this model and motor) until the user picks one.
	 */
	restoreLaunch( model ) {

		const L = this.L, p = loadPrefs( model.fileHash );
		Object.assign( L, { motorId: null, delay: 5, deploy: 'ejection', chuteD: 0.45, chuteCd: 0.75, chuteTouched: false } );
		delete L.motorCount;
		if ( typeof p.motorId === 'string' ) L.motorId = p.motorId; // afterSpec keeps it only when it still fits the mount
		if ( p.deploy === 'ejection' || p.deploy === 'apogee' ) L.deploy = p.deploy;
		if ( Number.isFinite( p.delay ) ) L.delay = p.delay;
		if ( Number.isFinite( p.chuteD ) && p.chuteD > 0 ) { L.chuteD = p.chuteD; L.chuteTouched = true; }
		if ( Number.isFinite( p.chuteCd ) && p.chuteCd > 0 ) L.chuteCd = p.chuteCd;

	}

	/** controls follow state */
	syncControls() {

		const set = ( name, val ) => $$( `input[name="${ name }"]`, this.root ).forEach( ( i ) => { i.checked = i.value === val; } );
		set( 'ly', this.layout ); set( 'md', this.mode ); set( 'lt', this.leftTab ); set( 'rt', this.rightTab );
		this.q( 'p-fil' ).value = this.print.filament;
		this.q( 'p-layer' ).value = String( +( this.print.layerHeight * 1000 ).toFixed( 2 ) );
		this.q( 'walls-v' ).textContent = this.print.walls;
		this.q( 'infill' ).value = Math.round( this.print.infill * 100 ); this.q( 'infill-v' ).textContent = Math.round( this.print.infill * 100 ) + '%';
		this.q( 'explode' ).value = 0; this.q( 'explode-v' ).textContent = '0%'; this.q( 'section' ).checked = false;
		this.q( 'seed' ).value = this.L.seed;
		this.showRight();

	}

	showRight() {

		this.q( 'p-build' ).hidden = this.rightTab !== 'build';
		this.q( 'p-launch' ).hidden = this.rightTab !== 'launch';
		$$( 'input[name="rt"]', this.root ).forEach( ( i ) => { i.checked = i.value === this.rightTab; } );
		this.syncSheet();

	}

	syncSheet() {

		if ( this.sheet ) document.body.dataset.sheet = this.sheet; else delete document.body.dataset.sheet;
		for ( const b of $$( '#phone-tabs button', this.root ) ) b.classList.toggle( 'on', b.dataset.sheet === this.sheet );

	}

	// ------------------------------------------------------------------ spec, rating

	/** the spec changed: lists, motors and facts follow */
	afterSpec( first = false ) {

		const spec = this.model.spec;
		const lib = this.physics ? this.physics.motorsFor( spec.mount ) : [];
		this.motors = lib.slice().sort( ( a, b ) => a.totalMass - b.totalMass || a.id.localeCompare( b.id ) );
		if ( ! this.motors.some( ( m ) => m.id === this.L.motorId ) ) {

			// the first motor offered is a sane first flight: of the motors that leave the rod safely (thrust to weight 5 or more), the
			// five nearest 80 N s per kg of rocket (100 to 250 m up) are rated as flown and the best rating wins; a C6 wins a tie
			const dry = spec.dry && spec.dry.mass, safe = ( m ) => ! ( dry > 0 ) || ( m.avgThrust > 0 && thrustToWeight( m, dry ) >= 5 );
			const target = dry > 0 ? 80 * dry : 10, off = ( m ) => Math.abs( Math.log( m.totalImpulse / target ) );
			const near = this.motors.filter( safe ).sort( ( a, b ) => off( a ) - off( b ) || a.id.localeCompare( b.id ) ).slice( 0, 5 );
			near.sort( ( a, b ) => ( b.id.startsWith( 'Estes_C6' ) ? 1 : 0 ) - ( a.id.startsWith( 'Estes_C6' ) ? 1 : 0 ) );
			let pick = near[ 0 ] || this.motors.find( ( m ) => m.impulseClass === 'C' ) || this.motors[ Math.floor( this.motors.length / 2 ) ] || null;
			if ( near.length > 1 && this.physics ) {

				let best = - 1;
				const dep0 = this.L.deploy, del0 = this.L.delay;
				for ( const m of near ) {

					this.L.motorId = m.id; this.L.deploy = dep0; this.L.delay = del0; this.pickDelay(); // each rated with the delay it would fly
					let score = - 1;
					try { score = this.physics.rate( spec, this.launch() ).overall; } catch ( e ) { /* unrated: never picked over a rated one */ }
					if ( score > best ) { best = score; pick = m; }

				}

				this.L.deploy = dep0; this.L.delay = del0;

			}
			this.L.motorId = pick ? pick.id : null;
			this.pickDelay();

		}

		this.renderLeft(); this.renderMotors(); this.renderFlight(); this.renderSelected(); this.syncLaunch();
		this.syncMotorCase();

	}

	/** the hangar draws the motor case that sticks out behind a short mount */
	syncMotorCase() {

		if ( ! this.hangar || ! this.model ) return;
		const meta = this.motors.find( ( m ) => m.id === this.L.motorId );
		this.hangar.setExtraPart( meta ? motorCasePart( meta, this.model.spec ) : null ).catch( ( e ) => console.warn( 'motor case:', e.message ) );

	}

	pickDelay() {

		const m = this.motors.find( ( x ) => x.id === this.L.motorId );
		if ( ! m ) return;
		const d = m.delays.filter( ( v ) => v > 0 );
		if ( ! d.length || m.plugged ) { this.L.deploy = 'apogee'; this.L.delay = 0; return; }
		if ( ! d.includes( this.L.delay ) ) this.L.delay = d.reduce( ( a, b ) => ( Math.abs( b - 5 ) < Math.abs( a - 5 ) ? b : a ) );

	}

	syncLaunch() {

		const m = this.motors.find( ( x ) => x.id === this.L.motorId );
		const d = m ? m.delays.filter( ( v ) => v > 0 ) : [];
		const noCharge = ! m || ! d.length || m.plugged;
		if ( noCharge && m ) this.L.deploy = 'apogee';
		const sel = this.q( 'delay' );
		sel.innerHTML = d.map( ( v ) => `<option value="${ v }"${ v === this.L.delay ? ' selected' : '' }>${ v } s</option>` ).join( '' ) || '<option value="0">No ejection charge</option>';
		this.q( 'row-delay' ).style.display = this.L.deploy === 'apogee' ? 'none' : '';
		$$( 'input[name="dp"]', this.root ).forEach( ( i ) => { i.checked = i.value === this.L.deploy; i.disabled = i.value === 'ejection' && noCharge; } );
		this.q( 'chuted' ).value = Math.round( this.L.chuteD * 100 ); this.q( 'chuted-v' ).textContent = Math.round( this.L.chuteD * 100 ) + ' cm';
		this.q( 'chutecd' ).value = this.L.chuteCd; this.q( 'chutecd-v' ).textContent = this.L.chuteCd.toFixed( 2 );
		const mount = this.model && this.model.spec.mount;
		this.q( 'motor-h' ).textContent = mount ? `Motor, fits the ${ Math.round( mount.innerDiameter * 1000 ) } mm mount` : 'Motor';

	}

	setMotor( id ) {

		this.L.motorId = id; this.pickDelay(); this.syncLaunch(); this.remember( { motorId: id } ); this.syncMotorCase();
		$$( '.motor', this.q( 'motors' ) ).forEach( ( el ) => el.classList.toggle( 'on', el.dataset.id === id ) );
		this.scheduleRate();

	}

	launch() { return buildLaunch( this.L ); }

	onPrint() {

		this.q( 'walls-v' ).textContent = this.print.walls;
		this.defer( 'print', 70, () => this.commitPrint() );

	}

	async commitPrint() {

		if ( ! this.model ) return;
		const t0 = performance.now();
		deriveSpec( this.model, this.print );
		this.deriveMs = performance.now() - t0;
		if ( this.mode === 'printed' ) this.applyFilamentColour();
		if ( this.hangar ) this.hangar.setMaterialsDirty();
		this.afterSpec();
		await this.runRate();

	}

	scheduleRate() { this.defer( 'rate', 60, () => this.runRate() ); }

	async runRate() {

		this.begin();
		try { await this.runRateInner(); } finally { this.done(); }

	}

	async runRateInner() {

		if ( ! this.model || ! this.physics ) return;
		const spec = this.model.spec;
		const token = ( this._rateToken = ( this._rateToken || 0 ) + 1 );
		if ( ! this.L.motorId || ! spec.mount ) { this.rating = null; this.stab = null; this.updateGrade(); this.updateFacts(); this.applyMarkers(); return; }
		await this.physics.prepare( this.L.motorId );
		if ( token !== this._rateToken ) return;
		if ( ! this.L.chuteTouched ) {

			const meta = this.motors.find( ( m ) => m.id === this.L.motorId );
			this.L.chuteD = chuteFor( spec.dry.mass + ( meta ? meta.totalMass : 0 ), this.L.chuteCd );

		}

		this.syncLaunch();
		const launch = this.launch();
		const t0 = performance.now();
		try {

			this.rating = this.physics.rate( spec, launch );
			this.stab = this.physics.stability( spec, launch.motorId );

		} catch ( e ) {

			console.warn( 'rate failed:', e.message ); this.rating = null; this.stab = null;

		}

		this.rateMs = performance.now() - t0;
		this.q( 'rate-ms' ).textContent = this.rating ? `Rated in ${ this.rateMs.toFixed( this.rateMs < 10 ? 1 : 0 ) } ms` + ( this.deriveMs ? `, spec in ${ this.deriveMs.toFixed( this.deriveMs < 10 ? 1 : 0 ) } ms` : '' ) : '';
		this.updateGrade(); this.updateFacts(); this.applyMarkers();

	}

	updateGrade() {

		const r = this.rating, probs = this.model ? this.model.problems : [];
		const block = probs.find( ( p ) => p.severity === 'block' );
		const letter = this.q( 'g-letter' );
		const vals = r || { stability: 0, structure: 0, heat: 0, recovery: 0, performance: 0 };
		const grade = r ? r.grade : 'F';
		letter.textContent = grade; letter.className = 'g';
		letter.style.color = gradeClass( grade ) === '' ? '' : ( gradeClass( grade ) === 'w' ? 'var(--warn-ink)' : 'var(--neg)' );
		for ( const [ k ] of CATS ) {

			const v = Math.round( vals[ k ] );
			const b = this.q( 'bar-' + k );
			b.style.width = clamp( v, 0, 100 ) + '%'; b.className = barClass( v );
			this.q( 'num-' + k ).textContent = v;

		}

		let head, body;
		if ( block ) { head = "Won't leave the pad"; body = block.message + ' Fix it or launch anyway to watch.'; } else if ( ! r ) { head = 'No motor yet'; body = 'Nothing fits this rocket. Add a mount or pick another.'; } else {

			const weak = CATS.map( ( [ k, n ] ) => [ n, r[ k ] ] ).sort( ( a, b ) => a[ 1 ] - b[ 1 ] )[ 0 ];
			head = weak[ 1 ] >= 80 ? 'Ready to fly' : weak[ 0 ] + ' is the weak spot';
			body = r.notes && r.notes[ 0 ] ? r.notes[ 0 ] : 'Every score is in the green.';

		}

		this.q( 'g-note' ).innerHTML = `<b>${ esc( head ) }</b>${ esc( body ) }`;
		const go = this.q( 'go' );
		go.classList.toggle( 'blocked', !! block );
		this.q( 'go-t' ).textContent = block ? 'Launch anyway' : 'To the pad';
		this.q( 'go-s' ).textContent = block ? 'Real physics, real mess' : 'Pick a motor and the weather';

	}

	updateFacts() {

		const m = this.model; if ( ! m ) return;
		const s = m.spec, meta = this.motors.find( ( x ) => x.id === this.L.motorId );
		const mass = s.dry.mass + ( meta ? meta.totalMass : 0 );
		const cell = ( l, v ) => `<div><span>${ l }</span><b>${ v }</b></div>`;
		this.q( 'facts' ).innerHTML = cell( 'Mass', Math.round( mass * 1000 ) + ' g' ) + cell( 'Length', Math.round( s.length * 1000 ) + ' mm' ) + cell( 'Diameter', ( s.refRadius * 2000 ).toFixed( 1 ) + ' mm' )
			+ cell( 'Balance point', this.stab ? Math.round( this.stab.cg * 1000 ) + ' mm' : '-' ) + cell( 'Pressure point', this.stab ? Math.round( this.stab.cp * 1000 ) + ' mm' : '-' ) + cell( 'Margin', this.stab ? this.stab.margin.toFixed( 2 ) + ' cal' : '-' );

	}

	applyMarkers() {

		if ( ! this.hangar ) return;
		if ( this.markersOn && this.stab ) this.hangar.setMarkers( { cg: this.stab.cg, cp: this.stab.cp } ); else this.hangar.setMarkers( { cg: null, cp: null } );

	}

	// ------------------------------------------------------------------ view

	setLayout( l ) {

		this.layout = l;
		$$( 'input[name="ly"]', this.root ).forEach( ( i ) => { i.checked = i.value === l; } );
		if ( this.hangar ) { this.hangar.setLayout( l ); this.frameView(); }

	}

	/** frame the rocket in the free part of the stage: the dock sits over the bottom edge */
	frameView() {

		const h = this.hangar, sb = h && h._sceneBounds;
		if ( ! sb ) return;
		const phone = window.innerWidth < 700;
		const c = [ ...sb.centre ]; c[ 1 ] -= sb.radius * ( phone ? 0.2 : 0.12 );
		h.cam.frame( c, sb.radius, phone ? 1.12 : 1.28 );
		h._kick();

	}

	setMode( m ) {

		this.mode = m;
		$$( 'input[name="md"]', this.root ).forEach( ( i ) => { i.checked = i.value === m; } );
		if ( ! this.hangar ) return;
		if ( m === 'printed' ) this.applyFilamentColour();
		this.hangar.setMode( m );
		this.renderSelected();

	}

	/** as printed: the filament colour on every part the user has not coloured */
	applyFilamentColour() {

		if ( ! this.hangar ) return;
		const hex = FILAMENT_COLOURS[ this.print.filament ] || '#cccccc';
		const lin = toLinear( hex );
		for ( const p of this.model.parts ) {

			if ( this.edited.has( p.id ) ) continue;
			const o = this.hangar.overrides.printed.get( p.id ) || {};
			this.hangar.overrides.printed.set( p.id, { ...o, base: lin } );

		}

		if ( this.hangar.mode === 'printed' ) this.hangar.setMaterialsDirty();

	}

	rebuild() { if ( this.hangar ) this.hangar.setExplode( this.hangar.explode ); }

	// ------------------------------------------------------------------ selection

	partById( id ) { return this.model && this.model.parts.find( ( p ) => p.id === id ); }

	partLabel( p ) { const n = p.name && p.name !== p.id ? p.name : ( ROLE[ p.role ] || p.role ) + ' ' + p.id; return n.charAt( 0 ).toUpperCase() + n.slice( 1 ); }

	select( id, scroll = false ) {

		this.selected = id; this.selectedProblem = -1;
		if ( this.hangar ) this.hangar.highlight( id ? [ id ] : [] );
		this.renderLeft(); this.renderSelected();
		if ( this.placing ) this.updateAsm();
		if ( scroll ) { const el = this.root.querySelector( `.prow[data-id="${ id }"]` ); if ( el ) el.scrollIntoView( { block: 'nearest' } ); }

	}

	isolate( id ) {

		this.isolated = this.isolated === id ? null : id;
		if ( this.hangar ) this.hangar.isolate( this.isolated );
		this.renderLeft(); this.renderSelected();

	}

	// ------------------------------------------------------------------ left panel

	renderLeft() {

		if ( ! this.model ) return;
		$$( 'input[name="lt"]', this.root ).forEach( ( i ) => { i.checked = i.value === ( this.placing ? 'parts' : this.leftTab ); } );
		const probs = this.model.problems.filter( ( p ) => p.severity !== 'info' );
		this.q( 'left-tabs' ).hidden = this.placing;
		const tabsLabel = this.q( 'left-tabs' ).querySelectorAll( 'label span' );
		tabsLabel[ 1 ].textContent = probs.length ? `Can it fly? ${ probs.length }` : 'Can it fly?';
		if ( this.placing ) this.renderManualList(); else if ( this.leftTab === 'problems' ) this.renderProblems(); else this.renderParts();

	}

	groups() {

		const m = this.model, ign = new Set( m.ignored );
		const live = m.parts.filter( ( p ) => ! ign.has( p.id ) );
		const removed = live.filter( ( p ) => p.flight && p.flight.removed );
		const rest = live.filter( ( p ) => ! ( p.flight && p.flight.removed ) );
		const placed = rest.filter( ( p ) => p.meta && p.meta.placed );
		const tray = rest.filter( ( p ) => ! ( p.meta && p.meta.placed ) );
		const stack = placed.filter( ( p ) => isStackPart( p ) ).sort( ( a, b ) => ( aftY( b ) + ( b.meta.L || 0 ) ) - ( aftY( a ) + ( a.meta.L || 0 ) ) );
		const sets = placed.filter( ( p ) => ! isStackPart( p ) );
		return { stack, sets, removed, tray, ignored: m.parts.filter( ( p ) => ign.has( p.id ) ), placedCount: placed.length + removed.length, total: live.length };

	}

	row( p, { sub = true, c, off = false, bad = false, extra = '' } = {} ) {

		const conf = c !== undefined ? c : Math.round( p.confidence * 100 ) + '%';
		const eye = this.isolated === p.id;
		return `<div class="prow${ this.selected === p.id ? ' sel' : '' }${ off ? ' off' : '' }${ bad ? ' bad' : '' }" data-id="${ esc( p.id ) }" data-act="select">
			<button class="eye${ eye ? ' on' : '' }" data-act="isolate" data-id="${ esc( p.id ) }" aria-label="Isolate ${ esc( this.partLabel( p ) ) }" title="Isolate">${ icon( off ? 'i-eyeoff' : 'i-eye' ) }</button>
			<div class="nm">${ esc( this.partLabel( p ) ) }${ sub ? `<small>${ esc( ROLE[ p.role ] || p.role ) }, ${ fmtInt( p.triCount ) } tris</small>` : '' }</div>
			<span class="c">${ extra }${ conf }</span></div>`;

	}

	renderParts() {

		const g = this.groups();
		this.q( 'left-sub' ).textContent = `${ g.placedCount } placed of ${ g.total }`;
		let h = '';
		if ( g.stack.length ) h += '<div class="grp">Stack, nose to tail</div>' + g.stack.map( ( p ) => this.row( p ) ).join( '' );
		if ( g.sets.length ) h += '<div class="grp">Sets</div>' + g.sets.map( ( p ) => this.row( p ) ).join( '' );
		if ( g.tray.length ) h += '<div class="grp">On the tray, not placed</div>' + g.tray.map( ( p ) => this.row( p, { c: 'tray', bad: true } ) ).join( '' );
		if ( g.removed.length ) h += '<div class="grp">Off for flight</div>' + g.removed.map( ( p ) => this.row( p, { off: true } ) ).join( '' );
		if ( g.ignored.length ) h += '<div class="grp">Set aside</div>' + g.ignored.map( ( p ) => this.row( p, { off: true, c: '', extra: `<button class="btn rb" data-act="restore" data-id="${ esc( p.id ) }">Restore</button>` } ) ).join( '' );
		this.q( 'left-body' ).innerHTML = h || '<div class="allgood">No parts.</div>';
		this.q( 'left-foot' ).innerHTML = `<button class="btn sm" data-act="place">Place by hand</button><button class="btn sm" data-act="origin">Original layout</button>`;

	}

	fixLabel( fx ) {

		const p = fx.params || {};
		if ( fx.kind === 'fins' ) return `Add ${ p.n || '' } clear fins`.replace( '  ', ' ' );
		if ( fx.kind === 'mount' ) return `Add ${ p.innerDiameter ? Math.round( p.innerDiameter * 1000 ) + ' mm ' : '' }mount`.replace( '  ', ' ' );
		if ( fx.kind === 'cluster' ) return clusterLabel( p );
		if ( fx.kind === 'lug' ) return 'Add a launch lug';
		if ( fx.kind === 'noseWeight' ) return `Add ${ p.mass ? Math.round( p.mass * 1000 ) + ' g of ' : '' }nose weight`;
		return 'Fix it';

	}

	renderProblems() {

		const probs = this.model.problems;
		const open = probs.filter( ( p ) => p.severity !== 'info' ).length;
		this.q( 'left-sub' ).textContent = open ? `${ open } to fix` : 'all clear';
		let h = '';
		probs.forEach( ( pr, i ) => {

			const fixes = [ pr.fix, ...( pr.alternatives || [] ) ].filter( Boolean );
			const place = pr.code === 'unmated' || pr.code === 'loose-fit' ? '<button class="btn" data-act="place" data-i="' + i + '">Place by hand</button>' : '';
			const restore = pr.code === 'outlier' ? '' : '';
			h += `<div class="prob ${ pr.severity }${ this.selectedProblem === i ? ' sel' : '' }" data-act="problem" data-i="${ i }" data-code="${ pr.code }">${ icon( pr.severity === 'block' ? 'i-x' : ( pr.severity === 'warn' ? 'i-alert' : 'i-info' ) ) }<div><b>${ esc( pr.message ) }</b>
				<div class="btns">${ fixes.map( ( fx, k ) => `<button class="btn ${ k === 0 ? 'primary' : '' }" data-act="fix" data-i="${ i }" data-k="${ k }">${ icon( 'i-wand' ) }${ esc( this.fixLabel( fx ) ) }</button>` ).join( '' ) }${ place }${ restore }</div></div></div>`;

		} );
		if ( ! probs.length ) h = '<div class="allgood">Nothing missing. The rocket has a nose, a mount, fins and a way to leave the rail.</div>';
		const fixes = this.model.fixes || [];
		if ( fixes.length ) h += '<div class="grp">Added by you</div>' + fixes.map( ( fx, i ) => `<div class="prow"><span></span><div class="nm">${ esc( this.fixLabel( fx ).replace( /^Add /, '' ) ) }</div><span class="pbtns">${ fx.kind === 'cluster' ? `<button class="btn rb" data-act="stl" data-i="${ i }">STL</button>` : '' }<button class="btn rb" data-act="unfix" data-i="${ i }">Remove</button></span></div>` ).join( '' );
		this.q( 'left-body' ).innerHTML = h;
		this.q( 'left-foot' ).innerHTML = ''; // the big go button is the one way to the pad

	}

	renderManualList() {

		const g = this.groups();
		const unplaced = g.tray;
		this.q( 'left-sub' ).textContent = unplaced.length + ' left';
		let h = '<div class="grp">Not placed</div>' + ( unplaced.map( ( p ) => this.row( p, { c: 'pick' } ) ).join( '' ) || '<div class="allgood">Every part is placed.</div>' );
		h += '<div class="grp">Placed</div>' + [ ...g.stack, ...g.sets, ...g.removed ].map( ( p ) => this.row( p ) ).join( '' );
		this.q( 'left-body' ).innerHTML = h;
		this.q( 'left-foot' ).innerHTML = '';

	}

	async onLeftClick( e ) {

		const t = e.target.closest( '[data-act]' );
		if ( ! t ) return;
		const act = t.dataset.act, id = t.dataset.id, i = + t.dataset.i;
		if ( act === 'isolate' ) { e.stopPropagation(); sound.click( true ); this.isolate( id ); return; }
		if ( act === 'restore' ) { e.stopPropagation(); sound.click( true ); await this.restore( id ); return; }
		if ( act === 'select' ) { sound.tick(); this.select( id ); return; }
		if ( act === 'place' ) { const pr = Number.isInteger( i ) ? this.model.problems[ i ] : null; this.startPlacing( pr && pr.partIds[ 0 ], pr ); return; }
		if ( act === 'origin' ) { sound.click( true ); await this.originalLayout(); return; }
		if ( act === 'problem' ) {

			sound.tick();
			this.selectedProblem = i;
			const pr = this.model.problems[ i ];
			if ( this.hangar ) this.hangar.focusProblem( pr, this.model );
			$$( '.prob', this.q( 'left-body' ) ).forEach( ( el ) => el.classList.toggle( 'sel', + el.dataset.i === i ) );
			return;

		}

		if ( act === 'fix' ) { e.stopPropagation(); sound.click( true ); const pr = this.model.problems[ i ]; const fx = [ pr.fix, ...( pr.alternatives || [] ) ].filter( Boolean )[ + t.dataset.k ]; await this.applyFix( fx ); return; }
		if ( act === 'stl' ) { sound.click( true ); this.downloadFixStl( this.model.fixes[ i ] ); return; }
		if ( act === 'unfix' ) { sound.click( false ); this.model.fixes.splice( i, 1 ); await this.commitEdit(); }

	}

	/** the printable cluster mount as a binary STL, in millimetres, aft end at y = 0 */
	downloadFixStl( fx ) {

		if ( ! fx || fx.kind !== 'cluster' ) return;
		const mesh = clusterMesh( fx.params, this.model.spec.length );
		const y0 = this.model.spec.length - fx.params.sAft;
		for ( let i = 1; i < mesh.positions.length; i += 3 ) mesh.positions[ i ] -= y0;
		const bytes = binaryStl( mesh, 'cluster_mount_' + fx.params.count + 'x' + fx.params.motor );
		const url = URL.createObjectURL( new Blob( [ bytes ], { type: 'model/stl' } ) );
		const a = document.createElement( 'a' );
		a.href = url; a.download = 'cluster_mount_' + fx.params.count + 'x' + fx.params.motor + 'mm.stl';
		a.click();
		setTimeout( () => URL.revokeObjectURL( url ), 2000 );

	}

	async applyFix( fx ) {

		if ( ! fx ) return;
		const same = ( f ) => f.kind === fx.kind; // a cluster mount and a single mount can both be applied, the field screen lets the user pick
		this.model.fixes = ( this.model.fixes || [] ).filter( ( f ) => ! same( f ) );
		this.model.fixes.push( JSON.parse( JSON.stringify( fx ) ) );
		if ( fx.kind === 'cluster' ) this.model.mountChoice = 'cluster'; else if ( fx.kind === 'mount' ) this.model.mountChoice = 'single'; // the mount applied last is the one flown
		if ( this.hangar ) this.hangar.highlight( [] );
		await this.commitEdit();

	}

	/** after any structural edit: spec, problems, lists, rating, saved config */
	async commitEdit( opts = {} ) {

		this.begin();
		try { await this.commitEditInner( opts ); } finally { this.done(); }

	}

	async commitEditInner( { rebuildHangar = false } = {} ) {

		const t0 = performance.now();
		deriveSpec( this.model, this.print );
		this.deriveMs = performance.now() - t0;
		if ( this.hangar ) { if ( rebuildHangar ) { await this.hangar.setModel( this.model, { layout: this.layout } ); this.frameView(); } else this.rebuild(); this.hangar.setMaterialsDirty(); }
		this.afterSpec();
		await this.runRate();
		saveConfig( this.model ).catch( ( e ) => console.warn( 'save failed', e.message ) );

	}

	async restore( id ) {

		this.model.ignored = this.model.ignored.filter( ( x ) => x !== id );
		await this.commitEdit( { rebuildHangar: true } );

	}

	async ignorePart( id ) {

		if ( ! this.model.ignored.includes( id ) ) this.model.ignored.push( id );
		this.selected = null; this.isolated = null;
		await this.commitEdit( { rebuildHangar: true } );

	}

	// ------------------------------------------------------------------ selected part

	matOf( p ) {

		const mode = this.mode;
		const def = mode === 'printed' ? defaultPrinted( p.role, toLinear( FILAMENT_COLOURS[ this.print.filament ] || '#cccccc' ) ) : defaultFinished( p.role );
		const o = this.hangar ? this.hangar.overrides[ mode ].get( p.id ) : null;
		return { ...def, ...( o || {} ) };

	}

	renderSelected() {

		const el = this.q( 'sec-sel' );
		const p = this.selected && this.partById( this.selected );
		if ( ! p ) { el.hidden = true; el.innerHTML = ''; return; }
		el.hidden = false;
		const m = this.matOf( p );
		const f = p.flight || {};
		const fin = this.mode === 'finished';
		const ignored = this.model.ignored.includes( p.id );
		el.innerHTML = `<h3>${ esc( this.partLabel( p ) ) }</h3>
			<div class="field-row"><span class="lbl">${ esc( ROLE[ p.role ] || p.role ) }, ${ fmtInt( p.triCount ) } tris, ${ Math.round( p.confidence * 100 ) }%</span>
				<span class="seedrow"><button class="btn sm" data-act="iso">${ this.isolated === p.id ? 'Show all' : 'Isolate' }</button><button class="btn sm" data-act="ignore">${ ignored ? 'Restore' : 'Set aside' }</button></span></div>
			<div class="field-row"><span class="lbl">Colour</span><input class="swatch" type="color" data-f="colour" value="${ toHex( m.base ) }" aria-label="Colour"></div>
			${ fin ? `<div class="slider"><div class="top-line"><span>Metal</span><b>${ Math.round( m.metal * 100 ) }%</b></div><input type="range" data-f="metal" min="0" max="100" value="${ Math.round( m.metal * 100 ) }"></div>
			<div class="slider"><div class="top-line"><span>Roughness</span><b>${ Math.round( m.rough * 100 ) }%</b></div><input type="range" data-f="rough" min="5" max="100" value="${ Math.round( m.rough * 100 ) }"></div>
			<div class="slider"><div class="top-line"><span>Gloss coat</span><b>${ Math.round( m.coat * 100 ) }%</b></div><input type="range" data-f="coat" min="0" max="100" value="${ Math.round( m.coat * 100 ) }"></div>` : '' }
			${ f.removed !== undefined ? `<div class="field-row"><span class="lbl">Taken off before flight</span><span class="toggle"><input type="checkbox" data-f="removed"${ f.removed ? ' checked' : '' }><i></i></span></div>` : '' }`;

	}

	onSelClick( e ) {

		const a = e.target.closest( '[data-act]' ); if ( ! a ) return;
		sound.click( true );
		if ( a.dataset.act === 'iso' ) this.isolate( this.selected );
		if ( a.dataset.act === 'ignore' ) { const id = this.selected; if ( this.model.ignored.includes( id ) ) this.restore( id ); else this.ignorePart( id ); }

	}

	onSelInput( e ) {

		const f = e.target.dataset.f, p = this.partById( this.selected );
		if ( ! f || ! p || ! this.hangar ) return;
		if ( f === 'colour' ) { this.hangar.setPartColor( p.id, e.target.value ); if ( this.mode === 'printed' ) this.edited.add( p.id ); return; }
		if ( f === 'removed' ) { sound.click( e.target.checked ); setFlightState( this.model, p.id, { removed: e.target.checked } ); this.commitEdit(); return; }
		const v = + e.target.value / 100;
		e.target.previousElementSibling.lastElementChild.textContent = Math.round( v * 100 ) + '%';
		this.hangar.setPartMaterial( p.id, { [ f ]: v } );

	}

	// ------------------------------------------------------------------ flight setup

	renderFlight() {

		if ( ! this.model ) return;
		const ign = new Set( this.model.ignored );
		const live = this.model.parts.filter( ( p ) => ! ign.has( p.id ) );
		const removed = live.filter( ( p ) => p.flight && p.flight.removed );
		const hinged = new Map();
		for ( const p of live ) if ( p.flight && p.flight.hinge ) { if ( ! hinged.has( p.role ) ) hinged.set( p.role, [] ); hinged.get( p.role ).push( p ); }
		const cand = live.filter( ( p ) => ! ( p.flight && p.flight.removed ) && p.meta && p.meta.placed && ! ( p.flight && p.flight.hinge ) );
		let h = '';
		h += '<div class="field-row"><span class="lbl">Taken off before flight</span><span></span></div>';
		h += removed.map( ( p ) => `<div class="field-row"><span class="lbl">${ esc( this.partLabel( p ) ) }</span><span class="toggle"><input type="checkbox" data-rm="${ esc( p.id ) }" checked><i></i></span></div>` ).join( '' );
		h += `<div class="field-row"><select class="sel" data-add aria-label="Take another part off"><option value="">Take off another part</option>${ cand.map( ( p ) => `<option value="${ esc( p.id ) }">${ esc( this.partLabel( p ) ) }</option>` ).join( '' ) }</select><span></span></div>`;
		for ( const [ role, list ] of hinged ) {

			const dep = list[ 0 ].flight.hinge.deployed / DEG, orig = Math.max( 60, Math.ceil( Math.abs( dep ) * 1.5 / 5 ) * 5 );
			h += `<div class="slider"><div class="top-line"><span>${ esc( ROLE[ role ] || role ) }s, ${ list.length }, angle</span><b>${ Math.round( dep ) }°</b></div><input type="range" data-hinge="${ esc( role ) }" min="${ - orig }" max="${ orig }" step="1" value="${ Math.round( dep ) }"></div>`;

		}

		if ( ! removed.length && ! hinged.size ) h += '<div class="empty">Nothing is set to come off or fold. Every part flies as placed.</div>';
		this.q( 'flight-body' ).innerHTML = h;

	}

	onFlightChange( e ) {

		const t = e.target;
		if ( t.dataset.rm !== undefined ) { sound.click( t.checked ); setFlightState( this.model, t.dataset.rm, { removed: t.checked } ); this.commitEdit(); return; }
		if ( t.dataset.add !== undefined && t.value ) { sound.click( true ); setFlightState( this.model, t.value, { removed: true } ); this.commitEdit(); }

	}

	onFlightInput( e ) {

		const t = e.target;
		if ( t.dataset.hinge ) {

			const role = t.dataset.hinge, deg = + t.value;
			t.previousElementSibling.lastElementChild.textContent = deg + '°';
			for ( const p of this.model.parts ) if ( p.role === role && p.flight && p.flight.hinge && ! this.model.ignored.includes( p.id ) ) { p.flight = { ...p.flight, hinge: { ...p.flight.hinge, deployed: deg * DEG } }; p.meta.flightManual = true; }
			this.rebuild();
			this.defer( 'hinge', 140, () => this.commitEdit() );

		}

	}

	// ------------------------------------------------------------------ motors

	renderMotors() {

		const box = this.q( 'motors' );
		if ( ! this.motors.length ) { box.innerHTML = '<div class="empty">No motor fits. Add a mount in the problems list, then pick one here.</div>'; return; }
		box.innerHTML = this.motors.map( ( m ) => `<div class="motor${ m.id === this.L.motorId ? ' on' : '' }" data-id="${ esc( m.id ) }" role="button" tabindex="0"><div><b>${ esc( motorName( m ) ) }</b><small>${ esc( m.delays.length ? 'Delays ' + m.delays.join( ', ' ) + ' s' : 'No ejection charge' ) }${ overhangOf( m, this.model && this.model.spec.mount ) > 0 ? esc( ', sticks out ' + Math.round( overhangOf( m, this.model.spec.mount ) * 1000 ) + ' mm' ) : '' }</small></div><svg class="curve" viewBox="0 0 64 24" preserveAspectRatio="none" data-curve="${ esc( m.id ) }"></svg><span class="d">${ m.totalImpulse.toFixed( 1 ) } Ns</span></div>` ).join( '' );
		this.observeCurves();

	}

	observeCurves() {

		if ( this._io ) this._io.disconnect();
		this._io = new IntersectionObserver( ( entries ) => {

			for ( const en of entries ) if ( en.isIntersecting ) { this._io.unobserve( en.target ); this.queueCurve( en.target ); }

		}, { root: this.q( 'motors' ), rootMargin: '60px' } );
		for ( const svg of $$( 'svg.curve', this.q( 'motors' ) ) ) this._io.observe( svg );

	}

	queueCurve( svg ) {

		const id = svg.dataset.curve;
		this.begin();
		this._cq = ( this._cq || Promise.resolve() ).then( async () => {

			try {

				if ( ! this.curves.has( id ) ) { await this.physics.prepare( id ); this.curves.set( id, getMotorLibrary().curve( id ) ); }
				this.drawCurve( svg, this.curves.get( id ) );

			} catch ( e ) { console.warn( 'curve', id, e.message ); } finally { this.done(); }

		} );

	}

	drawCurve( svg, c ) {

		const tMax = c.t[ c.t.length - 1 ] || 1, fMax = Math.max( ...c.F ) || 1;
		let d = 'M0,24';
		for ( let i = 0; i < c.t.length; i ++ ) d += ` L${ ( c.t[ i ] / tMax * 64 ).toFixed( 2 ) },${ ( 23 - c.F[ i ] / fMax * 21 ).toFixed( 2 ) }`;
		d += ' L64,24 Z';
		svg.innerHTML = `<path d="${ d }"/>`;
		svg.dataset.drawn = '1';

	}

	// ------------------------------------------------------------------ manual assembly

	startPlacing( partId, fromProblem = null ) {

		sound.click( true );
		this.placingFrom = fromProblem ? { key: problemKey( fromProblem ), tab: this.leftTab } : null;
		this.placing = true; this.leftTab = 'parts';
		this.setLayout( 'assembled' );
		this.q( 'a-layout' ).textContent = 'Show file layout';
		document.body.dataset.asm = '1';
		const first = partId || ( this.groups().tray[ 0 ] || {} ).id || this.selected;
		if ( first ) this.select( first ); else { this.renderLeft(); this.updateAsm(); }
		// a part still on the tray goes straight to its best snap point, so it shows up in place at once
		const p = this.partById( first );
		if ( p && ! p.meta.placed && this.snaps && this.snaps.length ) this.manual( ( q ) => snapTo( q, this.snaps[ 0 ].y ), 'Placed at ' + this.snaps[ 0 ].label + '. Nudge it or press Done placing.' );

	}

	async endPlacing() {

		sound.click( true );
		this.placing = false; document.body.dataset.asm = '0';
		const from = this.placingFrom; this.placingFrom = null;
		if ( from ) {

			// placing by hand answers the problem it came from: it leaves the "Can it fly?" list
			this.model.dismissed = [ ...new Set( [ ...( this.model.dismissed || [] ), from.key ] ) ];
			this.leftTab = from.tab;

		}

		await this.commitEdit();

	}

	updateAsm() {

		const p = this.partById( this.selected );
		const on = ! ! p;
		for ( const id of [ 'a-dn10', 'a-dn1', 'a-up1', 'a-up10', 'a-rot', 'a-flip' ] ) this.q( id ).disabled = ! on;
		this.q( 'a-undo' ).disabled = ! this.undo.length; this.q( 'a-redo' ).disabled = ! this.redo.length;
		const snap = this.q( 'a-snap' );
		this.snaps = p ? snapPoints( p, this.model.parts, this.model.ignored ) : [];
		snap.innerHTML = '<option value="">Snap to...</option>' + this.snaps.map( ( s, i ) => `<option value="${ i }">${ esc( s.label ) }</option>` ).join( '' );
		snap.disabled = ! this.snaps.length;
		this.q( 'a-pos' ).textContent = p && isStackPart( p ) ? 'tail at ' + Math.round( aftY( p ) * 1000 ) + ' mm' : ( p ? 'off the axis' : '' );
		if ( p ) { const st = rotationStep( p ); this.q( 'a-rot-t' ).textContent = 'Turn ' + ( Number.isInteger( st ) ? st : st.toFixed( 1 ) ) + '°'; this.q( 'a-msg' ).textContent = p.symmetry && p.symmetry.n >= 2 ? `Rotation snaps every ${ st }° on a ${ p.symmetry.n }-fold part` : 'No symmetry found, rotation moves 15° at a time'; } else { this.q( 'a-rot-t' ).textContent = 'Rotate'; this.q( 'a-msg' ).textContent = 'Pick a part from the list.'; }

	}

	/** apply one manual edit to the selected part: fn( part ) returns the new matrix */
	manual( fn, msg ) {

		const p = this.partById( this.selected );
		if ( ! p ) return;
		sound.tick();
		const before = new Float32Array( p.assembled );
		const after = fn( p );
		this.undo.push( { id: p.id, before, after: new Float32Array( after ) } ); this.redo = [];
		this.setMatrix( p.id, after );
		if ( msg ) this.q( 'a-msg' ).textContent = msg;

	}

	setMatrix( id, m ) {

		setPartAssembled( this.model, id, m );
		deriveSpec( this.model, this.print );
		if ( this.hangar ) { this.hangar.setPartTransform( id, null ); this.hangar.setMaterialsDirty(); }
		this.renderLeft(); this.renderFlight(); this.renderSelected(); this.updateAsm();
		this.defer( 'manual', 120, async () => { this.afterSpec(); await this.runRate(); await saveConfig( this.model ).catch( () => {} ); } );

	}

	stepHistory( from, to ) {

		const e = from.pop(); if ( ! e ) return;
		sound.tick();
		to.push( e );
		this.setMatrix( e.id, from === this.undo ? e.before : e.after );
		this.select( e.id );

	}

	async originalLayout() {

		this.undo = []; this.redo = [];
		const fixes = this.model.fixes;
		reassemble( this.model, this.print );
		applyConfig( this.model, this.initialConfig, this.print );
		this.model.fixes = fixes;
		await this.commitEdit( { rebuildHangar: true } );
		if ( this.placing ) this.updateAsm();

	}

	// ------------------------------------------------------------------ to the pad

	async goToPad() {

		this.begin();
		try { await this.goToPadInner(); } finally { this.done(); }

	}

	async goToPadInner() {

		if ( ! this.model ) return;
		const launch = this.launch();
		if ( ! launch.motorId ) launch.motorId = '';
		this.lastLaunch = launch;
		this.lastIssues = validateLaunch( launch );
		try { await saveConfig( this.model ); } catch ( _ ) { /* storage unavailable */ }
		const go = window.cadMonkey && window.cadMonkey.goToField;
		if ( go ) go( this.model, this.model.spec, launch );

	}

	/** a compact, serialisable view for the tests */
	snapshot() {

		return {
			screen: this.screen, layout: this.layout, mode: this.mode, rating: this.rating, stab: this.stab, rateMs: this.rateMs, deriveMs: this.deriveMs,
			motors: this.motors.map( ( m ) => ( { id: m.id, name: motorName( m ) } ) ), motorId: this.L.motorId,
			problems: this.model ? this.model.problems.map( ( p ) => ( { code: p.code, severity: p.severity, hasFix: !! p.fix, partIds: p.partIds } ) ) : [],
			parts: this.model ? this.model.parts.map( ( p ) => ( { id: p.id, role: p.role, removed: !! ( p.flight && p.flight.removed ), hinge: !! ( p.flight && p.flight.hinge ), placed: !! p.meta.placed } ) ) : [],
			events: this.events || [], gpuError: this.gpuError || null
		};

	}

}
