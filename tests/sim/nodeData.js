// Node-only data loading for the physics checks: the bundled motor files and the printing material table.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setMotorLibrary, setFilaments } from '../../src/sim/simulate.js';
import { makeMotorLibrary } from '../../src/sim/motor.js';

export const DATA_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'data');

export function loadNodeData(root = DATA_ROOT) {
  const index = JSON.parse(fs.readFileSync(path.join(root, 'motors/index.json'), 'utf8'));
  const lib = makeMotorLibrary(index, (file) => fs.readFileSync(path.join(root, 'motors', file), 'utf8'));
  setMotorLibrary(lib);
  const fil = JSON.parse(fs.readFileSync(path.resolve(root, '../../../src/sim/filaments.json'), 'utf8'));
  setFilaments(fil);
  return { lib, filaments: fil };
}
