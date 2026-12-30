// The garden and the local terrace have separate storage. Only send text on request.
let lightContext;
try { lightContext = JSON.parse(sessionStorage.getItem('mj_light')); } catch {}

// The city chosen in the app. Same default as app.js while the person has not chosen one.
function appCity() {
  const loc = readStore('mj_loc', null);
  return Number.isFinite(loc?.lat) && Number.isFinite(loc?.lon) ? {...loc, name: String(loc.name || tr`tu ciudad`)}
    : {name: 'Madrid', lat: 40.4168, lon: -3.7038};
}
function movePlan({lat, lon}) { plan.lat = lat; plan.lon = lon; }
// About 30 km: inside the same area the sun changes by a couple of minutes at most.
function samePlace(a, b) {
  return Math.abs(a.lat - b.lat) < .3 && Math.abs(a.lon - b.lon) * Math.cos(b.lat * Math.PI / 180) < .3;
}
function showPlace() {
  const city = appCity(), same = samePlace(plan, city);
  $('placeName').textContent = same ? city.name : tr`Otra ubicación`;
  $('placeNote').hidden = same;
  $('placeNote').querySelector('p').textContent = (tr`Las horas de sol se calculan para`+' ') + plan.lat.toFixed(2).replace('.',DEC) + '°, ' +
    plan.lon.toFixed(2).replace('.',DEC) + (tr`°. La app está en`+' ') + city.name + '.';
  $('followCity').textContent = (tr`Usar`+' ') + city.name;
}
function followCity() {
  delete plan.placed;
  movePlan(appCity());
  refresh();
}
$('followCity').onclick = followCity;

function updateZoneLink(q) {
  if (typeof lightContext?.zone !== 'string') return;
  $('zoneLink').hidden = false;
  const usable = q?.scan && !q.scan.demo && q.scan.low.some(Number.isFinite);
  $('usePoint').hidden = !usable;
  $('zoneHint').textContent = (lightContext.zone || tr`Sin zona`) + ' · ' +
    (usable ? pinName(q) + (' '+tr`· Revisa la descripción al volver a Florvia.`) : tr`Elige un escaneo o importa tu terraza para añadir las horas de sol.`);
}

$('usePoint').onclick = () => {
  const q = point();
  if (!q?.scan || q.scan.demo) return;
  const profile = pointProfile(q);
  const year = Array.from({length: N}, (_, i) => solar(i, profile));
  const means = [0, 3, 6, 9].map(m => {
    const month = year.filter((_, i) => dayAt(i).getMonth() === m);
    const total = month.reduce((sum, day) => sum + count(day, 2), 0);
    return names[m].toLowerCase() + ' ' + duration(Math.round(total / month.length));
  });
  const gaps = year.some(day => day.includes(3));
  const summary = pinName(q) + (' '+tr`· Sol directo estimado al día en`+' ') + Y + ' (' + means.join(', ') + ').' +
    (gaps ? (' '+tr`Hay direcciones sin medir.`) : '');
  try {
    sessionStorage.setItem('mj_light', JSON.stringify({...lightContext, summary}));
    leaveMap('../index.html#mapa-luz');
  } catch { alert((tr`No se pudo volver a la zona. Puedes copiar este texto.`+'\n') + summary); }
};

function validatePlan(p) {
  const num = Number.isFinite;
  const coord = v => num(v?.x) && num(v?.y);
  const readings = (a, n) => Array.isArray(a) && a.length === n &&
    a.every(v => v === null || (num(v) && v >= 0 && v <= 90));
  const pin = q => coord(q) && (!q.scan || (readings(q.scan.low, 24) && readings(q.scan.high, 24)
    && (!q.scan.fine || readings(q.scan.fine, 120)))) && (!q.angles || Array.isArray(q.angles));
  const list = (a, test) => Array.isArray(a) && a.length <= 500 && a.every(test);
  const manual = a => list(a, r => !r || ((r.d == null || num(r.d)) && (r.h == null || num(r.h))));
  if (!p || !num(p.lat) || Math.abs(p.lat)>90 || !num(p.lon) || Math.abs(p.lon)>180 ||
      !num(p.north) || !num(p.eye) || !num(p.heading) ||
      ![p.w,p.h].every(v => num(v) && v>0 && v<=50000) ||
      (p.metres != null && (!num(p.metres) || p.metres<=0)) ||
      !list(p.points,pin) || !Number.isInteger(p.active) || p.active < -1 || p.active >= p.points.length ||
      !list(p.walls,w => coord(w.a) && coord(w.b) && num(w.h)) || !manual(p.manual) ||
      !list(p.archive,v => v && (!v.point || pin(v.point)) && (!v.manual || manual(v.manual)) && (!v.manualOnly || manual(v.manualOnly))) ||
      !list(p.trees ?? [],t => coord(t) && [t.height,t.width,t.base].every(num) && Array.isArray(t.months))) throw Error();
  // Backup strings can appear inside form templates. Reject markup and special object keys.
  function check(value, depth) {
    if (depth > 20 || (typeof value === 'number' && !num(value))) throw Error();
    if (typeof value === 'string' && (value.length > 2000 || /[<>&"'`\\]/.test(value))) throw Error();
    if (value && typeof value === 'object') {
      for (const [k,v] of Object.entries(value)) {
        if (!/^[a-zA-Z0-9_-]+$/.test(k) || Object.hasOwn(Object.prototype,k) || k === 'prototype') throw Error();
        check(v, depth+1);
      }
    }
  }
  const {image,...rest} = p;
  check(rest,0);
  if (image && (typeof image !== 'string' || !/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(image))) throw Error();
}

$('restoreFile').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (!storeDB) return alert(tr`Activa el almacenamiento local para importar la terraza.`);
  let candidate, background;
  try {
    if (file.size > 32000000) throw Error();
    const backup = JSON.parse(await file.text());
    if (backup.format !== 'Florvia-Terraza/1') throw Error();
    candidate = backup.plan;
    validatePlan(candidate);
    background = candidate.image ? await decode(candidate.image) : null;
  } catch {
    return alert(tr`No se pudo leer la terraza. Usa el archivo JSON de «Compartir y copias → Descargar copia» del prototipo.`);
  }
  const n = candidate.points.filter(q => q.scan && !q.scan.demo).length;
  if (!confirm((tr`¿Importar esta terraza con`+' ') + n + (' '+tr`escaneos?`) +
    (plan.example && !plan.changed ? '' : (' '+tr`Sustituirá la terraza actual. Descarga una copia primero si quieres conservarla.`)))) return;
  pausePlan();
  const previous = plan, previousImage = img;
  document.querySelector('main').inert = true;
  try {
    plan = candidate;
    img = background;
    refresh(false);
    await new Promise((resolve,reject) => {
      const tx = storeDB.transaction('plans','readwrite');
      saveLocal(tx,plan);
      tx.oncomplete = resolve;
      tx.onabort = reject;
    });
    location.reload();
  } catch {
    plan = previous;
    img = previousImage;
    document.querySelector('main').inert = false;
    refresh(false);
    alert(tr`No se pudo importar. Se conserva la terraza anterior.`);
  }
};
