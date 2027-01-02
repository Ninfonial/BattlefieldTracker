/* Hexproof, shroud and ward on the cards on the battlefield (v60, user 2027-01-02). Looks only: nothing in the state, saves or Undo.
   What a card has comes from keywordsNow (keywords.js), so gained and lost keywords count. Hexproof: thin veils of light for 5 s, then 5 s off.
   Shroud: violet mist, and it hides hexproof. Ward: two lights that circle the card. Every time and direction comes from the clock and the
   card's id: a redraw goes on where it was, two cards side by side are not in step, and every device in a room shows the same. */
'use strict';
const AURA_HTML = {
  hy: '<i class="glow"></i><i class="wake bloom"></i><div class="auraclip"><div class="wake"><i class="film"></i><i class="veil v1"></i><i class="veil v2"></i><i class="dust d1"></i><i class="dust d2"></i></div></div>',
  sh: '<i class="glow"></i><div class="auraclip"><i class="film"></i><i class="mist m1"></i><i class="mist m2"></i></div>',
  wa: '<div class="ring"><b></b></div>'
};
const WARD_TURN = 20;                         // seconds for one turn of ward's lights (style.css --wt)
const WAKE = { on: 5, off: 5, fade: 2 };      // hexproof: seconds it shows, fades included; seconds until the next time; seconds for each fade
const auraStill = matchMedia('(prefers-reduced-motion: reduce)');
let auraHad = null;                           // card id → what it showed at the last drawing, so something new fades in
function auraDice(a) { return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
/* One showing of hexproof, from `at` seconds on. The directions are new each time: from the card's id and the number of the round. */
function wakePlay(n, round, at) {
  const { on, fade } = WAKE, r = auraDice(round * 7919 + +n.dataset.h), sign = () => r() < .5 ? -1 : 1, f = Math.min(fade / on, .5), far = Math.min(1.5, Math.sqrt(on / 3.5));
  const go = (q, frames) => n.querySelectorAll(q).forEach(x => { x.getAnimations().forEach(y => y.cancel()); x.animate(frames, { duration: on * 1000, easing: 'linear' }).currentTime = at * 1000; });
  go('.wake', [{ opacity: 0 }, { opacity: 1, offset: f }, { opacity: 1, offset: 1 - f }, { opacity: 0 }]);
  // Each veil lies at any angle and drifts roughly across its own folds; the second always crosses the first.
  let lie = r() * 360;
  for (const q of ['.v1', '.v2']) {
    const way = (lie + (r() - .5) * 70) * Math.PI / 180, d = (15 + 8 * r()) * far * sign(), x = Math.cos(way) * d, y = Math.sin(way) * d, turn = (4 + 7 * r()) * sign(), flip = sign(), w = .88 + .2 * r();
    const pose = (k, s) => ({ transform: `translate(${(x * k).toFixed(1)}cqw, ${(y * k).toFixed(1)}cqw) rotate(${(lie + turn * k).toFixed(1)}deg) scaleX(${(flip * s).toFixed(2)})` });
    go(q, [pose(-1, w), pose(1, 1.96 - w)]);
    lie += 40 + 100 * r();
  }
  const blinks = Math.max(2, Math.round(on / 1.75));
  ['.d1', '.d2'].forEach((q, k) => {
    const list = [{ opacity: 0, transform: 'translateY(5%)', offset: 0 }];
    for (let b = 0; b < blinks; b++) for (const [u, o] of [[.3, 1], [.8, .2]]) { const t = (b + u + k * .18) / (blinks + .2); list.push({ opacity: o, transform: `translateY(${5 - 12 * t}%)`, offset: t }); }
    go(q, [...list, { opacity: 0, transform: 'translateY(-7%)', offset: 1 }]);
  });
}
/* Plays what is due now and waits for the next time. A node that is gone stops by itself. */
function wakeNext(n) {
  if (!n.isConnected) return;
  const all = WAKE.on + WAKE.off, t = Date.now() / 1000 + n.dataset.h / 59000 * all, round = Math.floor(t / all), at = t - round * all;
  if (at < WAKE.on) wakePlay(n, round, at);
  setTimeout(() => wakeNext(n), (all - at) * 1000 + 15);
}
function auraNode(kind, id) {
  let h = 0; for (const x of String(id)) h = (h * 31 + x.charCodeAt(0)) % 59000;
  const now = Date.now(), n = el('div', { class: `aura ${kind}`, 'aria-hidden': 'true', data: { h } });
  n.innerHTML = AURA_HTML[kind];
  n.style.setProperty('--d', `${-((now + h) % 60000)}ms`);               // every period in style.css divides 60 s
  if (kind === 'wa') n.style.setProperty('--r', `${-((now + h) % (WARD_TURN * 1000))}ms`);
  return n;
}
function aurasOf(c) {
  if (!inPlay(c) || waiting(c) || c.host) return [];
  const k = keywordsNow(c).map(x => x.toLowerCase()), list = [];
  if (k.includes('shroud')) list.push('sh'); else if (k.some(x => x.startsWith('hexproof'))) list.push('hy');
  if (k.some(x => /^ward\b/.test(x))) list.push('wa');
  return list;
}
/* After every drawing of the board: the top card of a stack, a tile, never a card tucked under another one. */
function paintAuras() {
  const now = new Map();
  for (const n of document.querySelectorAll('#board .card[data-id]:not(.attached):not(.piled)')) {
    const c = S.cards[n.dataset.id], list = c ? aurasOf(c) : [];
    if (!list.length) continue;
    now.set(c.id, list);
    for (const kind of list) {
      const a = auraNode(kind, c.id);
      if (auraHad && !auraHad.get(c.id)?.includes(kind)) a.classList.add('came');
      (n.querySelector(':scope > .turn') || n).append(a);
      if (kind === 'hy' && !auraStill.matches) wakeNext(a);
    }
  }
  auraHad = now;
}
