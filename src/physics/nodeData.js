// Node-only data loading (tests, scripts). Not imported by index.js, so bundlers never see node:fs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setMotorLibrary, setFilaments } from './simulate.js';
import { makeMotorLibrary } from './motor.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DATA_ROOT = path.resolve(here, '../../data');

export function loadNodeData(root = DATA_ROOT) {
  const index = JSON.parse(fs.readFileSync(path.join(root, 'motors/index.json'), 'utf8'));
  const lib = makeMotorLibrary(index, (file) => fs.readFileSync(path.join(root, 'motors', file), 'utf8'));
  setMotorLibrary(lib);
  const fil = JSON.parse(fs.readFileSync(path.join(root, 'filaments.json'), 'utf8'));
  setFilaments(fil);
  return { lib, filaments: fil };
}
