// Same bottom bar as the app. The tabs live in the other page, so each one leaves this one.
const tabbar = document.querySelector('.tabbar');
tabbar.querySelector('[data-tab=chat]').hidden = !readStore('mj_chat_on', false);
tabbar.querySelector('[data-tab=more]').classList.toggle('has-dot', readStore('mj_more_dot', false) === true);
tabbar.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.tab) leaveMap('../index.html#ir-' + button.dataset.tab);
  else scrollTo(0, 0);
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
