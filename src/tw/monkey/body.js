// The capuchin's one physical body: a character controller that either the roaming brain or the player drives with
// the same intent. z-up metres, absolute. Nothing else moves him.
//
//   const body = new MonkeyBody( world, { x, y } );
//   body.step( intent, dt );
//
// intent = {
//   move: [ fwd, right ]  -1..1 in the frame of `yaw` ( the length scales the speed )
//   yaw:  radians, atan2( dy, dx ), the frame of `move`
//   run:  0 walk 1.2 m/s, 1 run 3.5, 2 gallop 5     ( true counts as 1 )
//   jump: held. On the ground the press leaps at once with the run's speed ( a tap is a 0.6 m hop, held about 1.1 m up and
//         3 m across at a run ). In a climb or a hang it leaps off, away from the surface.
//   grab: held. Near a trunk, post or eave it takes hold. Released, he lets go.
//   crouch: held ( slows him, lets go of a hang )
//   face: true holds the heading at `yaw` ( first person, watching ) instead of turning to the way he moves
//   launch: { dir, vh, vz } ( the brain's planned leap: leaves at once from the ground, exact velocity )
//   interact: not handled here ( the pet layer reads it )
// }
//
// States: ground ( on any support: grass, roof, a crown, a plate ), air, climb ( trunk or post ), hang ( from an eave ),
// roll ( the tumble after a fall of 2 m or more ), ride ( placed from outside while he is on the rocket or under the
// canopy ). `on` names what is under his feet: ground, roof, crown, solid, plate.
//
// world: makeWorld() of roam.js: floorAt( x, y, zref ), solidAt( x, y, z, r ), poles, eaveAt( x, y ), roofAt.

const { sin, cos, atan2, hypot, min, max, abs, sqrt, PI } = Math;
const G = 9.81;
const STEP = 0.22; // m of ledge he steps up without a jump
const RADIUS = 0.18; // body half-width with the reach of the paws, so no paw ends inside a wall
const SPEED = [ 1.2, 3.5, 5.0 ];
const ROLL_FALL = 2.0; // m of fall that ends in a roll
const clamp = ( x, a, b ) => max( a, min( b, x ) );
const wrap = ( a ) => atan2( sin( a ), cos( a ) );

export class MonkeyBody {

	constructor( world, { x = 0, y = 0, z = 0, heading = 0 } = {} ) {

		this.W = world;
		this.x = x; this.y = y; this.z = z;
		this.vx = 0; this.vy = 0; this.vz = 0;
		this.heading = heading;
		this.state = 'ground';
		this.on = 'ground';
		this.tree = - 1;
		this.charge = 0;
		this.fallFrom = 0;
		this.pole = null; // { x, y, r, top, tree } while climbing
		this.phi = 0;
		this.hangT = 0;
		this.hang = null;
		this.rollT = 0;
		this.landed = 0; // s since the last landing ( the brain reads it )
		this.left = false; // set when a leap has left the ground
		this.moving = 0; // horizontal speed, m/s
		this.climbV = 0; // m/s up the pole ( signed )
		this.slide = false;
		this.load = 0; // 0..1 crouch-load before a leap
		this.airT = 0; // s since the feet left the support
		this.impact = 0; // m/s of the last landing
		this.settle( );

	}

	get speed() { return this.moving; }

	// the highest support under his footprint ( the centre and a ring of 6 cm ): the body never ends inside a tread's edge
	support( x, y, z ) {

		let f = this.W.floorAt( x, y, z );
		for ( let k = 0; k < 6; k ++ ) {

			const g = this.W.floorAt( x + cos( k * PI / 3 ) * 0.06, y + sin( k * PI / 3 ) * 0.06, z );
			if ( g.z > f.z ) f = g;

		}

		return f;

	}

	settle() {

		const f = this.support( this.x, this.y, this.z + 0.05 );
		this.z = f.z; this.on = f.on; this.tree = f.tree;

	}

	teleport( x, y, z, heading = this.heading ) {

		this.x = x; this.y = y; this.z = z; this.heading = heading;
		this.vx = this.vy = this.vz = 0;
		this.state = 'ground'; this.pole = null; this.hang = null; this.charge = 0;
		this.settle();

	}

	// the pet layer places him while he rides or hangs under the canopy
	slave( x, y, z, heading ) {

		this.state = 'ride'; this.x = x; this.y = y; this.z = z; this.heading = heading;
		this.vx = this.vy = this.vz = 0; this.moving = 0; this.pole = null; this.hang = null;

	}

	release() { if ( this.state === 'ride' ) { this.state = 'ground'; this.settle(); } }

	// ---------------------------------------------------------------------------------------------------- the frame

	step( intent, dt ) {

		dt = clamp( dt, 0, 0.1 );
		this.landed += dt;
		if ( this.state === 'ride' ) return;
		const n = Math.ceil( dt / 0.025 ), h = dt / max( 1, n );
		for ( let i = 0; i < n; i ++ ) this.sub( intent, h );

	}

	dirOf( intent ) {

		const [ f, r ] = intent.move || [ 0, 0 ];
		const c = cos( intent.yaw || 0 ), s = sin( intent.yaw || 0 );
		return [ f * c + r * s, f * s - r * c ];

	}

	sub( I, dt ) {

		switch ( this.state ) {

			case 'ground': this.onGround( I, dt ); break;
			case 'air': this.inAir( I, dt ); break;
			case 'climb': this.climbing( I, dt ); break;
			case 'hang': this.hanging( I, dt ); break;
			case 'roll': this.rolling( I, dt ); break;

		}

	}

	// ---------------------------------------------------------------------------------------------------- ground

	onGround( I, dt ) {

		const W = this.W;
		// a planned leap leaves at once
		if ( I.launch ) { this.launch( I.launch.dir, I.launch.vh, I.launch.vz ); return; }
		// a jump leaves on the press, carrying the run; holding it stretches the arc in the air ( inAir )
		if ( I.jump && ! this.jumpHeld ) { this.jumpHeld = true; this.leapCharged( I ); }
		if ( ! I.jump ) this.jumpHeld = false;
		if ( this.state !== 'ground' ) return;
		if ( I.grab && this.tryGrab( I ) ) return;
		const [ dx, dy ] = this.dirOf( I ), mag = min( 1, hypot( dx, dy ) );
		let top = SPEED[ I.run === true ? 1 : I.run | 0 ] * mag;
		if ( I.crouch ) top = min( top, 0.5 );
		if ( this.charge > 0 ) top *= 0.6; // momentum carries into the load
		this.load = this.charge > 0 ? min( 1, this.charge / 0.5 ) : I.crouch && I.face ? min( 1, this.load + dt / 0.12 ) : 0;
		const tx = mag > 1e-4 ? dx / mag * top : 0, ty = mag > 1e-4 ? dy / mag * top : 0;
		const a = ( mag > 1e-4 ? 16 : 22 ) * dt;
		let ex = tx - this.vx, ey = ty - this.vy;
		const el = hypot( ex, ey );
		if ( el > a ) { ex *= a / el; ey *= a / el; }
		this.vx += ex; this.vy += ey;
		// a steep roof carries him down
		this.slide = false;
		if ( this.on === 'roof' ) {

			const g = W.roofGrad( this.x, this.y );
			if ( g && hypot( g[ 0 ], g[ 1 ] ) > 1.0 ) { this.vx -= g[ 0 ] * 2.5 * dt; this.vy -= g[ 1 ] * 2.5 * dt; this.slide = true; }

		}

		this.moveXY( this.vx * dt, this.vy * dt );
		const sp = hypot( this.vx, this.vy );
		this.moving = sp;
		this.turn( I, sp, dt );
		// the support under him
		const f = this.support( this.x, this.y, this.z );
		if ( this.z - f.z > 0.14 ) { this.state = 'air'; this.fallFrom = this.z; this.vz = 0; this.airCap = max( 1.5, sp ); this.left = true; this.airT = 0; return; }
		this.z = f.z; this.on = f.on; this.tree = f.tree;

	}

	turn( I, sp, dt ) {

		let want = this.heading;
		if ( I.face ) want = I.yaw;
		else if ( sp > 0.15 ) want = atan2( this.vy, this.vx );
		else return;
		const d = wrap( want - this.heading );
		this.heading += clamp( d, - 12 * dt, 12 * dt );

	}

	// move with slides along walls; a ledge up to STEP is stepped
	moveXY( dx, dy ) {

		const W = this.W;
		const tryTo = ( nx, ny ) => {

			const top = W.solidAt( nx, ny, this.z + 0.12, RADIUS );
			if ( top < 0 ) return true;
			return top - this.z <= STEP && W.solidAt( nx, ny, top + 0.12, RADIUS ) < 0;

		};

		// round obstacles ( trunks, posts, the pad ) push him out along the normal, so he slides around them
		const [ rx, ry ] = W.resolve( this.x + dx, this.y + dy, this.z + 0.12, RADIUS );
		if ( tryTo( rx, ry ) ) { this.x = rx; this.y = ry; return; }
		if ( tryTo( this.x + dx, this.y ) ) { this.x += dx; this.vy *= 0.3; return; }
		if ( tryTo( this.x, this.y + dy ) ) { this.y += dy; this.vx *= 0.3; return; }
		this.vx *= 0.2; this.vy *= 0.2;

	}

	leapCharged( I ) {

		this.charge = 0;
		let [ dx, dy ] = this.dirOf( I );
		const m = hypot( dx, dy ), sp = hypot( this.vx, this.vy );
		const dir = m > 0.1 ? atan2( dy, dx ) : sp > 0.3 ? atan2( this.vy, this.vx ) : this.heading;
		// a hop of a 3 kg capuchin: a standing one clears about 0.3 m, a running one about 0.5 m, so the take-off speed comes from
		// the apex under the gravity in use ( vz = sqrt( 2 g h ) ) and the run's own horizontal speed carries through, unboosted.
		// Holding the key ( inAir ) adds a few centimetres at most.
		const vh = m > 0.1 ? max( sp, 1.2 * min( 1, m ) ) : sp * 0.8;
		const apex = 0.27 + 0.2 * min( 1, sp / SPEED[ 1 ] );
		const vz = Math.sqrt( 2 * G * apex );
		this.launch( dir, vh, vz );
		this.boost = 0.08; // s of held-key lift left

	}

	launch( dir, vh, vz ) {

		this.state = 'air'; this.fallFrom = this.z; this.left = true; this.airT = 0; this.load = 0; this.boost = 0;
		this.vx = cos( dir ) * vh; this.vy = sin( dir ) * vh; this.vz = vz; this.airCap = max( vh, 1.5 );
		this.heading = dir; this.charge = 0; this.pole = null; this.hang = null;

	}

	// ---------------------------------------------------------------------------------------------------- air

	inAir( I, dt ) {

		const W = this.W;
		if ( ! I.jump ) this.jumpHeld = false; // a press just before touchdown still counts as a new jump
		// a little air control
		const [ dx, dy ] = this.dirOf( I );
		this.vx += dx * 1.6 * dt; this.vy += dy * 1.6 * dt;
		const sp = hypot( this.vx, this.vy );
		const cap = max( 1.5, this.airCap || 6 ); if ( sp > cap ) { this.vx *= cap / sp; this.vy *= cap / sp; } // steering, never a mid-air speed-up
		const z0 = this.z;
		this.airT += dt;
		const nx = this.x + this.vx * dt, ny = this.y + this.vy * dt;
		if ( W.solidAt( nx, ny, this.z + 0.12, RADIUS ) < 0 || W.solidAt( nx, ny, this.z + 0.12, RADIUS ) - this.z <= 0 ) { this.x = nx; this.y = ny; } else { this.vx *= - 0.1; this.vy *= - 0.1; }
		// a held jump on the way up feels lighter ( the arc grows with the hold, nothing waits on the ground )
		let g = G;
		if ( this.boost > 0 ) { if ( I.jump && this.vz > 0 ) { g = G * 0.6; this.boost -= dt; } else this.boost = 0; }
		this.z = z0 + this.vz * dt - 0.5 * g * dt * dt;
		this.vz -= g * dt;
		this.moving = hypot( this.vx, this.vy );
		if ( this.moving > 0.3 ) this.heading += clamp( wrap( atan2( this.vy, this.vx ) - this.heading ), - 8 * dt, 8 * dt );
		if ( I.grab && this.tryGrab( I ) ) return;
		if ( this.vz <= 0 ) {

			const f = W.floorAt( this.x, this.y, z0 + 0.05 );
			if ( this.z <= f.z ) this.land( f );

		}

	}

	land( f ) {

		const fall = this.fallFrom - f.z;
		this.z = f.z; this.on = f.on; this.tree = f.tree;
		{ const [ rx, ry ] = this.W.resolve( this.x, this.y, f.z + 0.12, RADIUS ); this.x = rx; this.y = ry; } // never land inside a trunk
		this.landed = 0; this.impact = max( 0, - this.vz ); this.landSpeed = hypot( this.vx, this.vy );
		const sp = hypot( this.vx, this.vy );
		if ( fall >= ROLL_FALL && sp < 0.01 ) { this.vx = cos( this.heading ) * 1.0; this.vy = sin( this.heading ) * 1.0; }
		if ( fall >= ROLL_FALL ) { this.state = 'roll'; this.rollT = 0; this.rollDir = hypot( this.vx, this.vy ) > 0.2 ? atan2( this.vy, this.vx ) : this.heading; this.heading = this.rollDir; this.vx = this.vy = 0; } else { this.state = 'ground'; this.vx *= 0.9; this.vy *= 0.9; } // the run flows on at nearly the speed it landed with
		this.vz = 0; this.left = false;

	}

	rolling( I, dt ) {

		this.rollT += dt;
		const u = this.rollT / 0.9, sp = 0.35 / 0.9;
		this.moveXY( cos( this.rollDir ) * sp * dt, sin( this.rollDir ) * sp * dt );
		this.moving = sp;
		const f = this.support( this.x, this.y, this.z );
		this.z = f.z; this.on = f.on; this.tree = f.tree;
		if ( u >= 1 ) { this.state = 'ground'; this.moving = 0; }

	}

	// ---------------------------------------------------------------------------------------------------- climb and hang

	tryGrab( I ) {

		const W = this.W;
		let best = null, bd = 0.62;
		for ( const p of W.poles ) {

			if ( this.z > p.top + 0.05 ) continue;
			const d = hypot( this.x - p.x, this.y - p.y ) - p.r - RADIUS;
			if ( d < bd ) { bd = d; best = p; }

		}

		if ( best ) {

			this.pole = best; this.state = 'climb';
			this.phi = atan2( this.y - best.y, this.x - best.x );
			const R = best.r + RADIUS;
			this.x = best.x + cos( this.phi ) * R; this.y = best.y + sin( this.phi ) * R;
			this.z = min( this.z, best.top );
			this.vx = this.vy = this.vz = 0; this.moving = 0;
			this.heading = this.phi + PI;
			return true;

		}

		const e = W.eaveAt( this.x, this.y );
		if ( e && abs( this.z - ( e.z - 0.76 ) ) < 0.9 ) {

			this.state = 'hang'; this.hang = e; this.hangT = 0;
			this.x = e.bx + e.nx * 0.2; this.y = e.by + e.ny * 0.2; this.z = e.z - 0.76; // the hands on the eave, the body below
			this.vx = this.vy = this.vz = 0; this.moving = 0;
			this.heading = atan2( - e.ny, - e.nx );
			return true;

		}

		return false;

	}

	climbing( I, dt ) {

		const p = this.pole, W = this.W;
		const fwd = ( I.move && I.move[ 0 ] ) || 0, side = ( I.move && I.move[ 1 ] ) || 0;
		if ( I.jump && ! this._jumpHeld ) { this._jumpHeld = true; this.leapOff( I ); return; }
		this._jumpHeld = !! I.jump;
		if ( ! I.grab ) { this.state = 'air'; this.fallFrom = this.z; this.vx = cos( this.phi ) * 0.8; this.vy = sin( this.phi ) * 0.8; this.vz = 0; this.airCap = 1.5; this.pole = null; this.left = true; return; }
		const R = p.r + RADIUS;
		this.climbV = fwd > 0 ? 0.8 * fwd : 1.0 * fwd;
		this.z += this.climbV * dt;
		this.phi += side * 0.9 / R * dt * ( fwd < 0 ? - 1 : 1 ) * - 1;
		this.x = p.x + cos( this.phi ) * R; this.y = p.y + sin( this.phi ) * R;
		this.heading = this.phi + PI;
		this.moving = 0;
		const f = W.floorAt( this.x, this.y, this.z - 0.4 ); // what is below him, not the crown he started from
		if ( this.z <= f.z + 0.02 && fwd < 0 ) {

			// down to the ground, a step outward
			const r2 = R + 0.22;
			this.x = p.x + cos( this.phi ) * r2; this.y = p.y + sin( this.phi ) * r2;
			this.state = 'ground'; this.pole = null; this.settle(); return;

		}

		if ( this.z >= p.top ) {

			this.z = p.top;
			// from the top of a post he jumps to the nearest gutter or eave edge, takes hold and hangs ( the hang pulls him up )
			const e = ( fwd > 0.3 || I.jump ) && p.crown === undefined ? this.eaveFrom( p ) : null;
			if ( e ) {

				this.state = 'hang'; this.hang = e; this.hangT = 0; this.pole = null;
				this.x = e.bx + e.nx * 0.2; this.y = e.by + e.ny * 0.2; this.z = e.z - 0.76;
				this.vx = this.vy = this.vz = 0; this.moving = 0; this.heading = atan2( - e.ny, - e.nx );
				return;

			}

			if ( fwd > 0.3 && p.crown !== undefined ) {

				// out onto the crown
				const r2 = R + 0.22;
				this.x = p.x + cos( this.phi ) * r2; this.y = p.y + sin( this.phi ) * r2;
				this.state = 'ground'; this.pole = null; this.settle();

			}

		}

	}

	// the nearest eave edge within a jump of the top of a post ( 1.6 m ), whose hanging height is within reach of his hands there
	eaveFrom( p ) {

		const W = this.W;
		let best = null;
		for ( const rr of [ 0, 0.6, 1.2, 1.6 ] ) for ( let k = 0; k < 12; k ++ ) {

			const a = k * PI / 6, e = W.eaveAt( p.x + cos( a ) * rr, p.y + sin( a ) * rr );
			if ( ! e || abs( ( e.z - 0.76 ) - this.z ) > 1.3 ) continue;
			const d = hypot( e.bx - p.x, e.by - p.y );
			if ( d < 1.8 && ( ! best || d < best.d2 ) ) best = Object.assign( {}, e, { d2: d } );

		}

		return best;

	}

	leapOff( I ) {

		const p = this.pole;
		let [ dx, dy ] = this.dirOf( I );
		const m = hypot( dx, dy );
		// away from the surface: the way he points if that is outward, else straight out
		const out = [ cos( this.phi ), sin( this.phi ) ];
		const dir = m > 0.1 && dx * out[ 0 ] + dy * out[ 1 ] > 0 ? atan2( dy, dx ) : this.phi;
		this.launch( dir, 2.4, 3.2 );
		this.pole = null; void p;

	}

	hanging( I, dt ) {

		const e = this.hang, fwd = ( I.move && I.move[ 0 ] ) || 0;
		this.hangT += dt;
		this.moving = 0;
		if ( I.jump && ! this._jumpHeld ) { this._jumpHeld = true; this.hang = null; this.launch( atan2( e.ny, e.nx ), 2.4, 3.2 ); return; }
		this._jumpHeld = !! I.jump;
		if ( ! I.grab || I.crouch || fwd < - 0.3 ) { this.hang = null; this.state = 'air'; this.fallFrom = this.z; this.vz = 0; this.vx = e.nx * 0.5; this.vy = e.ny * 0.5; this.airCap = 1.5; this.left = true; return; }
		if ( fwd > 0.3 ) {

			this.pullT = ( this.pullT || 0 ) + dt;
			this.z += 0.9 * dt / 0.9 * 0.55 * 1.7;
			if ( this.z >= e.z - 0.02 || this.pullT > 1.2 ) {

				this.pullT = 0;
				this.x = e.bx - e.nx * 0.5; this.y = e.by - e.ny * 0.5;
				this.state = 'ground'; this.hang = null; this.z = e.z; this.settle();

			}

		} else this.pullT = 0;

	}

}
