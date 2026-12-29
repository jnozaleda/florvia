// A photo or a video of the person, to measure how high one wall is. It never leaves the phone and is not kept: only the height is.
// Knowing how far the wall is and one height in the picture (its foot, or the top of a door), the angle of the camera follows,
// and from it the height of any other line.
const lineAngle = (v, fov) => Math.atan((1 - 2*v) * Math.tan(fov * Math.PI / 360));
function heightInPhoto({top, base, known, d, eye, fov}) {
  const pitch = Math.atan((known - eye) / d) - lineAngle(base, fov), up = pitch + lineAngle(top, fov);
  return up < 1.5 ? eye + d * Math.tan(up) : null;
}
// The vertical field of view. Phones write the lens in the photo; without it, the normal lens of a phone.
function verticalFov(w, h, lens = 26) {
  return 2 * Math.atan(21.63 / lens * h / Math.hypot(w, h)) * 180 / Math.PI;
}
// «FocalLengthIn35mmFilm» of a JPEG, or null.
function photoLens(buffer) {
  const v = new DataView(buffer);
  try {
    if (v.getUint16(0) !== 0xffd8) return null;
    for (let at = 2; v.getUint8(at) === 0xff; at += 2 + v.getUint16(at + 2)) {
      if (v.getUint8(at + 1) !== 0xe1 || v.getUint32(at + 4) !== 0x45786966) continue;
      const base = at + 10, little = v.getUint16(base) === 0x4949;
      const find = (dir, tag) => {
        for (let n = v.getUint16(dir, little), k = 0; k < n; k++) {
          const e = dir + 2 + 12 * k;
          if (v.getUint16(e, little) === tag) return v.getUint16(e + 2, little) === 3 ? v.getUint16(e + 8, little) : v.getUint32(e + 8, little);
        }
      };
      const more = find(base + v.getUint32(base + 4, little), 0x8769), lens = more && find(base + more, 0xa405);
      return lens >= 10 && lens <= 200 ? lens : null;
    }
  } catch {}
  return null;
}
// Where the wall ends and starts in the middle of the picture, from what the detector saw. From 0 (top) to 1.
function wallLines(frame) {
  const f = wallsNotSky([{heading: 0, pitch: 0, fov: 60, aspect: .6, ...frame}])[0];
  const kind = (r, c) => domeKind[f.mask[r * f.w + c]], tops = [], bases = [];
  for (let c = Math.round(f.w * .3); c < f.w * .7; c++) {
    let best = null, from = -1;
    for (let r = 0; r <= f.h; r++) {
      const wall = r < f.h && [NEAR, FAR].includes(kind(r, c));
      if (wall && from < 0) from = r;
      if (!wall && from >= 0) { if (!best || r - from > best[1] - best[0]) best = [from, r]; from = -1; }
    }
    if (!best || best[1] - best[0] < f.h * .12) continue;
    if (best[0] > 2) tops.push(best[0] / f.h);
    if (best[1] < f.h - 2 && kind(best[1], c) === FLOOR) bases.push(best[1] / f.h);
  }
  const few = f.w * .1;
  return {top: tops.length > few ? middle(tops) : null, base: bases.length > few ? middle(bases) : null};
}

const wallOn = j => geom.find(w => w.auto === j || w.side === j);
// Metres from a place of the plan to the wall on one side.
function metresToWall(p, j) {
  const wall = wallOn(j), size = j % 2 ? 'x' : 'y';
  const at = wall ? (wall.a[size] + wall.b[size]) / 2 : [0, plan.w, plan.h, 0][j];
  return Math.abs(p[size] - at) / factor();
}
// The input is part of the page: the iPhone forgets one made on the fly, and choosing a file did nothing.
// One for photos and one for videos: with both kinds in the same field, an iPhone offered only photos.
if (typeof document !== 'undefined') for (const id of ['photoFile', 'videoFile']) document.getElementById(id).onchange = e => {
  const file = e.target.files[0];
  if (file) photoPlace(file);
};
// First, on the plan: where the person was, and which wall it is.
function photoPlace(file) {
  const q = point();
  let where = {x: q?.x ?? plan.w / 2, y: q?.y ?? plan.h / 2}, side = null;
  show('¿Qué muro se ve?', `<p><b>1.</b> Toca en el plano dónde estabas. El punto naranja eres tú.</p>
    <div id="photoMap"><canvas></canvas><b></b></div>
    <p><b>2.</b> Elige el muro que sale en la foto o el vídeo.</p>
    <div id="photoSides">${sides.map((s, j) => `<button type="button" data-side="${j}" aria-pressed="false" ${wallOn(j) ? '' : 'disabled'}>${s}</button>`).join('')}</div>
    <button class="primary full" id="photoNext" disabled>Elige un muro para continuar</button>`);
  const box = $('photoMap'), canvas = box.querySelector('canvas'), pin = box.querySelector('b');
  drawFloor(canvas);
  // The plan keeps its real shape, however long it is, and fits in a third of the screen.
  box.style.aspectRatio = plan.w + '/' + plan.h;
  box.style.width = `min(100%, ${(36 * plan.w / plan.h).toFixed(1)}dvh)`;
  scans().forEach((p, i) => {
    const s = document.createElement('i');
    s.textContent = letter(i); s.style.left = p.x / plan.w * 100 + '%'; s.style.top = p.y / plan.h * 100 + '%';
    pin.before(s);
  });
  const plain = document.createElement('canvas');
  plain.width = canvas.width; plain.height = canvas.height;
  plain.getContext('2d').drawImage(canvas, 0, 0);
  const paintMap = () => {
    const c = canvas.getContext('2d');
    c.drawImage(plain, 0, 0);
    if (side != null) {
      const e = 9, [x, y, w, h] = [[0, 0, plan.w, 2*e], [plan.w - 2*e, 0, 2*e, plan.h], [0, plan.h - 2*e, plan.w, 2*e], [0, 0, 2*e, plan.h]][side];
      c.fillStyle = '#ff7825'; c.fillRect(x, y, w, h);
    }
    pin.style.left = where.x / plan.w * 100 + '%'; pin.style.top = where.y / plan.h * 100 + '%';
  };
  const choose = j => {
    side = j;
    for (const b of $('photoSides').children) b.setAttribute('aria-pressed', String(+b.dataset.side === j));
    $('photoNext').disabled = false; $('photoNext').textContent = 'Continuar con el muro ' + sides[j].toLowerCase();
    paintMap();
  };
  paintMap();
  canvas.onclick = e => {
    const r = canvas.getBoundingClientRect(), fit = v => Math.max(0, Math.min(1, v));
    where = {x: fit((e.clientX - r.left) / r.width) * plan.w, y: fit((e.clientY - r.top) / r.height) * plan.h};
    paintMap();
  };
  $('photoSides').onclick = e => { const b = e.target.closest('button'); if (b) choose(+b.dataset.side); };
  $('photoNext').onclick = () => photoLines(file, side, Math.max(.3, metresToWall(where, side)), q?.eye ?? plan.eye);
}
// Then, on the picture: two lines that the detector places and the person corrects.
async function photoLines(file, side, d, eye) {
  const video = file.type.startsWith('video/') || /\.(mov|mp4|m4v)$/i.test(file.name), url = URL.createObjectURL(file);
  show('Muro ' + sides[side].toLowerCase(), `${video ? '<p>Mueve la barra hasta que se vea el muro de abajo a arriba.</p><input type="range" id="photoTime" min="0" max="1" step="any" value="0" aria-label="Momento del vídeo">' : ''}
    <div id="photoView"><canvas></canvas><div class="photoLine" id="photoTop" role="slider" tabindex="0" aria-label="Borde de arriba"><span>Borde de arriba</span></div><div class="photoLine" id="photoBase" role="slider" tabindex="0" aria-label="Línea de abajo"><span id="photoBaseName">Pie del muro</span></div></div>
    <p id="photoState" class="sub" role="status">Abriendo…</p>
    <label>La línea de abajo marca<select id="photoKnown"><option value="0">El pie del muro, en el suelo</option><option value="2.03">La parte de arriba de una puerta (2 m)</option><option value="x">Otra altura que conozco</option></select></label>
    <label id="photoOther" hidden>Altura de esa línea (m)<input id="photoKnownM" type="number" inputmode="decimal" min="0" max="20" step="any" value="1"></label>
    <div class="row"><label>Distancia al muro (m)<input id="photoD" type="number" inputmode="decimal" min=".3" max="50" step="any" value="${d.toFixed(1)}"></label><label>Altura del móvil (m)<input id="photoEye" type="number" inputmode="decimal" min=".05" max="5" step="any" value="${eye}"></label></div>
    <p id="photoResult" role="status"></p>
    <button class="primary full" id="photoSave" disabled>Guardar altura</button>
    <p class="sub">La foto o el vídeo no salen del móvil ni se guardan. Solo se guarda la altura. Usa la cámara 1×.</p>`);
  const view = $('photoView'), canvas = view.querySelector('canvas'), lines = {top: .2, base: .8};
  // A line counts once the detector or the person has placed it.
  let placed = {};
  let lens = video ? 28 : 26, moved = false, height = null, worker = null, asked = 0, media;
  const alive = () => view.isConnected;
  $('photoFile').value = $('videoFile').value = '';
  function result() {
    if (!alive()) return;
    $('photoTop').style.top = lines.top * 100 + '%'; $('photoBase').style.top = lines.base * 100 + '%';
    $('photoOther').hidden = $('photoKnown').value !== 'x';
    $('photoBaseName').textContent = $('photoKnown').value === '0' ? 'Pie del muro' : $('photoKnown').value === 'x' ? 'Altura conocida' : 'Arriba de la puerta';
    const known = $('photoKnown').value === 'x' ? $('photoKnownM').valueAsNumber : +$('photoKnown').value;
    height = canvas.width ? heightInPhoto({...lines, known, d: $('photoD').valueAsNumber, eye: $('photoEye').valueAsNumber, fov: verticalFov(canvas.width, canvas.height, lens)}) : null;
    const ready = placed.top && placed.base, good = ready && Number.isFinite(height) && height > .1 && height < 30 && lines.top < lines.base;
    $('photoResult').textContent = good ? 'Altura del muro ≈ ' + height.toFixed(1).replace('.', ',') + ' m' : !ready ? 'Coloca ' + (placed.top ? 'la línea de abajo.' : placed.base ? 'la línea de arriba.' : 'las dos líneas.') : 'Con estas líneas no sale una altura posible. Revisa las líneas y la distancia.';
    $('photoSave').disabled = !good;
  }
  function detect() {
    if (moved) return;
    const small = document.createElement('canvas'), id = ++asked;
    small.width = 225; small.height = 385;
    const c = small.getContext('2d');
    c.drawImage(canvas, 0, 0, 225, 385);
    const pixels = c.getImageData(0, 0, 225, 385).data.buffer;
    $('photoState').textContent = 'Buscando el muro…';
    const done = data => {
      if (!alive() || id !== asked) return;
      const found = data?.results && !moved ? wallLines(data.results[0]) : {};
      if (found.top != null) { lines.top = found.top; placed.top = true; }
      if (found.base != null && $('photoKnown').value === '0') { lines.base = found.base; placed.base = true; }
      $('photoState').textContent = found.top != null || found.base != null ? 'Comprueba las líneas y arrástralas si no coinciden.' : 'Arrastra las dos líneas hasta su sitio.';
      result();
    };
    try {
      if (!worker) {
        worker = new Worker('./vision/segment.js?v=3');
        worker.ready = new Promise((ok, no) => { worker.onmessage = e => e.data.ready ? ok() : no(); worker.onerror = no; });
      }
      worker.ready.then(() => {
        if (id !== asked || !alive()) return;
        worker.onmessage = e => done(e.data);
        worker.onerror = () => done();
        worker.postMessage({images: [pixels], w: 225, h: 385}, [pixels]);
      }, () => done());
    } catch { done(); }
  }
  function paintMedia(w, h) {
    if (!alive()) return;
    const k = Math.min(1, 1100 / Math.max(w, h));
    canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
    canvas.dataset.ready = 1;
    canvas.getContext('2d').drawImage(media, 0, 0, canvas.width, canvas.height);
    result(); detect();
  }
  for (const [id, key] of [['photoTop', 'top'], ['photoBase', 'base']]) {
    const handle = $(id), set = v => { lines[key] = Math.max(0, Math.min(1, v)); moved = placed[key] = true; $('photoState').textContent = ''; result(); };
    handle.onpointerdown = e => { e.preventDefault(); handle.setPointerCapture(e.pointerId); };
    handle.onpointermove = e => { if (!handle.hasPointerCapture(e.pointerId)) return; const r = canvas.getBoundingClientRect(); set((e.clientY - r.top) / r.height); };
    handle.onkeydown = e => { const step = {ArrowUp: -.01, ArrowDown: .01}[e.key]; if (step) { e.preventDefault(); set(lines[key] + step); } };
  }
  $('photoKnown').onchange = () => { placed.base = false; result(); };
  for (const id of ['photoKnownM', 'photoD', 'photoEye']) $(id).oninput = result;
  modal.addEventListener('close', () => { worker?.terminate(); URL.revokeObjectURL(url); }, {once: true});
  $('photoSave').onclick = () => {
    saveWallHeight(side, Math.round(height * 10) / 10);
    cacheHeat = null; closeModal(); refresh();
    $('statusLine').textContent = 'Muro ' + sides[side].toLowerCase() + ' · ' + height.toFixed(1).replace('.', ',') + ' m de alto.';
  };
  const failed = () => { if (alive()) $('photoState').textContent = 'No se pudo abrir este archivo. Prueba con otra foto o con una captura del vídeo.'; };
  try {
    if (video) {
      media = document.createElement('video');
      Object.assign(media, {muted: true, playsInline: true, preload: 'auto', src: url});
      media.onerror = failed;
      media.onloadeddata = () => { $('photoTime').max = Math.max(.1, media.duration - .1); media.currentTime = Math.min(.1, media.duration / 2); };
      media.onseeked = () => paintMedia(media.videoWidth, media.videoHeight);
      setTimeout(() => { if (!canvas.dataset.ready) failed(); }, 15000);
      $('photoTime').oninput = e => { moved = false; placed = {}; media.currentTime = +e.target.value; };
      // The iPhone only reads a video that is on the page and has been told to play.
      media.className = 'photoSource';
      view.append(media);
      media.play()?.then(() => media.pause(), () => {});
    } else {
      lens = photoLens(await file.slice(0, 262144).arrayBuffer()) || lens;
      media = await decode(url);
      paintMedia(media.naturalWidth, media.naturalHeight);
    }
  } catch { failed(); }
}
