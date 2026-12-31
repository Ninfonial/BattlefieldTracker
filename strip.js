/* Battlefield tracker, the card strip along the bottom of each field: hand fan, library, graveyard, exile and command zone.
   Also what can be dragged out of those places, and where things can be dropped on them.
   Loaded before app.js: nothing here may run before initStrip(), which app.js calls once at the start. */
'use strict';

/* ---------- whose hand is face up ----------
   S.opts.seat: a player number, or 'all'. Not set means Player 1. */
const seat = () => S.opts.seat === 'all' ? 'all' : (S.opts.seat ?? 0) < S.players ? S.opts.seat ?? 0 : 0;
const seesHand = i => seat() === 'all' || seat() === i;
function seatSelect() {
  const node = el('select', { 'aria-label': 'Your seat' }, ...Array.from({ length: S.players }, (_, i) => el('option', { value: i }, S.fields[i].name)), el('option', { value: 'all' }, 'Everyone'));
  node.value = String(seat());
  node.addEventListener('change', () => { S.opts.seat = node.value === 'all' ? 'all' : Number(node.value); persist(); render(); });
  return el('label', { class: 'span' }, 'Your seat (hand face up)', node);
}
const cardBack = () => el('div', { class: 'art cardback', role: 'img', 'aria-label': 'Card back' });
const topShown = i => !!S.opts.topUp?.[i];

/* ---------- drawing ---------- */
/* The kind of card that was put on a pile last. Identical cards are counted together, so each entry remembers when it was last added to (z). */
const pileTop = (zone, i) => S.piles[zone][i].reduce((best, r) => !best || (r.z || 0) >= (best.z || 0) ? r : best, null);
const asked = new Set();   // cards whose normal picture was asked for while on top of a library
function zpile(i, zone, label, count, content, props = {}) {
  const slot = el('div', { class: 'zslot' + (count > 1 ? ' many' : '') + (count ? '' : ' bare') }, content);
  if (zone === 'lib' && shimmyAge(i) < SHIMMY) { slot.classList.add('shimmy'); slot.style.setProperty('--since', `-${shimmyAge(i)}ms`); }
  return el('div', { class: `zpile z-${zone}`, ...props, data: { drop: zone, ...(props.data || {}) } },
    el('small', { class: 'zlabel' }, el('span', { class: 'long' }, label), el('span', { class: 'short' }, label[0]), el('b', {}, String(count))),
    slot);
}
/* The library pile wiggles when it was shuffled. The time is kept, so a redraw in between does not cut it short. */
const SHIMMY = 620, shuffledAt = {};
const shimmyAge = i => Date.now() - (shuffledAt[i] || 0);
function shimmy(i) {
  shuffledAt[i] = Date.now();
  document.querySelector(`#board .field[data-field="${i}"] .z-lib .zslot`)?.classList.add('shimmy');
  setTimeout(() => { if (shimmyAge(i) >= SHIMMY) document.querySelector(`#board .field[data-field="${i}"] .z-lib .zslot`)?.classList.remove('shimmy'); }, SHIMMY + 20);
}
/* What a card costs now (v47: extras.js costNow), as the round symbols above it in the hand and above a commander in the command zone. Lands have none.
   A changed number has a ring: green when it is cheaper, red when it is dearer. */
const MANA_ART = { W: '#eda834', U: '#1d7fd0', B: '#4b4152', R: '#e8482e', G: '#2f9a4c', C: '#8f8a86', S: '#7fb2c9' };
/* The mana symbols of a cost, as coloured circles. */
const pipList = cost => [...cost.matchAll(/\{([^}]+)\}/g)].map(([, x]) => {
  const parts = x.split('/'), cols = parts.filter(k => k !== 'P').map(k => MANA_ART[k] || '#8d8a92');
  const n = el('i', {}, parts.includes('P') ? 'Φ' : parts.length > 1 ? '' : x === 'S' ? '❄' : x);
  n.style.background = cols.length > 1 ? `linear-gradient(135deg, ${cols[0]} 50%, ${cols[1]} 50%)` : cols[0];
  if (x.length > 1) n.title = x;
  return n;
});
const nowPips = now => {
  const list = now ? pipList(now.mc) : [];
  if (now?.d) (list.find(n => /^\d+$/.test(n.textContent)) || list[0]).classList.add(now.d < 0 ? 'less' : 'more');
  return list;
};
function costPips(o, i, card = null) {
  const list = nowPips(costNow(o, i, card));
  if (!list.length) return null;
  const box = el('div', { class: 'pips', 'aria-hidden': 'true' }, ...list);
  box.style.setProperty('--n', list.length);
  return box;
}
const openOn = fn => ({ role: 'button', tabindex: '-1', onclick: fn });
function handFan(i) {
  const hand = S.zones.hand[i], n = hand.length, open = seesHand(i), turn = Math.min(4, 36 / Math.max(n, 1));
  return el('div', { class: 'fan' + (open ? ' open' : ''), data: { drop: 'hand', n } }, ...(n ? hand.map((o, at) => {
    const off = at - (n - 1) / 2;
    const node = el('div', { class: 'hcard', data: { src: 'hand', i, at } }, el('div', { class: 'hface' }, open ? cardImage(stub(o, i)) : cardBack(), open ? costPips(o, i) : null));
    if (open) node.setAttribute('aria-label', shownName(stub(o, i).faces[0]));
    node.style.setProperty('--r', `${(off * turn).toFixed(2)}deg`);
    node.style.setProperty('--y', `${(Math.abs(off * turn) * .22).toFixed(2)}px`);
    return node;
  }) : [el('span', { class: 'fanempty' }, S.zones.lib[i].length ? 'No cards in hand' : 'Tap the library to import a deck')]));
}
/* A commander in the command zone, its tax above it; an empty slot while it is out on the field. */
function commandZone(i) {
  const mine = commandersOf(i), home = mine.filter(waiting);
  const slots = home.map(c => el('div', { class: 'zpile cmdslot waiting' },
    el('div', { class: 'ztax' }, btn('−', () => bumpTax(c.id, -2), { 'aria-label': `Lower tax for ${face(c).n}` }),
      el('output', { title: 'Commander tax' }, `+${c.tax}`),
      btn('+', () => bumpTax(c.id, 2), { 'aria-label': `Raise tax for ${face(c).n}` })),
    el('div', { class: 'zslot' }, costPips(c.o, c.owner, c), stackNode(c))));
  if (!home.length) slots.push(el('div', { class: 'zpile cmdslot' }, el('small', { class: 'zlabel' }, 'Cmdr'),
    el('div', { class: 'zslot bare' }, mine.length ? el('span', { class: 'cmdout', title: 'On the field. Drag it here to send it back.' }, '★') : btn('+', () => openSearch(i, false, true), { class: 'cmdadd', 'aria-label': 'Add a commander' }))));
  return el('div', { class: 'zcmd', data: { section: 'Commander' } }, ...slots,
    mine.length && mine.length < MAX_COMMANDERS ? btn('+', () => openSearch(i, false, true), { class: 'cmdadd slim', title: 'Add a partner', 'aria-label': 'Add a second commander' }) : null);
}
function stripNode(i) {
  const lib = S.zones.lib[i], hand = S.zones.hand[i], on = uses('library');
  const top = lib.length && topShown(i) ? lib[0] : null;
  if (top && !asked.has(top)) { asked.add(top); setTimeout(() => plainArt([top]), 0); }
  const pile = (zone, label) => {
    const rec = pileTop(zone, i), key = rec && recKey(rec);
    return zpile(i, zone, label, pileTotal(zone, i), rec ? cardImage({ o: rec.o, faces: rec.faces, face: 0, pn: rec.pn }) : null,
      { ...openOn(() => pileView(zone, i)), title: ZONES[zone], 'aria-label': `${ZONES[zone]}: ${pileTotal(zone, i)}`, data: rec ? { src: zone, i, key } : {} });
  };
  return el('footer', { class: 'strip' },
    el('div', { class: 'stripleft' },
      el('div', { class: 'striptools' },
        on ? btn(S.mull[i] !== null && hand.length ? `Keep ${hand.length}?` : `Hand ${hand.length}`, () => handView(i), { class: 'zonebtn handbtn' + (S.mull[i] !== null && hand.length ? ' ask' : '') }) : null,
        el('div', { class: 'untaprow' }, btn('Untap', () => untapField(i), { class: 'untapbtn', title: 'Untap all', 'aria-label': `Untap all on ${S.fields[i].name}'s field` }), autoButton(i)),
        alertsButton(i)),
      on ? handFan(i) : el('div', { class: 'zremove', data: { drop: 'remove' } }, 'Remove')),
    on ? zpile(i, 'lib', 'Library', lib.length, lib.length ? top ? cardImage(stub(top, i)) : cardBack() : null,
      { ...openOn(() => tapLibrary(i)), title: 'Click to draw, hold to open, right-click for more', 'aria-label': `Library: ${lib.length}`, data: lib.length ? { src: 'lib', i, at: 0 } : { i } }) : null,
    pile('grave', 'Grave'), pile('exile', 'Exile'), el('div', { class: 'cmdwrap' }, manaTray(i), commandZone(i)));
}

/* ---------- the fan under the mouse ----------
   The raised card is found from where the cards lie, not from what the pointer touches: a raised card covers its neighbours. */
function fanAt(fan, x) {
  const list = [...fan.querySelectorAll('.hcard')];
  return list.findLast(n => n.getBoundingClientRect().left <= x) || list[0] || null;
}
function raise(fan, node) {
  for (const n of fan.querySelectorAll('.hcard.up')) if (n !== node) n.classList.remove('up');
  if (!node || node.classList.contains('up')) return;
  node.classList.add('up');
}
/* A mouse, or a stylus held just above the screen. */
const hovers = e => e.pointerType === 'mouse' || e.pointerType === 'pen' && !e.buttons;
function hoverFan(e) {
  if (!hovers(e)) return;
  const fan = e.target.closest?.('.fan');
  for (const f of document.querySelectorAll('.fan')) if (f !== fan && f.querySelector('.up')) raise(f, null);
  if (!fan || drag || !fan.classList.contains('open')) return;
  // Over the part that sticks out above the fan: stay with that card.
  if (e.clientY < fan.getBoundingClientRect().top && fan.querySelector('.up')) return;
  raise(fan, fanAt(fan, e.clientX));
}

/* ---------- a card in one of those places ----------
   { zone: 'hand' | 'lib' | 'grave' | 'exile', i: whose, at: place (hand, library) or key: entry (piles), o } */
function srcOf(target, x) {
  let n = target.closest('[data-src]');
  const fan = target.closest('.fan');
  if (fan && x != null) n = fan.querySelector('.hcard.up') || fanAt(fan, x);
  if (!n) return null;
  const { src: zone, i, at, key } = n.dataset, s = { zone, i: Number(i), node: n };
  if (key !== undefined) { s.key = key; s.o = findRec(zone, s.i, key)?.o; }
  else { s.at = Number(at); s.o = S.zones[zone][s.i][s.at]; }
  if (s.o === undefined) return null;
  // A hand card that shows its back keeps showing it while it is dragged.
  s.back = !!n.querySelector('.cardback');
  return s;
}
const srcThere = s => s.key !== undefined ? !!findRec(s.zone, s.i, s.key) : S.zones[s.zone][s.i][s.at] === s.o;
const srcStub = s => s.key !== undefined ? { o: s.o, n: findRec(s.zone, s.i, s.key).n, faces: findRec(s.zone, s.i, s.key).faces, face: 0, pn: findRec(s.zone, s.i, s.key).pn } : stub(s.o, s.i);
/* Moves it. dest: 'field', 'stack', 'grave', 'exile', 'hand', 'top', 'bottom', or null to take it out of a pile altogether. */
function srcMove(s, dest, opts = {}) {
  if (!srcThere(s) || dest === s.zone || dest === 'top' && s.zone === 'lib' && s.at === 0) return null;
  let made;
  if (s.key === undefined) made = zoneMove(s.i, s.zone, s.at, dest, opts);
  else {
    if (s.o === UNKNOWN.o && !['grave', 'exile', null].includes(dest)) { nope('Nobody has said which card this is. Open the pile to identify it.'); return null; }
    if (dest === 'stack' && !CardDB.info(s.o)) { nope('This card is not in the saved card list.'); return null; }
    const rec = { ...srcStub(s) }, who = S.fields[s.i].name, from = ZONES[s.zone].toLowerCase();
    const label = dest === 'stack' ? `${who} puts ${rec.n} on the stack from ${from}` : HIDDEN_DEST[dest] ? `${who}: ${rec.n} from ${from} to ${HIDDEN_DEST[dest]}` : null;
    change(() => {
      if (label) EV.quiet = true;
      takeFromPile(s.zone, s.i, s.key, 1);
      if (dest === 'field') {
        const c = newCard({ o: rec.o, n: rec.n, faces: rec.faces, token: false, pn: rec.pn }, opts.field ?? s.i);
        c.owner = s.i; c.group = newGroup(); made = c.id;
        normalize();
        if (opts.host) hostInner(c, opts.host);
        else if (c.field === s.i) joinPile(c);
      } else if (dest === 'stack') S.stack.push({ id: newStackId(), o: rec.o, n: rec.n, by: s.i, owner: s.i, kind: 'spell', fi: 0 });
      else if (dest === 'grave' || dest === 'exile') addToPile(dest, s.i, rec);
      else if (dest) putZone(dest, s.i, rec.o);
    }, label);
  }
  if (dest === 'stack') openStack();
  if (made && chooserRule(S.cards[made])) askType([made]);
  return made;
}
/* An Aura that goes straight onto something. Used inside change(). */
function hostInner(c, hostId) {
  c.host = hostId; c.order = S.nextId++; c.group = newGroup(); c.ts = S.nextId++; c.field = S.cards[hostId].field;
}
const auraCard = o => /\bAura\b/.test(CardDB.info(o)?.f[0].t || '');

/* ---------- dropping on the strip ---------- */
const DROPS = { grave: ['grave', 'Destroy'], exile: ['exile', 'Exile'], hand: ['hand', 'To hand'], remove: [null, 'Remove'] };
/* The strip part under the pointer: { zone, i (whose field), node }. */
function stripAt(n) {
  const node = n.closest('[data-drop]');
  return node ? { zone: node.dataset.drop, i: Number(node.closest('.field').dataset.field), node } : null;
}
/* The same part on the owner's own field lights up: that is where the card goes. */
const ownPart = (at, owner) => document.querySelector(`#board .field[data-field="${owner}"] [data-drop="${at.zone}"]`) || at.node;
/* The lower third of a library, of the part that shows, means the bottom. */
const libEnd = at => { const r = at.node.querySelector('.zslot').getBoundingClientRect(), low = Math.min(r.bottom, at.node.closest('.field').getBoundingClientRect().bottom); return drag.y > r.top + (low - r.top) * .67 ? 'bottom' : 'top'; };
function stripDrop(at, c) {
  let [dest, label] = at.zone === 'lib' ? (d => [d, `To ${HIDDEN_DEST[d]}`])(libEnd(at)) : DROPS[at.zone];
  const list = drag.ids.map(id => S.cards[id]);
  if (list.every(waiting)) return { kind: 'none', node: at.node, label: '' };
  const only = list.length === 1;
  if (only && c.commander) label = 'To command zone';
  const owners = new Set(list.map(x => x.owner));
  if (dest !== null && !(only && c.commander) && (owners.size > 1 || !owners.has(at.i))) label += owners.size > 1 ? ' (each to its owner)' : ` (${S.fields[c.owner].name})`;
  return { kind: 'bin', node: dest === null ? at.node : ownPart(at, c.owner), dest, label, word: DROPS[at.zone]?.[1] };
}
/* Where a card dragged out of a hand, library or pile would go. */
function srcTarget(s) {
  for (const n of document.elementsFromPoint(drag.x, drag.y)) {
    const at = stripAt(n);
    if (at) {
      if (at.zone === 'hand' && s.zone === 'hand') {
        if (at.i !== s.i) return null;
        const list = [...at.node.querySelectorAll('.hcard')], k = list.findIndex(q => { const r = q.getBoundingClientRect(); return drag.x < r.left + r.width / 2; });
        const to = k < 0 ? list.length : k, r = (list[to] || list.at(-1)).getBoundingClientRect(), box = at.node.getBoundingClientRect();
        return { kind: 'sort', node: at.node, to, label: '', line: { x: list[to] ? r.left - 2 : Math.min(box.right - 4, r.left + at.node.querySelector('.hface').offsetWidth + 2), y: box.top, h: box.height } };
      }
      if (at.zone === s.zone && !(s.zone === 'lib' && libEnd(at) === 'bottom')) return null;
      if (at.zone === 'remove' && s.key === undefined) return null;
      const dest = at.zone === 'lib' ? libEnd(at) : at.zone === 'remove' ? null : at.zone;
      const label = dest === 'grave' ? s.zone === 'hand' ? 'Discard' : 'To graveyard' : dest === 'exile' ? 'Exile' : dest === null ? 'Remove' : `To ${HIDDEN_DEST[dest]}`;
      return { kind: 'src', node: dest === null ? at.node : ownPart(at, s.i), dest, label: label + (at.i !== s.i && dest !== null ? ` (${S.fields[s.i].name})` : '') };
    }
    const card = n.closest('#board .card');
    if (card && auraCard(s.o) && !s.back) {
      const t = S.cards[rootHost(card.dataset.id)];
      if (t && !isEmblem(t) && !waiting(t)) return { kind: 'src', node: document.querySelector(`#board .card[data-id="${t.id}"]`) || card, dest: 'field', host: t.id, field: t.field, label: `Attach to ${face(t).n}` };
    }
    if (n.closest('.zcmd')) return null;
    const place = n.closest('.drop, #board .field');
    if (place) {
      const f = Number(place.dataset.field);
      return { kind: 'src', node: place, dest: 'field', field: f, label: f === s.i ? 'To the field' : `To ${S.fields[f].name}'s field` };
    }
    if (n.closest('#dock')) return null;
  }
  return null;
}
function dropSrc(s, t) {
  if (!srcThere(s)) return;
  if (t.kind === 'sort') {
    // Only how the hand is held: not an Undo step.
    const hand = S.zones.hand[s.i], [o] = hand.splice(s.at, 1);
    hand.splice(t.to > s.at ? t.to - 1 : t.to, 0, o);
    persist(); render();
    motionSort(s.i, t.to > s.at ? t.to - 1 : t.to);
  } else srcMove(s, t.dest, { ...(t.field === undefined ? {} : { field: t.field }), ...(t.host ? { host: t.host } : {}) });
}

/* A quick tap draws; holding opens the library window (holdLibrary in app.js). An empty library opens at once, to import a deck. */
function tapLibrary(i) {
  if (attaching || exiling) return;
  if (S.zones.lib[i].length) drawCards(i, 1); else libraryView(i);
}
/* What a tap on it opens. */
function openSrc(s) {
  if (!srcThere(s)) return;
  if (s.node.matches('.pilecard, .lvname, .lvpic')) { swallowClick = false; s.node.click(); }
  else if (s.zone === 'hand') s.back ? handView(s.i) : zoneCard(s.i, 'hand', s.at, closeOverlay);
  else if (s.zone === 'lib') tapLibrary(s.i);
  else pileView(s.zone, s.i);
}

/* ---------- right-click menus ---------- */
const inMenu = fn => () => { closeCtx(); fn(); };
function menuAt(x, y, title, ...buttons) {
  closeCtx();
  ctx = placeMenu(x, y, title, buttons.filter(Boolean));
}
function libraryMenu(i, x, y) {
  const n = S.zones.lib[i].length, name = S.fields[i].name, item = (label, fn, props) => btn(label, inMenu(fn), props);
  if (!n) return menuAt(x, y, `${name}: library`, item('Import a deck…', () => importDialog(i), { class: 'add' }));
  menuAt(x, y, `${name}: library (${n})`,
    item('Draw a card', () => drawCards(i, 1), { class: 'add' }),
    item('Draw X…', () => { const many = howMany(n, 2); dialog(`Draw: ${name}`, many.node, btn('Draw', () => { closeOverlay(); drawCards(i, many.value()); }, { class: 'add' })); }),
    item('Look at top X…', () => topDialog(i)),
    item('Move top X…', () => topMoveDialog(i)),
    item('View library', () => searchLibrary(i)),
    item('Shuffle', () => shuffleLibrary(i)),
    item('Random card', () => { const at = rand(S.zones.lib[i].length); plainArt([S.zones.lib[i][at]]); zoneCard(i, 'lib', at, closeOverlay); }),
    btn(`${topShown(i) ? '✓ ' : ''}Play with top revealed`, inMenu(() => { S.opts.topUp = { ...S.opts.topUp, [i]: !topShown(i) }; persist(); render(); }), { 'aria-pressed': String(topShown(i)) }),
    item('Move all to…', () => dialog(`Move all ${n} cards: ${name}`, ...topButtons(i, () => n))),
    item('Import another deck…', () => importDialog(i)));
}
function topMoveDialog(i) {
  const many = howMany(S.zones.lib[i].length, 1);
  dialog(`Move the top cards: ${S.fields[i].name}`, many.node, ...topButtons(i, many.value, true));
}
function topButtons(i, amount, bottom = false) {
  const move = (word, put) => () => {
    const k = Math.min(amount(), S.zones.lib[i].length);
    closeOverlay();
    change(() => { EV.quiet = true; put(S.zones.lib[i].splice(0, k)); }, `${S.fields[i].name}: top ${k} to ${word}`);
    toast(`Top ${k} to ${word}`);
  };
  return [btn('To graveyard', move('graveyard', l => l.forEach(o => bury('grave', i, stub(o, i)))), { class: 'danger' }),
    btn('To exile', move('exile', l => l.forEach(o => addToPile('exile', i, stub(o, i)))), { class: 'exilebtn' }),
    btn('To hand', move('hand', l => { S.zones.hand[i].push(...l); plainArt(l); }), { class: 'zonebtn' }),
    bottom ? btn('To library bottom', move('library bottom', l => S.zones.lib[i].push(...l)), { class: 'zonebtn' }) : null,
    bottom ? btn('To library bottom, random order', move('library bottom', l => S.zones.lib[i].push(...shuffled(l))), { class: 'zonebtn' }) : null].filter(Boolean);
}
function handMenu(s, x, y) {
  const go = (dest, opts) => inMenu(() => srcMove(s, dest, opts));
  menuAt(x, y, shownName(stub(s.o, s.i).faces[0]), btn('Open', inMenu(() => zoneCard(s.i, 'hand', s.at, closeOverlay))),
    btn('To field', go('field'), { class: 'add' }), btn('To field, tapped', go('field', { tapped: true })),
    uses('stack') ? btn('To the stack', go('stack'), { class: 'stackbtn' }) : null,
    btn('Discard', go('grave'), { class: 'danger' }), btn('Exile', go('exile'), { class: 'exilebtn' }),
    btn('Library top', go('top'), { class: 'zonebtn' }), btn('Library bottom', go('bottom'), { class: 'zonebtn' }));
}
/* A right-click on a card in a library window: the choices of its enlarged card (v23). back(dest) reopens the window. */
function libCardMenu(i, at, x, y, back) {
  const o = S.zones.lib[i][at];
  if (o === undefined) return;
  const s = stub(o, i);
  const go = (dest, opts) => inMenu(() => {
    const made = zoneMove(i, 'lib', at, dest, opts);
    if (made && chooserRule(S.cards[made])) askType([made], { then: () => back(dest) });
    else back(dest);
  });
  menuAt(x, y, s.n, btn('Open', inMenu(() => zoneCard(i, 'lib', at, back))),
    btn('To field', go('field'), { class: 'add' }), btn('To field, tapped', go('field', { tapped: true })),
    S.players > 1 ? btn('To another field…', inMenu(() => layerDialog(() => back(), `${s.n}: which field?`, fieldChoices(i, f => go('field', { field: f })())))) : null,
    uses('stack') ? btn('To the stack', go('stack'), { class: 'stackbtn' }) : null,
    btn('To hand', go('hand'), { class: 'zonebtn' }), btn('To graveyard', go('grave'), { class: 'danger' }), btn('Exile', go('exile'), { class: 'exilebtn' }),
    btn('Library top', go('top'), { class: 'zonebtn' }), btn('Library bottom', go('bottom'), { class: 'zonebtn' }));
}
/* The list view's ⋮ on a graveyard or exile card (v27): the choices of its enlarged card. After a move the pile window
   comes back (pileFromList). */
function pileMenu(zone, owner, key, x, y) {
  const rec = findRec(zone, owner, key);
  if (!rec) return;
  const other = zone === 'grave' ? 'exile' : 'grave', unknown = rec.o === UNKNOWN.o;
  const go = fn => inMenu(() => { pileFromList = true; fn(); });
  menuAt(x, y, rec.pn || rec.n, btn('Open', inMenu(() => pileCard(zone, owner, key))),
    unknown ? btn('Identify…', go(() => identifyPile(zone, owner, key)), { class: 'add' }) : btn('Return to field…', go(() => returnDialog(zone, owner, key)), { class: 'add' }),
    btn(`Move to ${ZONES[other].toLowerCase()}`, go(() => movePile(zone, owner, key, other)), { class: other === 'exile' ? 'exilebtn' : 'danger' }),
    ...(uses('library') && !unknown ? [['hand', 'To hand'], ['top', 'Library top'], ['bottom', 'Library bottom']].map(([dest, label]) =>
      btn(label, go(() => pileToZone(zone, owner, key, dest)), { class: 'zonebtn' })) : []));
}
/* True when the right-click was on the strip. */
function stripMenu(e) {
  const node = e.target.closest('#board .strip');
  if (!node) return false;
  const i = Number(node.closest('.field').dataset.field), at = e.target.closest('[data-drop]')?.dataset.drop;
  if (at === 'lib') libraryMenu(i, e.clientX, e.clientY);
  else if (at === 'hand') {
    const s = seesHand(i) ? srcOf(e.target, e.clientX) : null;
    if (s) handMenu(s, e.clientX, e.clientY); else closeCtx();
  } else if (at === 'grave' || at === 'exile') { closeCtx(); pileView(at, i); }
  else return false;   // a waiting commander has the ordinary card menu
  return true;
}
function moreMenu(i, node) {
  const r = node.getBoundingClientRect(), f = S.fields[i];
  const phasing = phaseable(i), allOut = phasing.length > 0 && phasing.every(c => c.phased);
  // v35: the field-wide buttons that used to sit in the header live here; Destroy and Exile last, under a line.
  menuAt(r.left, r.bottom + 4, f.name,
    quickLevel >= 1 ? null : btn('Counters…', inMenu(() => counterDialog({ field: i })), { class: 'mcounters' }),
    quickLevel >= 1 ? null : btn('Boost all creatures…', inMenu(() => fieldBoost(i)), { class: 'mboost', 'aria-label': 'Boost all creatures until end of turn' }),
    btn(S.monarch === i ? 'Not the monarch' : 'Become the monarch', inMenu(() => setMonarch(i, S.monarch !== i)), { class: 'mmonarch' }),
    btn('+ Emblem', inMenu(() => openSearch(i, 'emblem')), { class: 'emblembtn' }),
    btn(allOut ? 'Phase all in' : 'Phase all out', inMenu(() => phaseField(i)), { class: 'phasebtn', 'aria-label': allOut ? 'Phase everything in' : 'Phase everything out' }),
    btn('Rename…', inMenu(() => rename(i)), { class: 'mrename' }),
    ...outButtons(i),
    quickLevel >= 2 ? null : el('hr', { class: 'menusep' }),
    quickLevel >= 2 ? null : btn('Destroy…', inMenu(() => destroyDialog([i], f.name)), { class: 'mdestroy' }),
    quickLevel >= 2 ? null : btn('Exile…', inMenu(() => destroyDialog([i], f.name, 'exile')), { class: 'mexile' }));
}

/* ---------- keys ----------
   Over a card in a visible hand, or on top of a graveyard or exile pile. True when the key did something there. */
const ZONE_KEYS = { g: 'grave', e: 'exile', h: 'hand', l: 'top', b: 'bottom', k: 'stack' };
function zoneKey(name) {
  if (!Object.hasOwn(ZONE_KEYS, name) || !mouseAt) return false;
  if (name === 'k' ? !uses('stack') : ['h', 'l', 'b'].includes(name) && !uses('library')) return false;
  const under = document.elementFromPoint(mouseAt.x, mouseAt.y), strip = under?.closest('#board .strip');
  if (!strip) return false;
  const card = under.closest('.card');
  if (card) {
    const c = S.cards[card.dataset.id];
    if (name !== 'k' || !c || !waiting(c)) return false;
    castCommander(c.id);
    return true;
  }
  const s = srcOf(under, mouseAt.x);
  // A card nobody can see is not moved by a key: the library only with its top card revealed.
  if (!s || s.back) return false;
  srcMove(s, ZONE_KEYS[name]);
  return true;
}

/* ---------- the halo ----------
   Cards with a reminder for the step that is going on. With the phase tracker on it follows the steps. Without it there are these moments:
   the turn starts (upkeep, until its reminders were looked at), another chip is opened, and the end step reminders are shown. */
let DUE = null;   // { seq, key, ids }: only used while the phase tracker is off
function dueIds() {
  const live = key => new Set(phaseItems(key).flatMap(x => x.ids));
  if (uses('phases')) return new Set(stepItems(stepNow()).flatMap(x => x.ids));
  if (!DUE || DUE.seq !== S.seq) return new Set();
  if (DUE.key !== 'u') return live(DUE.key);
  // Upkeep: what was there as the turn began. A card played later in the turn missed it.
  return phaseDone('u') ? new Set() : new Set([...live('u')].filter(id => DUE.ids.has(id)));
}
function setDue(key) { DUE = { seq: S.seq, key, ids: new Set(key === 'u' ? phaseItems('u').flatMap(x => x.ids) : []) }; paintDue(); }
function paintDue() {
  const due = mayRemind() ? dueIds() : new Set();
  for (const n of document.querySelectorAll('#board .card')) n.classList.toggle('due', due.size > 0 && (tileIds(n) || [n.dataset.id]).some(id => due.has(id)));
}

/* ---------- start ---------- */
function initStrip() {
  document.addEventListener('pointermove', hoverFan);
  const lower = () => document.querySelectorAll('.hcard.up').forEach(n => n.classList.remove('up'));
  document.documentElement.addEventListener('pointerleave', lower);
  document.addEventListener('pointerout', e => { if (e.pointerType === 'pen' && !e.relatedTarget) lower(); });
  $('#board').addEventListener('click', e => {
    const fan = e.target.closest('.fan');
    if (!fan) return;
    const i = Number(fan.closest('.field').dataset.field);
    if (!seesHand(i) || !S.zones.hand[i].length) return handView(i);
    const s = srcOf(e.target, e.clientX);
    if (s) zoneCard(i, 'hand', s.at, closeOverlay);
  });
}
