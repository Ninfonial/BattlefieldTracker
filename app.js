/* Battlefield tracker: state, rendering, touch controls. */
'use strict';
const SECTIONS = ['Creatures', 'Planeswalkers', 'Battles', 'Artifacts', 'Enchantments', 'Lands', 'Other'];
const DESTROY = [['Artifacts', 'Artifact'], ['Creatures', 'Creature'], ['Enchantments', 'Enchantment'], ['Lands', 'Land'], ['All', null]];
const SIZES = [54, 68, 84, 104, 128];
const STORE = 'battlefield-state-v1';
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
const fresh = () => ({
  players: 4, size: 1, nextId: 1,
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
function naturalSection(c) {
  const hit = [['Creature', 'Creatures'], ['Planeswalker', 'Planeswalkers'], ['Battle', 'Battles'],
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
const hasPT = c => face(c).p != null || face(c).h != null;
const modified = c => c.counters || c.dp || c.dt;
const currentPT = c => `${stat(face(c).p, c.counters + c.dp)}/${stat(face(c).h, c.counters + c.dt)}`;

/* ---------- actions ---------- */
function newCard(data, field) {
  const id = 'c' + S.nextId++;
  const c = { id, field, host: null, order: S.nextId, o: data.o, n: data.n, faces: structuredClone(data.faces),
    face: 0, tapped: false, counters: 0, dp: 0, dt: 0, token: !!data.token };
  c.section = naturalSection(c);
  S.cards[id] = c;
  return c;
}
async function addFromSearch(entry, field) {
  let made;
  change(() => { made = newCard({ o: entry.o, n: entry.n, faces: entry.f, token: entry.k }, field).id; });
  toast(`${entry.n} added to ${S.fields[field].name}`);
  const better = await CardDB.plainPrinting(entry);
  if (!better) return;
  ART[entry.o] = better;
  try { localStorage.setItem(ART_STORE, JSON.stringify(ART)); } catch {}
  if (drag) return; // the end of the drag redraws
  render();
  if (openId === made) showCard(made);
}
function copyCard(id) {
  const c = S.cards[id];
  change(() => {
    const n = newCard(c, c.field);
    n.face = c.face; n.section = rootOf(c).id === c.id ? c.section : naturalSection(n);
  });
  toast(`Copy of ${face(c).n} added`);
}
/* Remove cards. Auras on a removed card go with it; other attachments stay on the field. */
function removeCards(ids) {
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
  gone.forEach(id => delete S.cards[id]);
  return gone.size;
}
const targets = (fieldList, type) => Object.values(S.cards)
  .filter(c => fieldList.includes(c.field) && (!type || is(c, type))).map(c => c.id);

function setField(id, field) { subtree(id).forEach(c => { c.field = field; }); }
function moveCard(id, field, section) {
  change(() => {
    const c = S.cards[id];
    const sameField = c.field === field;
    const wasAttached = !!c.host;
    if (sameField && !wasAttached && (!section || c.section === section)) return;
    c.host = null;
    // Same player: the section you drop on wins. Another player: sorted by card type.
    c.section = sameField && section ? section : (wasAttached || !sameField ? naturalSection(c) : c.section);
    c.order = S.nextId++;
    setField(id, field);
  });
}
const canAttach = (id, hostId) => id !== hostId && S.cards[hostId] && !subtree(id).some(c => c.id === hostId) && S.cards[id].host !== hostId;
function attach(id, hostId) {
  if (!canAttach(id, hostId)) return;
  const name = face(S.cards[id]).n, host = face(S.cards[hostId]).n;
  change(() => {
    const c = S.cards[id];
    c.host = hostId; c.order = S.nextId++;
    setField(id, S.cards[hostId].field);
  });
  toast(`${name} attached to ${host}`);
}
function detach(id) {
  change(() => { const c = S.cards[id]; c.host = null; c.section = naturalSection(c); c.order = S.nextId++; });
}
function bumpCounters(field, d) {
  const list = Object.values(S.cards).filter(c => c.field === field && is(c, 'Creature'));
  if (!list.length) return toast('No creatures on that field.');
  change(() => list.forEach(c => { c.counters += d; }));
  toast(`${d > 0 ? '+1/+1' : '-1/-1'} counter on ${list.length} creature${list.length > 1 ? 's' : ''}`);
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
  if (!modified(c)) return null;
  const b = el('div', { class: 'badges' });
  if (c.counters) b.append(el('span', { class: 'chip counter' + (c.counters < 0 ? ' neg' : '') },
    `● ${Math.abs(c.counters)}× ${c.counters > 0 ? '+1/+1' : '-1/-1'}`));
  if (c.dp || c.dt) b.append(el('span', { class: 'chip mod' }, `mod ${signed(c.dp)}/${signed(c.dt)}`));
  if (hasPT(c) || is(c, 'Creature')) b.append(el('span', { class: 'pt' }, currentPT(c)));
  return b;
}
function cardNode(c) {
  return el('div', { class: 'card' + (c.tapped ? ' tapped' : ''), data: { id: c.id }, 'aria-label': face(c).n },
    el('div', { class: 'turn' }, cardImage(c)), badges(c));
}
/* A host card with everything attached to it fanned out behind, name strips showing. */
function stackNode(root) {
  const attached = subtree(root.id).slice(1).reverse();
  const stack = el('div', { class: 'stack' + (root.tapped ? ' hosttapped' : '') });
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
function fieldNode(i) {
  const f = S.fields[i];
  const mine = Object.values(S.cards).filter(c => c.field === i);
  const body = el('div', { class: 'body' });
  for (const name of SECTIONS) {
    const roots = mine.filter(c => !c.host && c.section === name).sort((a, b) => a.order - b.order);
    body.append(el('section', { class: roots.length ? 'sec' : 'sec empty', data: { section: name } },
      el('h3', {}, name, roots.length ? el('span', {}, String(roots.length)) : null),
      el('div', { class: 'row' }, ...roots.map(stackNode))));
  }
  return el('article', { class: 'field', data: { field: i } },
    el('header', {},
      btn(f.name, () => rename(i), { class: 'name', title: 'Rename' }),
      btn(focus === i ? '✕ Close' : '⛶', () => { focus = focus === i ? null : i; render(); },
        { class: 'zoom', 'aria-label': focus === i ? 'Back to all fields' : 'Show this field full screen' }),
      el('div', { class: 'tools' },
        btn('+ Card', () => openSearch(i, false), { class: 'add' }),
        btn('+ Token', () => openSearch(i, true), { class: 'token' }),
        el('span', { class: 'counters' },
          btn('−', () => bumpCounters(i, -1), { 'aria-label': 'Remove a counter from all creatures' }),
          el('em', {}, 'counters'),
          btn('+', () => bumpCounters(i, 1), { 'aria-label': 'Add a counter to all creatures' })),
        btn('Destroy', () => destroyDialog([i], f.name), { class: 'danger' }))),
    body);
}
function render() {
  const board = $('#board');
  const scrolls = [...board.querySelectorAll('.field')].map(n => [n.dataset.field, n.querySelector('.body').scrollTop]);
  const top = board.scrollTop;
  document.documentElement.style.setProperty('--cw', SIZES[S.size] + 'px');
  if (focus !== null && focus >= S.players) focus = null;
  const list = focus === null ? [...Array(S.players).keys()] : [focus];
  board.className = focus === null ? `p${S.players}` : 'focused';
  board.replaceChildren(...list.map(fieldNode));
  for (const [i, y] of scrolls) { const n = board.querySelector(`.field[data-field="${i}"] .body`); if (n) n.scrollTop = y; }
  board.scrollTop = top;
  $('#players').value = S.players;
  $('#undo').disabled = !history_.length;
  const bar = $('#banner');
  bar.hidden = !attaching;
  if (attaching) bar.replaceChildren(el('span', {}, `Tap the card to attach ${face(S.cards[attaching]).n} to`),
    btn('Cancel', () => { attaching = null; render(); }));
}

/* ---------- overlays ---------- */
function overlay(cls, content) {
  const o = $('#overlay');
  o.className = cls; o.hidden = false;
  o.replaceChildren(content);
}
function closeOverlay() { openId = null; $('#overlay').style.visibility = ''; $('#overlay').hidden = true; $('#overlay').replaceChildren(); }
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}
function dialog(title, ...content) {
  overlay('center', el('div', { class: 'dialog', role: 'dialog', 'aria-label': title },
    el('h2', {}, title), ...content, btn('Cancel', closeOverlay, { class: 'cancel' })));
}
function rename(i) {
  const input = el('input', { value: S.fields[i].name, maxlength: 24, 'aria-label': 'Player name' });
  const ok = () => { const v = input.value.trim(); closeOverlay(); if (v) change(() => { S.fields[i].name = v; }); };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') ok(); });
  dialog('Rename field', input, btn('Save', ok, { class: 'add' }));
  input.select();
}
function destroyDialog(fieldList, where) {
  dialog(`Destroy on ${where}`, ...DESTROY.map(([label, type]) => {
    const n = targets(fieldList, type).length;
    return btn(`${label} (${n})`, () => {
      closeOverlay();
      let total = 0;
      change(() => { total = removeCards(targets(fieldList, type)); });
      toast(`${total} card${total === 1 ? '' : 's'} removed. Undo brings them back.`);
    }, { class: 'danger', disabled: n ? false : '' });
  }));
}

function showCard(id) {
  const c = S.cards[id];
  if (!c) return closeOverlay();
  openId = id;
  const redo = fn => () => { fn(); showCard(id); };
  const adjust = (key, d) => redo(() => change(() => { S.cards[id][key] += d; }));
  const stepper = (label, key) => el('div', { class: 'stepper', data: { stat: key } },
    el('span', {}, label), btn('−', adjust(key, -1), { 'aria-label': `${label} minus one` }),
    el('output', {}, signed(c[key])), btn('+', adjust(key, 1), { 'aria-label': `${label} plus one` }));
  const attached = kids(id);
  const host = c.host && S.cards[c.host];
  const panel = el('div', { class: 'panel' },
    el('h2', {}, face(c).n),
    el('p', { class: 'where' }, `${S.fields[c.field].name}${host ? ` · attached to ${face(host).n}` : ''}`),
    modified(c) || hasPT(c) || is(c, 'Creature') ? el('p', { class: 'now' }, `Now ${currentPT(c)}`,
      c.counters ? el('small', {}, ` includes ${Math.abs(c.counters)} ${c.counters > 0 ? '+1/+1' : '-1/-1'} counter(s)`) : null) : null,
    stepper('Power', 'dp'), stepper('Toughness', 'dt'),
    el('div', { class: 'actions' },
      btn('Add copy', () => { copyCard(id); closeOverlay(); }, { class: 'add' }),
      btn('Delete', () => { closeOverlay(); change(() => removeCards([id])); }, { class: 'danger' }),
      btn('Attach to…', () => { attaching = id; closeOverlay(); render(); }),
      host ? btn('Detach', redo(() => detach(id))) : null,
      btn(c.tapped ? 'Untap' : 'Tap', redo(() => change(() => { S.cards[id].tapped = !S.cards[id].tapped; }))),
      c.faces.length > 1 ? btn('Flip', redo(() => change(() => {
        const x = S.cards[id]; x.face = (x.face + 1) % x.faces.length; if (!x.host) x.section = naturalSection(x);
      }))) : null),
    attached.length ? el('div', { class: 'attachlist' }, el('h4', {}, 'Attached'),
      ...attached.map(a => el('div', {}, btn(face(a).n, () => showCard(a.id), { class: 'link' }),
        btn('Detach', redo(() => detach(a.id)))))) : null,
    btn('Close', closeOverlay, { class: 'cancel' }));
  overlay('preview', el('div', { class: 'view' }, el('div', { class: 'big', data: { id } }, cardImage(c, true), badges(c)), panel));
}

function openSearch(field, tokenMode) {
  if (!CardDB.ready) return dataDialog();
  const list = el('ul', { class: 'results', role: 'listbox' });
  const input = el('input', { type: 'search', placeholder: tokenMode ? 'Token name, e.g. soldier' : 'Card name', autocomplete: 'off',
    autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go', 'aria-label': 'Search' });
  let hits = [], timer;
  const pick = h => { closeOverlay(); addFromSearch(h, field); };
  const run = () => {
    hits = CardDB.search(input.value, tokenMode, tokenMode ? 60 : 25);
    list.replaceChildren(...hits.map(h => {
      const f = h.f[0];
      const detail = [tokenMode ? (h.c ? h.c.split('').join('/') : 'Colorless') : null,
        f.p != null ? `${f.p}/${f.h}` : null, f.t].filter(Boolean).join(' · ');
      return el('li', {}, el('button', { type: 'button', role: 'option', onclick: () => pick(h) },
        tokenMode && f.img ? el('img', { src: f.img, alt: '', loading: 'lazy' }) : null,
        el('span', {}, el('b', {}, h.n), el('small', {}, detail), h.x ? el('small', { class: 'rules' }, h.x) : null)));
    }));
    if (input.value.trim() && !hits.length) list.append(el('li', { class: 'none' }, 'No match. Try fewer letters.'));
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 120); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(timer); run(); if (hits[0]) pick(hits[0]); } });
  overlay('top', el('div', { class: 'search' },
    el('div', { class: 'searchhead' }, el('strong', {}, `${tokenMode ? 'Token' : 'Card'} → ${S.fields[field].name}`), btn('Close', closeOverlay)),
    input, list));
  input.focus();
}

function dataDialog() {
  const status = el('p', { class: 'status' }, CardDB.ready
    ? `${CardDB.counts.cards.toLocaleString()} cards and ${CardDB.counts.tokens.toLocaleString()} tokens saved ${new Date(CardDB.updated).toLocaleDateString()}.`
    : 'The card list has to be downloaded once before you can search. Use Wi-Fi.');
  const say = m => { status.textContent = m; };
  let busy = false;
  const run = async job => {
    if (busy) return;
    busy = true;
    try { await job(); say(`Done. ${CardDB.counts.cards.toLocaleString()} cards and ${CardDB.counts.tokens.toLocaleString()} tokens ready.`); }
    catch (e) { say(`That did not work: ${e.message} You can instead download "Oracle Cards" from scryfall.com/docs/api/bulk-data and load the file below.`); }
    busy = false;
  };
  const file = el('input', { type: 'file', onchange: () => file.files[0] && run(() => CardDB.importFile(file.files[0], say)) });
  dialog('Card data', status,
    btn(CardDB.ready ? 'Update from Scryfall' : 'Download card list', () => run(() => CardDB.download(say)), { class: 'add' }),
    el('label', { class: 'file' }, 'Or load a downloaded Oracle Cards file', file));
}

/* ---------- touch: tap to enlarge, hold to drag ---------- */
let press = null, drag = null, swallowClick = false;
const HOLD = 280, SLOP = 10;

document.addEventListener('pointerdown', e => {
  if (!e.isPrimary || e.button > 0) return;
  swallowClick = false;
  const node = e.target.closest('.card, .big');
  if (!node) return;
  press = { id: node.dataset.id, x: e.clientX, y: e.clientY, node, big: node.classList.contains('big'), pointer: e.pointerId };
  press.timer = setTimeout(startDrag, HOLD);
});
document.addEventListener('pointermove', e => {
  if (drag && e.pointerId === drag.pointer) { drag.x = e.clientX; drag.y = e.clientY; moveDrag(); return; }
  if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > SLOP) cancelPress(); // it is a scroll
});
document.addEventListener('pointerup', e => {
  if (drag && e.pointerId === drag.pointer) { drag.x = e.clientX; drag.y = e.clientY; return endDrag(true); }
  if (press && !press.big) {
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
  const ghost = el('div', { id: 'ghost' }, cardImage(c), el('div', { class: 'hint' }));
  const dock = el('div', { id: 'dock' }, ...[...Array(S.players).keys()].map(i =>
    el('div', { class: 'drop' + (i === c.field ? ' own' : ''), data: { field: i } }, S.fields[i].name)));
  document.body.append(ghost, dock);
  document.body.classList.add('dragging');
  document.querySelectorAll(`.card[data-id="${p.id}"]`).forEach(n => n.classList.add('lifted'));
  drag = { big: p.big, id: p.id, x: p.x, y: p.y, pointer: p.pointer, ghost, dock, target: null, moved: false, sx: p.x, sy: p.y };
  moveDrag();
  drag.raf = requestAnimationFrame(autoScroll);
}
function findTarget() {
  const c = S.cards[drag.id];
  for (const n of document.elementsFromPoint(drag.x, drag.y)) {
    const card = n.closest('.card');
    if (card) {
      const own = subtree(drag.id).some(s => s.id === card.dataset.id);
      if (!own && card.dataset.id !== c.host) {
        const host = S.cards[card.dataset.id];
        return { kind: 'attach', node: card, host: host.id, label: `Attach to ${face(host).n}` };
      }
      if (own) return null;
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
      const section = sec?.dataset.section ?? null;
      const label = i === c.field ? (section ? `Move to ${section}` : c.host ? 'Detach' : '') :
        `Move to ${S.fields[i].name}`;
      return { kind: 'move', node: i === c.field && sec ? sec : field, field: i, section, label };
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
  else moveCard(d.id, t.field, t.section);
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
$('#full').addEventListener('click', () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.());
$('#overlay').addEventListener('click', e => {
  // Tapping the dark area outside a window closes it.
  if (e.target.id === 'overlay' || e.target.classList.contains('view')) closeOverlay();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeOverlay(); });

render();
CardDB.load().then(ok => { if (!ok) dataDialog(); });
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
