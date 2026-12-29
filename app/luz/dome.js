// What the camera saw in every direction, from the labels of each frame (vision/segment.js). No picture is kept.
// Three turns (level, up and down) cover from the floor to overhead. Pure functions: tested in tools/test-dome.mjs.
const domeRad = Math.PI / 180;
const turn360 = a => (a % 360 + 360) % 360;
const turnDiff = (a, b) => turn360(a - b + 180) - 180;
const SKY = 1, ROOF = 2, NEAR = 3, FAR = 4, LEAF = 5, FLOOR = 6;
// ADE20K labels, counting from 1. Whatever is not here (furniture, people…) is ignored.
const domeKind = new Uint8Array(256);
for (const [kind, ids] of [[SKY,[3]], [ROOF,[6,87,102,107]], [NEAR,[1,9,15,19,33,39,43]], [FAR,[2,17,26,49,85]],
  [LEAF,[5,18,73,126]], [FLOOR,[4,7,10,12,14,29,30,53,55]]]) for (const id of ids) domeKind[id] = kind;

const BIN = 3, LOWEST = -75, BINS = 55;
const binFrom = b => LOWEST + b * BIN;
const middle = a => { const b = [...a].sort((x, y) => x - y), i = b.length >> 1; return b.length % 2 ? b[i] : (b[i-1] + b[i]) / 2; };

// Direction of a point of the frame. u and v go from 0 to 1, from the top left corner.
function pixelRay(f, u, v) {
  const t = Math.tan(f.fov * domeRad / 2), x = (2*u - 1) * f.aspect * t, y = (1 - 2*v) * t, p = f.pitch * domeRad;
  const ahead = Math.cos(p) - y * Math.sin(p);
  return {az: turn360(f.heading + Math.atan2(x, ahead) / domeRad),
    el: Math.atan2(Math.sin(p) + y * Math.cos(p), Math.hypot(ahead, x)) / domeRad};
}

// Most seen kind for each of the 24 directions and each 3° of height; 0 where nobody looked.
function buildDome(frames) {
  const votes = new Uint32Array(24 * BINS * 7);
  for (const f of frames) for (let r = 0; r < f.h; r++) for (let c = 0; c < f.w; c += 2) {
    const kind = domeKind[f.mask[r * f.w + c]];
    if (!kind) continue;
    const {az, el} = pixelRay(f, (c + .5) / f.w, (r + .5) / f.h), b = Math.floor((el - LOWEST) / BIN);
    if (b >= 0 && b < BINS) votes[((Math.round(az / 15) % 24) * BINS + b) * 7 + kind]++;
  }
  return Array.from({length: 24}, (_, k) => Array.from({length: BINS}, (_, b) => {
    const at = (k * BINS + b) * 7;
    let best = 0, top = 2;
    for (let kind = 1; kind < 7; kind++) if (votes[at + kind] > top) { top = votes[at + kind]; best = kind; }
    return best;
  }));
}

// Where the sky starts and ends in one direction. {low:90} means that it is covered all the way up.
function skyOpening(column) {
  const from = -LOWEST / BIN;
  let run = null, start = -1, end = -1;
  for (let b = from; b <= BINS; b++) {
    if (column[b] === SKY) { if (start < 0) start = b; end = b + 1; }
    else if (start >= 0 && (b === BINS || column[b] !== 0 && b >= end)) {
      if (!run || end - start > run.end - run.start) run = {start, end};
      start = -1;
    }
  }
  if (run && run.end - run.start >= 2) {
    const above = column.slice(run.end).filter(Boolean);
    const covered = above.length >= 2 && above.filter(v => v !== SKY && v !== LEAF).length > above.length / 2;
    return {low: Math.max(0, binFrom(run.start)), high: covered ? binFrom(run.end) : 90};
  }
  const seen = column.slice(from).flatMap((v, i) => v ? [{v, el: i * BIN}] : []);
  if (seen.some(s => s.v === SKY) || !seen.length || seen[0].el > 21 || seen.at(-1).el < 57 || seen.length < 15) return null;
  // Under a tree some light gets through and it changes with the season: leave it unmeasured, so the person is asked what it was.
  return seen.filter(s => s.v === LEAF).length > seen.length / 2 ? null : {low: 90, high: 90};
}

// Points where the floor meets something. The height of the phone and the angle give the distance.
function floorEdges(frames, eye) {
  const walls = [], leaves = [];
  for (const f of frames) for (let c = 1; c < f.w; c += 3) {
    let r = f.h - 1, floor = 0;
    for (; r >= 2; r--) {
      if (domeKind[f.mask[r * f.w + c]] === FLOOR) floor++;
      else if (domeKind[f.mask[(r-1) * f.w + c]] !== FLOOR) break;
    }
    if (floor < 3 || r < 3) continue;
    const kinds = [r, r-1, r-2].map(y => domeKind[f.mask[y * f.w + c]]);
    const {az, el} = pixelRay(f, (c + .5) / f.w, (r + 1) / f.h);
    if (el > -5) continue;
    const point = {az, d: eye / Math.tan(-el * domeRad)};
    if (kinds.every(v => v === NEAR || v === FAR)) walls.push(point);
    else if (kinds.every(v => v === LEAF)) leaves.push(point);
  }
  return {walls, leaves};
}

// The rectangle that best explains those points, seen from inside. Sides without enough points stay null.
function fitRoom(points, column, eye) {
  if (points.length < 12) return null;
  const range = (sides, heading, az) => {
    let best = Infinity, side = -1;
    sides.forEach((d, j) => {
      const c = d == null ? 0 : Math.cos(turnDiff(az, heading + 90*j) * domeRad);
      if (c > .05 && d / c < best) { best = d / c; side = j; }
    });
    return {d: best, side};
  };
  let found = null;
  for (let heading = -44; heading <= 45; heading++) {
    const along = (p, j) => p.d * Math.cos(turnDiff(p.az, heading + 90*j) * domeRad);
    let sides = [0,1,2,3].map(j => {
      const near = points.filter(p => Math.abs(turnDiff(p.az, heading + 90*j)) < 20);
      return near.length > 2 ? middle(near.map(p => along(p, j))) : null;
    });
    if (sides.filter(d => d != null).length < 2) continue;
    let groups;
    for (let turn = 0; turn < 4; turn++) {
      groups = [[],[],[],[]];
      for (const p of points) {
        const hit = range(sides, heading, p.az);
        if (hit.side >= 0 && Math.abs(Math.log(p.d / hit.d)) < .3) groups[hit.side].push(p);
      }
      sides = sides.map((d, j) => groups[j].length > 2 ? middle(groups[j].map(p => along(p, j))) : null);
    }
    const cost = points.reduce((n, p) => n + Math.min(.4, Math.abs(Math.log(p.d / range(sides, heading, p.az).d))), 0) / points.length;
    if (!found || cost < found.cost) found = {heading, sides, groups, cost};
  }
  if (!found || found.cost > .22) return null;
  const sides = found.sides.map((d, j) => {
    const spread = new Set(found.groups[j].map(p => Math.round(p.az / 5)));
    if (d == null || spread.size < 3 || d < .3 || d > 15) return null;
    return {d: Math.round(d * 100) / 100, h: wallHeight(column, found.heading + 90*j, d, eye)};
  });
  return sides.filter(Boolean).length < 2 ? null : {heading: turn360(found.heading), sides};
}
function wallHeight(column, facing, d, eye) {
  const tops = [];
  for (let k = 0; k < 24; k++) {
    const off = turnDiff(k * 15, facing);
    if (Math.abs(off) > 25) continue;
    const reach = d / Math.cos(off * domeRad);
    // Begin just above the floor. A house behind a low wall is not part of that wall.
    let b = Math.ceil((-Math.atan(eye / reach) / domeRad - LOWEST) / BIN) + 1;
    const first = column[k][b];
    if (first !== NEAR && first !== FAR) continue;
    while (b < BINS && (column[k][b] === NEAR || first === FAR && column[k][b] === FAR)) b++;
    if (b >= BINS || !column[k][b]) continue;
    const h = eye + reach * Math.tan(binFrom(b) * domeRad);
    if (h > .15) tops.push(Math.min(12, h));
  }
  return tops.length ? Math.round(middle(tops) * 10) / 10 : null;
}

// Everything that the frames say about one scan. `scan` has its 24 low and high angles measured by colour.
function readDome(frames, eye, scan) {
  const usable = frames.filter(f => f.mask && [f.heading, f.pitch, f.fov, f.aspect].every(Number.isFinite));
  if (!usable.length) return null;
  const column = buildDome(usable), low = [...scan.low], high = [...scan.high];
  let filled = 0, roofed = 0;
  column.forEach((c, k) => {
    const sky = skyOpening(c);
    if (!sky) return;
    if (low[k] == null) filled++;
    if (low[k] == null || Math.abs(low[k] - sky.low) > 12) low[k] = sky.low;
    high[k] = sky.high < 90 ? sky.high : c.slice((60 - LOWEST) / BIN).includes(SKY) ? 90 : high[k];
    if (sky.low === 90 || sky.high < 90) roofed++;
  });
  const edges = floorEdges(usable, eye);
  return {low, high, filled, roofed, room: fitRoom(edges.walls, column, eye), leaves: edges.leaves, column};
}
// Distance to the foot of a tree and its real top, which often does not fit in the level turn.
function readTree(dome, tree) {
  const feet = dome.leaves.filter(p => Math.abs(turnDiff(p.az, tree.bearing)) < Math.max(8, tree.span / 2));
  let top = tree.top;
  dome.column.forEach((c, k) => {
    if (Math.abs(turnDiff(k * 15, tree.bearing)) > Math.max(8, tree.span / 2)) return;
    let b = Math.max(0, Math.floor((tree.top - LOWEST) / BIN) - 1);
    while (b < BINS && c[b] === LEAF) b++;
    if (b < BINS && c[b]) top = Math.max(top, binFrom(b));
  });
  return {...tree, top, ...(feet.length > 3 ? {distance: Math.round(middle(feet.map(p => p.d)) * 100) / 100} : {})};
}
