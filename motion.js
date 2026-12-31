/* Battlefield tracker, movement (v57): cards that fly to the piles, out of a hand, library, graveyard or exile, drawn cards, cards that turn over,
   and claw marks on cards that were dealt combat damage.
   Looks only: the game changes at once, as always, and nothing here is in a saved game or in Undo. render() (app.js) calls motionLook() before it draws
   and motionGo() after: the board as it was drawn last is compared with the board now, so every way to move a card is seen (button, menu, key, drag, and in
   PlayCommander another device). Each flight is a picture on a layer over the board (#fly); the real card is hidden until it lands, and a pile keeps its old
   number and top card. Another board (Undo, a new game) stops everything.
   Loaded before app.js: nothing here may run before render() does. */
'use strict';
const FLY_MS = 700, LAND_MS = 600, DRAW_MS = 500, TURN_MS = 500;   // one card: to a pile, out of a hand or pile, drawn, turned over
const FLY_GAP = 70, DRAW_GAP = 130, FLY_SPREAD = 600;              // between two cards that leave together; the last one leaves after FLY_SPREAD at the latest
const FLY_MOST = 40, SHIFT_MS = 300, DROP_MS = 900;
const RISE = .575, BIG = 1.25;                                     // a drawn card at its highest: so many card heights above its place, and so much larger
let DRAWN = null;                  // what the board showed at the last drawing (motionNow)
let motionDrop = null;             // where a card was let go: { x, y, ids or src, t }
let motionWait = 0;                // PlayCommander: how long half a move waits for its other half, which another device sends
let motionHalf = [];               // those halves
let flyRaf = 0;
const flights = new Set(), heldPiles = new Map(), handShifts = new Map();
const flyStill = matchMedia('(prefers-reduced-motion: reduce)');
const clamp01 = v => Math.max(0, Math.min(1, v));
const flyEase = t => t < .5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2;
/* Which side of a double-faced card shows in a hand or on a pile. PlayCommander can turn them there (flip.js). */
function motionSide(zone, i, id) { return 0; }
/* Cards exiled face down that are in no pile, and players whose next change is no movement because they pressed Undo. Both only in PlayCommander. */
function motionFaceDown(i) { return 0; }
const motionQuiet = new Set();

/* ---------- what moved ---------- */
const ownO = c => c.hid?.o ?? (c.fd ? UNKNOWN.o : c.orig?.o ?? c.o);   // what the card is once it has left the field
function motionNow() {
  const cards = new Map(), left = new Map();
  for (const c of Object.values(S.cards)) cards.set(c.id, { o: ownO(c), mark: c.o, owner: c.owner, field: c.field, token: !!c.token, home: waiting(c), face: c.fd ? 'fd' : c.face });
  const who = [...Array(S.players).keys()];
  for (const i of who) for (const d of didList(i)) if (d.v === 'left' && d.k) left.set(`${d.o}|${d.d}|${d.q}`, (left.get(`${d.o}|${d.d}|${d.q}`) || 0) + d.c);
  const pile = (zone, i) => { const top = pileTop(zone, i), n = new Map(); for (const r of S.piles[zone][i]) n.set(r.o, (n.get(r.o) || 0) + r.count); if (zone === 'exile') n.set(null, motionFaceDown(i)); return { n, top: top && { o: top.o, key: recKey(top), side: motionSide(zone, i, recKey(top)) } }; };
  return { board: S, players: S.players, cards, left, hand: who.map(i => [...S.zones.hand[i]]), lib: who.map(i => [...S.zones.lib[i]]), mull: who.map(i => S.mull[i] ?? null),
    side: who.map(i => S.zones.hand[i].map(o => motionSide('hand', i, o))), grave: who.map(i => pile('grave', i)), exile: who.map(i => pile('exile', i)) };
}
/* A hand or library whose cards this device does not know (PlayCommander: 'x') is only counted. */
const unknownIn = list => list.some(o => o === 'x');
const tallyOf = list => list instanceof Map ? list : list.reduce((m, o) => m.set(o, (m.get(o) || 0) + 1), new Map());
function zoneDiff(was, now) {   // [[oracle id or null, n]], n > 0: came in
  if (!(was instanceof Map) && (unknownIn(was) || unknownIn(now))) return was.length === now.length ? [] : [[null, now.length - was.length]];
  const a = tallyOf(was), b = tallyOf(now), out = [];
  for (const o of new Set([...a.keys(), ...b.keys()])) { const n = (b.get(o) || 0) - (a.get(o) || 0); if (n) out.push([o, n]); }
  return out;
}
/* Where each card of the old hand is in the new one (-1: gone), first come first served. */
function handMap(was, now) {
  if (unknownIn(was) || unknownIn(now)) return was.map((_, at) => at < now.length ? at : -1);
  const used = new Set();
  return was.map(o => { const at = now.findIndex((x, k) => x === o && !used.has(k)); if (at >= 0) used.add(at); return at; });
}
const motionOn = () => !flyStill.matches && !document.hidden && !!$('#board').offsetParent;
const flyField = i => document.querySelector(`#board .field[data-field="${i}"]`);
const slotAt = (zone, i) => flyField(i)?.querySelector(`.z-${zone} .zslot`);
const zoneList = m => m === 'grave' || m === 'exile';

/* Before the board is drawn again: what moved, and where it was. */
function motionLook() {
  const was = DRAWN, now = DRAWN = motionNow();
  const quiet = new Set(motionQuiet); motionQuiet.clear();
  if (!was || was.board !== S || was.players !== S.players) { motionStop(); return null; }
  const go = { out: [], in: [], turn: [], hands: [] };
  // The cards on the field and in the command zone.
  for (const [id, c] of was.cards) {
    const x = now.cards.get(id);
    if (c.home) continue;
    if (!x) {
      if (!c.token) { go.out.push({ from: 'field', id, owner: c.owner, o: c.o }); continue; }
      // A token goes nowhere: the record of the turn says what happened to it.
      const to = ['grave', 'exile'].find(d => (now.left.get(`${c.mark}|${d}|${S.seq}`) || 0) > (was.left.get(`${c.mark}|${d}|${S.seq}`) || 0));
      if (to) go.out.push({ from: 'field', id, owner: c.owner, o: null, token: to });
    } else if (x.home) go.out.push({ from: 'field', id, owner: x.owner, o: null, cmd: id });
    else if (x.face !== c.face && x.face !== 'fd' && c.face !== 'fd') go.turn.push({ id });
  }
  for (const [id, c] of now.cards) if (!was.cards.has(id) && !c.token && !c.home) go.in.push({ to: 'field', id, owner: c.owner, o: c.o });
  for (let i = 0; i < S.players; i++) {
    const fresh = now.mull[i] !== was.mull[i] && now.mull[i] !== null && now.hand[i].length > 0;   // a whole new hand
    if (fresh) now.hand[i].forEach((o, at) => { go.in.push({ to: 'hand', owner: i, o: null, at }); go.out.push({ from: 'lib', owner: i, o: null }); });
    else for (const zone of ['hand', 'lib', 'grave', 'exile']) {
      const old = zoneList(zone) ? was[zone][i].n : was[zone][i], cur = zoneList(zone) ? now[zone][i].n : now[zone][i];
      const spent = new Set();
      for (const [o, n] of zoneDiff(old, cur)) for (let k = 0; k < Math.min(Math.abs(n), FLY_MOST); k++) {
        if (n < 0) {
          let at = null;
          if (zone === 'hand') { at = o === null ? was.hand[i].length - 1 - k : was.hand[i].findIndex((x, q) => x === o && !spent.has(q)); spent.add(at); }
          go.out.push({ from: zone, owner: i, o, at });
        } else {
          let at = null;
          if (zone === 'hand') { at = o === null ? cur.length - n + k : cur.findLastIndex((x, q) => x === o && !spent.has(q)); spent.add(at); }
          go.in.push({ to: zone, owner: i, o, at });
        }
      }
    }
    if (fresh) handShifts.delete(i);
    else if (was.hand[i].length !== now.hand[i].length || was.hand[i].some((o, at) => o !== now.hand[i][at])) go.hands.push({ i, map: handMap(was.hand[i], now.hand[i]) });
    else was.side[i].forEach((s, at) => { if (s !== now.side[i][at]) go.turn.push({ hand: i, at }); });
    for (const zone of ['grave', 'exile']) { const a = was[zone][i].top, b = now[zone][i].top; if (a && b && a.key === b.key && a.side !== b.side) go.turn.push({ pile: zone, owner: i }); }
  }
  if (quiet.size) {
    const calm = x => !quiet.has(x.owner) && !(x.id && quiet.has((was.cards.get(x.id) || now.cards.get(x.id))?.field));
    go.out = go.out.filter(calm); go.in = go.in.filter(calm); motionHalf = [];   // also a card of a third player that this Undo took off a field
    for (const x of [...flights]) if (quiet.has(x.owner)) { x.stop(); landed(x); }
  }
  if (!go.out.length && !go.in.length && !go.turn.length && !go.hands.length) return null;
  if (!motionOn()) { motionStop(); return null; }
  go.in.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  for (const x of go.out) x.spot = spotBefore(x);
  for (const x of go.turn) x.spot = x.id ? cardSpot(x.id) : x.pile ? slotSpot(x.pile, x.owner) : handSpot(x.hand, x.at);
  for (const h of go.hands) h.x = [...flyField(h.i)?.querySelectorAll('.hcard') || []].map(n => n.getBoundingClientRect().left);
  go.piles = new Map();
  for (let i = 0; i < S.players; i++) for (const zone of ['grave', 'exile']) { const slot = slotAt(zone, i); if (slot) go.piles.set(zone + i, pileArt(slot)); }
  return go;
}

/* ---------- where things are on the screen: { x, y: the middle, w: upright width, rot, art, field, … } ---------- */
/* A tab shows only a part of its card. PlayCommander's fan has another part (fan.js). */
function tabShape(n) {
  const r = n.getBoundingClientRect(), w = parseFloat(getComputedStyle(n.closest('.stack')).getPropertyValue('--cw')) || n.closest('.stack').querySelector('.host .art').offsetWidth;
  return { x: r.right - w / 2, y: r.top + w * .698, w, rot: 0, tab: { w: r.width, h: r.height, left: false } };
}
function nodeSpot(n) {
  const art = n.querySelector('.turn > .art') || n.querySelector('.art'), field = n.closest('.field');
  if (!art || !field) return null;
  if (n.classList.contains('tab')) return { ...tabShape(n), art, field, node: n };
  const c = S.cards[n.dataset.id], tile = !!n.closest('.compact'), r = art.getBoundingClientRect(), turned = !!n.closest('.card.tapped') && !tile && r.width > r.height;
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: turned ? r.height : r.width, rot: turned ? 90 : 0, tab: null, art, field, node: tile ? null : n };
}
const boardNodes = () => { const m = new Map(); for (const n of document.querySelectorAll('#board .card')) for (const id of tileIds(n) || [n.dataset.id]) m.set(id, n); return m; };
let nodesNow = null;   // boardNodes() for the drawing that is going on
const cardNow = id => { nodesNow ||= boardNodes(); const n = nodesNow.get(id); return n?.isConnected ? n : null; };
/* On a field that was scrolled away from the card: at the edge where it went out of sight. */
function inSight(s) {
  const body = s?.node?.closest('.body') || s?.art.closest('.body');
  if (!body) return s;
  const r = body.getBoundingClientRect(), y = Math.max(r.top, Math.min(r.bottom, s.y));
  return y === s.y ? s : { ...s, y };
}
const cardSpot = id => { const n = cardNow(id); return n ? inSight(nodeSpot(n)) : null; };
function slotSpot(zone, i) {
  const n = slotAt(zone, i);
  if (!n) return null;
  const r = n.getBoundingClientRect();
  return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2, w: n.offsetWidth, rot: 0, tab: null, art: n.querySelector(':scope > .art:not(.heldart)'), field: n.closest('.field'), node: null } : null;
}
function handSpot(i, at) {
  const card = flyField(i)?.querySelectorAll('.hcard')[at], n = card?.querySelector('.hface');
  if (!n) return null;
  const r = n.getBoundingClientRect(), base = card.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: n.offsetWidth, rot: parseFloat(card.style.getPropertyValue('--r')) || 0, tab: null, art: n.querySelector(':scope > .art'), field: n.closest('.field'), node: n, base: base.top + base.height / 2 };
}
const pileArt = slot => slot.querySelector(':scope > .heldart') || slot.querySelector(':scope > .art');
function spotBefore(x) {
  let s = x.from === 'field' ? cardSpot(x.id) : x.from === 'hand' ? handSpot(x.owner, x.at) : slotSpot(x.from, x.owner);
  if (s) s = { ...s, back: !!s.art?.classList.contains('cardback') || x.from === 'exile' && x.o === null, edge: x.from === 'field' ? null : s.field.getBoundingClientRect().bottom, on: s.field.dataset.field, dropped: false };
  // A card this device let go of starts there, at the size it had under the finger.
  const d = motionDrop && performance.now() - motionDrop.t < DROP_MS ? motionDrop : null;
  if (d && (d.src ? d.src.zone === x.from && d.src.i === x.owner && (x.o === null || d.src.o === x.o) : x.from === 'field' && d.ids.includes(x.id))) {
    s = { art: null, tab: null, on: null, back: false, field: null, ...s, x: d.x, y: d.y, w: 90, rot: 0, edge: null, dropped: true };
    if (d.src) motionDrop = null;
  }
  // Still on its way to the pile it now leaves (Blink): it turns round where it is.
  const f = zoneList(x.from) && [...flights].find(q => q.to === x.from && q.owner === x.owner && q.o === x.o && q.at);
  if (f) { s = { ...s, art: f.first, x: f.at.x, y: f.at.y, w: f.at.w, rot: 0, edge: null, back: false }; f.stop(); }
  return s;
}
function spotNow(x) {
  if (x.id) return cardSpot(x.id);
  return x.to === 'hand' ? handSpot(x.owner, x.at_) : slotSpot(x.to, x.owner);
}

/* ---------- after the board is drawn: the flights ---------- */
const samePlace = (a, b) => a.owner === b.owner;
function motionPairs(go) {
  const now = performance.now(), pairs = [];
  motionHalf = motionHalf.filter(h => now - h.t < motionWait);
  const outs = [...motionHalf.filter(h => h.from), ...go.out], ins = [...motionHalf.filter(h => h.to), ...go.in], used = new Set();
  const rank = { field: 0, hand: 1, grave: 2, exile: 3, lib: 4 };
  outs.sort((a, b) => rank[a.from] - rank[b.from]);
  const pair = (a, b) => { used.add(a); used.add(b); pairs.push([a, b]); };
  for (const a of outs) if (a.token) pair(a, { to: a.token, owner: a.owner, token: true }); else if (a.cmd) pair(a, { to: 'cmd', id: a.cmd, owner: a.owner });
  for (const exact of [true, false]) for (const b of ins) {
    if (used.has(b)) continue;
    // Exiled face down is always out of a library: anything else is an Undo.
    const a = outs.find(q => !used.has(q) && samePlace(q, b) && q.from !== b.to && (!(zoneList(b.to) && b.o === null) || q.from === 'lib') && (exact ? q.o !== null && q.o === b.o : q.o === null || b.o === null));
    if (a) pair(a, b);
  }
  motionHalf = motionWait ? [...outs, ...ins].filter(h => !used.has(h) && !h.token && !h.cmd).slice(-60).map(h => ({ ...h, t: h.t ?? now })) : [];
  const order = new Map([...go.in, ...ins].map((x, k) => [x, k]));
  return pairs.sort(([, a], [, b]) => (order.get(a) ?? -1) - (order.get(b) ?? -1));
}
// A picture that does not load leaves the text card under it, as on the real card.
const copyArt = n => { const c = n.cloneNode(true); c.classList.remove('heldart'); c.style.display = c.style.visibility = ''; c.querySelectorAll('.slash').forEach(q => q.remove()); c.querySelectorAll('img').forEach(q => { q.onerror = () => q.remove(); }); return c; };
/* The back of a card as it lies in that player's library or hand (PlayCommander: with their sleeves). */
const backOf = i => { const n = flyField(i)?.querySelector('.strip .cardback:not(.heldart)'); return n ? copyArt(n) : cardBack(); };
const stubArt = (o, i) => o && o !== 'x' && o !== UNKNOWN.o ? cardImage(stub(o, i)) : null;
function frontOf(a, b, to) {
  const shown = s => s?.art && !s.art.classList.contains('cardback') ? copyArt(s.art) : null;
  if (b.id && b.to === 'field') return shown(to);
  if (a.from === 'field') return shown(a.spot);
  if (zoneList(b.to) && b.o === null) return null;   // exiled face down
  if (zoneList(b.to)) { const r = S.piles[b.to][b.owner].find(q => q.o === (b.o ?? a.o)); return r ? cardImage({ o: r.o, n: r.n, faces: r.faces, face: 0, pn: r.pn }) : null; }
  if (b.to === 'hand' && shown(to)) return shown(to);
  return a.from !== 'hand' || !a.spot?.back ? stubArt(a.o ?? b.o, b.owner) : null;
}
function motionGo(go) {
  nodesNow = null;
  if (go) {
    for (const h of go.hands) {
      for (const f of flights) if (f.to === 'hand' && f.owner === h.i && f.at_ !== undefined) { const at = h.map[f.at_]; if (at >= 0) f.at_ = at; else f.stop(); }
      shiftHand(h);
    }
    const pairs = motionPairs(go).slice(0, FLY_MOST), many = {};
    for (const [a, b] of pairs) { const k = a.from === 'lib' && b.to === 'hand' ? 'draw' : 'fly'; many[k] = (many[k] || 0) + 1; }
    const n = {};
    for (const [a, b] of pairs) {
      const draw = a.from === 'lib' && b.to === 'hand' && !a.spot?.dropped, k = draw ? 'draw' : 'fly';
      const gap = Math.min(draw ? DRAW_GAP : FLY_GAP, (draw ? 1300 : FLY_SPREAD) / Math.max(1, many[k] - 1));
      const x = { ...b, at: null, at_: b.at ?? undefined, o: b.o ?? a.o, kind: draw ? 'draw' : b.to === 'field' ? 'land' : 'fly', delay: (n[k] || 0) * gap };
      if (startFlight(x, a, b, go)) n[k] = (n[k] || 0) + 1;
    }
    for (const x of go.turn) startTurn(x);
  }
  paintMotion();
}
function startFlight(x, a, b, go) {
  const from = a.spot, to = spotNow(x);
  if (!from || !to) return false;
  const hidden = zone => zone === 'lib' || zone === 'hand' && !seesHand(b.owner);
  // Never shown to who may not see it: from one hidden place to another it stays a back.
  const front = hidden(b.to) && from.back ? null : frontOf(a, b, to), back = from.back || hidden(b.to) ? backOf(b.owner) : null;
  x.first = from.back ? back : front; x.second = hidden(b.to) ? back : front;
  if (!x.first && !x.second) return false;
  x.first ||= x.second; x.second ||= x.first;
  x.from = from; x.dest = to;
  x.own = from.on !== null && from.on === to.field.dataset.field;
  x.ms = x.kind === 'draw' ? DRAW_MS : (x.kind === 'land' ? LAND_MS : FLY_MS) * (from.dropped ? Math.min(1, Math.max(.55, Math.hypot(to.x - from.x, to.y - from.y) / 260)) : 1);
  // The pile keeps what it showed. A card that was there before this device heard where it came from (another device) stays there.
  x.waiting = zoneList(b.to) && !b.token && !b.t;
  if (x.waiting && !heldPiles.has(b.to + b.owner)) heldPiles.set(b.to + b.owner, { art: go.piles.get(b.to + b.owner) || null });
  // Waiting for its turn it stays in sight on the field and under the finger; on a pile, in a hand it is not there any more.
  x.early = a.from === 'field' || from.dropped;
  return launch(x);
}
/* The same card, turned over where it is. In a hand it rises first, as high as a drawn card and no higher. */
function startTurn(t) {
  const x = t.id ? { id: t.id, to: 'field' } : t.pile ? { to: t.pile, owner: t.owner } : { to: 'hand', owner: t.hand, at_: t.at }, to = spotNow(x);
  if (!t.spot?.art || !to?.art || t.spot.art.classList.contains('cardback') || to.art.classList.contains('cardback') || to.tab) return;
  for (const f of [...flights]) if (f.kind === 'turn' && f.to === x.to && f.id === x.id && f.owner === x.owner && f.at_ === x.at_) f.stop();
  Object.assign(x, { kind: 'turn', from: { ...t.spot, edge: t.id ? null : t.spot.field.getBoundingClientRect().bottom }, dest: to, first: copyArt(t.spot.art), second: copyArt(to.art), own: true, ms: TURN_MS, delay: 0, early: true, hide: t.pile ? to.art : null });
  launch(x);
}
function launch(x) {
  x.box = el('div', { class: 'flyer' }, x.first, x.second === x.first ? null : x.second);
  x.t0 = performance.now() + x.delay;
  // On its own field a card is cut off at that field's lower edge, as hands and piles are.
  x.frame = x.own ? el('div', { class: 'flyfield' }, x.box) : x.box;
  $('#fly').append(x.frame);
  flights.add(x);
  x.stop = () => { x.frame.remove(); flights.delete(x); if (x.node) x.node.style.visibility = ''; };
  flyRaf ||= requestAnimationFrame(flyFrame);
  return true;
}

/* ---------- one frame ---------- */
/* The path, after the user's drawing: first down out of the row, then across, then down into the pile. When there is little height
   between card and pile, it goes up a little first and comes down onto the pile. */
const bezier = (a, p1, p2, b) => t => { const u = 1 - t, k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]; return { x: k[0] * a.x + k[1] * p1.x + k[2] * p2.x + k[3] * b.x, y: k[0] * a.y + k[1] * p1.y + k[2] * p2.y + k[3] * b.y }; };
function flyPath(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, down = Math.max(dy, 0), lift = Math.max(0, Math.abs(dx) * .32 - down * .5);
  return bezier(a, { x: a.x + dx * .04, y: a.y + (dy > 0 ? dy * .48 : dy * .3) - lift }, { x: b.x - dx * .1, y: a.y + (dy > 0 ? dy * .34 : dy * 1.12) - lift }, b);
}
/* Up to a place on the field: the same backwards. Never above its place, so without the little hop. */
function landPath(a, b) {
  if (a.y <= b.y) return bezier(a, { x: a.x + (b.x - a.x) * .33, y: a.y }, { x: b.x, y: a.y + (b.y - a.y) * .4 }, b);
  const dx = a.x - b.x, dy = a.y - b.y;
  return bezier(a, { x: a.x - dx * .1, y: b.y + dy * .34 }, { x: b.x + dx * .04, y: b.y + dy * .48 }, b);
}
const peakOf = to => (to.base ?? to.y) - RISE * to.w * 1.396;
function flyFrame(now) {
  flyRaf = 0;
  if (document.hidden) return motionStop();
  for (const x of [...flights]) if (now - x.t0 >= x.ms) { x.stop(); landed(x); } else if (now >= x.t0 || x.early) drawFlight(x, clamp01((now - x.t0) / x.ms)); else x.box.style.visibility = 'hidden';
  if (flights.size) flyRaf = requestAnimationFrame(flyFrame);
}
function drawFlight(x, t) {
  // Its place may have moved: another card came in, the field was scrolled.
  if (x.dest.node?.isConnected || !x.dest.node) { const s = x.dest.node ? x.to === 'hand' ? handSpot(x.owner, x.at_) : inSight(nodeSpot(x.dest.node)) : null; if (s) x.dest = s; }
  const a = x.from, b = x.dest, W = b.w, H = W * 1.396, k = flyEase(t);
  let p, size = (a.w + (b.w - a.w) * k) / W, rot = a.rot + (b.rot - a.rot) * k, turn = t;
  if (x.kind === 'draw') {
    const up = Math.sin(Math.PI * k), y = a.y + (b.y - a.y) * k, top = peakOf(b);
    p = { x: a.x + (b.x - a.x) * k, y: y + (top - (a.y + b.y) / 2) * up };
    size *= 1 + (BIG - 1) * up; turn = (t - .12) / .73;
  } else if (x.kind === 'turn') {
    if (x.to === 'hand') {
      const up = t < .25 ? flyEase(t / .25) : t < .78 ? 1 : 1 - flyEase((t - .78) / .22), foot = t < .5 ? a : b;
      p = { x: a.x + (b.x - a.x) * k, y: foot.y + (peakOf(b) - foot.y) * up }; size = 1 + (BIG - 1) * up; rot = foot.rot * (1 - up); turn = (t - .25) / .45;
    } else { p = b; size = 1; rot = b.rot; turn = (t - .1) / .8; }
  } else {
    p = (x.to === 'field' ? landPath(a, b) : flyPath(a, b))(k); turn = (t - .12) / .73;
    if (a.rot === 90) rot = 90 * (1 - Math.min(1, k * 1.6)) + b.rot * k;
  }
  x.at = { x: p.x, y: p.y, w: W * size };
  const flips = x.second !== x.first, wide = flips ? Math.max(.02, Math.abs(Math.cos(clamp01(turn) * Math.PI))) : 1;
  if (flips) { x.first.style.visibility = clamp01(turn) < .5 ? '' : 'hidden'; x.second.style.visibility = clamp01(turn) < .5 ? 'hidden' : ''; }
  // Hands and piles are cut off at the lower edge of their field; an attached card slips behind its host until only its tab shows.
  const low = p.y + H * size / 2, over = edge => clamp01((low - edge) / (H * size));
  let cut = 0, l = 0, r = 0;
  if (x.own) x.frame.style.clipPath = `inset(0 0 ${Math.max(0, innerHeight - b.field.getBoundingClientRect().bottom)}px 0)`;
  else if (Math.abs(rot) < 20) {
    if (a.edge !== null) cut = over(a.edge) * clamp01(1 - t / .5);
    if (x.to !== 'field') cut = Math.max(cut, over(b.field.getBoundingClientRect().bottom) * clamp01((t - .5) / .5));
  }
  if (b.tab && x.kind !== 'turn') {
    const e = clamp01((t - .5) / .5), side = (1 - Math.min(1, b.tab.w / W)) * e;
    if (b.tab.left) r = side; else l = side;
    cut = Math.max(cut, (1 - Math.min(1, b.tab.h / H)) * clamp01((t - .85) / .15));
  }
  Object.assign(x.box.style, { visibility: '', width: `${W}px`, height: `${H}px`, opacity: x.token && t > .75 ? (1 - t) * 4 : '',
    clipPath: cut > .001 || l || r ? `inset(0 ${r * 100}% ${cut * 100}% ${l * 100}%)` : '',
    transform: `translate(${p.x - W / 2}px, ${p.y - H / 2}px) rotate(${rot}deg) scale(${size * wide}, ${size})` });
}
function landed(x) {
  if (x.hide) x.hide.style.visibility = '';
  const held = x.waiting && heldPiles.get(x.to + x.owner);
  if (held) { held.art = x.second; paintPiles(); }
}

/* ---------- the board under the flights ---------- */
/* After every drawing: the cards that have not landed yet are hidden, and the piles show what they showed. */
function paintMotion() {
  nodesNow = null;
  const now = performance.now();
  for (const x of [...flights]) {
    const s = spotNow(x);
    if (!s) { x.stop(); landed(x); continue; }   // moved on already, or its field is not shown any more
    x.dest = s;
    if (x.node && x.node !== s.node) x.node.style.visibility = '';
    x.node = s.node;
    if (x.node) x.node.style.visibility = 'hidden';
    if (x.kind === 'turn' && zoneList(x.to)) { x.hide = s.art; if (s.art) s.art.style.visibility = 'hidden'; }
    drawFlight(x, clamp01((now - x.t0) / x.ms));
    if (now < x.t0 && !x.early) x.box.style.visibility = 'hidden';
  }
  paintPiles(); paintShifts(now);
}
function paintPiles() {
  for (const [key, held] of heldPiles) {
    const zone = key.slice(0, -1), i = Number(key.slice(-1)), slot = slotAt(zone, i);
    const left = [...flights].filter(x => x.waiting && x.to === zone && x.owner === i).length;
    if (!left) heldPiles.delete(key);
    if (!slot) continue;
    const real = slot.querySelector(':scope > .art:not(.heldart)'), b = slot.parentNode.querySelector('.zlabel b');
    slot.querySelector(':scope > .heldart')?.remove();
    b.dataset.n ??= b.textContent;
    const n = Math.max(0, Number(b.dataset.n) - left);
    b.textContent = n;
    if (real) real.style.display = left ? 'none' : '';
    slot.classList.toggle('many', n > 1); slot.classList.toggle('bare', !n);
    if (left && held.art && n) { const a = copyArt(held.art); a.classList.add('heldart'); slot.append(a); }
  }
}
/* The other cards of a hand make room, or close up. */
function shiftHand(h) {
  if (!h.x.length) return;
  const list = [...flyField(h.i)?.querySelectorAll('.hcard') || []], by = [];
  h.map.forEach((at, was) => { if (at >= 0 && list[at] && h.x[was] !== undefined) by[at] = h.x[was] - list[at].getBoundingClientRect().left; });
  handShifts.set(h.i, { t: performance.now(), n: list.length, by });
}
function paintShifts(now) {
  for (const [i, s] of handShifts) {
    const list = flyField(i)?.querySelectorAll('.hcard') || [];
    if (now - s.t >= SHIFT_MS || list.length !== s.n) { handShifts.delete(i); continue; }
    s.by.forEach((dx, at) => { if (Math.abs(dx) > 1 && !list[at].getAnimations().length) list[at].animate([{ translate: `${dx}px 0` }, { translate: '0 0' }], { duration: SHIFT_MS, easing: 'ease-out' }).currentTime = now - s.t; });
  }
}
/* A card put in another place of the hand by hand (strip.js dropSrc): glides there from where it was let go. The hand itself is no different. */
function motionSort(i, at) {
  const d = motionDrop; motionDrop = null;
  if (!d || !motionOn()) return;
  const to = handSpot(i, at);
  if (!to?.art) return;
  const art = copyArt(to.art);
  launch({ to: 'hand', owner: i, at_: at, kind: 'fly', dest: to, first: art, second: art, own: false, early: true, delay: 0, from: { x: d.x, y: d.y, w: 90, rot: 0, edge: null },
    ms: FLY_MS * Math.min(1, Math.max(.55, Math.hypot(to.x - d.x, to.y - d.y) / 260)) });
  paintMotion();
}
function motionStop() {
  for (const x of [...flights]) { x.stop(); if (x.hide) x.hide.style.visibility = ''; }
  paintPiles(); heldPiles.clear(); handShifts.clear(); motionHalf = []; slashes.clear();
}
/* A new game or another deck: what changes now is no movement. */
function motionReset() { DRAWN = null; motionStop(); }

/* ---------- claw marks: combat damage dealt to a creature or planeswalker ----------
   Kept by card id with their start, like the ping outline, so a redraw in between carries on where they were. */
const SLASH_PATHS = [
  'M70.0 4.0L67.2 6.9L64.9 10.2L62.7 13.6L60.0 16.6L58.2 20.2L55.9 23.6L53.0 26.4L50.4 29.5L48.5 33.0L46.7 36.7L44.0 39.7L42.1 43.3L39.9 46.7L37.1 49.6L34.6 52.8L32.3 56.0L29.9 59.3L27.0 62.1L24.8 65.5L22.8 69.0L20.3 72.1L17.6 75.1L15.1 78.3L12.7 81.5L10.5 84.8L8.0 88.0L8.0 88.0L10.9 85.1L13.9 82.3L16.5 79.3L19.3 76.4L21.9 73.3L24.7 70.4L27.8 67.7L30.8 64.9L32.8 61.4L35.7 58.6L38.3 55.4L41.0 52.5L43.0 49.0L45.1 45.5L47.3 42.1L49.5 38.8L52.4 36.0L55.0 32.9L56.1 28.7L59.0 25.8L60.6 22.0L63.0 18.8L64.7 15.0L66.6 11.5L68.4 7.8L70.0 4.0Z',
  'M93.0 10.0L89.5 14.1L85.7 17.9L83.4 22.8L79.1 26.3L77.4 31.6L74.5 36.1L70.2 39.6L67.7 44.4L65.5 49.4L62.7 53.9L59.8 58.4L56.6 62.7L52.1 66.0L50.5 71.4L47.7 76.0L43.5 79.6L41.9 84.9L38.6 89.1L34.7 92.9L32.4 97.8L29.5 102.3L26.3 106.5L23.1 110.8L19.7 115.0L16.9 119.5L14.0 124.0L14.0 124.0L18.0 120.3L21.6 116.3L25.3 112.4L29.1 108.5L32.8 104.5L35.7 100.1L39.6 96.3L42.9 92.1L47.6 88.9L50.3 84.3L53.2 79.8L57.4 76.2L60.4 71.8L62.3 66.6L65.6 62.4L69.0 58.3L72.0 53.9L74.2 48.9L76.3 43.9L78.7 39.1L81.6 34.6L84.8 30.3L86.6 25.0L88.9 20.1L91.3 15.3L93.0 10.0Z',
  'M97.0 42.0L94.1 45.2L91.1 48.4L89.1 52.2L85.8 55.1L83.9 59.0L82.1 63.0L79.4 66.3L77.0 69.9L74.1 73.1L72.5 77.2L70.3 80.9L67.1 83.9L64.6 87.4L61.8 90.6L60.9 95.3L57.8 98.3L55.9 102.2L52.9 105.4L50.8 109.1L47.7 112.2L45.6 116.0L43.7 119.9L41.3 123.4L38.6 126.7L36.4 130.4L34.0 134.0L34.0 134.0L37.1 130.9L40.3 127.9L43.3 124.8L45.6 121.2L49.0 118.3L51.9 115.1L55.1 112.0L56.9 108.1L59.9 105.0L62.1 101.3L65.0 98.1L67.5 94.5L70.1 91.2L73.6 88.3L74.8 84.0L78.0 81.0L79.5 76.8L82.6 73.8L84.6 69.9L87.0 66.3L87.7 61.6L90.4 58.2L92.6 54.6L94.3 50.5L95.5 46.1L97.0 42.0Z',
  'M96.0 82.0L94.5 83.8L92.9 85.5L91.6 87.3L90.2 89.2L89.2 91.3L87.5 92.9L86.7 95.1L85.0 96.7L84.0 98.8L82.7 100.7L82.0 103.0L79.9 104.3L78.8 106.4L77.6 108.3L76.5 110.4L75.5 112.5L74.2 114.4L72.6 116.0L71.1 117.8L69.9 119.7L68.7 121.7L67.3 123.5L66.0 125.4L64.5 127.2L63.3 129.1L62.0 131.0L62.0 131.0L63.7 129.4L65.4 127.8L66.9 126.0L68.6 124.4L69.9 122.5L72.0 121.2L73.3 119.3L74.6 117.4L76.4 115.8L78.0 114.2L79.5 112.4L80.6 110.4L81.8 108.5L83.6 106.9L84.7 104.8L85.9 102.9L86.9 100.8L88.2 98.9L89.5 97.0L90.7 95.0L91.6 92.9L92.7 90.9L93.5 88.7L94.5 86.6L95.3 84.3L96.0 82.0Z',
];
const SLASH_MS = 2000;       // from the first claw until all is gone
const slashes = new Map();   // card id → when it began
/* hits: as combatPlan gives them. Prevented damage (0) leaves no mark. */
function slashHits(hits) {
  const ids = new Set(hits.filter(h => h.n > 0 && S.cards[h.to]).map(h => h.to)), at = performance.now();
  if (!ids.size) return;
  for (const id of ids) slashes.set(id, at);
  paintSlashes();
  setTimeout(paintSlashes, SLASH_MS + 60);
}
function paintSlashes() {
  document.querySelectorAll('#board .slash').forEach(n => n.remove());
  const now = performance.now();
  for (const [id, at] of slashes) if (now - at >= SLASH_MS) slashes.delete(id);
  if (!slashes.size) return;
  for (const n of document.querySelectorAll('#board .card')) {
    const at = Math.max(...(tileIds(n) || [n.dataset.id]).map(id => slashes.get(id) ?? -1));
    if (at < 0) continue;
    const box = el('i', { class: 'slash', 'aria-hidden': 'true', style: `--ms:${SLASH_MS}ms;--gone:${Math.round(at - now)}ms` });
    box.innerHTML = `<svg viewBox="0 0 100 140" preserveAspectRatio="none">${SLASH_PATHS.map((d, i) => `<g style="--i:${i}"><path class="cut" d="${d}"/><path class="red" d="${d}"/></g>`).join('')}</svg>`;
    n.querySelector('.art')?.append(box);
  }
}
