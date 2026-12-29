// Each account owns a separate local snapshot. Never include the garden key in exports.
const gardenAccount = () => readStore('mj_sync', null)?.key || '';
const account = gardenAccount();
let localId = 2, revision = '', enabled = false, pending = false;
let failed = false, syncing = false, cloudTimer, conflict = false, generation = 0;
const cloudButton = $('cloudAction');
function statusCloud(text, label = 'Actualizar') {
  $('cloudText').textContent = text;
  cloudButton.textContent = label;
  cloudButton.disabled = syncing;
  // Sync lives in «Opciones», but anything the person must look at stays in sight.
  if (label === 'Revisar' || label === 'Reintentar') $('saved').after($('cloudBar'));
  else if (!syncing) $('cloudHome').append($('cloudBar'));
}

async function openLocal() {
  if (account) {
    const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(account));
    localId = 'garden-' + Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2,'0')).join('');
  }
  if (!account) {
    const detached = readStore('mj_local_terrace',null);
    if (/^garden-[a-f0-9]{64}$/.test(detached)) localId = detached;
  }
  const store = storeDB.transaction('plans','readwrite').objectStore('plans');
  const current = await idbResult(store.get(localId));
  if (current?.snapshot) {
    ({revision,enabled,pending} = current);
    return current.snapshot;
  }
  if (!account) {
    if (localId !== 2) { localId = 2; return idbResult(store.get(2)); }
    return current;
  }
  // Adopt a pre-sync plan once, locally. Upload still needs explicit consent.
  const legacy = await idbResult(store.get(2));
  if (legacy) {
    const snapshot = legacy.snapshot || legacy;
    store.put({snapshot,revision,enabled,pending},localId);
    store.delete(2);
    return snapshot;
  }
}

function saveLocal(tx, snapshot) {
  generation++;
  pending = enabled;
  tx.objectStore('plans').put(localId !== 2 ? {snapshot,revision,enabled,pending} : snapshot,localId);
}
function scheduleSync() {
  if (!account || !enabled || conflict) return;
  clearTimeout(cloudTimer);
  if (pending) statusCloud('Cambios pendientes','Sincronizar');
  cloudTimer = setTimeout(syncTerrace, 850);
}
function startCloud() {
  window.addEventListener('pageshow', () => {
    if (account !== gardenAccount()) location.reload();
  });
  cloudButton.disabled = false;
  window.addEventListener('storage', () => {
    if (account !== gardenAccount()) location.reload();
  });
  if (!account) {
    cloudButton.onclick = () => location.assign('../index.html#sincronizar-terraza');
    return;
  }
  cloudButton.onclick = () => syncTerrace(true);
  if (enabled || plan.example) syncTerrace();
  else statusCloud('Solo en este dispositivo','Sincronizar');
  window.addEventListener('online', () => syncTerrace());
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden || pending) syncTerrace();
  });
  setInterval(() => { if (!document.hidden && enabled && !conflict) syncTerrace(); }, 60000);
}

async function requestPlan(method, base, body) {
  const response = await fetch('https://api.florvia.app/terrace?revision='+encodeURIComponent(base), {
    method, headers:{'X-Key':account,'Content-Type':'application/json'},
    body, cache:'no-store', signal:AbortSignal.timeout(30000)
  });
  if (!response.ok) throw Error(String(response.status));
  return response.json();
}
function storeVersion(snapshot) {
  return new Promise((resolve,reject) => {
    const tx = storeDB.transaction('plans','readwrite');
    tx.objectStore('plans').put({snapshot,revision,enabled,pending},localId);
    tx.oncomplete = resolve;
    tx.onabort = reject;
  });
}
function resolveCopies() {
  return new Promise(resolve => {
    show('Dos versiones de la terraza', '<p>Se hicieron cambios en otro dispositivo. Descarga una copia antes de sustituir una versión.</p>'+
      '<button class="full" id="keepHere">Usar esta terraza en todos los dispositivos</button>'+
      '<button class="full" id="useCloud">Traer la terraza del jardín</button>'+
      '<button class="full" id="copyHere">Descargar copia local</button>');
    modal.addEventListener('close',()=>resolve(null),{once:true});
    $('copyHere').onclick = backup;
    $('keepHere').onclick = () => {
      if (confirm('¿Sustituir la terraza del jardín por la de este dispositivo?')) { resolve('local'); closeModal(); }
    };
    $('useCloud').onclick = () => {
      if (confirm('¿Sustituir esta terraza por la del jardín?')) { resolve('remote'); closeModal(); }
    };
  });
}
async function syncTerrace(explicit = false) {
  clearTimeout(cloudTimer);
  if (!account || !storeDB || syncing || account !== gardenAccount() || (conflict && !explicit)) return;
  if (!enabled && !plan.example && !explicit) return;
  if (explicit && !enabled && !confirm('¿Sincronizar la terraza? Quien tenga la clave del jardín podrá ver y editar el plano, las coordenadas, los escaneos y el modelo 3D.')) return;
  const start = generation;
  syncing = true; failed = false;
  statusCloud('Sincronizando…');
  try {
    const remote = await requestPlan('GET',revision);
    if (account !== gardenAccount() || generation !== start) return;
    if (remote.plan) {
      validatePlan(remote.plan);
      if (remote.plan.image) await decode(remote.plan.image);
      if (start !== generation || account !== gardenAccount()) return;
      let choice = 'remote';
      if (pending || (!enabled && !plan.example)) {
        conflict = true;
        statusCloud('Hay dos versiones','Revisar');
        if (!explicit || modal.open) return;
        choice = await resolveCopies();
        if (!choice) return;
      }
      if (choice === 'remote') {
        if (modal.open || placement || adjustingPin || start !== generation || account !== gardenAccount()) {
          statusCloud('Hay cambios en el jardín','Actualizar'); return;
        }
        document.querySelector('main').inert = true;
        revision = remote.revision;
        enabled = true; pending = false;
        await storeVersion(remote.plan);
        location.reload();
        return;
      }
    } else if (!remote.revision && revision) {
      // A server deletion must never silently resurrect a plan.
      revision = ''; enabled = pending = false;
      await storeVersion(plan);
      statusCloud('Solo en este dispositivo','Sincronizar'); return;
    }
    if (!enabled && !explicit) {
      statusCloud('Solo en este dispositivo','Sincronizar'); return;
    }
    if (account !== gardenAccount() || generation !== start) return;
    conflict = false;
    if (!enabled) {
      enabled = true; pending = !plan.example;
      await storeVersion(plan);
    }
    if (pending && !plan.example) {
      if (account !== gardenAccount() || start !== generation) return;
      validatePlan(plan);
      const saved = await requestPlan('PUT',remote.revision,JSON.stringify(plan));
      revision = saved.revision;
      pending = generation !== start;
      await storeVersion(plan);
    }
    statusCloud(plan.example ? 'Se sincronizará tu primer escaneo' : 'Sincronizado con tu jardín');
  } catch (error) {
    failed = true;
    document.querySelector('main').inert = false;
    if (error.message === '409') {
      conflict = true;
      statusCloud('Hay dos versiones','Revisar');
    } else statusCloud(error.message === '413' ? 'El plano supera los 12 MB' :
      error.message === '404' ? 'Sincroniza primero el jardín' :
      navigator.onLine ? 'No se pudo sincronizar' : 'Sin conexión · Guardado aquí','Reintentar');
  } finally {
    syncing = false;
    cloudButton.disabled = false;
    if (generation !== start) scheduleSync();
  }
}

// Give a just-finished scan time to upload when returning to the garden.
// Offline edits stay in IndexedDB and resume on the next visit.
async function leaveMap(url, tab) {
  if (account && enabled && pending && !conflict && !failed && navigator.onLine) {
    const until = Date.now()+2500;
    while (syncing && Date.now()<until) await new Promise(resolve=>setTimeout(resolve,80));
    if (pending && !syncing && !conflict) {
      await Promise.race([syncTerrace(),new Promise(resolve=>setTimeout(resolve,2500))]);
    }
  }
  if (!tab || !readFlag('mj_in_app')) return location.assign(url);
  // The app is one step back, as it was: going back is immediate. If nothing happens, open it the usual way.
  sessionStorage.setItem('mj_tab', tab);
  const timer = setTimeout(() => { sessionStorage.removeItem('mj_tab'); location.assign(url); }, 500);
  addEventListener('pagehide', () => clearTimeout(timer), {once: true});
  history.back();
}
function readFlag(name) { try { return sessionStorage.getItem(name); } catch { return null; } }
document.querySelector('header .brand').addEventListener('click', event => {
  if (event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  leaveMap(event.currentTarget.href);
});
