// Same bottom bar as the app. The tabs live in the other page, so each one leaves this one.
const tabbar = document.querySelector('.tabbar');
tabbar.querySelector('[data-tab=chat]').hidden = !readStore('mj_chat_on', false);
tabbar.querySelector('[data-tab=more]').classList.toggle('has-dot', readStore('mj_more_dot', false) === true);
tabbar.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (!button.dataset.tab) return scrollTo(0, 0);
  markTab(button);
  leaveMap('../index.html#ir-' + button.dataset.tab, button.dataset.tab);
});
function markTab(button) {
  for (const b of tabbar.querySelectorAll('button')) b === button ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
}
// The app brings this page back as it was. If what it shows has changed meanwhile, or the phone dropped something, load it again.
const shownWith = () => JSON.stringify([['mj_loc', 'mj_sync', 'mj_chat_on', 'mj_more_dot'].map(k => readStore(k, null)),
  (readStore('mj_data', {})?.plants || []).map(p => [p?.id, p?.name, p?.nick, p?.zone, p?.sunNeed, p?.sunSensitive])]);
let shown = '';
addEventListener('pagehide', () => { shown = shownWith(); });
addEventListener('pageshow', event => {
  if (!event.persisted) return;
  markTab(tabbar.querySelector('button:not([data-tab])'));
  let usable = shown === shownWith() && !lightContext?.plant && typeof lightContext?.zone !== 'string';
  try { storeDB?.transaction('plans').abort(); } catch { usable = false; }
  if (renderer3?.getContext().isContextLost()) usable = false;
  if (!usable) location.reload();
});
// Opened from a zone or a plant: offer the way back to it.
if (typeof lightContext?.zone === 'string' || lightContext?.plant) {
  const plant = (readStore('mj_data', {})?.plants || []).find(p => p?.id === lightContext.plant);
  $('backName').textContent = plant ? plant.nick || plant.name : lightContext.zone ? 'Zona ' + lightContext.zone : 'Sin zona';
  $('backLink').setAttribute('aria-label', 'Volver a ' + $('backName').textContent);
  $('backLink').hidden = false;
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
