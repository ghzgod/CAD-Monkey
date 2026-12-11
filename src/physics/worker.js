// Worker wrapper. Messages in:  { id, op:'init', index, motorFiles, filaments }
//                                { id, op:'simulate', spec, launch }
//                                { id, op:'monteCarlo', spec, launch, n }
//                                { id, op:'rate', spec, launch }
// Messages out: { id, type:'result', result } | { id, type:'progress', done, total } | { id, type:'error', message }
// Typed arrays in `spec` survive structured clone, so a RocketSpec can be passed as it is.

import { setMotorLibrary, setFilaments, simulate, monteCarlo, rate, stability } from './simulate.js';
import { makeMotorLibrary } from './motor.js';

self.onmessage = (e) => {
  const m = e.data;
  try {
    if (m.op === 'init') {
      setMotorLibrary(makeMotorLibrary(m.index, (file) => m.motorFiles[file]));
      setFilaments(m.filaments);
      self.postMessage({ id: m.id, type: 'result', result: true });
    } else if (m.op === 'simulate') {
      const r = simulate(m.spec, m.launch);
      const transfer = [r.samples.buffer, r.thermal.T.buffer];
      if (r.monkey) transfer.push(r.monkey.samples.buffer);
      self.postMessage({ id: m.id, type: 'result', result: r }, transfer);
    } else if (m.op === 'monteCarlo') {
      const r = monteCarlo(m.spec, m.launch, m.n, (done, total) => self.postMessage({ id: m.id, type: 'progress', done, total }));
      self.postMessage({ id: m.id, type: 'result', result: r });
    } else if (m.op === 'rate') {
      self.postMessage({ id: m.id, type: 'result', result: rate(m.spec, m.launch) });
    } else if (m.op === 'stability') {
      self.postMessage({ id: m.id, type: 'result', result: stability(m.spec, m.motorId) });
    }
  } catch (err) {
    self.postMessage({ id: m.id, type: 'error', message: String(err && err.message ? err.message : err) });
  }
};
