// Wires the shipped data into the physics: the merged motor catalogue (src/curves.json) as the motor library and the
// printing material table. Import once; the entry points in simulate.js read from what is registered here.
import raw from '../curves.json' with { type: 'json' };
import filaments from './filaments.json' with { type: 'json' };
import { makeMotorLibrary } from './motor.js';
import { setMotorLibrary, setFilaments } from './simulate.js';

const rasp = new Map(raw.map((m) => [m.id, m.rasp]));
export const library = makeMotorLibrary(
  raw.map((m) => ({
    id: m.id, file: m.id, diameter: m.dia / 1000, length: m.length / 1000, totalMass: m.mass / 1000, propMass: m.prop / 1000,
    delays: m.delays, plugged: m.plugged, caseType: m.case,
  })),
  (id) => rasp.get(id),
);
setMotorLibrary(library);
setFilaments(filaments);
