/* Battlefield tracker: state, rendering, touch controls. */
'use strict';
const SECTIONS = ['Creatures', 'Tokens', 'Planeswalkers', 'Artifacts', 'Equipment', 'Enchantments', 'Lands', 'Other'];
const DESTROY = [['Artifacts', 'Artifact'], ['Creatures', 'Creature'], ['Enchantments', 'Enchantment'], ['Lands', 'Land'], ['All', null]];
const SIZES = [54, 68, 84, 104, 128];
const STORE = 'battlefield-state-v1';
const MAX_PILE = 5;
const VERSION = 9;
const ZONES = { grave: 'Graveyard', exile: 'Exile' };
const CARD_TYPES = ['Creature', 'Artifact', 'Enchantment', 'Planeswalker', 'Instant', 'Sorcery', 'Land', 'Battle', 'Kindred'];
// One fixed colour per field, used to show who owns a card.
const COLORS = [['Red', '#ff3b30'], ['Orange', '#ff9500'], ['Yellow', '#ffe100'], ['Green', '#2ecc40'],
  ['Blue', '#1e9bff'], ['Indigo', '#5b3df5'], ['Violet', '#ff5bd0'], ['White', '#ffffff']];
const NAMES_STORE = 'battlefield-counter-names-v1';
const $ = s => document.querySelector(s);

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'data') Object.assign(n.dataset, v);
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  n.append(...kids.filter(x => x != null && x !== false));
  return n;
}
const btn = (label, onclick, props = {}) => el('button', { type: 'button', onclick, ...props }, label);

/* ---------- state ---------- */
const emptyPiles = () => ({ grave: Array.from({ length: 8 }, () => []), exile: Array.from({ length: 8 }, () => []) });
const fresh = () => ({
  piles: emptyPiles(),
  version: 2, players: 4, size: 1, nextId: 1,
  fields: Array.from({ length: 8 }, (_, i) => ({ name: `Player ${i + 1}` })),
  cards: {} // id -> {id, field, section, host, order, o, n, faces, face, tapped, counters, dp, dt, token}
});
let S = fresh();
try { const saved = JSON.parse(localStorage.getItem(STORE)); if (saved?.cards) S = saved; } catch {}
const history_ = [];
let focus = null;        // field index shown full screen
let openId = null;       // card shown enlarged
let attaching = null;    // card waiting for an "attach to" target

function persist() {
  try { localStorage.setItem(STORE, JSON.stringify(S)); }
  catch { toast('Could not save the board on this device.'); }
}
/* Every change to the board goes through here so it can be undone. */
function change(fn) {
  const before = JSON.stringify(S);
  fn();
  normalize();
  if (JSON.stringify(S) === before) return;
  history_.push(before);
  if (history_.length > 200) history_.shift();
  persist(); render();
}
function undo() {
  if (!history_.length) return;
  const prev = JSON.parse(history_.pop());
  prev.size = S.size;
  S = prev;
  if (openId && !S.cards[openId]) closeOverlay();
  persist(); render();
  if (openId) showCard(openId);
}

/* ---------- card helpers ---------- */
// Plain-art replacements are kept outside the board so Undo never brings special art back.
const ART_STORE = 'battlefield-art-v1';
let ART = {};
try { ART = JSON.parse(localStorage.getItem(ART_STORE)) || {}; } catch {}
const face = c => { const list = ART[c.o] || c.faces; return list[c.face] || list[0]; };
const frontTypes = c => (face(c).t || '').split('//')[0].split('—')[0];
const is = (c, type) => new RegExp(`\\b${type}\\b`).test(frontTypes(c));
const isAura = c => /\bAura\b/.test((face(c).t || '').split('//')[0]);
const isEquipment = c => /\bEquipment\b/.test((face(c).t || '').split('//')[0]);
function naturalSection(c) {
  if (is(c, 'Creature')) return c.token ? 'Tokens' : 'Creatures';
  if (isEquipment(c)) return 'Equipment';
  const hit = [['Planeswalker', 'Planeswalkers'], ['Battle', 'Other'],
    ['Land', 'Lands'], ['Artifact', 'Artifacts'], ['Enchantment', 'Enchantments']].find(([t]) => is(c, t));
  return hit ? hit[1] : 'Other';
}
const kids = id => Object.values(S.cards).filter(c => c.host === id).sort((a, b) => a.order - b.order);
const subtree = id => [S.cards[id], ...kids(id).flatMap(k => subtree(k.id))];
const rootOf = c => { while (c.host && S.cards[c.host]) c = S.cards[c.host]; return c; };

const num = v => v != null && /^-?\d+$/.test(v);
function stat(base, delta) {
  if (num(base)) return String(Number(base) + delta);
  const b = base ?? '0';
  return delta ? `${b}${delta > 0 ? '+' : ''}${delta}` : b;
}
const signed = n => (n >= 0 ? `+${n}` : `${n}`);
const baseP = c => c.base?.p ?? face(c).p;
const baseH = c => c.base?.h ?? face(c).h;
const hasPT = c => baseP(c) != null || baseH(c) != null;
const ptChanged = c => !!(c.counters || c.dp || c.dt || c.base);
// A commander waiting in its command zone is not on the battlefield.
const waiting = c => c.commander && c.section === 'Commander' && !c.onField;
const MAX_COMMANDERS = 2;
const customList = c => Object.entries(c.custom || {}).sort();
const modified = c => ptChanged(c) || !!c.generic || customList(c).length > 0;
const currentPT = c => `${stat(baseP(c), c.counters + c.dp)}/${stat(baseH(c), c.counters + c.dt)}`;

/* ---------- stacks ----------
   Every card has a group id. Cards that are exactly alike may share one, up to MAX_PILE. */
const identity = c => JSON.stringify([c.o, c.face, c.token, c.tcopy, c.owner, c.base, c.counters, c.generic, customList(c), c.dp, c.dt, c.tapped]);
const signature = c => JSON.stringify([c.field, c.section, identity(c)]);
const alike = (a, b) => identity(a) === identity(b);
const newGroup = () => 'g' + S.nextId++;
const members = g => Object.values(S.cards).filter(c => c.group === g).sort((a, b) => a.order - b.order);
const canPile = c => !c.commander && !c.host && !kids(c.id).length;
function joinPile(c) {
  if (!canPile(c)) return;
  const mate = Object.values(S.cards).filter(x => x.id !== c.id && canPile(x) && signature(x) === signature(c))
    .sort((a, b) => b.order - a.order).find(x => members(x.group).length < MAX_PILE);
  if (mate) c.group = mate.group;
}
/* Cards that stopped matching their stack move into a stack of their own. */
function normalize() {
  const groups = new Map();
  const upgrading = (S.version || 1) < 2;
  S.version = 2;
  S.piles ??= emptyPiles();
  for (const c of Object.values(S.cards)) {
    c.generic ??= 0; c.base ??= null; c.custom ??= {}; c.owner ??= c.field;
    // Token copies made before the badge existed: tokens whose printed type isn't a token.
    c.commander ??= false; c.onField ??= false; c.tax ??= 0;
    c.tcopy ??= c.token && !/\b(Token|Emblem)\b/.test(face(c).t || '');
    if (c.section === 'Battles') c.section = 'Other';
    if (upgrading && c.section === 'Creatures' && c.token && is(c, 'Creature')) c.section = 'Tokens';
    if (upgrading && c.section === 'Artifacts' && isEquipment(c)) c.section = 'Equipment';
    if (!c.group) continue;
    if (!groups.has(c.group)) groups.set(c.group, []);
    groups.get(c.group).push(c);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const parts = new Map();
    for (const c of list) {
      if (!canPile(c)) { c.group = newGroup(); continue; }
      const key = signature(c);
      if (!parts.has(key)) parts.set(key, []);
      parts.get(key).push(c);
    }
    [...parts.values()].sort((a, b) => b.length - a.length).forEach((part, i) => {
      for (let at = 0; at < part.length; at += MAX_PILE) {
        if (i === 0 && at === 0) continue;
        const g = newGroup();
        part.slice(at, at + MAX_PILE).forEach(c => { c.group = g; });
      }
    });
  }
  // Cards from an older version have no group yet.
  for (const c of Object.values(S.cards).filter(x => !x.group).sort((a, b) => a.order - b.order)) {
    c.group = newGroup(); joinPile(c);
  }
}

/* ---------- actions ---------- */
function newCard(data, field) {
  const id = 'c' + S.nextId++;
  const c = { id, field, owner: field, custom: {}, tcopy: false, commander: false, onField: false, tax: 0, host: null, order: S.nextId, o: data.o, n: data.n, faces: structuredClone(data.faces),
    face: 0, tapped: false, counters: 0, generic: 0, dp: 0, dt: 0, base: null, token: !!data.token, group: null };
  c.section = naturalSection(c);
  S.cards[id] = c;
  return c;
}
async function addFromSearch(entry, field, amount = 1, asCommander = false) {
  let made;
  change(() => {
    for (let i = 0; i < amount; i++) {
      const c = newCard({ o: entry.o, n: entry.n, faces: entry.f, token: entry.k }, field);
      if (asCommander) { c.commander = true; c.section = 'Commander'; }
      c.group = newGroup(); normalize(); joinPile(c);
      made = c.id;
    }
  });
  toast(`${amount > 1 ? `${amount} × ` : ''}${entry.n} added to ${S.fields[field].name}`);
  const better = await CardDB.plainPrinting(entry);
  if (!better) return;
  ART[entry.o] = better;
  try { localStorage.setItem(ART_STORE, JSON.stringify(ART)); } catch {}
  if (drag) return; // the end of the drag redraws
  render();
  if (openId === made) showCard(made);
}
function copyCards(id, { amount, keepCounters, p, h, asToken }) {
  const c = S.cards[id];
  change(() => {
    for (let i = 0; i < amount; i++) {
      const n = newCard(c, c.field);
      n.face = c.face;
      // A plain copy stays what the original is; a token copy is always a token and wears the T badge.
      n.token = asToken || c.token; n.tcopy = asToken || c.tcopy;
      n.section = c.host || n.token !== c.token || c.section === 'Commander' ? naturalSection(n) : c.section;
      if (keepCounters) { n.counters = c.counters; n.generic = c.generic; n.custom = { ...c.custom }; }
      if (p !== '' || h !== '') n.base = { p: p === '' ? null : p, h: h === '' ? null : h };
      n.group = newGroup(); joinPile(n);
    }
  });
  toast(`${amount} ${asToken ? 'token ' : ''}cop${amount > 1 ? 'ies' : 'y'} of ${face(c).n} added`);
}
function copyDialog(id) {
  const c = S.cards[id];
  const amount = el('input', { type: 'number', min: 1, max: 50, value: 1, inputmode: 'numeric', 'aria-label': 'How many copies' });
  const count = () => Math.min(50, Math.max(1, Math.floor(Number(amount.value)) || 1));
  const nudge = d => () => { amount.value = Math.min(50, Math.max(1, count() + d)); };
  const keep = el('input', { type: 'checkbox' });
  const ptInput = (label, value, printed) => el('input', { type: 'text', value: value ?? '', placeholder: printed ?? '–',
    maxlength: 4, inputmode: 'numeric', 'aria-label': label });
  const p = ptInput('Custom power', c.base?.p, face(c).p), h = ptInput('Custom toughness', c.base?.h, face(c).h);
  dialog(`Copy ${face(c).n}`,
    el('div', { class: 'amount' }, el('span', {}, 'How many'), btn('−', nudge(-1), { 'aria-label': 'One fewer' }), amount,
      btn('+', nudge(1), { 'aria-label': 'One more' })),
    el('label', { class: 'check' }, keep, `Keep counters (${[`+1/+1: ${c.counters}`, `generic: ${c.generic}`,
      ...customList(c).map(([k, v]) => `${k}: ${v}`)].join(', ')})`),
    el('div', { class: 'custom' }, el('span', {}, 'Custom P/T'), p, el('b', {}, '/'), h),
    el('small', { class: 'hint' }, 'Leave blank to use the printed values.'),
    btn('Add copy', () => add(false), { class: 'add' }),
    btn('Add token copy', () => add(true), { class: 'add tokencopy' }));
  function add(asToken) {
    const opts = { amount: count(), keepCounters: keep.checked, asToken, p: p.value.trim(), h: h.value.trim() };
    closeOverlay(); copyCards(id, opts);
  }
}
/* Back to the owner's command zone, as a fresh card. Only the tax is remembered. */
function sendHome(c) {
  Object.assign(c, { field: c.owner, section: 'Commander', onField: false, host: null, face: 0, tapped: false,
    counters: 0, generic: 0, dp: 0, dt: 0, base: null, custom: {}, group: newGroup(), order: S.nextId++ });
}
/* ---------- graveyard and exile (one of each per player, identical cards counted together) ---------- */
/* Tokens never go to a pile: they simply disappear. Cards always go to their owner. */
function addToPile(zone, owner, card, amount = 1) {
  const pile = S.piles[zone][owner];
  const found = pile.find(r => r.o === card.o);
  if (found) found.count += amount;
  else pile.push({ o: card.o, n: card.n, faces: structuredClone(card.faces), count: amount });
}
function takeFromPile(zone, owner, o, amount) {
  const pile = S.piles[zone][owner];
  const rec = pile.find(r => r.o === o);
  rec.count -= amount;
  if (rec.count <= 0) pile.splice(pile.indexOf(rec), 1);
}
/* Card types by the rules: the main side only, except split cards, which have both halves. */
function pileTypes(rec) {
  const faces = ART[rec.o] || rec.faces;
  let halves = (faces[0].t || '').split('//');
  if (halves.length > 1 && /\b(Adventure|Omen)\b/.test(halves[1])) halves = halves.slice(0, 1);
  const words = halves.flatMap(h => h.split('—')[0].trim().split(/\s+/)).map(w => w === 'Tribal' ? 'Kindred' : w);
  return CARD_TYPES.filter(t => words.includes(t));
}
const pileGroup = rec => pileTypes(rec).includes('Creature') ? 'Creature' : pileTypes(rec).includes('Land') ? 'Land' : 'Noncreature';
const pileTotal = (zone, owner) => S.piles[zone][owner].reduce((n, r) => n + r.count, 0);

/* Back to the owner's command zone, as a fresh card. Only the tax is remembered. */
function sendHome(c) {
  Object.assign(c, { field: c.owner, section: 'Commander', onField: false, host: null, face: 0, tapped: false,
    counters: 0, generic: 0, dp: 0, dt: 0, base: null, custom: {}, group: newGroup(), order: S.nextId++ });
}
/* Cards leave the field for `dest`: 'grave', 'exile', or null (hand, library or a mistake).
   Auras attached to a leaving card go to the graveyard; other attachments stay on the field.
   Commanders return to the command zone, unless simply removed. */
function removeCards(ids, dest = null) {
  const picked = new Set(ids);
  const gone = new Set(ids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of Object.values(S.cards)) {
      if (!gone.has(c.id) && c.host && gone.has(c.host) && isAura(c)) { gone.add(c.id); grew = true; }
    }
  }
  for (const c of Object.values(S.cards)) {
    if (!gone.has(c.id) && c.host && gone.has(c.host)) { c.host = null; c.section = naturalSection(c); }
  }
  gone.forEach(id => {
    const c = S.cards[id];
    const to = picked.has(id) ? dest : 'grave';
    if (c.commander && (dest || !picked.has(id))) return sendHome(c);
    if (to && !c.token) addToPile(to, c.owner, c);
    delete S.cards[id];
  });
  return gone.size;
}
function toggleCommander(id) {
  change(() => {
    const c = S.cards[id];
    if (c.onField) { removeCards([...kids(id).filter(isAura).map(k => k.id)], 'grave'); kids(id).forEach(k => { k.host = null; k.section = naturalSection(k); }); sendHome(c); }
    else c.onField = true;
  });
}
const bumpTax = (id, d) => change(() => { S.cards[id].tax = Math.max(0, S.cards[id].tax + d); });
const targets = (fieldList, type) => Object.values(S.cards)
  .filter(c => fieldList.includes(c.field) && !waiting(c) && (!type || is(c, type))).map(c => c.id);

function setField(id, field) { subtree(id).forEach(c => { c.field = field; }); }
/* The stacks of a section, left to right. */
function units(field, section) {
  const map = new Map();
  Object.values(S.cards).filter(c => c.field === field && !c.host && c.section === section)
    .sort((a, b) => a.order - b.order)
    .forEach(c => { if (!map.has(c.group)) map.set(c.group, []); map.get(c.group).push(c); });
  return [...map.values()];
}
/* Place a stack in front of the stack holding card `before` (or at the end). */
function place(group, field, section, before) {
  const list = units(field, section);
  const mine = list.find(u => u[0].group === group);
  const rest = list.filter(u => u !== mine);
  let at = before ? rest.findIndex(u => u.some(c => c.id === before)) : -1;
  if (at < 0) at = rest.length;
  rest.splice(at, 0, mine);
  if (rest.every((u, i) => u === list[i])) return;
  rest.flat().forEach(c => { c.order = S.nextId++; });
}
/* Move one card, or a whole stack, to where it was dropped. */
function moveCards(ids, field, section, before) {
  change(() => {
    const lead = S.cards[ids[0]];
    const sameField = lead.field === field;
    const wasAttached = !!lead.host;
    // A commander that is already home stays in its zone.
    if (lead.commander && sameField && lead.owner === field) return;
    if (section === 'Commander') section = null;
    const leavesStack = members(lead.group).length > ids.length;
    if (sameField && !section && !wasAttached && !leavesStack) return;
    // Same player: the section you drop on wins. Another player: sorted by card type.
    let dest = sameField && section ? section : (wasAttached || !sameField ? naturalSection(lead) : lead.section);
    // The Tokens area holds token creatures only, and they stay out of Creatures.
    const natural = naturalSection(lead);
    if (dest === 'Tokens' && natural !== 'Tokens' || dest === 'Creatures' && natural === 'Tokens') dest = natural;
    if (lead.commander) {
      lead.onField = true; // dragging a commander means it is in play
      if (field === lead.owner) dest = 'Commander';
    }
    const group = leavesStack ? newGroup() : lead.group;
    for (const id of ids) {
      const c = S.cards[id];
      c.host = null; c.section = dest; c.group = group;
      setField(id, field);
    }
    place(group, field, dest, section === dest ? before : null);
  });
}
/* Drop cards onto a matching stack; any beyond the limit stay together beside it. */
function pileOnto(ids, targetId) {
  change(() => {
    const t = S.cards[targetId];
    let room = MAX_PILE - members(t.group).length;
    const spill = newGroup();
    for (const id of ids) {
      const c = S.cards[id];
      c.host = null; c.field = t.field; c.section = t.section; c.order = S.nextId++;
      c.group = room-- > 0 ? t.group : spill;
    }
  });
}
const canAttach = (id, hostId) => id !== hostId && S.cards[hostId] && !S.cards[id].commander && !waiting(S.cards[hostId]) && !subtree(id).some(c => c.id === hostId) && S.cards[id].host !== hostId;
function attach(id, hostId) {
  if (!canAttach(id, hostId)) return;
  const name = face(S.cards[id]).n, host = face(S.cards[hostId]).n;
  change(() => {
    const c = S.cards[id];
    c.host = hostId; c.order = S.nextId++; c.group = newGroup();
    setField(id, S.cards[hostId].field);
  });
  toast(`${name} attached to ${host}`);
}
function detach(id) {
  change(() => { const c = S.cards[id]; c.host = null; c.section = naturalSection(c); c.order = S.nextId++; });
}
/* ---------- rendering ---------- */
function cardImage(c, big) {
  const f = face(c);
  const box = el('div', { class: 'art' }, el('div', { class: 'fallback' }, el('b', {}, f.n), el('small', {}, f.t)));
  const src = big ? f.big : f.img;
  if (src) box.append(el('img', { src, alt: f.n, draggable: 'false', onerror: e => e.target.remove() }));
  return box;
}
function badges(c) {
  const tax = waiting(c) && c.tax > 0;
  if (!modified(c) && !tax) return null;
  const b = el('div', { class: 'badges' });
  if (tax) b.append(el('span', { class: 'chip taxchip' }, `Tax +${c.tax}`));
  if (c.generic) b.append(el('span', { class: 'chip generic' }, `◆ ${c.generic}`));
  const custom = customList(c);
  custom.slice(0, 3).forEach(([k, v]) => b.append(el('span', { class: 'chip custom-chip' }, `${k} ${v}`)));
  if (custom.length > 3) b.append(el('span', { class: 'chip custom-chip' }, `+${custom.length - 3} more`));
  if (c.counters) b.append(el('span', { class: 'chip counter' + (c.counters < 0 ? ' neg' : '') },
    `● ${Math.abs(c.counters)}× ${c.counters > 0 ? '+1/+1' : '-1/-1'}`));
  if (c.dp || c.dt) b.append(el('span', { class: 'chip mod' }, `mod ${signed(c.dp)}/${signed(c.dt)}`));
  if (ptChanged(c) && (hasPT(c) || is(c, 'Creature'))) b.append(el('span', { class: 'pt' }, currentPT(c)));
  return b;
}
function dot(field, cls = '') {
  const d = el('i', { class: 'dot ' + cls, title: `${COLORS[field][0]}: ${S.fields[field].name}` });
  d.style.background = COLORS[field][1];
  return d;
}
const ownerDot = c => c.owner !== c.field ? dot(c.owner, 'owner') : null;
const tokenBadge = c => c.tcopy ? el('i', { class: 'tbadge', title: 'Token copy' }, 'T') : null;
function cardNode(c) {
  return el('div', { class: 'card' + (c.tapped ? ' tapped' : ''), data: { id: c.id }, 'aria-label': face(c).n },
    el('div', { class: 'turn' }, cardImage(c)), badges(c), ownerDot(c), tokenBadge(c));
}
/* A host card with everything attached to it fanned out behind, name strips showing. */
function stackNode(root) {
  const attached = subtree(root.id).slice(1).reverse();
  const stack = el('div', { class: 'stack' + (root.tapped ? ' hosttapped' : ''), data: { unit: root.id } });
  stack.style.setProperty('--n', attached.length);
  attached.forEach((a, i) => {
    const node = cardNode(a);
    node.classList.add('attached');
    node.style.setProperty('--i', i);
    if (modified(a)) node.classList.add('hasmod');
    stack.append(node);
  });
  const host = cardNode(root);
  host.classList.add('host');
  stack.append(host);
  return stack;
}
/* Matching tokens overlapped top to bottom, with a handle that drags them all. */
function pileNode(list) {
  const pile = el('div', { class: 'stack pile', data: { unit: list[0].id } },
    btn(`⠿ ×${list.length}`, null, { class: 'handle', data: { group: list[0].group }, 'aria-label': `Drag all ${list.length} ${face(list[0]).n}` }));
  pile.style.setProperty('--n', list.length - 1);
  list.forEach((c, i) => {
    const front = i === list.length - 1;
    const node = el('div', { class: 'card' + (front ? ' front' : ' piled') + (c.tapped ? ' dimmed' : ''), data: { id: c.id }, 'aria-label': face(c).n },
      el('div', { class: 'turn' }, cardImage(c)), front ? badges(c) : null, ownerDot(c), tokenBadge(c),
      front && c.tapped ? el('span', { class: 'tappedtag' }, 'TAPPED') : null);
    node.style.setProperty('--i', i);
    pile.append(node);
  });
  return pile;
}
/* The command zone: up to two commanders, shown large when there is only one. */
function commandZone(i) {
  const mine = Object.values(S.cards).filter(c => c.commander && c.owner === i).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  // Normally two at most; any extra from older boards or undo still shows.
  const slots = mine.map(c => {
    if (c.field !== i) {
      return el('div', { class: 'cmdslot' }, btn(`${face(c).n} is with ${S.fields[c.field].name}`, () => showCard(c.id), { class: 'cmdaway' }));
    }
    const slot = el('div', { class: 'cmdslot' + (c.onField ? '' : ' waiting') }, stackNode(c),
      btn(c.onField ? 'On field' : 'Command', () => toggleCommander(c.id),
        { class: 'cmdtoggle', 'aria-pressed': String(c.onField), 'aria-label': `${face(c).n}: ${c.onField ? 'on field' : 'in command zone'}. Switch` }));
    if (!c.onField) {
      slot.append(el('div', { class: 'tax' },
        btn('−', () => bumpTax(c.id, -2), { 'aria-label': `Lower tax for ${face(c).n}` }),
        el('output', {}, `Tax ${c.tax}`),
        btn('+', () => bumpTax(c.id, 2), { 'aria-label': `Raise tax for ${face(c).n}` })));
    }
    return slot;
  });
  const size = mine.length > 1 ? 'two' : mine.length ? 'one' : 'none';
  return el('section', { class: `sec cmd ${size}`, data: { section: 'Commander' } },
    el('h3', {}, 'Commander'),
    el('div', { class: 'cmdrow' }, ...slots,
      mine.length < MAX_COMMANDERS ? btn('+', () => openSearch(i, false, true), { class: 'cmdadd add', 'aria-label': 'Add a commander' }) : null));
}
function fieldNode(i) {
  const f = S.fields[i];
  const body = el('div', { class: 'body' });
  for (const name of SECTIONS) {
    const list = units(i, name);
    const total = list.flat().length;
    body.append(el('section', { class: total ? 'sec' : 'sec empty', data: { section: name } },
      el('h3', {}, name, total ? el('span', {}, String(total)) : null),
      el('div', { class: 'row' }, ...list.map(u => u.length > 1 ? pileNode(u) : stackNode(u[0])))));
    if (name === 'Tokens') body.append(commandZone(i), el('div', { class: 'rowbreak' }));
  }
  if (!Object.values(S.cards).some(c => c.field === i)) body.append(el('p', { class: 'nocards' }, 'No cards yet'));
  return el('article', { class: 'field', data: { field: i } },
    el('header', {},
      el('button', { type: 'button', class: 'name', title: 'Rename', onclick: () => rename(i) }, dot(i), f.name),
      btn(focus === i ? '✕ Close' : '⛶', () => { focus = focus === i ? null : i; render(); },
        { class: 'zoom', 'aria-label': focus === i ? 'Back to all fields' : 'Show this field full screen' }),
      el('div', { class: 'tools' },
        btn('+ Card', () => openSearch(i, false), { class: 'add' }),
        btn('+ Token', () => openSearch(i, true), { class: 'token' }),
        btn('Counters', () => counterDialog({ field: i }), { class: 'counterbtn' }),
        btn('Destroy', () => destroyDialog([i], f.name), { class: 'danger' }),
        btn('Exile', () => destroyDialog([i], f.name, 'exile'), { class: 'exilebtn' })),
      el('div', { class: 'zonebtns' },
        btn(`Graveyard (${pileTotal('grave', i)})`, () => pileView('grave', i), { class: 'gravepile' }),
        btn(`Exiled (${pileTotal('exile', i)})`, () => pileView('exile', i), { class: 'exilepile' }))),
    body);
}
function render() {
  const board = $('#board');
  const scrolls = [...board.querySelectorAll('.field')].map(n => [n.dataset.field, n.querySelector('.body').scrollTop]);
  const top = board.scrollTop;
  document.documentElement.style.setProperty('--cw', SIZES[S.size] + 'px');
  document.documentElement.style.setProperty('--basecw', SIZES[S.size] + 'px');
  if (focus !== null && focus >= S.players) focus = null;
  const list = focus === null ? [...Array(S.players).keys()] : [focus];
  board.className = focus === null ? `p${S.players}` : 'focused';
  board.replaceChildren(...list.map(fieldNode));
  syncBack();
  for (const [i, y] of scrolls) { const n = board.querySelector(`.field[data-field="${i}"] .body`); if (n) n.scrollTop = y; }
  board.scrollTop = top;
  $('#players').value = S.players;
  $('#undo').disabled = !history_.length;
  const bar = $('#banner');
  bar.hidden = !attaching;
  if (attaching) bar.replaceChildren(el('span', {}, `Tap the card to attach ${face(S.cards[attaching]).n} to`),
    btn('Cancel', () => { attaching = null; render(); }));
}

/* ---------- Android back button: closes the popup, attach mode or full screen field ---------- */
let guarded = false, popping = false;
const somethingOpen = () => !$('#overlay').hidden || focus !== null || !!attaching;
function syncBack() {
  setTimeout(() => {
    if (popping) return;
    if (somethingOpen() && !guarded) { history.pushState({ popup: true }, ''); guarded = true; }
    else if (!somethingOpen() && guarded) { guarded = false; popping = true; history.back(); }
  }, 0);
}
window.addEventListener('popstate', () => {
  if (popping) { popping = false; return syncBack(); }
  guarded = false;
  if (!$('#overlay').hidden) dismiss();
  else if (attaching) { attaching = null; render(); }
  else if (focus !== null) { focus = null; render(); }
  syncBack();
});

function quantity() {
  const input = el('input', { type: 'number', min: 1, max: 50, value: 1, inputmode: 'numeric', 'aria-label': 'Quantity' });
  const value = () => Math.min(50, Math.max(1, Math.floor(Number(input.value)) || 1));
  const nudge = d => () => { input.value = Math.min(50, Math.max(1, value() + d)); };
  const node = el('div', { class: 'amount quantity' }, el('span', {}, 'Quantity'),
    btn('−', nudge(-1), { 'aria-label': 'Less quantity' }), input, btn('+', nudge(1), { 'aria-label': 'More quantity' }));
  return { node, value };
}

/* The tokens a card makes, added straight to the field the card is on. */
function tokenMaker(c) {
  if (!CardDB.ready || c.token && !c.tcopy) return null;
  if (!CardDB.hasLinks) return btn('Update card data to add this card’s tokens', dataDialog);
  if (!CardDB.makesTokens(c.o)) return null;
  const qty = quantity();
  const box = el('div', { class: 'makes' }, el('h4', {}, 'Makes tokens'), el('p', { class: 'where' }, 'Looking them up…'));
  CardDB.tokensFor(c.o).then(({ list, approximate }) => {
    if (!box.isConnected) return;
    box.replaceChildren(el('h4', {}, 'Makes tokens'),
      ...(list.length ? [qty.node] : [el('p', { class: 'where' }, 'Could not load them. Use + Token on the field.')]),
      ...list.map(t => {
        const f = t.f[0];
        const detail = [t.c ? t.c.split('').join('/') : 'Colorless', f.p != null ? `${f.p}/${f.h}` : null].filter(Boolean).join(' · ');
        return el('button', { type: 'button', class: 'maketoken', onclick: () => addFromSearch(t, c.field, qty.value()) },
          f.img ? el('img', { src: f.img, alt: '' }) : null,
          el('span', {}, el('b', {}, `+ ${t.n}`), el('small', {}, detail), t.x ? el('small', {}, t.x) : null));
      }),
      ...(approximate && list.length ? [el('p', { class: 'where' }, 'Offline, so check you pick the right one.')] : []));
  });
  return box;
}

/* ---------- overlays ---------- */
// What "close" does for the layer on top: go back to the layer under it, or leave.
let layerBack = null;
const dismiss = () => layerBack ? layerBack() : closeOverlay();
function overlay(cls, content, back = null) {
  layerBack = back;
  const o = $('#overlay');
  o.style.visibility = '';
  o.className = cls; o.hidden = false;
  o.replaceChildren(content);
  syncBack();
}
function closeOverlay() { layerBack = null; openId = null; $('#overlay').style.visibility = ''; $('#overlay').hidden = true; $('#overlay').replaceChildren(); syncBack(); }
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}
function dialog(title, ...content) { layerDialog(null, title, ...content); }
function layerDialog(back, title, ...content) {
  openId = null;
  overlay('center', el('div', { class: 'dialog', role: 'dialog', 'aria-label': title },
    el('h2', {}, title), ...content, btn('Cancel', dismiss, { class: 'cancel' })), back);
}
function rename(i) {
  const input = el('input', { value: S.fields[i].name, maxlength: 24, 'aria-label': 'Player name' });
  const ok = () => { const v = input.value.trim(); closeOverlay(); if (v) change(() => { S.fields[i].name = v; }); };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') ok(); });
  dialog('Rename field', input, btn('Save', ok, { class: 'add' }));
  input.select();
}
function destroyDialog(fieldList, where, dest = 'grave') {
  const verb = dest === 'grave' ? 'Destroy' : 'Exile';
  dialog(`${verb} on ${where}`, ...DESTROY.map(([label, type]) => {
    const n = targets(fieldList, type).length;
    return btn(`${label} (${n})`, () => {
      closeOverlay();
      let total = 0;
      change(() => { total = removeCards(targets(fieldList, type), dest); });
      toast(`${total} card${total === 1 ? '' : 's'} ${verb === 'Destroy' ? 'destroyed' : 'exiled'}. Undo brings them back.`);
    }, { class: dest === 'grave' ? 'danger' : 'exilebtn', disabled: n ? false : '' });
  }));
}

/* ---------- viewing a pile ---------- */
function pileView(zone, owner) {
  const pile = S.piles[zone][owner];
  const total = pileTotal(zone, owner);
  const types = CARD_TYPES.map(t => [t, pile.reduce((n, r) => n + (pileTypes(r).includes(t) ? r.count : 0), 0)]).filter(([, n]) => n);
  const groups = ['Creature', 'Noncreature', 'Land'].map(name => {
    const list = pile.filter(r => pileGroup(r) === name).sort((a, b) => a.n.localeCompare(b.n));
    if (!list.length) return null;
    return el('section', { class: 'pilegroup', data: { group: name } },
      el('h3', {}, `${name} (${list.reduce((n, r) => n + r.count, 0)})`),
      el('div', { class: 'pilegrid' }, ...list.map(r => el('button', { type: 'button', class: 'pilecard', 'aria-label': `${r.n}, ${r.count}`,
        onclick: () => pileCard(zone, owner, r.o) },
        cardImage({ o: r.o, faces: r.faces, face: 0 }), r.count > 1 ? el('span', { class: 'times' }, `×${r.count}`) : null))));
  });
  openId = null;
  overlay('center', el('div', { class: 'pileview', role: 'dialog', 'aria-label': ZONES[zone] },
    el('div', { class: 'pilehead' }, el('h2', {}, dot(owner), `${S.fields[owner].name} · ${ZONES[zone]}`), btn('Close', closeOverlay)),
    el('p', { class: 'typecount' }, el('b', {}, `Total ${total}`), types.length ? ` · ${types.map(([t, n]) => `${t} ${n}`).join(' · ')}` : ''),
    zone === 'grave' && total ? btn('Move all to exile', () => {
      change(() => {
        for (const r of S.piles.grave[owner]) addToPile('exile', owner, r, r.count);
        S.piles.grave[owner] = [];
      });
      pileView(zone, owner);
      toast(`${total} card${total === 1 ? '' : 's'} moved to exile`);
    }, { class: 'exilebtn' }) : null,
    el('div', { class: 'pilebody' }, ...groups, total ? null : el('p', { class: 'nocards' }, 'Empty'))));
}
/* One card from a pile, enlarged: a second layer over the pile. */
function pileCard(zone, owner, o) {
  const rec = S.piles[zone][owner].find(r => r.o === o);
  if (!rec) return pileView(zone, owner);
  const other = zone === 'grave' ? 'exile' : 'grave';
  const here = () => pileCard(zone, owner, o);
  const pseudo = { o: rec.o, faces: rec.faces, face: 0 };
  openId = null;
  overlay('preview', el('div', { class: 'view' },
    el('div', { class: 'pilebig' }, cardImage(pseudo, true), rec.count > 1 ? el('span', { class: 'times' }, `×${rec.count}`) : null),
    el('div', { class: 'panel' },
      el('h2', {}, face(pseudo).n),
      el('p', { class: 'where' }, S.fields[owner].name),
      el('p', { class: 'now' }, `In ${ZONES[zone].toLowerCase()}: ${rec.count}`),
      btn('Return to field', () => returnDialog(zone, owner, o), { class: 'add' }),
      btn(`Move to ${ZONES[other].toLowerCase()}`, () => movePile(zone, owner, o, other), { class: other === 'exile' ? 'exilebtn' : '' }),
      btn('Add copy', () => pileCopyDialog(zone, owner, o)),
      btn('Close', dismiss, { class: 'cancel' }))),
    () => pileView(zone, owner));
}
/* How many, with an All button; starts at 1. */
function howMany(max) {
  const q = quantity();
  const input = q.node.querySelector('input');
  input.max = max;
  const clamp = () => Math.min(max, q.value());
  q.node.addEventListener('click', () => { input.value = clamp(); });
  q.node.append(btn('All', e => { e.stopPropagation(); input.value = max; }));
  return { node: q.node, value: () => Math.min(max, Math.max(1, Math.floor(Number(input.value)) || 1)), input };
}
function afterMove(zone, owner, o) {
  if (S.piles[zone][owner].some(r => r.o === o)) pileCard(zone, owner, o);
  else pileView(zone, owner);
}
/* Fields to send a card to, the owner's first. */
const fieldChoices = (owner, pick) => el('div', { class: 'fieldpick' },
  ...[...new Set([owner, ...Array(S.players).keys()])].map(i =>
    el('button', { type: 'button', data: { field: i }, onclick: () => pick(i) }, dot(i), S.fields[i].name, i === owner ? ' (owner)' : null)));
function returnDialog(zone, owner, o) {
  const rec = S.piles[zone][owner].find(r => r.o === o);
  const many = rec.count > 1 ? howMany(rec.count) : null;
  layerDialog(() => pileCard(zone, owner, o), `Return ${rec.n}`,
    many?.node, el('p', { class: 'status' }, 'To which field?'),
    fieldChoices(owner, i => {
      const amount = many ? many.value() : 1;
      change(() => {
        for (let k = 0; k < amount; k++) {
          const c = newCard({ o: rec.o, n: rec.n, faces: rec.faces, token: false }, i);
          c.owner = owner; c.group = newGroup();
          if (i === owner) { normalize(); joinPile(c); }
        }
        takeFromPile(zone, owner, o, amount);
      });
      afterMove(zone, owner, o);
      toast(`${amount > 1 ? `${amount} × ` : ''}${rec.n} returned to ${S.fields[i].name}`);
    }));
}
function movePile(zone, owner, o, to) {
  const rec = S.piles[zone][owner].find(r => r.o === o);
  const go = amount => {
    change(() => { addToPile(to, owner, rec, amount); takeFromPile(zone, owner, o, amount); });
    afterMove(zone, owner, o);
    toast(`${amount > 1 ? `${amount} × ` : ''}${rec.n} moved to ${ZONES[to].toLowerCase()}`);
  };
  if (rec.count === 1) return go(1);
  const many = howMany(rec.count);
  layerDialog(() => pileCard(zone, owner, o), `Move ${rec.n} to ${ZONES[to].toLowerCase()}`,
    many.node, btn('Move', () => go(many.value()), { class: 'add' }));
}
/* Copies are new cards on the field; the pile keeps its count. */
function pileCopyDialog(zone, owner, o) {
  const rec = S.piles[zone][owner].find(r => r.o === o);
  const printed = (ART[o] || rec.faces)[0];
  const qty = quantity();
  const p = el('input', { type: 'text', placeholder: printed.p ?? '–', maxlength: 4, inputmode: 'numeric', 'aria-label': 'Custom power' });
  const h = el('input', { type: 'text', placeholder: printed.h ?? '–', maxlength: 4, inputmode: 'numeric', 'aria-label': 'Custom toughness' });
  let target = owner;
  const choices = fieldChoices(owner, i => { target = i; mark(); });
  const mark = () => choices.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.field) === target)));
  mark();
  const add = asToken => {
    const amount = qty.value(), power = p.value.trim(), tough = h.value.trim();
    change(() => {
      for (let k = 0; k < amount; k++) {
        const c = newCard({ o: rec.o, n: rec.n, faces: rec.faces, token: asToken }, target);
        c.tcopy = asToken;
        if (power !== '' || tough !== '') c.base = { p: power === '' ? null : power, h: tough === '' ? null : tough };
        c.group = newGroup(); normalize(); joinPile(c);
      }
    });
    pileCard(zone, owner, o);
    toast(`${amount} ${asToken ? 'token ' : ''}cop${amount > 1 ? 'ies' : 'y'} added to ${S.fields[target].name}`);
  };
  layerDialog(() => pileCard(zone, owner, o), `Copy ${rec.n}`, qty.node,
    el('p', { class: 'status' }, 'Onto which field?'), choices,
    el('div', { class: 'custom' }, el('span', {}, 'Custom P/T'), p, el('b', {}, '/'), h),
    btn('Add copy', () => add(false), { class: 'add' }), btn('Add token copy', () => add(true), { class: 'add' }));
}

/* ---------- reset ---------- */
function resetDialog() {
  const keep = el('input', { type: 'checkbox' });
  openId = null;
  overlay('center', el('div', { class: 'dialog', role: 'dialog', 'aria-label': 'Reset game' },
    el('h2', {}, 'Reset game?'),
    el('p', { class: 'status' }, 'Clears every field, graveyard and exile pile. This cannot be undone.'),
    el('label', { class: 'check' }, keep, 'Keep commanders'),
    el('div', { class: 'confirmrow' }, btn('Cancel', closeOverlay), btn('Confirm', () => {
      const kept = keep.checked ? Object.values(S.cards).filter(c => c.commander) : [];
      S.cards = {};
      for (const c of kept) { sendHome(c); c.tax = 0; S.cards[c.id] = c; }
      S.piles = emptyPiles();
      history_.length = 0;
      attaching = null; focus = null;
      closeOverlay(); persist(); render();
      toast('New game ready');
    }, { class: 'danger' }))));
}

function showCard(id) {
  const c = S.cards[id];
  if (!c) return closeOverlay();
  openId = id;
  const redo = fn => () => { fn(); showCard(id); };
  const attached = kids(id);
  const host = c.host && S.cards[c.host];
  const idle = waiting(c);
  const panel = el('div', { class: 'panel' },
    el('h2', {}, face(c).n),
    el('p', { class: 'where' }, `${S.fields[c.field].name}${host ? ` · attached to ${face(host).n}` : ''}`),
    ptChanged(c) || hasPT(c) || is(c, 'Creature') ? el('p', { class: 'now' }, `Now ${currentPT(c)}`,
      c.counters ? el('small', {}, ` includes ${Math.abs(c.counters)} ${c.counters > 0 ? '+1/+1' : '-1/-1'} counter(s)`) : null) : null,
    c.owner !== c.field ? el('p', { class: 'where' }, dot(c.owner), `Owned by ${S.fields[c.owner].name}`) : null,
    c.commander ? el('p', { class: 'where' }, `Commander · ${idle ? 'in command zone' : 'on field'} · tax +${c.tax}`) : null,
    idle ? null : btn('Counters', () => counterDialog({ id }), { class: 'counterbtn' }),
    el('div', { class: 'actions' },
      btn('Add copy', () => copyDialog(id), { class: 'add' }),
      idle ? null : btn('Destroy', () => { closeOverlay(); change(() => removeCards([id], 'grave')); }, { class: 'danger' }),
      idle ? null : btn('Exile', () => { closeOverlay(); change(() => removeCards([id], 'exile')); }, { class: 'exilebtn' }),
      btn('Remove', () => { closeOverlay(); change(() => removeCards([id])); }),
      c.commander ? null : btn('Attach to…', () => { attaching = id; closeOverlay(); render(); }),
      host ? btn('Detach', redo(() => detach(id))) : null,
      idle ? null : btn(c.tapped ? 'Untap' : 'Tap', redo(() => change(() => { S.cards[id].tapped = !S.cards[id].tapped; }))),
      c.faces.length > 1 ? btn('Flip', redo(() => change(() => {
        const x = S.cards[id]; x.face = (x.face + 1) % x.faces.length; if (!x.host && x.section !== 'Commander') x.section = naturalSection(x);
      }))) : null),
    tokenMaker(c),
    attached.length ? el('div', { class: 'attachlist' }, el('h4', {}, 'Attached'),
      ...attached.map(a => el('div', {}, btn(face(a).n, () => showCard(a.id), { class: 'link' }),
        btn('Detach', redo(() => detach(a.id)))))) : null,
    btn('Close', closeOverlay, { class: 'cancel' }));
  overlay('preview', el('div', { class: 'view' }, el('div', { class: 'big', data: { id } }, cardImage(c, true), badges(c), ownerDot(c), tokenBadge(c)), panel));
}

/* One popup for counters and P/T, used for a single card ({ id }) or every creature on a field ({ field }). */
function counterDialog(target) {
  const whole = target.id === undefined;
  const list = () => whole ? Object.values(S.cards).filter(c => c.field === target.field && !waiting(c) && is(c, 'Creature'))
    : [S.cards[target.id]].filter(Boolean);
  const cards = list();
  if (!cards.length) { closeOverlay(); return whole ? toast('No creatures on that field.') : undefined; }
  let known = [];
  try { known = JSON.parse(localStorage.getItem(NAMES_STORE)) || []; } catch {}
  const again = fn => () => {
    const y = $('#overlay .dialog')?.scrollTop || 0;
    change(() => list().forEach(fn));
    counterDialog(target);
    const box = $('#overlay .dialog'); if (box) box.scrollTop = y;
  };
  // With several creatures a value is shown only when they all share it.
  const shared = (get, fmt) => { const values = new Set(cards.map(get)); return values.size === 1 ? fmt(get(cards[0])) : 'mixed'; };
  const row = (label, value, minus, plus) => el('div', { class: 'stepper' }, el('span', {}, label),
    btn('−', again(minus), { 'aria-label': `${label} minus one` }), el('output', {}, value),
    btn('+', again(plus), { 'aria-label': `${label} plus one` }));
  const field = (label, key, floor) => row(label, shared(c => c[key], floor ? String : signed),
    x => { x[key] = floor ? Math.max(0, x[key] - 1) : x[key] - 1; },
    x => { x[key] += 1; });
  const have = (c, name) => Object.hasOwn(c.custom, name) ? c.custom[name] : 0;
  // A custom counter that reaches zero is removed.
  const bump = (name, d) => x => {
    const next = { ...x.custom, [name]: have(x, name) + d };
    if (next[name] <= 0) delete next[name];
    x.custom = next;
  };
  const names = [...new Set(cards.flatMap(c => Object.keys(c.custom)))].sort();
  const input = el('input', { type: 'text', maxlength: 14, placeholder: 'e.g. Shield', 'aria-label': 'Custom counter name' });
  const addNamed = name => {
    name = name.trim();
    if (!name || name === '__proto__') return;
    try { localStorage.setItem(NAMES_STORE, JSON.stringify([name, ...known.filter(k => k !== name)].slice(0, 12))); } catch {}
    again(bump(name, 1))();
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') addNamed(input.value); });
  const unused = known.filter(k => !names.includes(k));
  const c = cards[0];
  const title = whole ? `Counters: all creatures, ${S.fields[target.field].name}` : `Counters: ${face(c).n}`;
  const note = whole ? `Each tap changes all ${cards.length} creature${cards.length > 1 ? 's' : ''}.`
    : hasPT(c) || is(c, 'Creature') ? `Now ${currentPT(c)}` : '';
  openId = null;
  overlay('center', el('div', { class: 'dialog', role: 'dialog', 'aria-label': 'Counters' },
    el('h2', {}, title), el('p', { class: 'status' }, note),
    field('+1/+1 counters', 'counters'), field('Power', 'dp'), field('Toughness', 'dt'), field('Generic', 'generic', true),
    ...names.map(name => row(name, shared(x => have(x, name), String), bump(name, -1), bump(name, 1))),
    el('div', { class: 'newcounter' }, input, btn('Add custom', () => addNamed(input.value))),
    unused.length ? el('div', { class: 'chips' }, ...unused.map(k => btn(k, () => addNamed(k)))) : null,
    btn('Done', () => whole ? closeOverlay() : showCard(target.id), { class: 'add' })));
}

function openSearch(field, tokenMode, commander = false) {
  if (!CardDB.ready) return dataDialog();
  const list = el('ul', { class: 'results', role: 'listbox' });
  const input = el('input', { type: 'search', placeholder: tokenMode ? 'Token name, e.g. soldier' : 'Card name', autocomplete: 'off',
    autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go', 'aria-label': 'Search' });
  let hits = [], timer;
  const filters = { type: '', subtype: '', mv: '', colors: [], multi: false };
  const qty = quantity();
  const pick = h => { const n = commander ? 1 : qty.value(); closeOverlay(); addFromSearch(h, field, n, commander); };
  const LIMIT = tokenMode ? 60 : 40;
  const run = () => {
    hits = CardDB.search(input.value, tokenMode, LIMIT, filters);
    list.replaceChildren(...hits.map(h => {
      const f = h.f[0];
      const detail = [tokenMode ? (h.c ? h.c.split('').join('/') : 'Colorless') : null,
        !tokenMode && h.m !== undefined ? `MV ${h.m}` : null,
        f.p != null ? `${f.p}/${f.h}` : null, f.t].filter(Boolean).join(' · ');
      return el('li', {}, el('button', { type: 'button', role: 'option', onclick: () => pick(h) },
        tokenMode && f.img ? el('img', { src: f.img, alt: '', loading: 'lazy' }) : null,
        el('span', {}, el('b', {}, h.n), el('small', {}, detail), h.x ? el('small', { class: 'rules' }, h.x) : null)));
    }));
    const active = CardDB.filtering(filters);
    if ((input.value.trim() || active) && !hits.length) list.append(el('li', { class: 'none' }, active ? 'No match. Try removing a filter.' : 'No match. Try fewer letters.'));
    else if (hits.length === LIMIT) list.append(el('li', { class: 'none' }, `Showing the first ${LIMIT}. Type or filter to narrow.`));
  };
  const select = (label, key, options) => {
    const node = el('select', { 'aria-label': label }, el('option', { value: '' }, `Any ${label.toLowerCase()}`),
      ...options.map(o => el('option', { value: o }, o)));
    node.addEventListener('change', () => { filters[key] = node.value; run(); });
    return node;
  };
  const toggle = (label, name, flip) => {
    const node = btn(label, () => { node.setAttribute('aria-pressed', String(flip())); run(); },
      { class: 'toggle', 'aria-pressed': 'false', 'aria-label': name });
    return node;
  };
  const color = ([key, name]) => toggle(key, name, () => {
    const on = !filters.colors.includes(key);
    filters.colors = on ? [...filters.colors, key] : filters.colors.filter(k => k !== key);
    return on;
  });
  const subtype = el('input', { type: 'text', placeholder: 'Subtype, e.g. elf', 'aria-label': 'Subtype', autocomplete: 'off', spellcheck: 'false' });
  subtype.addEventListener('input', () => { filters.subtype = subtype.value; clearTimeout(timer); timer = setTimeout(run, 150); });
  const mv = tokenMode ? null : select('Mana value', 'mv', ['0', '1', '2', '3', '4', '5', '6', '7+']);
  if (mv && !CardDB.hasValues) mv.disabled = true;
  const types = tokenMode ? ['Creature', 'Artifact', 'Enchantment', 'Land']
    : ['Creature', 'Planeswalker', 'Artifact', 'Equipment', 'Enchantment', 'Land', 'Instant', 'Sorcery', 'Battle'];
  const panel = el('div', { class: 'filters', hidden: '' },
    select('Type', 'type', types), subtype, mv,
    el('div', { class: 'colors' }, ...[['W', 'White'], ['U', 'Blue'], ['B', 'Black'], ['R', 'Red'], ['G', 'Green'], ['C', 'Colorless']].map(color),
      toggle('Multi', 'Multicolor', () => (filters.multi = !filters.multi))),
    !tokenMode && !CardDB.hasValues ? btn('Update card data to filter by mana value', dataDialog) : null);
  const showFilters = btn('Filters', () => { panel.hidden = !panel.hidden; if (!panel.hidden) input.blur(); }, { class: 'filterbtn' });
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 120); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(timer); run(); if (hits[0]) pick(hits[0]); } });
  overlay('top', el('div', { class: 'search' },
    el('div', { class: 'searchhead' }, el('strong', {}, `${commander ? 'Commander' : tokenMode ? 'Token' : 'Card'} → ${S.fields[field].name}`), showFilters, btn('Close', closeOverlay)),
    input, commander ? null : qty.node, panel, list));
  input.focus();
}

// One download at a time, which keeps going if the window is closed and reopened.
const job = { running: false, failed: false, message: '', task: null, show: null };
const savedSummary = () => `${CardDB.counts.cards.toLocaleString()} cards and ${CardDB.counts.tokens.toLocaleString()} tokens`;
async function runJob(task) {
  if (job.running) return;
  Object.assign(job, { running: true, failed: false, task, message: 'Starting…' });
  const say = m => { job.message = m; job.show?.(); };
  job.show?.();
  let lock;
  try { lock = await navigator.wakeLock?.request('screen'); } catch {} // keep the screen on
  try {
    await task(say);
    job.message = `Done. ${savedSummary()} ready.`;
  } catch (e) {
    job.failed = true;
    job.message = `${e.message}${CardDB.ready ? ' Your earlier card list is still in use.' : ''}`;
  }
  lock?.release().catch(() => {});
  job.running = false;
  job.show?.();
}
function dataDialog() {
  const status = el('p', { class: 'status', role: 'status' });
  const start = btn(CardDB.ready ? 'Update from Scryfall' : 'Download card list', () => runJob(say => CardDB.download(say)), { class: 'add' });
  const retry = btn('Retry', () => runJob(job.task), { class: 'add' });
  const file = el('input', { type: 'file', onchange: () => {
    const picked = file.files[0];
    if (picked) runJob(say => CardDB.importFile(picked, say));
  } });
  job.show = () => {
    status.textContent = job.message || (CardDB.ready ? `${savedSummary()} saved ${new Date(CardDB.updated).toLocaleDateString()}.`
      : 'The card list has to be downloaded once before you can search. Use Wi-Fi.');
    status.classList.toggle('failed', job.failed);
    retry.hidden = !job.failed;
    start.hidden = job.failed;
    start.disabled = file.disabled = job.running;
  };
  dialog('Card data', status, start, retry,
    el('label', { class: 'file' }, 'Or load a downloaded Oracle Cards file', file),
    el('small', { class: 'hint' }, `App version ${VERSION}`));
  job.show();
}

/* ---------- touch: tap to enlarge, hold to drag ---------- */
let press = null, drag = null, swallowClick = false;
const HOLD = 280, SLOP = 10;

document.addEventListener('pointerdown', e => {
  if (!e.isPrimary || e.button > 0) return;
  swallowClick = false;
  const handle = e.target.closest('.handle');
  const node = handle || e.target.closest('.card, .big');
  if (!node) return;
  const ids = handle ? members(handle.dataset.group).map(c => c.id) : [node.dataset.id];
  press = { id: ids[0], ids, handle: !!handle, x: e.clientX, y: e.clientY, node, big: node.classList.contains('big'), pointer: e.pointerId };
  press.timer = setTimeout(startDrag, HOLD);
});
document.addEventListener('pointermove', e => {
  if (drag && e.pointerId === drag.pointer) { drag.x = e.clientX; drag.y = e.clientY; moveDrag(); return; }
  if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > SLOP) {
    if (!press.handle) return cancelPress(); // it is a scroll
    clearTimeout(press.timer); startDrag(); // the handle drags straight away
  }
});
document.addEventListener('pointerup', e => {
  if (drag && e.pointerId === drag.pointer) { drag.x = e.clientX; drag.y = e.clientY; return endDrag(true); }
  if (press && press.handle) toast('Drag this handle to move the whole stack.');
  else if (press && !press.big) {
    const id = press.id;
    cancelPress();
    swallowClick = true;
    if (attaching) {
      const src = attaching;
      if (src !== id && canAttach(src, id)) { attaching = null; attach(src, id); render(); }
      else toast('Pick a different card.');
    } else setTimeout(() => showCard(id), 0);
  }
  cancelPress();
});
document.addEventListener('pointercancel', () => { cancelPress(); if (drag) endDrag(false); });
// The click that follows a tap or drag must not press whatever is now under the finger.
document.addEventListener('click', e => { if (swallowClick) { swallowClick = false; e.stopPropagation(); e.preventDefault(); } }, true);
document.addEventListener('touchmove', e => { if (drag) e.preventDefault(); }, { passive: false });
document.addEventListener('contextmenu', e => { if (!e.target.closest('input')) e.preventDefault(); });

function cancelPress() { if (press) clearTimeout(press.timer); press = null; }
function startDrag() {
  const p = press; press = null;
  const c = p && S.cards[p.id];
  if (!c) return;
  // Hide, don't remove, the enlarged view: removing the touched element makes Chrome drop the next tap.
  if (p.big) $('#overlay').style.visibility = 'hidden';
  navigator.vibrate?.(25);
  const ghost = el('div', { id: 'ghost' }, cardImage(c), p.handle ? el('span', { class: 'qty' }, `×${p.ids.length}`) : null, c.owner !== c.field ? dot(c.owner, 'owner') : null, tokenBadge(c), el('div', { class: 'hint' }));
  const dock = el('div', { id: 'dock' }, ...[...Array(S.players).keys()].map(i =>
    el('div', { class: 'drop' + (i === c.field ? ' own' : ''), data: { field: i } }, dot(i), S.fields[i].name)));
  document.body.append(ghost, dock);
  document.body.classList.add('dragging');
  p.ids.forEach(id => document.querySelector(`#board .card[data-id="${id}"]`)?.classList.add('lifted'));
  drag = { big: p.big, handle: p.handle, ids: p.ids, id: p.id, x: p.x, y: p.y, pointer: p.pointer, ghost, dock, target: null, moved: false, sx: p.x, sy: p.y };
  moveDrag();
  drag.raf = requestAnimationFrame(autoScroll);
}
/* The stack the dropped card should go in front of, judged by finger position. */
function insertionPoint(sec) {
  if (!sec) return null;
  for (const unit of sec.querySelectorAll('.stack')) {
    const own = [...unit.querySelectorAll('.card')].every(n => drag.ids.includes(n.dataset.id));
    if (own) continue;
    const r = unit.getBoundingClientRect();
    if (drag.y < r.top || (drag.y <= r.bottom && drag.x < r.left + r.width / 2)) return unit.dataset.unit;
  }
  return null;
}
function findTarget() {
  const c = S.cards[drag.id];
  for (const n of document.elementsFromPoint(drag.x, drag.y)) {
    const card = n.closest('.card');
    if (card) {
      const t = S.cards[card.dataset.id];
      const mine = drag.ids.some(id => subtree(id).some(s => s.id === t.id));
      if (mine || t.id === c.host) return null;
      if (t.group === c.group) return null; // dropped back on its own stack
      if (!kids(c.id).length && canPile(t) && alike(c, t)) {
        if (members(t.group).length < MAX_PILE) return { kind: 'pile', node: card, onto: t.id, label: 'Add to stack' };
        // A full stack: fall through and place beside it.
      } else if (!drag.handle && !(t.o === c.o && t.face === c.face) && canAttach(c.id, t.id)) {
        // A different card: attach. The same card with differences is placed beside it instead.
        return { kind: 'attach', node: card, host: t.id, label: `Attach to ${face(t).n}` };
      }
      continue;
    }
    const drop = n.closest('.drop');
    if (drop) {
      const i = Number(drop.dataset.field);
      return { kind: 'move', node: drop, field: i, section: null, label: `Move to ${S.fields[i].name}` };
    }
    if (n.closest('#dock')) return null;
    const field = n.closest('.field');
    if (field) {
      const i = Number(field.dataset.field);
      const sec = n.closest('.sec');
      let section = sec?.dataset.section ?? null;
      if (section === 'Commander') section = null; // only the + button makes a commander
      const label = i === c.field ? (section ? `Move to ${section}` : c.host ? 'Detach' : '') :
        `Move to ${S.fields[i].name}`;
      return { kind: 'move', node: i === c.field && section ? sec : field, field: i, section, label, before: section ? insertionPoint(sec) : null };
    }
  }
  return null;
}
function moveDrag() {
  if (Math.hypot(drag.x - drag.sx, drag.y - drag.sy) > SLOP) drag.moved = true;
  drag.ghost.style.transform = `translate(${drag.x}px, ${drag.y}px)`;
  document.querySelectorAll('.over').forEach(n => n.classList.remove('over'));
  drag.target = drag.moved ? findTarget() : null;
  drag.target?.node.classList.add('over');
  drag.ghost.querySelector('.hint').textContent = drag.target?.label ?? '';
}
function autoScroll() {
  if (!drag) return;
  if (drag.moved) {
    const under = document.elementFromPoint(drag.x, drag.y);
    for (const box of [under?.closest('.body'), $('#board')]) {
      if (!box) continue;
      const r = box.getBoundingClientRect();
      const step = drag.y < r.top + 36 ? -8 : drag.y > r.bottom - 36 ? 8 : 0;
      const before = box.scrollTop;
      box.scrollTop += step;
      if (box.scrollTop !== before) { moveDrag(); break; }
    }
  }
  drag.raf = requestAnimationFrame(autoScroll);
}
function endDrag(drop) {
  const d = drag; drag = null;
  cancelAnimationFrame(d.raf);
  d.ghost.remove(); d.dock.remove();
  document.body.classList.remove('dragging');
  document.querySelectorAll('.over, .lifted').forEach(n => n.classList.remove('over', 'lifted'));
  swallowClick = true;
  if (d.big) setTimeout(closeOverlay, 0);
  render();
  const t = d.target;
  if (!drop || !d.moved || !t || !S.cards[d.id]) return;
  if (t.kind === 'attach') attach(d.id, t.host);
  else if (t.kind === 'pile') pileOnto(d.ids, t.onto);
  else moveCards(d.ids, t.field, t.section, t.before);
}

/* ---------- top bar ---------- */
$('#players').addEventListener('change', e => {
  const n = Number(e.target.value);
  const hidden = Object.values(S.cards).filter(c => c.field >= n).length;
  change(() => { S.players = n; });
  if (hidden) toast(`${hidden} card(s) on hidden fields are kept and return if you add players.`);
});
$('#smaller').addEventListener('click', () => { S.size = Math.max(0, S.size - 1); persist(); render(); });
$('#bigger').addEventListener('click', () => { S.size = Math.min(SIZES.length - 1, S.size + 1); persist(); render(); });
$('#undo').addEventListener('click', undo);
$('#destroyAll').addEventListener('click', () => destroyDialog([...Array(S.players).keys()], 'the whole battlefield'));
$('#data').addEventListener('click', dataDialog);
$('#exileAll').addEventListener('click', () => destroyDialog([...Array(S.players).keys()], 'the whole battlefield', 'exile'));
$('#reset').addEventListener('click', resetDialog);
$('#full').addEventListener('click', () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.());
$('#overlay').addEventListener('click', e => {
  // Tapping the dark area outside a window closes it.
  if (e.target.id === 'overlay' || e.target.classList.contains('view')) dismiss();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#overlay').hidden) dismiss(); });

normalize();
render();
CardDB.load().then(ok => { if (!ok) dataDialog(); });
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
