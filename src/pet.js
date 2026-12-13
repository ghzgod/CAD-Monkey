import { trees, roofAt, eaves, solids, clear, orchardAt } from './yard_geo.js'
import { makeWorld, Roamer } from './tw/monkey/roam.js'
import { townInfo, townForMonkey } from './town.js'
import { MonkeyBody } from './tw/monkey/body.js'
import { gripHeight } from './ride.js'

// The capuchin as a living thing on the property. One MonkeyBody moves; either the roaming brain ( Roamer ) or the player
// drives it with the same intent. This layer also runs the jobs around the rocket: fetch the one helmet, board the pad,
// ride, land, carry the helmet home and set it down.
//
//   const pet = createPet( { seed } );
//   const out = pet.frame( c )      // once per drawn frame, from outdoors.js
//   pet.possess( true );  pet.input( intent );  pet.view();  pet.consumeEvents();
//
// Coordinates are the app's: z-up meters, absolute ( the yard frame ).
//
// The helmet exists exactly once and is always in one place: on the ground at `spot`, in his hands, on his head or in his
// carry hand. It moves only through the transitions below, so it never pops and is never in two places.

const { sin, cos, atan2, hypot, min, max, abs, PI } = Math
const TAU = PI * 2
const clamp = ( x, a = 0, b = 1 ) => max( a, min( b, x ) )
const wrap = ( a ) => atan2( sin( a ), cos( a ) )
const CLIMB_AZ = 3.35 // the gap between two pad legs that faces -x
const CLIMB_TIME = 4.4
const STAY = 60 // s he stays where the player left him, idling, before his own life resumes
const CHEER = 2.6
// helmet transitions: [ seconds, pose ]
const TRANS = {
	'ground>hands': [ 1.5, 'work' ], 'hands>head': [ 1.2, 'stand' ], 'head>hands': [ 1.0, 'stand' ],
	'hands>carry': [ 0.5, 'stand' ], 'carry>hands': [ 0.4, 'stand' ], 'hands>ground': [ 1.4, 'work' ],
}

export function createPet( { seed = ( Math.random() * 4294967296 ) >>> 0 } = {} ) {

	const W = makeWorld( { trees, roofAt, eaves, solids, clear: ( x, y ) => clear( x, y ), orchardAt } )
	const brain = new Roamer( { world: W, seed } )
	const body = new MonkeyBody( W, { x: - 6, y: - 8 } )
	const P = {
		W, body, brain,
		possessed: false, intent: null, view3: { yaw: 0, pitch: 0 }, prevInteract: false, events: [],
		stayT: 0, eye: { head: null, forward: null, up: null, stamp: 0 }, eyeSeen: 0, eyeFrame: 0, frameNo: 0, job: 'free', jt: 0, climbT: 0, cheerT: 0, started: false, touched: false,
		H: { at: 'ground', from: 'ground', to: 'ground', u: 1, trans: null, dur: 1, pose: '', spot: [ 0, 0, 0 ], yaw: 0, custom: false },
		out: null, gripped: false, status: '', steer: 0, lastPad: null, activity: 'idle', act: '', launchPress: 0,
	}

	// ------------------------------------------------------------------ places around the pad

	const padGeo = ( c ) => {

		const s = c.stand
		return {
			stand: s, pad: c.pad,
			S: [ c.pad[ 0 ] + cos( CLIMB_AZ ) * 0.62 * s, c.pad[ 1 ] + sin( CLIMB_AZ ) * 0.62 * s ],
		}

	}

	// the helmet rests 0.6 m outside the legs on the house side; moves with the pad until the player sets it elsewhere
	const helmetSpot = ( c ) => {

		const s = c.stand, a0 = atan2( W.center[ 1 ] - c.pad[ 1 ], W.center[ 0 ] - c.pad[ 0 ] )
		for ( const da of [ 0, 0.5, - 0.5, 1.0, - 1.0, 1.6, - 1.6 ] ) {

			let a = a0 + da
			if ( abs( wrap( a - CLIMB_AZ ) ) < 0.45 ) continue
			const r = 0.37 * s + 0.6 + 0.1
			const x = c.pad[ 0 ] + cos( a ) * r, y = c.pad[ 1 ] + sin( a ) * r
			if ( W.free( x, y ) ) return { x, y, a }

		}

		return { x: c.pad[ 0 ] + cos( a0 ) * ( 0.37 * s + 0.7 ), y: c.pad[ 1 ] + sin( a0 ) * ( 0.37 * s + 0.7 ), a: a0 }

	}

	// ------------------------------------------------------------------ helmet transitions

	const startTrans = ( key ) => {

		const [ from, to ] = key.split( '>' )
		const [ dur, pose ] = TRANS[ key ]
		Object.assign( P.H, { from, to, u: 0, trans: key, dur, pose } )

	}

	const tickHelmet = ( dt ) => {

		const H = P.H
		if ( ! H.trans ) return
		H.u += dt / H.dur
		if ( H.u >= 1 ) { H.at = H.to; H.from = H.to; H.u = 1; H.trans = null; H.pose = '' }

	}

	// the next step toward `want` ( 'head' | 'ground' ), or null when there; sets the brain command when walking
	const helmetStep = ( want, c, cmd ) => {

		const H = P.H
		P.stepped = true
		if ( H.trans ) { cmd.hold = true; cmd.pose = H.pose; return true }
		if ( H.at === want ) return false
		const dSpot = hypot( H.spot[ 0 ] - body.x, H.spot[ 1 ] - body.y )
		const near = dSpot < 0.45 && body.state === 'ground'
		const stand = { x: H.spot[ 0 ] + cos( H.yaw ) * 0.3, y: H.spot[ 1 ] + sin( H.yaw ) * 0.3 }
		const goSpot = () => {

			if ( dSpot < 0.45 ) { cmd.hold = true; cmd.face = atan2( H.spot[ 1 ] - body.y, H.spot[ 0 ] - body.x ); return }
			cmd.goto = { x: stand.x, y: stand.y, tol: 0.1, pace: H.at === 'carry' ? 1.1 : 4.4 }; cmd.carry = H.at === 'carry'

		}

		if ( want === 'head' ) {

			if ( H.at === 'ground' ) { if ( near ) startTrans( 'ground>hands' ); else { goSpot(); return true } } else if ( H.at === 'hands' ) startTrans( 'hands>head' )
			else if ( H.at === 'carry' ) startTrans( 'carry>hands' )

		} else if ( H.at === 'head' ) startTrans( 'head>hands' )
		else if ( H.at === 'hands' ) { if ( near || P.possessed ) startTrans( 'hands>ground' ); else startTrans( 'hands>carry' ) }
		else if ( H.at === 'carry' ) { if ( near ) startTrans( 'carry>hands' ); else { goSpot(); return true } }
		if ( H.trans ) { cmd.hold = true; cmd.pose = H.pose; if ( H.trans === 'ground>hands' || H.trans === 'hands>ground' ) cmd.face = atan2( H.spot[ 1 ] - body.y, H.spot[ 0 ] - body.x ) }
		return true

	}

	// ------------------------------------------------------------------ the frame

	P.frame = ( c ) => {

		const dt = clamp( c.dt, 0, 0.1 )
		P.frameNo ++
		// the town's data arrives after the yard: give it to the world once, and let the brain plan over it
		if ( ! P.townIn && townInfo.loaded ) { P.townIn = true; W.attachTown( townForMonkey( W.center[ 0 ], W.center[ 1 ], 220 ) ); brain.rebuild() }
		if ( P.eye.stamp !== P.eyeSeen ) { P.eyeSeen = P.eye.stamp; P.eyeFrame = P.frameNo }
		P.stayT = max( 0, P.stayT - dt )
		const pad = c.pad, geo = padGeo( c )
		W.setPad( pad[ 0 ], pad[ 1 ], c.stand )
		const sp = helmetSpot( c )
		if ( ! P.started ) {

			P.started = true
			body.teleport( geo.S[ 0 ], geo.S[ 1 ], 0, PI )
			Object.assign( P.H, { spot: [ sp.x, sp.y, 0 ], yaw: sp.a } )

		} else if ( P.H.at === 'ground' && ! P.H.trans && ! P.H.custom ) { P.H.spot = [ sp.x, sp.y, 0 ]; P.H.yaw = sp.a }
		tickHelmet( dt )
		const H = P.H
		const cmd = { mode: 'free', hold: false, goto: null, face: null, pose: '' }
		// he rides only if he was gripping the rocket when it lit; a monkey still on his way stays on the ground
		if ( ! c.flying ) P.rider = !! c.ride && P.job === 'board' && P.gripped
		// Space while he holds on: on the pad he climbs down and the ride is off; in flight he lets go at that moment
		const jumpEdge = !! ( P.intent && P.intent.jump ) && ! P.prevJumpI
		P.prevJumpI = !! ( P.intent && P.intent.jump )
		if ( jumpEdge && P.possessed ) {

			if ( ! c.flying && c.ride && P.job === 'board' && P.gripped ) { P.events.push( 'dismount' ); P.rider = false }
			else if ( c.flying && P.job === 'flight' && ! ( c.release >= 0 && c.t >= c.release ) && ! P.letGo ) { P.letGo = true; P.events.push( 'letgo' ) }

		}

		if ( ! c.flying ) P.letGo = false
		const ride = !! c.ride && ( ! c.flying || !! P.rider || P.job === 'flight' || P.job === 'descend' )
		if ( ! c.flightPos ) P.flightDone = false
		const inFlight = ride && c.flightPos && ! P.flightDone
		const was = P.job

		// ---- which job
		if ( was === 'flight' && ! inFlight ) { endFlight( c ) } else if ( inFlight ) {

			if ( was !== 'flight' ) {

				// boarded without the helmet ( the countdown did not wait ): it is on his head from this instant
				Object.assign( H, { at: 'head', from: 'head', to: 'head', u: 1, trans: null, pose: '' } )
				P.climbT = 1; P.touched = false; P.cheerT = 0; P.job = 'flight'

			}

		} else if ( ride && ! P.flightDone ) { if ( was !== 'board' ) { P.job = 'board'; P.script = null } }
		else if ( was === 'board' ) P.job = P.climbT > 0 ? 'descend' : 'return'
		else if ( was !== 'descend' && was !== 'return' ) {

			if ( c.phase === 'count' && ! ride ) P.job = 'watch'
			else if ( c.flying && ! ride ) P.job = 'chase'
			else if ( was === 'watch' || was === 'chase' || was === 'flight' ) P.job = 'free'
			else if ( ! P.possessed && P.stayT <= 0 && ( H.at === 'carry' || H.at === 'hands' || ( H.at === 'head' && ! ride ) ) && was === 'free' ) P.job = 'return'
			else if ( P.flightDone ) P.job = 'free'

		}

		if ( ! inFlight && P.job === 'flight' ) P.job = 'free'
		// a launch needs him: the hand-over rest ends at once
		if ( P.job !== 'free' ) P.stayT = 0
		P.gripped = false
		P.status = ''
		let ridePos = null
		P.stepped = false

		// ---- the jobs
		if ( P.job === 'board' ) {

			if ( helmetStep( 'head', c, cmd ) ) { /* fetching it */ } else if ( P.climbT <= 0 && hypot( geo.S[ 0 ] - body.x, geo.S[ 1 ] - body.y ) > 0.35 ) cmd.goto = { x: geo.S[ 0 ], y: geo.S[ 1 ], tol: 0.25, pace: 4.4 }
			else { P.climbT = min( 1, P.climbT + dt / CLIMB_TIME ); ridePos = [ geo.S[ 0 ], geo.S[ 1 ], 0 ]; P.gripped = P.climbT >= 1 }
			if ( ! P.gripped ) P.status = 'Monkey on his way'

		} else if ( P.job === 'descend' ) {

			P.climbT = max( 0, P.climbT - dt / CLIMB_TIME )
			ridePos = [ geo.S[ 0 ], geo.S[ 1 ], 0 ]
			if ( P.climbT <= 0 ) { P.job = 'return'; body.teleport( geo.S[ 0 ], geo.S[ 1 ], 0, PI ); ridePos = null }

		} else if ( P.job === 'flight' ) {

			const fp = c.flightPos
			P.climbT = 1; P.gripped = true
			// holding on, he is exactly where his grip is on the rocket; after his own release the model flies him
			ridePos = c.release >= 0 && c.t < c.release || c.release < 0 ? P.gripPoint( c ) : [ pad[ 0 ] + fp[ 0 ], pad[ 1 ] + fp[ 1 ], max( 0, fp[ 2 ] ) ]
			P.flightLast = ridePos
			if ( c.down && ! P.touched ) { P.touched = true; P.cheerT = 0 }
			if ( P.touched ) { P.cheerT += dt; if ( P.cheerT > CHEER ) { endFlight( c ); ridePos = null } }

		} else if ( P.job === 'return' ) {

			if ( P.possessed || ! helmetStep( 'ground', c, cmd ) ) P.job = 'free'

		} else if ( P.job === 'free' && P.script ) {

			// the player asked for the helmet: he does it, then control comes back
			if ( ! helmetStep( P.script.want, c, cmd ) ) P.script = null

		}

		// The helmet is in his hands or his carry hand only while a job is driving it. If the job changed or was cut off ( the
		// player took over, the countdown started, the ride began ), finish it here: a carried or half-lifted helmet is set
		// down where he stands, so it is never left riding his back while he runs.
		if ( ! P.stepped && P.job !== 'flight' && ( H.trans || H.at === 'hands' || H.at === 'carry' ) ) {

			if ( ! H.trans && H.at !== 'ground' ) { H.spot = [ body.x + cos( body.heading ) * 0.32, body.y + sin( body.heading ) * 0.32, 0 ]; H.yaw = body.heading + PI; H.custom = true }
			helmetStep( 'ground', c, cmd )

		}

		if ( P.job === 'watch' ) cmd.mode = 'watch'
		else if ( P.job === 'chase' ) cmd.mode = 'chase'
		const player = P.possessed && ! ridePos && ! cmd.hold && ! cmd.goto && P.job !== 'board'

		// ---- drive the body
		let out, scripted = null
		if ( ridePos ) {

			const face = P.job === 'flight' ? ( c.heading ?? body.heading ) : atan2( pad[ 1 ] - ridePos[ 1 ], pad[ 0 ] - ridePos[ 0 ] )
			body.slave( ridePos[ 0 ], ridePos[ 1 ], ridePos[ 2 ], face )
			out = { act: P.job, sub: P.job, gaze: null }

		} else {

			if ( body.state === 'ride' ) body.release()
			if ( player ) {

				const I = P.intent || { move: [ 0, 0 ], yaw: body.heading }
				body.step( I, dt )
				out = { act: 'player', sub: body.moving > 0.2 ? 'move' : 'idle', gaze: null }
				P.interact( c, I )

			} else {

				if ( cmd.goto ) cmd.mode = 'goto'
				else if ( cmd.hold ) cmd.mode = 'hold'
				const r = brain.update( dt, body, { mode: cmd.mode, pad, stand: c.stand, nose: c.nose, target: c.landing, goto: cmd.goto, hold: cmd.hold, act: P.job, stay: P.stayT > 0 && P.job === 'free' } )
				const I = r.intent
				if ( cmd.hold ) { I.move = [ 0, 0 ]; if ( cmd.face !== null ) { I.face = true; I.yaw = cmd.face } }
				body.step( I, dt )
				out = r
				scripted = cmd.pose || null
				if ( P.possessed ) P.interact( c, P.intent || {} )

			}

		}

		P.out = out
		P.steer = P.possessed && P.intent && P.intent.move ? clamp( P.intent.move[ 1 ] || 0, - 1, 1 ) : 0
		return P.compose( c, out, scripted, cmd, ridePos, geo )

	}

	// the flight is over: back on the ground where he came down
	const endFlight = ( c ) => {

		const last = P.flightLast || [ body.x, body.y, 0 ]
		body.teleport( last[ 0 ], last[ 1 ], 0, body.heading )
		P.flightDone = !! c.flightPos
		P.touched = false; P.climbT = 0
		P.job = P.possessed ? 'free' : 'return'

	}

	// ------------------------------------------------------------------ the state for the renderer

	// where on the rocket he holds: the tail position plus the grip height up the axis ( same numbers the renderer uses )
	P.gripHeight = ( c ) => {

		// from the rocket's own geometry: hands just under the nose cone shoulder, body hanging down the tube
		if ( c.shoulder > 0 ) return gripHeight( c.shoulder, 0.261 * c.stand - c.padHeight )
		const L = c.length, need = 0.63 + 0.261 * c.stand + 0.07 - c.padHeight
		return max( min( 0.24 * L, 0.6 ), min( need, 0.85 * L ) )

	}

	P.gripPoint = ( c ) => {

		const [ x, y, z, w ] = c.q, n = hypot( x, y, z, w ) || 1, h = P.gripHeight( c )
		const ax = 2 * ( x * z + w * y ) / ( n * n ), ay = 2 * ( y * z - w * x ) / ( n * n ), az = 1 - 2 * ( x * x + y * y ) / ( n * n )
		return [ c.rocketPos[ 0 ] + ax * h, c.rocketPos[ 1 ] + ay * h, max( 0, c.rocketPos[ 2 ] + az * h ) ]

	}

	// the solids within reach of his tail ( 3 m ): boxes, round posts and the trunks, for the tail's keep-out
	const nearSolids = () => {

		const L = [], R = 3, bx = body.x, by = body.y
		for ( const s of solids ) {

			if ( s.pad || s.soft ) continue
			if ( s.x0 !== undefined ) { if ( s.x1 < bx - R || s.x0 > bx + R || s.y1 < by - R || s.y0 > by + R ) continue; L.push( { x0: s.x0, x1: s.x1, y0: s.y0, y1: s.y1, z0: s.z0 || 0, top: s.top } ) }
			else if ( s.r !== undefined && hypot( s.x - bx, s.y - by ) < R + s.r ) L.push( { x: s.x, y: s.y, r: s.r, z0: s.z0 || 0, top: s.top ?? s.h ?? 2.4 } )

		}

		for ( const t of W.trees ) if ( hypot( t.x - bx, t.y - by ) < R + t.trunk ) L.push( { x: t.x, y: t.y, r: t.trunk, z0: 0, top: t.h } )
		return L

	}

	P.compose = ( c, out, scripted, cmd, ridePos, geo ) => {

		const b = body, H = P.H
		let pose = 'idle', extra = {}
		const moving = b.moving > 0.15
		if ( P.job === 'flight' || P.job === 'cheer' ) pose = c.down || P.job === 'cheer' ? 'celebrate' : ( c.release >= 0 && c.t >= c.release ) ? 'steer' : 'grip' // he grips the rocket until his own release
		else if ( ridePos && ( P.job === 'board' || P.job === 'descend' ) ) pose = P.climbT >= 1 ? 'grip' : 'climb'
		else if ( b.state === 'roll' ) pose = 'roll'
		else if ( b.state === 'air' ) { pose = 'leap'; extra.pitch = atan2( b.vz, max( 0.5, b.moving ) ); extra.vz = b.vz; extra.airT = b.airT }
		else if ( b.state === 'climb' ) { const p = b.pole; pose = 'cling'; extra.cling = { x: p.x, y: p.y, r: p.r, v: b.climbV, phi: b.phi } }
		else if ( b.state === 'hang' ) pose = 'hang'
		else if ( scripted ) pose = scripted
		else if ( moving ) pose = b.moving > 2.9 ? 'gallop' : b.moving > 1.2 ? 'amble' : 'walk'
		else if ( P.possessed ) pose = P.intent && P.intent.crouch ? 'crouch' : b.charge > 0 ? 'crouch' : 'idle'
		else {

			const sub = out && out.sub
			pose = sub === 'sit' ? 'sit' : sub === 'groom' ? 'groom' : sub === 'forage' ? 'forage' : sub === 'look' ? 'look' : 'idle'
			if ( c.phase === 'count' && ! c.ride ) pose = 'look'
			if ( c.flying && ! c.ride ) pose = c.t < 0.51 ? 'flinch' : c.afterApogee ? ( moving ? pose : 'look' ) : 'look'
		}

		if ( b.state === 'ground' && b.on === 'roof' ) { const g = W.roofGrad( b.x, b.y ); if ( g ) extra.slope = Math.atan( g[ 0 ] * cos( b.heading ) + g[ 1 ] * sin( b.heading ) ) }
		const flightPos = ridePos && ( P.job === 'flight' ) ? ridePos : null
		const pos = ridePos || [ b.x, b.y, b.z ]
		const L = c.length, padTop = c.padHeight
		// the grip sits high enough that his feet and tail clear the plate
		const grip = P.gripHeight( c )
		P.activity = P.job === 'free' && out ? out.act + ':' + out.sub : P.job + ( out && out.act && P.job !== 'flight' && P.job !== 'cheer' ? ':' + out.act : '' )
		P.act = body.state === 'ground' ? P.activity : P.activity + '/' + body.state
		const helmet = { from: H.from, to: H.to, u: H.u, spot: [ H.spot[ 0 ], H.spot[ 1 ], H.spot[ 2 ] ], yaw: H.yaw }
		const speedCarry = ( H.at === 'carry' || H.to === 'carry' || H.from === 'carry' ) && ! H.trans
		return {
			pose, pos, heading: b.heading, speed: b.moving, nose: c.nose, release: c.release, t: c.t, home: c.pad,
			rocket: { pos: c.rocketPos, q: c.q, length: L, radius: c.radius, grip },
			pad: { pos: c.pad, stand: c.stand, az: CLIMB_AZ },
			near: nearSolids(),
			climbFrom: [ geo.S[ 0 ], geo.S[ 1 ], 0 ],
			climb: ridePos && ( P.job === 'board' || P.job === 'descend' ) ? P.climbT : P.job === 'flight' ? 1 : 0, ride: ( !! c.ride && ( P.job === 'board' || P.job === 'flight' ) ) || P.job === 'descend',
			helmet, carry: speedCarry, load: b.load, impact: b.impact, landT: b.landed, floorAt: ( x, y ) => { const f = W.floorAt( x, y, b.z ), r = b.on === 'roof' ? W.roofAt( x, y ) : - 1; return r > f.z ? { z: r, on: 'roof' } : f },  eyeSink: P.eye, elev: b.on !== 'ground' && b.state === 'ground', surf: b.on, gaze: P.possessed ? [ b.x + cos( P.view3.yaw ) * cos( P.view3.pitch || 0 ) * 10, b.y + sin( P.view3.yaw ) * cos( P.view3.pitch || 0 ) * 10, b.z + 0.36 + sin( P.view3.pitch || 0 ) * 10 ] : out && out.gaze, act: P.act,
			tree: b.tree, player: P.possessed, ...extra, flightPos,
		}

	}

	// ------------------------------------------------------------------ player

	P.possess = ( on ) => {

		on = !! on
		if ( on === P.possessed ) return
		const was = P.possessed
		P.possessed = on
		if ( on ) P.stayT = 0
		else if ( was ) P.stayT = STAY
		if ( ! on ) { P.intent = null; brain.plan = []; brain.seg = null; brain.mode = 'free'; brain.prevMode = ''; if ( P.job === 'return' ) P.job = 'free' }

	}

	P.input = ( intent ) => { P.intent = intent; if ( intent && intent.pitch !== undefined ) P.view3.pitch = intent.pitch; if ( intent && intent.yaw !== undefined ) P.view3.yaw = intent.yaw }

	P.consumeEvents = () => { const e = P.events; P.events = []; return e }

	// context action: the helmet, or the launch controller
	P.interact = ( c, I ) => {

		const edge = !! I.interact && ! P.prevInteract
		P.prevInteract = !! I.interact
		const H = P.H
		if ( H.trans || P.script ) return
		if ( ! edge ) return
		const dH = hypot( H.spot[ 0 ] - body.x, H.spot[ 1 ] - body.y )
		const ctl = P.controller( c )
		if ( H.at === 'ground' && dH < 1.6 ) P.script = { want: 'head' }
		else if ( H.at === 'head' ) {

			// set it down just ahead of him
			H.spot = [ body.x + cos( body.heading ) * 0.32, body.y + sin( body.heading ) * 0.32, 0 ]; H.yaw = body.heading + PI; H.custom = true
			P.script = { want: 'ground' }

		} else if ( hypot( ctl[ 0 ] - body.x, ctl[ 1 ] - body.y ) < 1.3 ) P.events.push( 'launch' )

	}

	// the launch controller stands beside the pad
	P.controller = ( c ) => {

		const a = atan2( W.center[ 1 ] - c.pad[ 1 ], W.center[ 0 ] - c.pad[ 0 ] ) + 0.9
		return [ c.pad[ 0 ] + cos( a ) * ( 1.2 + 0.4 * c.stand ), c.pad[ 1 ] + sin( a ) * ( 1.2 + 0.4 * c.stand ) ]

	}

	// head position and look direction for a camera
	P.view = () => {

		const b = body, yaw = P.possessed ? P.view3.yaw : b.heading, pitch = P.view3.pitch || 0
		const pos = [ b.x, b.y, b.z ], riding = P.job === 'flight' || ( ( P.job === 'board' || P.job === 'descend' ) && P.climbT > 0 )
		const e = P.eye
		// from the skinned head bone, written by the renderer: his eyes, the way his head faces, and its up
		if ( e.head && P.frameNo - P.eyeFrame < 6 ) {

			const f = e.forward
			return { head: e.head.slice(), forward: f.slice(), up: e.up.slice(), yaw, bodyYaw: b.heading, pos, activity: P.act, riding }

		}

		// before the first rendered frame: a stand-in at head height
		const hz = b.state === 'climb' ? 0.55 : b.state === 'hang' ? 0.0 : b.state === 'ride' ? 0.7 : 0.36
		const forward = [ cos( yaw ) * cos( pitch ), sin( yaw ) * cos( pitch ), sin( pitch ) ]
		return { head: [ b.x, b.y, b.z + hz ], forward, up: [ 0, 0, 1 ], yaw, bodyYaw: b.heading, pos, activity: P.act, riding }

	}

	return P

}
