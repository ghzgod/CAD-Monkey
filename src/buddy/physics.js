// Screen-space physics for the buddy. Real scale: body plus head is 0.40 m, so
// pixels per metre = rendered body height / 0.40. Everything is integrated at a fixed 1/120 s step.

export const GRAVITY = 9.81; // m/s^2
export const BODY_M = 0.4; // m
export const STEP = 1 / 120; // s
export const V_MAX = 4; // m/s, a capuchin's best take-off speed

// rendered body height ( px ): 96 at 1280 wide, 68 at 390, linear between
export function bodyPxFor( vw ) {

	const t = Math.min( 1, Math.max( 0, ( vw - 390 ) / ( 1280 - 390 ) ) );
	return 68 + ( 96 - 68 ) * t;

}

export const pxPerMetre = ( bodyPx ) => bodyPx / BODY_M;

// Launch velocity for a jump that lands dx px across and dyUp px above the take-off point ( dyUp < 0 = lower ).
// The apex clears the higher end by `clear` metres. Returns px/s with vy up, or null when it is out of reach.
export function solveJump( dx, dyUp, ppm, { vmax = V_MAX, clearMin = 0.025 } = {} ) {

	const g = GRAVITY, mx = dx / ppm, my = dyUp / ppm;
	// a lofty arc reads best; fall back to flatter ones when the lofty launch would be too fast
	for ( const clear of [ Math.max( 0.06, Math.abs( mx ) * 0.3 ), Math.max( 0.045, Math.abs( mx ) * 0.15 ), clearMin ] ) {

		const apex = Math.max( 0, my ) + clear;
		const vy = Math.sqrt( 2 * g * apex );
		const disc = vy * vy - 2 * g * my;
		if ( disc < 0 ) continue;
		const t = ( vy + Math.sqrt( disc ) ) / g;
		const vx = mx / t;
		const speed = Math.hypot( vx, vy );
		if ( speed <= vmax ) return { vx: vx * ppm, vy: vy * ppm, t, apex, speed };

	}

	return null;

}

// closed form of a ballistic arc ( metres ): flight time between two heights and the apex above the start
export function ballistic( vx, vy, dyUp = 0 ) {

	const g = GRAVITY;
	const t = ( vy + Math.sqrt( vy * vy - 2 * g * dyUp ) ) / g;
	return { t, apex: vy * vy / ( 2 * g ), range: vx * t };

}

// A point mass in the air, y down in px. Velocity Verlet: exact for constant gravity, so the flight time and
// apex match the formula at any step. step() returns { hit, tau } when a surface is crossed.
export class Body {

	constructor() {

		this.x = 0; this.y = 0; this.vx = 0; this.vy = 0; this.g = GRAVITY * 240;

	}

	setScale( ppm ) {

		this.g = GRAVITY * ppm;

	}

	// advance dt; surfaces: [ { x0, x1, y } ] checked for a downward crossing
	step( dt, surfaces ) {

		const px = this.x, py = this.y, vy0 = this.vy;
		const ny = py + vy0 * dt + 0.5 * this.g * dt * dt;
		const nvy = vy0 + this.g * dt;
		const nx = px + this.vx * dt;
		if ( nvy >= 0 || vy0 >= 0 ) {

			let hit = null, bestTau = Infinity;
			for ( const s of surfaces ) {

				if ( py > s.y + 0.001 || ny < s.y ) continue; // a crossing from above only
				// time within the step: py + vy0 t + g t^2 / 2 = s.y
				const a = 0.5 * this.g, b = vy0, c = py - s.y;
				const d = b * b - 4 * a * c;
				if ( d < 0 ) continue;
				const tau = Math.min( dt, Math.max( 0, ( - b + Math.sqrt( d ) ) / ( 2 * a ) ) );
				const hx = px + this.vx * tau;
				if ( hx < s.x0 || hx > s.x1 ) continue;
				if ( tau < bestTau ) { bestTau = tau; hit = s; }

			}

			if ( hit ) {

				this.x = px + this.vx * bestTau; this.y = hit.y; this.vy = vy0 + this.g * bestTau;
				return { hit, tau: bestTau, speed: this.vy };

			}

		}

		this.x = nx; this.y = ny; this.vy = nvy;
		return null;

	}

}

// Damped spring with an exact update ( underdamped closed form ), so a large step cannot blow it up.
export class Spring {

	constructor( freq = 8, zeta = 0.25 ) {

		this.w = 2 * Math.PI * freq; this.z = zeta; this.x = 0; this.v = 0;
		this.wd = this.w * Math.sqrt( 1 - zeta * zeta );

	}

	kick( v ) {

		this.v += v;

	}

	step( dt ) {

		const a = this.z * this.w, e = Math.exp( - a * dt ), c = Math.cos( this.wd * dt ), s = Math.sin( this.wd * dt );
		const x0 = this.x, v0 = this.v;
		this.x = e * ( x0 * c + ( ( v0 + a * x0 ) / this.wd ) * s );
		this.v = e * ( v0 * c - ( ( a * v0 + this.w * this.w * x0 ) / this.wd ) * s );

	}

	get still() {

		return Math.abs( this.x ) < 0.02 && Math.abs( this.v ) < 0.6;

	}

}

// critically damped follower ( SmoothDamp ): reaches the target in about 4 x smoothTime
export class SmoothDamp {

	constructor( smoothTime = 0.12, value = 0 ) {

		this.t = smoothTime; this.x = value; this.v = 0;

	}

	step( target, dt ) {

		const w = 2 / this.t, x = w * dt, e = 1 / ( 1 + x + 0.48 * x * x + 0.235 * x * x * x );
		const d = this.x - target, tmp = ( this.v + w * d ) * dt;
		this.v = ( this.v - w * tmp ) * e;
		this.x = target + ( d + tmp ) * e;
		return this.x;

	}

}
