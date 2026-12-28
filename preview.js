/* Battlefield tracker, the large picture of the card under the mouse, or under a stylus held just above the screen.
   On the right while the pointer is in the left half of the screen, and the other way round. It only shows; it takes no clicks.
   Loaded before app.js: nothing here may run before initPreview(), which app.js calls once at the start.
   What can be shown carries a `peek` property: a card face { n, t, img }. Card backs and face-down cards have none.
   At the end (v40): text cards under every picture, and asking again for pictures that did not come. */
'use strict';
const PEEK_WAIT = 150, PEEK_WARM = 400;   // ms before the first picture; how long after one the next comes at once
let peekAt = null;       // where the pointer hovers
let peekFace = null;     // what is shown
const KEPT_OF = new WeakMap();   // face of a copy → what it keeps of its own (app.js keptOf), for the box beside the preview (v48)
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
  $('#peek')?.remove(); $('#also')?.remove(); $('#keys')?.remove();
}
function showPeek(f, side) {
  clearTimeout(peekTimer); peekTimer = 0;
  const old = $('#peek');
  if (old && peekFace?.img === f.img && peekFace.n === f.n) { old.className = side; peekFace = f; showAlso(f, side); showKeys(f, side); return; }
  peekFace = f;
  const node = el('div', { id: 'peek', class: side, 'aria-hidden': 'true' }, fillArt(el('div', { class: 'art' }), f, picList(f), '', true));
  if (old) old.replaceWith(node); else document.body.append(node);
  showAlso(f, side);
  showKeys(f, side);   // keywords.js
}
/* v48: what a copy keeps of its own, in a narrow box beside the preview, on the side of the middle of the screen. Without room on the preview's half
   (a tablet held upright) it goes under the preview. So it never covers the card pointed at. */
function showAlso(f, side) {
  const k = KEPT_OF.get(f);
  $('#also')?.remove();
  if (!k) return;
  const node = el('div', { id: 'also', 'aria-hidden': 'true' }, k.n ? el('span', { class: 'was' }, k.n) : null,
    k.also.length ? el('h4', {}, 'Also has') : null, ...k.also.map(t => el('p', {}, t)), k.is ? el('p', {}, k.is) : null);
  document.body.append(node);
  const p = $('#peek').getBoundingClientRect(), gap = 10, w = node.offsetWidth, x = side === 'right' ? p.left - gap - w : p.right + gap;
  const fits = side === 'right' ? x >= innerWidth / 2 : x + w <= innerWidth / 2;
  if (!fits) node.style.width = `${p.width}px`;
  node.style.left = `${fits ? x : p.left}px`;
  node.style.top = `${fits ? p.top : Math.min(p.bottom + gap, innerHeight - node.offsetHeight - 4)}px`;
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

/* ---------- text cards and pictures (v40) ----------
   Under every card picture lies the card as text: a frame in its colour with name, cost, type, rules text and P/T. It shows while the
   picture loads and when it does not come; the picture covers it. All sizes are in container units (cqw), so it looks alike everywhere.
   Texts come from the card data on the device: nothing is asked for. FACE_OF tells which card and side a face is. */
const FACE_OF = new WeakMap();   // face → [oracle id, side]
const knowFace = (f, o, i = 0) => { if (f && o) FACE_OF.set(f, [o, i]); return f; };
const FRAMES = { W: '#cfc59c', U: '#3b78b0', B: '#5a5163', R: '#b04a35', G: '#3a7a4a' };
const frameOf = colours => colours.length > 1 ? '#b08d3a' : FRAMES[colours] || '#747a84';
/* The largest text size (in cqw) that fits, worked out from the length: first smaller letters, then the art box gives up its place,
   then smaller letters again. Worked out, not measured, so drawing a full board stays quick. */
function textSize(text, corner) {
  const lines = text.split('\n').filter(Boolean), room = 109, art = 46;
  const high = f => lines.reduce((n, l) => n + Math.ceil(l.length * .53 * f / 84) * f * 1.2 + f * .3, 5 + (corner ? 8 : 0));
  for (let f = 5.6; f >= 4.4; f -= .2) if (high(f) <= room - art) return f;
  for (let f = 4.4; f > 1.6; f -= .1) if (high(f) <= room) return f;
  return 1.6;
}
function textCard(f) {
  const [o, i] = FACE_OF.get(f) || [], text = o ? CardDB.textOf(o, i) || CardDB.info(o)?.x || '' : '';
  const corner = f.p != null || f.h != null ? `${f.p ?? '?'}/${f.h ?? '?'}` : f.ly != null ? `Loyalty ${f.ly}` : f.df != null ? `Defense ${f.df}` : '';
  const cost = pipList((f.mc || '').split('//')[0]);
  const node = el('div', { class: 'fallback textcard' },
    el('div', { class: 'tcname' }, el('b', {}, shownName(f)), cost.length ? el('span', { class: 'tccost', 'aria-hidden': 'true' }, ...cost) : null),
    el('div', { class: 'tcart' }), el('small', {}, f.t),
    el('div', { class: 'tctext' + (corner ? ' tccorner' : '') }, ...text.split('\n').filter(Boolean).map(t => el('p', {}, t))),
    corner ? el('span', { class: 'tcpt' }, corner) : null);
  node.style.setProperty('--fr', frameOf(o ? CardDB.info(o)?.c || '' : ''));
  node.style.setProperty('--tf', textSize(text, corner).toFixed(1));
  return node;
}
/* Pictures. PICS: address → 'ok' (shown once) or what is known about one that did not come: { n: waits used, timer, busy, last, boxes }.
   A picture that failed is asked for again after these waits (about five minutes in all), once for all its copies, and again when the
   connection returns or that card is opened or pointed at. Drawing the board again asks for nothing. */
const PIC_WAITS = [5, 15, 30, 60, 60, 60, 60], PIC_GAP = 250, PIC_AGAIN = 4000;   // s, ms, ms
const PICS = new Map();
const picBad = src => { const p = PICS.get(src); return typeof p === 'object' ? p : null; };
let picNext = 0;
/* The addresses to try for a face, best first. PlayCommander adds a spare for a player's own art. */
function picList(f, big = false) { return [big ? f.big : f.img]; }
/* Puts the text card and the picture into a box. urgent: a card opened or pointed at, so one that failed is tried again now. */
function fillArt(box, f, list, alt, urgent = false) {
  box.pic = { f, alt, list: list.filter(Boolean) };
  const seen = box.pic.list.length && PICS.get(box.pic.list[0]) === 'ok';
  // A picture that was shown before is there at once, so the short text is enough.
  box.append(seen ? el('div', { class: 'fallback' }, el('b', {}, shownName(f)), el('small', {}, f.t)) : textCard(f));
  showPic(box);
  if (urgent) box.pic.list.forEach(src => { const p = picBad(src); if (p && !p.busy && Date.now() - p.last > PIC_AGAIN) picTry(src); });
  return box;
}
function showPic(box) {
  const { f, alt, list } = box.pic, now = box.querySelector('img');
  for (const src of list) {
    const bad = picBad(src);
    if (bad) { bad.boxes.add(box); continue; }
    if (now?.getAttribute('src') === src) return;
    const img = el('img', { src, alt, draggable: 'false',
      onload: () => { if (!picBad(src)) PICS.set(src, 'ok'); },
      onerror: () => { if (box.querySelector('img') !== img) return; img.remove(); if (!box.querySelector('.textcard')) box.querySelector('.fallback')?.replaceWith(textCard(f)); picFailed(src); showPic(box); } });
    if (now) now.replaceWith(img); else box.append(img);
    return;
  }
}
function picFailed(src) {
  if (picBad(src)) return;
  PICS.set(src, { n: 0, timer: 0, busy: false, last: Date.now(), boxes: new Set() });
  picWait(src);
}
function picWait(src) {
  const p = picBad(src);
  if (!p || p.timer || p.n >= PIC_WAITS.length) return;
  p.timer = setTimeout(() => { p.timer = 0; picTry(src); }, PIC_WAITS[p.n++] * 1000);
}
/* One request for a picture that failed. Different pictures go a moment apart. */
function picTry(src) {
  const p = picBad(src);
  if (!p || p.busy) return;
  p.busy = true;
  const at = Math.max(Date.now(), picNext);
  picNext = at + PIC_GAP;
  setTimeout(() => {
    if (picBad(src) !== p) return;
    for (const b of p.boxes) if (!b.isConnected) p.boxes.delete(b);
    if (!p.boxes.size) { clearTimeout(p.timer); PICS.delete(src); return; }   // nobody shows it now: the next drawing asks afresh
    const img = new Image();
    img.onload = () => { clearTimeout(p.timer); PICS.set(src, 'ok'); for (const b of p.boxes) if (b.isConnected) showPic(b); };
    img.onerror = () => { p.busy = false; p.last = Date.now(); picWait(src); };
    img.src = src;
  }, at - Date.now());
}
window.addEventListener('online', () => {
  for (const [src, p] of PICS) if (typeof p === 'object') { clearTimeout(p.timer); p.timer = 0; p.n = 0; picTry(src); }
});
