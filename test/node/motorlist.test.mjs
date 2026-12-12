// Motor picker group order. Run: node test/node/motorlist.test.mjs
import { GROUPS, DEFAULT_SORT, orderGroups, sortMotors, motorListHtml } from '../../src/ui/motorlist.js';

let pass = 0, fail = 0;
const ok = (name, cond, info = '') => {
  if (cond) { pass++; console.log('ok   ' + name + (info ? '  ' + info : '')); } else { fail++; console.log('FAIL ' + name + (info ? '  ' + info : '')); }
};
const mk = (id, cls, totalMass = 0.02) => ({ id, designation: id, manufacturer: 'T', impulseClass: cls, totalMass, length: 0.07, diameter: 0.018 });
const motors = [ mk('A', 'A'), mk('A2', 'A'), mk('B', 'B'), mk('C', 'C'), mk('D', 'D'), mk('G', 'G') ];
const lift = { tw: 9, railExit: 12 };
// the Big group holds the fastest motor, Medium the second fastest, Small the slowest
const stats = new Map([
  ['A', { ...lift, apogee: 50, maxSpeed: 30, totalImpulse: 2, burnTime: 0.5 }],
  ['A2', { ...lift, apogee: 40, maxSpeed: 25, totalImpulse: 2, burnTime: 0.4 }],
  ['B', { ...lift, apogee: 120, maxSpeed: 60, totalImpulse: 5, burnTime: 0.8 }],
  ['C', { ...lift, apogee: 200, maxSpeed: 80, totalImpulse: 10, burnTime: 1.6 }],
  ['D', { ...lift, apogee: 400, maxSpeed: 120, totalImpulse: 20, burnTime: 1.2 }],
  ['G', { ...lift, apogee: 900, maxSpeed: 200, totalImpulse: 100, burnTime: 3.0 }],
]);
const by = new Map(GROUPS.map((g) => [g.id, []]));
const gid = { A: 'small', A2: 'small', B: 'medium', C: 'medium', D: 'big', G: 'xl' };
for (const m of motors) by.get(gid[m.id]).push(m);

ok('default sort (Highest): groups ordered by their best apogee', orderGroups(by, stats, DEFAULT_SORT).join() === 'xl,big,medium,small', orderGroups(by, stats, DEFAULT_SORT).join());
const flat = new Map(stats); for (const k of flat.keys()) flat.set(k, { ...lift, apogee: 100, maxSpeed: 10, totalImpulse: 1, burnTime: 1 });
ok('equal best values keep the natural group order', orderGroups(by, flat, DEFAULT_SORT).join() === 'small,medium,big,xl');
ok('fastest: groups ordered by their best top speed', orderGroups(by, stats, 'speed').join() === 'xl,big,medium,small', orderGroups(by, stats, 'speed').join());
ok('longest burn: groups ordered by best burn time', orderGroups(by, stats, 'burn').join() === 'xl,medium,big,small', orderGroups(by, stats, 'burn').join());
ok('items inside a group stay sorted', sortMotors(by.get('small'), stats, 'speed').map((m) => m.id).join() === 'A,A2');
// a group whose motors cannot lift sinks below the rest, ties keep the natural order
const dead = new Map(stats); dead.set('G', { tw: 0.5, apogee: 0, maxSpeed: 0, railExit: 0, totalImpulse: 100, burnTime: 3 });
ok('a group of motors that cannot lift sinks', orderGroups(by, dead, 'speed').join() === 'big,medium,small,xl', orderGroups(by, dead, 'speed').join());
ok('unknown sort id falls back to the natural order', orderGroups(by, stats, 'nope').join() === 'small,medium,big,xl');
const html = motorListHtml({ motors, stats, sortId: 'speed', selectedId: null, open: new Set(), scale: 1 });
const order = [...html.matchAll(/class="mgroup[^"]*" data-group="(\w+)"/g)].map((m) => m[1]);
ok('motorListHtml renders groups in the sorted order', order.join() === 'xl,big,medium,small', order.join());
const html0 = motorListHtml({ motors, stats, sortId: DEFAULT_SORT, selectedId: null, open: new Set(), scale: 1 });
ok('motorListHtml default sort renders groups by best apogee', [...html0.matchAll(/class="mgroup[^"]*" data-group="(\w+)"/g)].map((m) => m[1]).join() === 'xl,big,medium,small');
console.log(`RESULT ${pass} ${fail}`);
process.exit(fail ? 1 : 0);
