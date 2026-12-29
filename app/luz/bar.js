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
