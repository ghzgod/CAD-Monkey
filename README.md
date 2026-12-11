<p align="center"><img src=".github/social_preview.png" alt="CAD Monkey: a capuchin riding a red-nosed rocket" width="100%"></p>

# CAD Monkey

**[Launch it in your browser](https://ghzgod.github.io/CAD-Monkey/)**

You printed a rocket, or you are about to. CAD Monkey tells you whether it will fly, then flies it.

Drop in the STL, 3MF or OBJ you would send to your slicer. It finds the parts, works out which tube slides into which, assembles the rocket, and points out what is missing before you waste a spool on it: no motor mount, no fins, nowhere to pack a parachute, a center of pressure in the wrong place. Pick a filament and a real motor. It grades the print on stability, structure, heat, recovery and performance. Then you carry it out to a grassy field, turn the arming key, lift the safety cover, and a capuchin runs over and hits the launch button.

## What happens to your rocket

**It gets taken apart and put back together.** Exploded print layouts, plated parts, one fused mesh: the importer splits it into parts, measures every tube, shoulder and bore, and stacks them nose to tail by how they actually mate. Anything it is unsure of goes to a tray for you to snap on by hand. Stray junk far from the model is set aside, not thrown away.

**You can see what is wrong with it.** The hangar looks like your slicer's build plate: crisp edges, the rocket in your filament color, orbit and zoom without a speck of noise. Explode it, cut it in half, isolate a fin, and see where the center of gravity and center of pressure sit. Click any problem on the "Can it fly?" list and the camera flies to that joint, pulls the neighbouring parts apart, and tells you how to fix it. It works out where to look from the rocket's own geometry, so it does this for any rocket you drop in.

**It gets judged in the material you print it in.** PLA, PETG, ABS, ASA, PC, TPU and the carbon-fiber blends each have their own density, stiffness, layer adhesion and glass transition. Swap filament, infill, walls or layer height and the grade changes instantly. PLA next to a hot motor case softens, and you will see where.

**It flies on a real motor.** Hundreds of certified motors with their measured thrust curves, filtered to the ones that fit your mount. Wind, gusts, sun and cloud are yours to set. The ground, the sky and the grass come from the same engine that powers [Tidewater](https://github.com/dgreenheck/tidewater).

**No two flights are the same.** Every flight has a seed. Motor impulse varies within its certification band, a fin is half a degree off, one printed layer is weaker than the rest, and the heat finds its own spot. Same seed, same flight; new seed, new story.

**The monkey can ride.** Strap him to the side and he holds on until the air gets thin or the rocket tops out, then lets go and comes home under an umbrella or a parachute, steering for the pad. He weighs 3 kg and the rocket does not notice: he is the one thing exempt from physics.

**C changes the camera.** On the rocket, chasing it, or standing in the grass looking up.

## The physics is checked against real flights

The flight model is a six-degree-of-freedom simulation with Barrowman aerodynamics, the 1976 US Standard Atmosphere with humid-air density, turbulent wind, rail tip-off, parachute opening shock, fin flutter and a transient heat model of the motor mount. It is tested against recorded flights and an independent simulator:

| Check | Result |
| --- | --- |
| EPFL Bella Lui, measured apogee 459 m | within 1.5 % |
| Notre Dame NDRT 2020, measured apogee 1320 m | within 1.2 % |
| Notre Dame NDRT 2020, time to apogee | within 0.6 % |
| RocketPy, same rocket and motor (Calisto, hobby C6) | within 0.03 % |
| OpenRocket technical documentation, C6-3 example | within 1.6 % |
| Every bundled motor, total impulse against its published curve | within 0.5 % |

Run them yourself with `npm test`.

## Running it

CAD Monkey needs a browser with WebGPU: current Chrome, Edge or Arc on desktop, or Safari 26 and later.

```sh
npm install
npm run dev        # http://127.0.0.1:5194
npm test           # physics and import suites
```

## Credits

- Rendering engine, sky, clouds, terrain and grass: [Tidewater](https://github.com/dgreenheck/tidewater) by Daniel Greenheck, MIT, vendored in `src/engine` and `src/field` (see `third_party/tidewater`).
- Motor thrust curves: [ThrustCurve.org](https://www.thrustcurve.org).
- Validation flight data: [RocketPy](https://github.com/RocketPy-Team/RocketPy), MIT.
- Aerodynamic and drag equations follow the [OpenRocket technical documentation](https://openrocket.info/documentation.html) and Barrowman (1967).
- Type: [Archivo](https://github.com/Omnibus-Type/Archivo) and [DSEG](https://github.com/keshikan/DSEG), SIL Open Font License.
