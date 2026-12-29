// node tools/test-dome.mjs
// A made-up terrace, drawn as the labels the camera model would give, must come back with its measures.
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';

const box = {};
runInNewContext(readFileSync(new URL('../app/luz/dome.js', import.meta.url), 'utf8') + '\nthis.kinds = domeKind;', box);
const rad = Math.PI / 180;
let seed = 7;
const noise = n => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - .5) * 2 * n; };

// sides: distance and height towards heading, +90°, +180° and +270°. roof: {side, depth, h} sticks out from a wall.
function look({eye, heading, sides, roof, tree, facade, pots, white}, az, el) {
  const dir = j => Math.cos((az - heading - 90 * j) * rad), up = Math.tan(el * rad);
  let wall = Infinity, side = -1;
  sides.forEach((s, j) => { const c = dir(j); if (c > 1e-6 && s.d / c < wall) { wall = s.d / c; side = j; } });
  if (tree) {
    const off = (az - tree.az + 540) % 360 - 180, z = eye + tree.d * up;
    if (Math.abs(tree.d * Math.tan(off * rad)) < tree.r && Math.abs(off) < 80 && z > 0 && z < tree.h) return 5;
  }
  // Things along the walls that hide where they meet the floor, except in some gaps.
  if (pots && az % 45 < 30 && eye + wall * .85 * up < .5 && eye / -up > wall * .85) return 20;
  if (el < 0 && eye / -up < wall) return 4;
  if (roof && up > 0) {
    const reach = (roof.h - eye) / up, c = dir(roof.side);
    if (reach < wall && reach * c > sides[roof.side].d - roof.depth) return 6;
  }
  // A smooth white wall that the model takes for the sky.
  if (eye + wall * up < sides[side].h) return white === side && el > -25 ? 3.5 : 1;
  if (facade && facade.side === side && el < facade.el) return 2;
  return 3;
}
function scan(place, {pitches = [25, 60, -35], error = 0, wrong = 0} = {}) {
  const frames = [], w = 57, h = 97;
  for (const pitch of pitches) for (let az = 0; az < 360; az += pitch === 25 ? 20 : 30) {
    const f = {heading: az, pitch, fov: 70, aspect: .5625, w, h, mask: new Uint8Array(w * h), tone: new Uint8Array(w * h * 3).fill(230)};
    const seen = {...f, heading: az + noise(error), pitch: pitch + noise(error)};
    for (let i = 0; i < w * h; i++) {
      const ray = box.pixelRay(seen, (i % w + .5) / w, (Math.floor(i / w) + .5) / h);
      const seenAs = look(place, ray.az, ray.el);
      f.mask[i] = noise(1) > 1 - 2 * wrong ? 20 : seenAs;
      f.tone.fill(seenAs === 3 ? 180 : 205, i * 3, i * 3 + 2); // the wall is not as blue as the sky
    }
    frames.push(f);
  }
  return box.readDome(frames, place.eye, {low: Array(24).fill(null), high: Array(24).fill(90)});
}
const near = (a, b, margin, what) => assert.ok(Math.abs(a - b) <= margin, `${what}: ${a}, expected ${b} ± ${margin}`);
function checkRoom(got, place, slack) {
  assert.ok(got.room, 'room found');
  const turn = Math.round(((got.room.heading - place.heading + 720) % 360) / 90) % 4;
  near((got.room.heading - place.heading + 765) % 90, 45, 4 * slack, 'heading');
  got.room.sides.forEach((s, j) => {
    const real = place.sides[(j + turn) % 4];
    assert.ok(s, 'side ' + j);
    near(s.d / real.d, 1, .1 * slack, 'distance ' + j);
    near(s.h / real.h, 1, .15 * slack, 'height ' + j);
  });
}

const open = {eye: 1.4, heading: 20, sides: [{d: 2, h: 2.6}, {d: 3, h: 1.1}, {d: 1.5, h: 2.6}, {d: 2.5, h: 2.2}]};
let r = scan(open);
checkRoom(r, open, 1);
assert.equal(r.low.filter(v => v == null).length, 0);
assert.equal(r.roofed, 0);
near(r.low[1], Math.atan(1.2 / 2) / rad, 4, 'edge of the first wall');

// Shaky hand, wrong compass and labels that fail.
checkRoom(scan(open, {error: 3, wrong: .1}), open, 2);

// Without looking down there is no distance, and nothing is made up.
assert.equal(scan(open, {pitches: [25, 60]}).room, null);

// A roof over half of the terrace and a wall up to it: covered, not «unmeasured».
const roofed = {...open, sides: [{d: 1.2, h: 2.6}, open.sides[1], {d: 2.5, h: 1.1}, open.sides[3]], roof: {side: 0, depth: 2, h: 2.6}};
r = scan(roofed);
checkRoom(r, roofed, 1.5);
assert.equal(r.low[1], 90);
assert.ok(r.low[13] < 10, 'the open side stays open');
near(r.high[13], Math.atan(1.2 / .8) / rad, 6, 'edge of the roof');

// A tall white wall up close, taken for the sky from the level of the eyes up.
for (const h of [2.6, 4.5]) {
  const house = {eye: 1.4, heading: 20, sides: [{d: 1.2, h}, {d: 3, h: 1.1}, {d: 2.5, h: 1.1}, {d: 2.5, h: 1.8}], white: 0};
  checkRoom(scan(house), house, 1.5);
}

// Furniture along the walls: less exact, but the walls are still there.
checkRoom(scan({...open, pots: true}), open, 2);

// With what is kept, the room comes out the same, and another phone height scales it.
r = scan(open);
const kept = JSON.parse(JSON.stringify(box.packDome(r)));
assert.deepEqual(JSON.stringify(box.unpackRoom(kept, 1.4)), JSON.stringify(r.room));
near(box.unpackRoom(kept, 1.05).sides[0].d / r.room.sides[0].d, .75, .02, 'another height');
assert.equal(box.unpackRoom({}, 1.4), null);

// The house behind a low wall is not part of the wall, but it does hide the sky.
const street = {...open, facade: {side: 1, el: 40}};
r = scan(street);
near(r.room.sides.map((s, j) => ({s, j})).find(({s}) => Math.abs(s.d - 3) < .3).s.h, 1.1, .3, 'low wall');
near(r.low[7], 40, 4, 'house behind');

// A tree in the terrace: its foot gives the distance, and its top comes from the turn looking up.
const planted = {...open, sides: [{d: 5, h: 2.6}, ...open.sides.slice(1)], tree: {az: 20, d: 1.8, r: .6, h: 4}};
r = scan(planted);
const tree = box.readTree(r, {bearing: 20, span: 36, top: 50, bottom: -30});
near(tree.distance, 1.8, .25, 'distance to the tree');
near(tree.top, Math.atan(2.6 / 1.8) / rad, 6, 'top of the tree');

assert.equal(box.readDome([], 1.4, {low: [], high: []}), null);
console.log('Scan with three turns: checks passed');
