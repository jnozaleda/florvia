// Same bottom bar as the app. The tabs live in the other page, so each one leaves this one.
const tabbar = document.querySelector('.tabbar');
function drawBar() {
  tabbar.querySelector('[data-tab=chat]').hidden = !readStore('mj_chat_on', false);
  tabbar.querySelector('[data-tab=more]').classList.toggle('has-dot', readStore('mj_more_dot', false) === true);
  // The way back to the screen it was opened from. From a zone or a plant, the end of this file writes its name instead.
  if (inApp?.from) backTo(inApp.from());
}
function backTo(name) {
  $('backName').textContent = name;
  $('backLink').setAttribute('aria-label', (tr`Volver a`+' ') + name);
  $('backLink').hidden = false;
}
drawBar();
tabbar.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.tab) leaveMap('../index.html#ir-' + button.dataset.tab);
  else scrollTo(0, 0);
});

if (inApp) {
  const fitScreen = () => { for (const [side, px] of Object.entries(inApp.safe())) document.documentElement.style.setProperty('--safe-' + side, px); };
  fitScreen();
  addEventListener('resize', fitScreen);
}
// What this page takes from the app. The app calls terraceShown each time it is shown again: if any of it is different, it loads again.
const takenFromApp = () => JSON.stringify([readStore('mj_loc', null), readStore('mj_sync', null),
  (readStore('mj_data', {})?.plants || []).map(p => [p?.id, p?.name, p?.nick, p?.zone, p?.sunNeed, p?.sunSensitive])]);
const taken = takenFromApp();
function terraceShown() {
  const opener = readStoreSession('mj_light');
  const linked = c => typeof c?.zone === 'string' || c?.plant;
  let usable = taken === takenFromApp() && !linked(opener) && !linked(lightContext);
  // The phone can drop the database or the 3D of a page that has been hidden for long.
  try { storeDB?.transaction('plans').abort(); } catch { usable = false; }
  if (typeof renderer3 !== 'undefined' && renderer3?.getContext().isContextLost()) usable = false;
  if (usable) { drawBar(); scrollTo(0, 0); }
  else { document.querySelector('main').classList.add('loading'); location.reload(); }
  return usable;
}
function readStoreSession(key) { try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; } }

// Opened from a zone or a plant: offer the way back to it.
if (typeof lightContext?.zone === 'string' || lightContext?.plant) {
  const plant = (readStore('mj_data', {})?.plants || []).find(p => p?.id === lightContext.plant);
  backTo(plant ? plant.nick || plant.name : lightContext.zone ? (tr`Zona`+' ') + lightContext.zone : tr`Sin zona`);
}

// Windows close like the app's sheets: tap outside or drag down. The full-screen scan does not.
modal.addEventListener('click', event => {
  if (event.target !== modal || modal.className === 'flow') return;
  const box = modal.getBoundingClientRect();
  if (event.clientY < box.top || event.clientX < box.left || event.clientX > box.right) closeModal();
});
let sheetDrag = null;
modal.addEventListener('touchstart', event => {
  sheetDrag = modal.className === 'flow' || modal.scrollTop > 0 || event.touches.length > 1 ||
    event.target.closest('input,textarea,select,canvas') ? null : {from: event.touches[0].clientY, by: 0};
}, {passive: true});
modal.addEventListener('touchmove', event => {
  if (!sheetDrag) return;
  sheetDrag.by = Math.max(0, event.touches[0].clientY - sheetDrag.from);
  modal.style.transform = sheetDrag.by ? 'translateY(' + sheetDrag.by + 'px)' : '';
}, {passive: true});
for (const type of ['touchend', 'touchcancel']) modal.addEventListener(type, () => {
  const far = type === 'touchend' && sheetDrag?.by > 90;
  sheetDrag = null;
  modal.style.transform = '';
  if (far) closeModal();
});
