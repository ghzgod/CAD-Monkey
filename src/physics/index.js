// Main-thread API for the physics module. Runs the worker when the browser has one, otherwise runs inline.
// Usage:
//   const physics = await createPhysics({ dataUrl: '/data' });
//   const flight = await physics.simulate(spec, launch);
//   physics.rate(spec, launch)        // synchronous, fast pre-flight estimate (runs on the main thread)
//   physics.motorsFor(spec.mount)
//   physics.stability(spec, motorId)
// The motor library is fetched once: index.json and the .eng files named in it (only those a flight needs are
// requested lazily through `loadMotor`, the worker is given the whole text map on init).

import { setMotorLibrary, setFilaments, simulate, monteCarlo, rate, stability, motorsFor } from './simulate.js';
import { makeMotorLibrary } from './motor.js';

export { SAMPLE_STRIDE, SAMPLE_DT, S } from './sample.js';
export { simulate, monteCarlo, rate, stability, motorsFor, setMotorLibrary, setFilaments };

/**
 * @param {{dataUrl?:string, useWorker?:boolean, fetch?:typeof fetch}} [o]
 */
export async function createPhysics(o = {}) {
  const base = (o.dataUrl || '/data').replace(/\/$/, '');
  const f = o.fetch || fetch;
  const index = await (await f(`${base}/motors/index.json`)).json();
  const filaments = await (await f(`${base}/filaments.json`)).json();
  const files = {};
  async function loadMotor(id) {
    const meta = index.find((m) => m.id === id);
    if (!meta) throw new Error('unknown motor ' + id);
    if (!files[meta.file]) files[meta.file] = await (await f(`${base}/motors/${meta.file}`)).text();
    return files[meta.file];
  }
  setMotorLibrary(makeMotorLibrary(index, (file) => {
    if (!files[file]) throw new Error('motor file not loaded: ' + file + ' (await physics.prepare(motorId) first)');
    return files[file];
  }));
  setFilaments(filaments);

  let worker = null, nextId = 1;
  const pending = new Map();
  if (o.useWorker !== false && typeof Worker !== 'undefined') {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const m = e.data, p = pending.get(m.id);
      if (!p) return;
      if (m.type === 'progress') { if (p.onProgress) p.onProgress(m.done, m.total); return; }
      pending.delete(m.id);
      if (m.type === 'error') p.reject(new Error(m.message)); else p.resolve(m.result);
    };
  }
  function call(msg, onProgress, transfer) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject, onProgress });
      worker.postMessage({ id, ...msg }, transfer || []);
    });
  }
  let inited = null;
  async function prepare(motorId) {
    await loadMotor(motorId);
    if (worker) {
      inited = call({ op: 'init', index, motorFiles: files, filaments });
      await inited;
    }
  }
  return {
    index, filaments, prepare,
    motorsFor: (mount) => motorsFor(mount),
    stability: (spec, motorId, count) => stability(spec, motorId, count),
    rate: (spec, launch) => rate(spec, launch),
    async simulate(spec, launch) {
      await prepare(launch.motorId);
      return worker ? call({ op: 'simulate', spec, launch }) : simulate(spec, launch);
    },
    async monteCarlo(spec, launch, n, onProgress) {
      await prepare(launch.motorId);
      return worker ? call({ op: 'monteCarlo', spec, launch, n }, onProgress) : monteCarlo(spec, launch, n, onProgress);
    },
    dispose() { if (worker) worker.terminate(); },
  };
}
