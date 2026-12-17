/* Battlefield tracker, the large picture of the card under the mouse, or under a stylus held just above the screen.
   On the right while the pointer is in the left half of the screen, and the other way round. It only shows; it takes no clicks.
   Loaded before app.js: nothing here may run before initPreview(), which app.js calls once at the start.
   What can be shown carries a `peek` property: a card face { n, t, img }. Card backs and face-down cards have none. */
'use strict';
const PEEK_WAIT = 150, PEEK_WARM = 400;   // ms before the first picture; how long after one the next comes at once
let peekAt = null;       // where the pointer hovers
let peekFace = null;     // what is shown
let peekTimer = 0, peekFrame = 0, peekGone = 0;

function peekTarget(x, y) {
  const n = document.elementFromPoint(x, y);
  if (!n) return null;
  // In a fan the cards overlap: the one that rises is the one meant.
  const fan = n.closest('.fan');
  if (fan) return fan.classList.contains('open') ? (fan.querySelector('.hcard.up') || fanAt(fan, x))?.querySelector('.art')?.peek || null : null;
  for (let p = n; p; p = p.parentElement) if (p.peek) return p.peek;
  const holder = n.closest('.card, .pilecard, .stackitem, .zslot');
  return holder?.querySelector('.art')?.peek || null;
}
/* Not while something is pressed or dragged, a menu is open, or a clicked card is open enlarged. */
const peekOff = () => !peekAt || drag || press || box?.started || ctx || !$('#overlay').hidden && $('#overlay').classList.contains('preview');
function hidePeek() {
  clearTimeout(peekTimer); peekTimer = 0;
  if (!peekFace) return;
  peekFace = null; peekGone = Date.now();
  $('#peek')?.remove();
}
function showPeek(f, side) {
  clearTimeout(peekTimer); peekTimer = 0;
  const old = $('#peek');
  if (old && peekFace?.img === f.img && peekFace.n === f.n) { old.className = side; return; }
  peekFace = f;
  const node = el('div', { id: 'peek', class: side, 'aria-hidden': 'true' },
    el('div', { class: 'art' }, el('div', { class: 'fallback' }, el('b', {}, f.n), el('small', {}, f.t)),
      f.img ? el('img', { src: f.img, alt: '', onerror: e => e.target.remove() }) : null));
  if (old) old.replaceWith(node); else document.body.append(node);
}
function peek() {
  const f = peekOff() ? null : peekTarget(peekAt.x, peekAt.y);
  if (!f) return hidePeek();
  const side = peekAt.x < innerWidth / 2 ? 'right' : 'left';
  if (peekFace || Date.now() - peekGone < PEEK_WARM) return showPeek(f, side);
  // Counts from when the pointer came onto a card, so a mouse that keeps moving over it does not put it off.
  if (!peekTimer) peekTimer = setTimeout(() => { peekTimer = 0; const now = peekOff() ? null : peekTarget(peekAt.x, peekAt.y); if (now) showPeek(now, peekAt.x < innerWidth / 2 ? 'right' : 'left'); }, PEEK_WAIT);
}
/* The board or a window was drawn again: something else may lie under the pointer now. */
function peekSoon() {
  if (peekFrame || !peekAt && !peekFace) return;
  peekFrame = requestAnimationFrame(() => { peekFrame = 0; peek(); });
}
function initPreview() {
  const stop = () => { peekAt = null; hidePeek(); };
  document.addEventListener('pointermove', e => {
    if (!hovers(e) || e.buttons) return stop();
    peekAt = { x: e.clientX, y: e.clientY };
    peek();
  });
  document.addEventListener('pointerdown', stop, true);   // comes back with the next movement
  document.addEventListener('pointerout', e => { if (!e.relatedTarget) stop(); });
  document.documentElement.addEventListener('pointerleave', stop);
  window.addEventListener('blur', stop);
  document.addEventListener('scroll', peekSoon, true);
}
