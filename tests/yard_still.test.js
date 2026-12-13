import test from 'node:test'
import assert from 'node:assert/strict'
import {Matrix4} from '../src/vendor/tidewater/engine/math/index.js'
import {stillYard} from '../src/yard_still.js'

const T = (x, y, z) => new Matrix4().makeTranslation(x, y, z)
const {hypot} = Math

// A stand-in for yard.js's site(): the same visibleList contract and test, over synthetic fixed items.
function fakeSite() {
  let seed = 11
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return (seed >>> 0) / 4294967296 }
  const fixed = Array.from({length: 600}, (_, i) => ({p: [i], matrix: T((rnd() - .5) * 200, (rnd() - .5) * 200, rnd() * 9).multiply(new Matrix4().makeScale(1 + rnd(), 1 + rnd(), 1 + rnd())), color: '#abcdef', kind: i % 5, far: true}))
  return (eye, origin, dir, quick = false) => {
    const len = hypot(...dir) || 1
    dir = dir.map((v) => v / len)
    const shift = T(...origin.map((v) => -v))
    const visible = (x, y, r) => (x - eye[0]) * dir[0] + (y - eye[1]) * dir[1] > (quick ? .25 : -.18) * hypot(x - eye[0], y - eye[1]) - r || Math.abs(dir[2]) > .64
    return fixed.filter((o) => visible(o.matrix.elements[12], o.matrix.elements[13], 6)).map((o) => ({...o, matrix: shift.clone().multiply(o.matrix)}))
  }
}

// The cached, allocation-free yard list must hand the item layer exactly what the per-call culling does.
test('still yard list equals the per-call yard list for the same eye, direction and origin', () => {
  const objects = fakeSite()
  const list = stillYard(objects, T)
  const origin = [3.5, -2.25, 0.4]
  let seed = 7
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return (seed >>> 0) / 4294967296 }
  for (let n = 0; n < 60; n++) {
    const eye = [(rnd() - .5) * 120, (rnd() - .5) * 120, 0.5 + rnd() * 30]
    const dir = n % 7 === 0 ? [0, 0, -1] : [rnd() - .5, rnd() - .5, (rnd() - .5) * .8]
    const quick = n % 3 === 0
    const want = objects(eye, origin, dir, quick)
    const got = list(eye, origin, dir, quick)
    assert.equal(got.length, want.length, 'visible count, call ' + n)
    for (let i = 0; i < want.length; i++) {
      assert.equal(got[i].p, want[i].p)
      assert.equal(got[i].color, want[i].color)
      assert.equal(got[i].kind, want[i].kind)
      assert.equal(got[i].far, want[i].far)
      assert.deepEqual(Array.from(got[i].matrix.elements), Array.from(want[i].matrix.elements))
    }
    if (n >= 3) assert.ok(got.every((o) => o.stable), 'cached path in use from the fourth call')
  }
  // an origin that moves falls back to the per-call path
  const moved = list([0, 0, 2], [9, 9, 9], [1, 0, 0], false)
  assert.ok(moved.every((o) => !o.stable))
})
