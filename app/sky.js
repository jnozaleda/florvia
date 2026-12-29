// The header of «Hoy»: the picture of the season (CSS, body[data-season]) with the weather of this moment drawn on top
// (rain, snow, fog, clouds, storm, sun, moon and stars). Everything is drawn from the time `t`, so with reduced motion it is one still frame.
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const BODY = 206; // height of the header below the notch (.sky in styles.css)
const FRAME = 33; // ms between frames (30 a second is enough and saves battery)

const mod = (a, n) => ((a % n) + n) % n;
const seeded = (s) => () => ((s = (Math.imul(s ^ (s >>> 15), 1 | s) + 0x6d2b79f5) | 0) >>> 0) / 4294967296;

// Soft oval stain of colour: clouds, fog and glows.
function blob(c, x, y, rx, ry, rgb, a) {
  c.save();
  c.translate(x, y); c.scale(rx, ry);
  const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.addColorStop(0, `rgba(${rgb},${a})`); g.addColorStop(0.5, `rgba(${rgb},${a * 0.45})`); g.addColorStop(1, `rgba(${rgb},0)`);
  c.fillStyle = g; c.fillRect(-1, -1, 2, 2);
  c.restore();
}

function drawSun(c, x, top, t, a) {
  const k = 1 + 0.05 * Math.sin(t * 0.7);
  blob(c, x, top - 14, 170 * k, 96 * k, "255,226,140", 0.5 * a);
  blob(c, x, top - 10, 64, 54, "255,248,215", 0.8 * a);
  for (let i = 0; i < 5; i++) {
    const L = 230;
    c.save();
    c.translate(x, top - 14); c.rotate(0.55 + i * 0.5 + 0.04 * Math.sin(t * 0.35 + i));
    const g = c.createLinearGradient(0, 0, L, 0);
    g.addColorStop(0, `rgba(255,240,190,${0.13 * a})`); g.addColorStop(1, "rgba(255,240,190,0)");
    c.fillStyle = g;
    c.beginPath(); c.moveTo(0, -3); c.lineTo(L, -17); c.lineTo(L, 17); c.lineTo(0, 3); c.fill();
    c.restore();
  }
}

function drawMoon(c, x, y, a) {
  blob(c, x, y, 70, 60, "225,235,255", 0.26 * a);
  c.save();
  c.translate(x, y); c.rotate(-0.5);
  c.fillStyle = `rgba(250,246,226,${0.95 * a})`;
  c.beginPath(); c.arc(0, 0, 10, -Math.PI / 2, Math.PI / 2); c.bezierCurveTo(8, 6, 8, -6, 0, -10); c.fill();
  c.restore();
}

// kind: the ones of weatherKind (weather.js). top: height of the notch, 0 in a browser.
function draw(c, w, h, top, kind, night, t) {
  c.clearRect(0, 0, w, h);
  const r = seeded(77);
  const wide = Math.max(1, w / 390); // more drops and clouds on a wide screen
  const x = w / 2 + Math.min(w, 560) * 0.12; // between the title and the place, which sit in a 560 px column
  const text = Math.max(18, top); // where the title starts
  const clear = kind === "sun" || kind === "cloud-sun";
  const wet = kind === "cloud-rain" || kind === "cloud-storm";
  if (night && clear) {
    for (let i = 0; i < 46 * wide; i++) {
      const sx = r() * w, sy = r() * h * 0.8, z = 0.5 + r() * 0.8;
      c.fillStyle = `rgba(255,250,230,${0.35 + 0.3 * Math.sin(t * 0.9 + r() * 6)})`;
      c.beginPath(); c.arc(sx, sy, z, 0, 7); c.fill();
    }
  }
  if (night && (clear || kind === "cloud")) drawMoon(c, x, text + 9, clear ? 1 : 0.55);
  if (!night && clear) drawSun(c, x, top, t, kind === "sun" ? 1 : 0.75);
  const dim = night ? 0.4 : 1;
  if (kind === "cloud" || kind === "cloud-sun" || wet) {
    const n = Math.round((kind === "cloud-sun" ? 3 : 7) * wide), a = kind === "cloud" ? 0.3 : 0.2;
    for (let i = 0; i < n; i++) blob(c, mod(r() * (w + 240) + t * (3 + r() * 4), w + 240) - 120, top * 0.7 - 8 + r() * 46, 90 + r() * 60, 26 + r() * 16, wet ? "195,208,222" : "235,240,245", a * dim);
  }
  if (kind === "fog") {
    for (let row = 0; row < 9; row++) {
      for (let i = 0; i < wide; i++) {
        const y = top + 28 + row * 17, behind = y > text + 12 && y < text + 62;
        blob(c, mod(r() * (w + 320) + t * (row % 2 ? 6 : -5), w + 320) - 160, y, 190, 20 + r() * 9, "232,238,242", (behind ? 0.17 : 0.34) * dim);
      }
    }
  }
  if (wet) {
    c.lineCap = "round";
    const H = h + 40, n = (kind === "cloud-rain" ? 60 : 85) * wide;
    for (let i = 0; i < n; i++) {
      const z = 0.5 + r() * 0.5, L = 9 + z * 9, y = mod(r() * H + t * (190 + z * 190), H) - 20, rx = mod(r() * (w + 60) - y * 0.18, w + 60) - 10;
      c.strokeStyle = `rgba(222,236,250,${0.2 + z * 0.32})`; c.lineWidth = 0.6 + z * 0.8;
      c.beginPath(); c.moveTo(rx, y); c.lineTo(rx - L * 0.18, y + L); c.stroke();
    }
  }
  // Storm: a slow, soft glow every 9 s, never a flash.
  if (kind === "cloud-storm" && mod(t, 9) < 1.2) blob(c, w * 0.7, top, 220, 140, "225,232,255", 0.32 * Math.sin((mod(t, 9) / 1.2) * Math.PI));
  if (kind === "snow") {
    const H = h + 16;
    for (let i = 0; i < 52 * wide; i++) {
      const z = r(), y = mod(r() * H + t * (12 + z * 20), H) - 8, sx = mod(r() * w + Math.sin(t * 0.6 + i) * 9, w);
      c.fillStyle = `rgba(255,255,255,${(0.4 + z * 0.5) * (y > text + 6 && y < text + 66 ? 0.5 : 1)})`; // fainter behind the text
      c.beginPath(); c.arc(sx, y, 1 + z * 1.9, 0, 7); c.fill();
    }
  }
}

let el, canvas, c, size = null, now = null, raf = 0, last = 0;

const START = 4; // seconds: everything already spread over the header
let time = START;

function paint() {
  if (size && now) draw(c, size.w, size.h, size.top, now.kind, now.night, time);
}
function measure() {
  const w = el.clientWidth, h = el.clientHeight, q = Math.min(devicePixelRatio || 1, 2);
  if (!w || !h) { size = null; return; }
  size = { w, h, top: Math.max(0, h - BODY) };
  canvas.width = w * q; canvas.height = h * q;
  c.setTransform(q, 0, 0, q, 0, 0);
  paint();
}
let inView = true;
function run() {
  const on = now && size && inView && !document.hidden && !calm.matches;
  if (!on) { cancelAnimationFrame(raf); raf = 0; return; }
  if (raf) return;
  last = 0;
  const step = (ms) => {
    raf = requestAnimationFrame(step);
    if (!last) last = ms;
    if (ms - last < FRAME) return;
    time += Math.min(0.1, (ms - last) / 1000); last = ms;
    paint();
  };
  raf = requestAnimationFrame(step);
}

// Called on every render. weather: { kind, night } of this moment, or null (still loading, or no connection: only the season is seen).
export function setSky(visible, weather) {
  if (!el) {
    el = document.getElementById("sky");
    if (!el) return;
    canvas = el.querySelector("canvas"); c = canvas.getContext("2d");
    new ResizeObserver(() => { measure(); run(); }).observe(el);
    new IntersectionObserver(([e]) => { inView = e.isIntersecting; run(); }).observe(el);
    document.addEventListener("visibilitychange", run);
    calm.addEventListener("change", run);
  }
  const next = visible ? weather : null;
  el.dataset.wx = next?.kind ?? "";
  el.classList.toggle("night", Boolean(next?.night));
  if (next?.kind === now?.kind && next?.night === now?.night) return;
  now = next;
  if (now) paint(); else if (size) c.clearRect(0, 0, size.w, size.h);
  run();
}
