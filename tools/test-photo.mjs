// node tools/test-photo.mjs
// A wall of a known height, seen from a known place with the camera at any angle, must come back with its height.
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';

const box = {};
const read = f => readFileSync(new URL('../app/luz/' + f, import.meta.url), 'utf8');
runInNewContext(read('dome.js') + read('photo.js'), box);
const near = (a, b, margin, what) => assert.ok(Math.abs(a - b) <= margin, `${what}: ${a}, expected ${b}`);
const rad = Math.PI / 180, fov = box.verticalFov(3024, 4032);
near(fov, 67.4, .5, 'a 26 mm lens');
const line = (z, d, eye, pitch) => (1 - Math.tan(Math.atan((z - eye) / d) - pitch * rad) / Math.tan(fov * rad / 2)) / 2;
for (const [h, d, eye, pitch, known] of [[2.6, 4, 1.4, 5, 0], [4.5, 5, 1.6, 12, 0], [3.4, 2, 1.4, 25, 2.03], [1.1, 3, 1.4, -10, 0]])
  near(box.heightInPhoto({top: line(h, d, eye, pitch), base: line(known, d, eye, pitch), known, d, eye, fov}), h, .001, 'height');

// The detector's picture: sky, wall, floor.
const w = 57, h = 97, mask = new Uint8Array(w * h).map((_, i) => { const r = Math.floor(i / w); return r < 20 ? 3 : r < 70 ? 1 : 4; });
const found = box.wallLines({mask, w, h});
near(found.top, 20 / 97, .001, 'top line');
near(found.base, 70 / 97, .001, 'bottom line');
const plain = box.wallLines({mask: new Uint8Array(w * h).fill(1), w, h});
assert.equal(plain.top, null);
assert.equal(plain.base, null);

// The lens written in a photo.
const exif = new DataView(new ArrayBuffer(80));
[[0, 0xffd8], [2, 0xffe1], [4, 74], [6, 0x4578], [8, 0x6966], [12, 0x4d4d], [14, 42], [18, 8], [20, 1], [22, 0x8769], [24, 4], [28, 1], [32, 30], [42, 1], [44, 0xa405], [46, 3], [50, 1], [52, 24]].forEach(([at, v]) => exif.setUint16(at, v));
assert.equal(box.photoLens(exif.buffer), 24);
assert.equal(box.photoLens(new ArrayBuffer(4)), null);
console.log('Wall height from a photo: checks passed');
