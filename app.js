/* Battlefield tracker: state, rendering, touch controls. */
'use strict';
const SECTIONS = ['Creatures', 'Emblems', 'Planeswalkers', 'Artifacts', 'Equipment', 'Enchantments', 'Lands', 'Other'];
/* How a field draws them (v23): creatures with planeswalkers at the far right, then everything else, then lands. */
const ROWS = [['Creatures', 'Planeswalkers'], ['Emblems', 'Artifacts', 'Equipment', 'Enchantments', 'Other'], ['Lands']];
const SHOWN = ROWS.flat();
const DESTROY = [['Artifacts', 'Artifact'], ['Creatures', 'Creature'], ['Enchantments', 'Enchantment'], ['Lands', 'Land'], ['Tokens', 'token'], ['All', null]];
const SIZES = [54, 68, 84, 104, 128];
const STORE = 'battlefield-state-v1';
const MAX_PILE = 5;
const VERSION = 60;
const COMPACT_AT = 11;       // this many identical tokens become one tile
const MAX_LOG = 300, MAX_RECENT = 12, MAX_UNDO = 10, MAX_UNDO_CHARS = 40e6;
const NOTE_PICKS = ['Goaded', 'Can\'t block', 'Can\'t attack', 'Doesn\'t untap'];
const BOOST_WORDS = ['trample', 'flying', 'haste', 'first strike', 'double strike', 'deathtouch', 'lifelink', 'vigilance', 'menace', 'reach', 'indestructible', 'hexproof', 'unblockable'];
const ZONES = { grave: 'Graveyard', exile: 'Exile' };
const CARD_TYPES = ['Creature', 'Artifact', 'Enchantment', 'Planeswalker', 'Instant', 'Sorcery', 'Land', 'Battle', 'Kindred'];
// One fixed colour per field, used to show who owns a card.
const COLORS = [['Red', '#ff3b30'], ['Orange', '#ff9500'], ['Yellow', '#ffe100'], ['Green', '#2ecc40'],
  ['Blue', '#1e9bff'], ['Indigo', '#5b3df5'], ['Violet', '#ff5bd0'], ['White', '#ffffff']];
const NAMES_STORE = 'battlefield-counter-names-v1';
const CHARGE = 'Charge';
const CARD_TYPES_PICK = ['Artifact', 'Battle', 'Creature', 'Enchantment', 'Instant', 'Kindred', 'Land', 'Planeswalker', 'Sorcery'];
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
/* The arrow on a button that opens or folds something. Drawn, not a letter: ⌄ and ⌃ sit low and high in their line, so they were never in the middle (v52). */
function chevron(up = false) {
  const n = el('i', { class: 'chev' + (up ? ' up' : ''), 'aria-hidden': 'true' });
  n.innerHTML = '<svg viewBox="0 0 12 7" width="12" height="7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 1.25 6 5.75l4.5-4.5"/></svg>';
  return n;
}

/* ---------- state ---------- */
const emptyPiles = () => ({ grave: Array.from({ length: 8 }, () => []), exile: Array.from({ length: 8 }, () => []) });
const fresh = () => ({
  piles: emptyPiles(),
  version: 2, players: 4, size: 1, nextId: 1, monarch: null, log: [], recent: [],
  turn: 1, active: 0, first: 0,   // round number, whose turn it is, who went first
  dir: 1, had: [], seq: 0,        // turn order (1 clockwise, -1 reversed), who had a turn this round, turns ended so far
  done: {},                       // reminder chips already looked at, per turn (seq); not part of Undo
  layout: { mode: 'table', left: false, right: false, top: null },
  fields: Array.from({ length: 8 }, (_, i) => ({ name: `Player ${i + 1}` })),
  cards: {} // id -> {id, field, section, host, order, o, n, faces, face, tapped, counters, dp, dt, token}
});
let S = fresh();
try { const saved = JSON.parse(localStorage.getItem(STORE)); if (saved?.cards) S = saved; } catch {}
const history_ = [], redo_ = [];   // steps: { id, json }
let focus = null;        // field index shown full screen
let openId = null;       // card shown enlarged
let attaching = null;    // card waiting for an "attach to" target
let exiling = null;      // card waiting for an "exile with this" target
let sel = new Set();     // selected card ids (a view setting: not saved, not part of Undo)
let selecting = false;   // Select mode: tapping a card picks it instead of opening it
let boxMode = false;     // Select mode with one-finger box drawing

function persist() {
  try { localStorage.setItem(STORE, JSON.stringify(S)); }
  catch { nope('Could not save the board on this device.'); }
}
/* ---------- the undo history on the device ----------
   Kept in its own database: each step is a full copy of the board, too much for localStorage. Only new steps are written.
   S.sid names the saved board; the stored history is used only when it belongs to that same board.
   If it cannot be saved, the game itself still is: Undo then only lasts until the app closes. */
const undoStore = (() => {
  let stored = new Set(), ready = false, busy = false, again = false, failed = false;
  const open = () => new Promise((res, rej) => {
    const r = indexedDB.open('battlefield-undo', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('steps');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  async function run(mode, fn) {
    const db = await open();
    try {
      return await new Promise((res, rej) => {
        const t = db.transaction('steps', mode), out = fn(t.objectStore('steps'));
        t.oncomplete = () => res(out?.result);
        t.onabort = t.onerror = () => rej(t.error);
      });
    } finally { db.close(); }
  }
  async function write() {
    const all = [...history_, ...redo_], ids = new Set(all.map(x => x.id));
    const add = all.filter(x => !stored.has(x.id)), gone = [...stored].filter(id => !ids.has(id));
    const meta = { sid: S.sid, undo: history_.map(x => x.id), redo: redo_.map(x => x.id) };
    await run('readwrite', st => { gone.forEach(id => st.delete(id)); add.forEach(x => st.put(x.json, x.id)); st.put(meta, 'meta'); });
    stored = ids;
  }
  async function save() {
    if (!ready) return;
    if (busy) { again = true; return; }
    busy = true;
    try {
      do { again = false; await write(); } while (again);
      failed = false;
    } catch {
      // No room: start the stored copy again with the newest steps only.
      try {
        await run('readwrite', st => st.clear()); stored = new Set();
        if (!failed) { failed = true; history_.splice(0, Math.ceil(history_.length / 2)); await write(); render(); }
      } catch {}
    }
    busy = false;
    if (again) save();
  }
  /* Runs once at the start. Steps made before it finishes stay on top. */
  async function load() {
    const sid = S.sid, before = history_.length;
    try {
      const meta = await run('readonly', st => st.get('meta'));
      const keys = await run('readonly', st => st.getAllKeys());
      stored = new Set(keys.filter(k => k !== 'meta'));
      if (meta && sid && meta.sid === sid) {
        const get = ids => run('readonly', st => { const reqs = ids.map(id => st.get(id)); return { get result() { return reqs.map((r, i) => ({ id: ids[i], json: r.result })); } }; });
        const [undo, redo] = [await get(meta.undo), await get(meta.redo)];
        if ([...undo, ...redo].every(x => typeof x.json === 'string')) {
          history_.unshift(...undo);
          if (history_.length === undo.length && !before) redo_.unshift(...redo);
          // Saved by a version that kept more steps.
          history_.splice(0, Math.max(0, history_.length - MAX_UNDO));
          redo_.splice(0, Math.max(0, redo_.length - MAX_UNDO));
        }
      }
    } catch {}
    ready = true;
    $('#undo').disabled = !history_.length; $('#redo').disabled = !redo_.length;
    save();
  }
  return { save, load };
})();
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const step_ = json => ({ id: newId(), json });
/* The board changed: give it a new name, save it, then the history. */
function commit() { S.sid = newId(); persist(); undoStore.save(); }
/* Every change to the board goes through here so it can be undone and logged. */
let EV = null; // what happened during the change that is running
const note = (label, name) => EV?.moves.push([label, name]);
/* `merge`: quick taps on the same number (life, player counters) within a few seconds become one Undo step and one log line. */
let JOIN = {};
// Whether a change with this merge key would join the last Undo step.
const joins = merge => { const last = history_.at(-1); return !!merge && !!last && !redo_.length && JOIN.key === merge && JOIN.id === last.id && Date.now() - JOIN.t < 2500; };
// The board as it was before the Undo step this merge key would join (or now, if it starts a new one).
const joinBase = merge => joins(merge) ? JSON.parse(history_.at(-1).json) : S;
function change(fn, label, merge = null) {
  const last = history_.at(-1);
  const joined = joins(merge);
  const before = joined ? last.json : JSON.stringify(S);
  EV = { moves: [], gone: new Set(), back: [], backIds: new Set(), alerts: new Map(), fell: new Map(), first: [], asis: new Set(), acts: [], again: [],
    in: new Set(), home: new Set(), why: new Map(), chain: [], allow: 1, loops: [], later: [], ran: new Map(), made: 0 };   // v47: see extras.js "loops"
  fn();
  const prev = JSON.parse(before);
  const died = settle(prev);
  recordPiles(prev);
  const ev = EV; EV = null;
  if (ev.missing) setTimeout(() => toast([...ev.missing].join(' '), 6000), 0);
  if (joined) { history_.pop(); S.log = JSON.parse(before).log; }
  else if (JSON.stringify(S) === before && !label) return;
  S.started ??= Date.now();
  const what = describe(prev, ev);
  if (joined && !label && !what) { JOIN = {}; commit(); render(); return; }   // tapped back to where it was
  // The log lives in the saved game, so Undo takes the matching line away too.
  const text = [label, what].filter(Boolean).join(' · ') || 'Rearranged cards';
  S.log.push({ t: Date.now(), m: text, ...(label?.startsWith('End turn') ? { turn: 1 } : {}) });
  if (S.log.length > MAX_LOG) S.log.splice(0, S.log.length - MAX_LOG);
  history_.push(step_(before));
  let size = history_.reduce((n, x) => n + x.json.length, 0);
  while (history_.length > MAX_UNDO || size > MAX_UNDO_CHARS && history_.length > 1) size -= history_.shift().json.length;
  redo_.length = 0;   // a new change ends the chance to redo
  JOIN = merge ? { key: merge, id: history_.at(-1).id, t: Date.now() } : {};
  commit(); render();
  if (ev.alerts.size) showNotices(alertLines(ev.alerts));
  deathWatch(!!merge);
  const msg = [];
  if (died.length) msg.push(`${died.length > 3 ? `${died.length} creatures` : died.join(', ')} died: 0 toughness. Undo brings back.`);
  if (ev.again.length) msg.push(`${ev.again.join(', ')} came back.`);
  if (ev.back.length) msg.push(`Returned from exile: ${ev.back.join(', ')}. Check enter triggers.`);
  // After the caller's own message, so it is not lost.
  if (msg.length) setTimeout(() => toast(msg.join(' '), ev.back.length ? 6000 : undefined), 0);
  if (ev.later.length) tokensLater(ev.later, history_.at(-1).id, ev.asked ? ev.allow : 0);
  if (ev.loops.length && !ev.asked) askLoop(ev);
}
/* What follows from a change, until nothing more happens: cards that came in, what they set off, deaths by 0 toughness, effects the app carries out, and
   what those bring in or kill in turn (v47; before that only one round). */
function settle(prev) {
  const died = [];
  for (;;) {
    dropFx();
    const entered = arrivals(prev);
    asTheyEnter(EV.first.splice(0));
    normalize();
    alertEntered(entered);
    const gone = stateBased();
    if (gone.length) { died.push(...gone); normalize(); }
    if (EV.acts.length) runActs();
    else if (!Object.keys(S.cards).some(id => !prev.cards[id] && !EV.in.has(id) && !waiting(S.cards[id]))) return died;
  }
}
/* Swap the board for a saved one. Card size, seating, "Got it" marks, reminder chips and muted reminders are not part of history. */
function restore(json) {
  clearNotices(); cautionOff();
  const next = JSON.parse(json);
  next.size = S.size; next.layout = S.layout; next.ack = S.ack; next.done = S.done; next.mute = S.mute; next.shown = S.shown; next.heard = S.heard;
  keepExtras(next);
  // Undo of "is out": that player stays in until their numbers change, or they would be out again at once.
  for (const i of Object.keys(S.out || {})) if (S.out[i] === 'dead' && !next.out?.[i]) next.fields[i].alive = lifeSign(i, next);
  S = next;
  dropFx(); normalize();   // a step from an older version may lack newer fields
  attaching = null; exiling = null; arrowing = null; stopPicking();
  if (openId && !S.cards[openId]) closeOverlay();
  commit(); render();
  if (openId) showCard(openId);
}
const short_ = m => m.length > 90 ? `${m.slice(0, 90)}…` : m;
function undo() {
  if (!history_.length) return;
  const undone = S.log.at(-1)?.m;
  redo_.push(step_(JSON.stringify(S)));
  restore(history_.pop().json);
  if (undone) toast(`Undid: ${short_(undone)}`);
}
function redo() {
  if (!redo_.length) return;
  history_.push(step_(JSON.stringify(S)));
  restore(redo_.pop().json);
  const done = S.log.at(-1)?.m;
  if (done) toast(`Redid: ${short_(done)}`);
}
/* Several Undo steps at once (from the log). Redo brings them back one at a time. */
function undoMany(n) {
  n = Math.min(n, history_.length);
  if (n < 1) return;
  let json = JSON.stringify(S);
  for (let i = 0; i < n; i++) { redo_.push(step_(json)); json = history_.pop().json; }
  restore(json);
  toast(`Went back ${n} step${n === 1 ? '' : 's'}. Redo brings them back.`);
}

/* ---------- game log: say what changed between two boards ---------- */
const pileCount = (state, zone, owner, o) => (state.piles?.[zone]?.[owner] || []).reduce((n, r) => n + (r.o === o ? r.count : 0), 0);
function describe(prev, ev) {
  const lines = [...ev.moves];
  const who = i => S.fields[i].name;
  const nm = c => face(c).n;
  const add = (label, name = '') => lines.push([label, name]);
  for (const c of Object.values(S.cards)) {
    const was = prev.cards[c.id];
    const at = `(${who(c.field)})`;
    if (!was) {
      if (ev.backIds.has(c.id)) continue;
      if (ev.from?.has(c.id)) { add(`${ev.from.get(c.id)} to field ${at}`, nm(c)); continue; }
      const src = Object.keys(ZONES).find(z => pileCount(prev, z, c.owner, c.o) > pileCount(S, z, c.owner, c.o));
      add(src ? `From ${ZONES[src].toLowerCase()} to field ${at}` : `Added ${at}`, nm(c));
      continue;
    }
    if (ev.gone.has(c.id)) continue;
    if (was.field !== c.field) add(`Moved ${who(was.field)} → ${who(c.field)}`, nm(c));
    if (was.o !== c.o && c.orig) add(`Became ${c.orig.tk ? '' : 'a copy of '}${copiedName(c)} ${at}`, c.orig.n);
    if (was.orig && !c.orig) add(`${was.orig.tk ? 'Changed back' : 'Stopped copying'} ${at}`, nm(c));
    if (JSON.stringify(was.setpt ?? null) !== JSON.stringify(c.setpt ?? null)) add(c.setpt ? `Base P/T set to ${c.setpt.p}/${c.setpt.h} ${at}` : `Base P/T cleared ${at}`, nm(c));
    if (was.fd && !c.fd) add(`Turned face up ${at}`, nm(c));
    else if (!was.fd && c.fd) add(`Turned face down ${at}`, was.faces[was.face]?.n || was.n);
    else if (was.face !== c.face && was.o === c.o) add(`Flipped ${at}`, nm(c));
    if (was.tapped !== c.tapped) add(`${c.tapped ? 'Tapped' : 'Untapped'} ${at}`, nm(c));
    if (!!was.phased !== !!c.phased) add(`Phased ${c.phased ? 'out' : 'in'} ${at}`, nm(c));
    if (was.host !== c.host) add(c.host && S.cards[c.host] ? `Attached to ${nm(S.cards[c.host])}` : `Detached ${at}`, nm(c));
    if (was.counters !== c.counters) add(`+1/+1 counters ${signed(c.counters - was.counters)} ${at}`, nm(c));
    if (was.dp !== c.dp || was.dt !== c.dt) add(`P/T change now ${signed(c.dp)}/${signed(c.dt)} ${at}`, nm(c));
    if (was.generic !== c.generic) add(`Generic counters ${signed(c.generic - was.generic)} ${at}`, nm(c));
    for (const k of new Set([...Object.keys(was.custom || {}), ...Object.keys(c.custom)])) {
      const d = (c.custom[k] || 0) - (was.custom?.[k] || 0);
      if (d) add(`${k} counters ${signed(d)} ${at}`, nm(c));
    }
    if (c.eot.length > (was.eot?.length || 0)) add(`${until(c.eot.at(-1).till)} ${boostText(c.eot.at(-1))} ${at}`, nm(c));
    if (c.notes.length > (was.notes?.length || 0)) add(`Note “${c.notes.at(-1).t}” ${at}`, nm(c));
    else if (c.notes.length < (was.notes?.length || 0) && !ev.ending) add(`Note removed ${at}`, nm(c));
    if (!!was.atk !== !!c.atk && !ev.ending && !ev.fought) add(`${c.atk ? 'Attacking' : 'Not attacking'} ${at}`, nm(c));
    if ((was.dmg || 0) !== (c.dmg || 0) && !ev.ending) add(`Damage marked ${c.dmg || 0} ${at}`, nm(c));
    if (!!was.back !== !!c.back && c.field === was.field) add(`${c.back ? 'Goes back at end of turn' : 'Stays'} ${at}`, nm(c));
    if (was.loy !== c.loy && c.loy !== null) add(`${loyKind(c) || 'Loyalty'} now ${c.loy} ${at}`, nm(c));
    if (c.commander && was.onField !== c.onField) add(`${c.onField ? 'Commander to field' : 'Commander to command zone'} ${at}`, nm(c));
    if (was.tax !== c.tax) add(`Tax now ${c.tax} ${at}`, nm(c));
    if (!!was.nonleg !== !!c.nonleg) add(`${c.nonleg ? 'Marked not legendary' : 'Marked legendary'} ${at}`, nm(c));
    if (JSON.stringify(was.flag ?? null) !== JSON.stringify(c.flag)) add(`Reminder changed ${at}`, nm(c));
    if ((was.ctype ?? null) !== (c.ctype ?? null)) add(c.ctype ? `Chose type ${c.ctype} ${at}` : `Type cleared ${at}`, nm(c));
  }
  if ((prev.dir ?? 1) !== S.dir) add(S.dir < 0 ? 'Turn order reversed' : 'Turn order clockwise');
  if (prev.monarch !== S.monarch) add(S.monarch === null ? 'No monarch' : `${who(S.monarch)} is the monarch`);
  if (prev.players !== S.players) add(`${S.players} players`);
  S.fields.forEach((f, i) => { if (prev.fields[i].name !== f.name) add(`Renamed ${prev.fields[i].name} to ${f.name}`); });
  lines.push(...describeExtras(prev, ev));
  if (!lines.length && !ev.quiet) { // only the graveyard or exile piles changed
    for (const zone of Object.keys(ZONES)) for (let i = 0; i < 8; i++) {
      const all = new Map([...(prev.piles?.[zone]?.[i] || []), ...S.piles[zone][i]].map(r => [r.o, r.n]));
      for (const [o, name] of all) {
        const d = pileCount(S, zone, i, o) - pileCount(prev, zone, i, o);
        if (d) add(`${ZONES[zone]} ${d > 0 ? '+' : '−'}${Math.abs(d)} (${who(i)})`, name);
      }
    }
  }
  const groups = new Map();
  for (const [label, name] of lines) {
    if (!groups.has(label)) groups.set(label, new Map());
    if (name) groups.get(label).set(name, (groups.get(label).get(name) || 0) + 1);
  }
  return [...groups].map(([label, names]) => {
    const list = [...names].map(([n, k]) => k > 1 ? `${k} × ${n}` : n);
    return list.length ? `${label}: ${list.slice(0, 4).join(', ')}${list.length > 4 ? ` +${list.length - 4} more` : ''}` : label;
  }).join(' · ');
}

/* ---------- card helpers ---------- */
// Plain-art replacements are kept outside the board so Undo never brings special art back.
const ART_STORE = 'battlefield-art-v1';
let ART = {};   // oracle id → faces of the normal printing. Once found it is not asked for again.
try { ART = JSON.parse(localStorage.getItem(ART_STORE)) || {}; } catch {}
// v26: a copy imported or added by a printed name (c.pn, e.g. "Shadowbringers") keeps that printing's picture.
const plainFace = c => { const list = (!c.fd && !c.pn && artOf(c.o)) || c.faces; return list[c.face] || list[0]; };
/* v48: what a copy keeps of its own ("except it has this ability", "except his name is …") is in c.ex, see becomeCopy. It changes the face:
   n name, p / h size, ty type changes one after the other. The rest of c.ex: kw keywords, keep the kept abilities [{ o, fi }]. */
const EX_FACE = new WeakMap();   // c.ex → { f: the copied face, out: the changed one }
function ownFace(c) {   // without earthbend, which a copy does not take over
  const f = plainFace(c), x = c.ex;
  if (!x) return f;
  const was = EX_FACE.get(x);
  if (was?.f === f) return was.out;
  const out = { ...f, ...(x.n ? { n: x.n } : {}), ...(x.ty ? { t: x.ty.reduce(newType, f.t || '') } : {}), ...(x.p != null ? { p: x.p, h: x.h } : {}) };
  if (x.n) delete out.pn;
  EX_FACE.set(x, { f, out });
  return out;
}
/* v51: an earthbent land (c.eb = { t: when }) is a 0/0 creature with haste that is still a land. See "earthbend" further down. */
const TYPED_FACE = new WeakMap();   // a card's own face → { type line, with 0/0 or not: the same face with that line }
function face(c) {   // v52: with the types other cards give it or take away (typesNow)
  const f = ownFace(c), e = typesOf(c), bent = c.eb && !c.fd;
  if (!e && !bent) return f;
  const t = e ? e.t : newType(f.t || '', { cr: 1, ad: 1 }), key = (bent ? '0' : '') + t;
  if (key === f.t) return f;
  let all = TYPED_FACE.get(f);
  if (!all) TYPED_FACE.set(f, all = new Map());
  if (!all.has(key)) all.set(key, { ...f, t, ...(bent ? { p: '0', h: '0' } : {}) });
  return all.get(key);
}
/* "He's a legendary Human Mercenary Villain creature" replaces the copied types, "… in addition to his other types" (ad) adds to them. */
function newType(t, k) {
  if (k.cr && !k.ad) return `${k.lg ? 'Legendary ' : ''}Creature — ${k.su.join(' ')}`;
  const [left, right = ''] = t.split('//')[0].split('—').map(x => x.trim()), a = left.split(/\s+/).filter(Boolean), b = right.split(/\s+/).filter(Boolean);
  if (k.lg && !a.includes('Legendary')) a.unshift('Legendary');
  if (k.cr && !a.includes('Creature')) a.push('Creature');
  for (const x of k.su || []) if (!b.includes(x)) b.push(x);
  return a.join(' ') + (b.length ? ` — ${b.join(' ')}` : '');
}
const shownName = f => f.pn || f.n;   // the name printed on the card
// A face-down permanent is a 2/2 creature with no name, colour, subtypes or abilities.
const FACE_DOWN = { n: 'Face-down card', t: 'Creature', img: '', big: '', p: '2', h: '2', mc: '' };
// What a pile holds when a face-down card went there without being identified.
const UNKNOWN = { o: 'unknown', n: 'Unknown card', faces: [{ n: 'Unknown card', t: '', img: '', big: '', p: null, h: null, mc: '' }] };
const frontTypes = c => (face(c).t || '').split('//')[0].split('—')[0];
const is = (c, type) => type === 'Creature' ? (/\bCreature\b/.test(frontTypes(c)) && (typesOf(c)?.cr || !godOff(c))) || stationOn(c)
  : new RegExp(`\\b${type}\\b`).test(frontTypes(c));
const isCreature = c => is(c, 'Creature');
const isEmblem = c => /\bEmblem\b/.test(frontTypes(c));
// By its own type line, whatever other cards make of it (v52).
const ownIs = (c, type) => new RegExp(`\\b${type}\\b`).test((ownFace(c).t || '').split('//')[0].split('—')[0]);
const isAura = c => /\bAura\b/.test((face(c).t || '').split('//')[0]);
const isEquipment = c => /\bEquipment\b/.test((face(c).t || '').split('//')[0]);
/* ---------- devotion gods: "As long as your devotion to green is less than five, ~ isn't a creature." ---------- */
// A card's parsed rules. Abilities listed under a Station level ("STATION 8+") only count once the card has that many charge counters.
// A copy also has the rules of the abilities it kept (c.ex.keep, v48).
const keptRules = c => (c.ex?.keep || []).filter(k => k.o !== c.o || k.fi !== c.face).flatMap(k => CardDB.rulesFor(k.o, k.fi).filter(r => r.ka));
const printedRules = c => [...CardDB.rulesFor(c.o, c.face).filter(r => !r.th || chargeOf(c) >= r.th), ...keptRules(c)];
const rulesOf = c => noAbilities().has(c.id) ? [] : printedRules(c);
const godRule = c => rulesOf(c).find(r => r.k === 'dev');
// Mana symbols of the given colours among the mana costs of a field's permanents. Hybrid symbols count once.
// A token copy has its original's cost; other tokens have none.
const costOf = x => x.fd || x.token && !x.tcopy && !x.orig ? '' : (CardDB.info(x.o)?.f?.[x.face]?.mc ?? face(x).mc ?? '');
function devotion(field, colors) {
  let n = 0;
  for (const x of Object.values(S.cards)) {
    if (x.field !== field || !inPlay(x)) continue;
    for (const m of costOf(x).matchAll(/\{([^}]+)\}/g)) if (m[1].split('/').some(part => colors.includes(part))) n++;
  }
  return n;
}
/* ---------- Station (Spacecraft): an artifact until it has enough charge counters, then an artifact creature ---------- */
const chargeOf = c => Object.entries(c.custom || {}).reduce((n, [k, v]) => n + (k.toLowerCase() === 'charge' ? v : 0), 0);
const stationRule = c => c.fd || typesOf(c)?.all ? null : CardDB.rulesFor(c.o, c.face).find(r => r.k === 'st') || null;
const stationOn = c => { const r = stationRule(c); return !!r && r.n > 0 && !waiting(c) && face(c).p != null && chargeOf(c) >= r.n; };
// A Spacecraft with a printed P/T that is not (yet) a creature: no P/T on show.
const stationOff = c => { const r = stationRule(c); return !!r && face(c).p != null && !stationOn(c) && !isCreature(c); };
const godOff = c => { const g = godRule(c); return !!g && !waiting(c) && devotion(c.field, g.c) < g.n; };
function naturalSection(c) {
  if (isEmblem(c)) return 'Emblems';
  return is(c, 'Creature') ? 'Creatures' : quietSection(c);
}
/* The row of a card that is not a creature. v52: the one it has by itself, so an artifact that another card makes a land as well stays with the
   artifacts. v54: only while it still has that type: Song of the Dryads makes it a land and nothing else, so it goes to the lands. */
const QUIET = [['Planeswalker', 'Planeswalkers'], ['Battle', 'Other'], ['Land', 'Lands'], ['Artifact', 'Artifacts'], ['Enchantment', 'Enchantments']];
const ownEquipment = c => /\bEquipment\b/.test((ownFace(c).t || '').split('//')[0]);
function quietSection(c) {
  if (ownEquipment(c) && is(c, 'Artifact')) return 'Equipment';
  return (QUIET.find(([t]) => ownIs(c, t) && is(c, t)) || QUIET.find(([t]) => is(c, t)))?.[1] || 'Other';
}
// The row by its own types alone, whatever other cards make of it.
const ownSection = c => ownIs(c, 'Creature') ? 'Creatures' : ownEquipment(c) ? 'Equipment' : QUIET.find(([t]) => ownIs(c, t))?.[1] || 'Other';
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
// Phased-out permanents are treated as though they do not exist: no effects given or received, no devotion, no legend rule.
// v45: so is everything of a player who is out of the game or away (extras.js "players who are out").
const isIn = i => !S.out?.[i];
const playersIn = () => [...Array(S.players).keys()].filter(isIn);
/* ---------- teams (v55) ----------
   S.teams = 2: Two-Headed Giant, players 0+1, 2+3, … are a team. Only PlayCommander sets it; without it everybody is a team of one, and all of this comes
   down to the player themselves. A team has its turn together: S.active is its first player who is in, `hasTurn` is what to ask. The life total is kept in
   shares, each player their own (S.fields[i].life, half of the team's each): the team's life is the sum. So are poison and commander damage. "You" is still
   the player alone; an opponent is somebody who is not an ally. */
const teamOf = i => S.teams ? Math.floor(i / S.teams) : i;
const allies = (a, b) => a === b || !!S.teams && a !== null && b !== null && teamOf(a) === teamOf(b);
const teamMembers = i => S.teams ? [...Array(S.players).keys()].filter(j => allies(i, j)) : [i];
const leadOf = i => teamMembers(i).find(isIn) ?? i;
const hasTurn = i => allies(i, S.active);
const teamName = i => teamMembers(i).map(j => S.fields[j].name).join(' & ');
const startLife = () => S.teams ? 60 / S.teams : START_LIFE;   // a player's share
const startTotal = () => S.teams ? 60 : START_LIFE;
const poisonMax = () => S.teams ? 15 : 10;
const teamLife = (i, state = S) => teamMembers(i).reduce((n, j) => n + state.fields[j].life, 0);
const teamPoison = (i, state = S) => teamMembers(i).reduce((n, j) => n + (state.fields[j].pc?.poison || 0), 0);
/* Commander damage of the whole team: { key: { n, name, owner } }. */
function teamCd(i, state = S) {
  const out = {};
  for (const j of teamMembers(i)) for (const [k, x] of Object.entries(state.fields[j].cd || {})) out[k] = { ...x, n: (out[k]?.n || 0) + x.n };
  return out;
}
/* The field that notices, Follow and key 9 mean by "the active player". PlayCommander: your own, when your team has the turn. */
function turnField() { return S.active; }
const isOut = c => !isIn(c.field) || !isIn(c.owner);
const inPlay = c => !waiting(c) && !c.phased && !isOut(c);
const MAX_COMMANDERS = 2;
const customList = c => Object.entries(c.custom || {}).sort();
const modified = c => ptChanged(c) || !!c.generic || customList(c).length > 0;
const until = till => till == null ? 'Until end of turn' : till === 'x' ? 'Until removed' : `Until ${S.fields[till].name}'s next turn`;
const boostText = b => [b.p || b.h ? `${signed(b.p)}/${signed(b.h)}` : null, ...(b.kw || []), ...(b.lose || []).map(k => `loses ${k}`)].filter(Boolean).join(', ');
/* Reminders: read from the rules text, unless ticked or unticked by hand (c.flag). */
const autoFlags = c => {
  const t = c.fd ? [] : rulesOf(c).filter(r => r.k === 'tr').flatMap(r => r.t);
  return Object.fromEntries(Object.keys(PHASES).map(k => [k, t.includes(PHASES[k][2])]));
};
const flagsOf = c => c.flag ? { ...autoFlags(c), ...c.flag } : autoFlags(c);   // a card ticked before v43 has no draw step or main phase tick: read from the text
const NO_FLAGS = {};
const flagKeys = flags => Object.keys(PHASES).filter(k => flags[k]);
/* ---------- effects other cards hand out ----------
   Read from rules text each time the board is drawn, never stored on the cards, so they vanish with their source. */
let FX = null, NA = null, naBusy = false, TY = null, tyBusy = false, COSTS = null;   // COSTS: extras.js "what a spell costs now"
/* Worked-out effects are thrown away whenever the board may have changed. */
const dropFx = () => { FX = null; NA = null; TY = null; LG = null; COSTS = null; };
/* kw: keyword → sources; dp, dt, pt: bonuses; sb: base P/T; set: counted P/T; q: quoted abilities; lk: keywords taken away;
   off: effects whose condition is not met now. */
const blankFx = () => ({ kw: new Map(), dp: 0, dt: 0, lines: [], pt: [], off: [], q: [], lk: new Map() });
const NO_FX = blankFx();
/* Who controls a card. An attached card sits on its host's field, but an Aura on an opponent's creature is still its owner's, or whoever had taken
   control of it when it was attached (c.ctl, v43). */
const sideOf = p => p.host && S.cards[p.host] ? p.ctl ?? p.owner : p.field;
const colorsOf = c => c.fd ? '' : CardDB.info(c.o)?.c ?? '';
const COLOR_KEYS = { White: 'W', Blue: 'U', Black: 'B', Red: 'R', Green: 'G' };
const needsFx = w => !!w && !!(w.pt || w.kf || w.na);
/* ---------- v52: card types other cards give or take away ----------
   "Nontoken artifacts you control are lands in addition to their other types" (Toph), Blood Moon, Arcane Adaptation, March of the Machines: grants with tc
   (cards.js typedSentence), earthbend, and Types… set by hand (c.types). Worked out before lost abilities and all other effects, never stored on a card.
   The oldest goes first, except that one waits for another that changes whom it reaches or whether it is there (rule 613.8): Toph's artifacts are Swamps
   too under Urborg, and Mountains under Blood Moon, whichever came first.
   typesNow(): card id → { c, f: its own face, t: the type line now, ec: every creature type, bare: its own creature types are gone, all: every type was replaced,
   lost: the card that made it a basic land type instead (its own abilities are gone), cr: made a creature after it came in, src: [{ from, tc, ty }] }.
   .on: card id → Map(rule → the cards it reaches), because the rest of that rule reaches the same ones, whatever they have become. */
const NO_TYPES = new Map();
const typesOf = c => { const e = c && typesNow().get(c.id); return e && e.c === c && e.f === ownFace(c) ? e : null; };
const typeRule = r => !!r.tc && !needsFx(r.w) && !r.if?.some(c => needsFx(c.w) || needsFx(c.c?.w));
function typesNow() {
  if (TY) return TY;   // also while it is being worked out: as far as that has come
  const all = Object.values(S.cards), live = all.filter(inPlay), jobs = [];
  for (const p of all) {
    if (p.fd) continue;
    if (p.eb) jobs.push({ p, at: p.eb.t, one: p, tc: { t: ['Creature'], ad: 1 }, eb: 1 });
    for (const x of p.types || []) jobs.push({ p, at: x.at, one: p, tc: x, hand: 1 });
  }
  for (const p of live) if (!p.fd) for (const r of printedRules(p)) if (typeRule(r)) jobs.push({ p, at: p.ts || 0, r, tc: r.tc });
  if (!jobs.length) return (TY = NO_TYPES);
  const map = TY = new Map(), pool = live.filter(c => !isEmblem(c));
  map.on = new Map();
  tyBusy = true;
  try {
    const there = j => !map.get(j.p.id)?.lost && (!j.tc.ch || !!j.p.ctype) && holds(j.r, j.p);
    const near = j => j.r.w.s === 's' ? [j.p] : j.r.w.s === 'h' ? [S.cards[j.p.host]].filter(x => x && inPlay(x)) : pool;
    const hits = (j, among = null) => j.one ? [j.p] : !there(j) ? [] : near(j).filter(t => (!among || among.includes(t)) && reaches(j.r.w, j.p, t) && holds(j.r, j.p, t));
    const apply = (j, list) => list.forEach(t => map.set(t.id, retype(map.get(t.id), t, j)));
    // Would b, done first, change what a does?
    const waits = (a, b) => {
      if (a.one) return false;
      const list = hits(b), was = list.map(t => map.get(t.id)), now = () => [there(a), ...hits(a, list).map(t => t.id)].join();
      const before = now();
      apply(b, list);
      const after = now();
      list.forEach((t, i) => was[i] ? map.set(t.id, was[i]) : map.delete(t.id));
      return before !== after;
    };
    jobs.sort((a, b) => a.at - b.at);
    while (jobs.length) {
      const i = jobs.length > 1 ? jobs.findIndex(a => !jobs.some(b => b !== a && waits(a, b))) : 0;
      const [j] = jobs.splice(Math.max(0, i), 1), list = hits(j);
      if (j.r) { if (!map.on.has(j.p.id)) map.on.set(j.p.id, new Map()); map.on.get(j.p.id).set(j.r, list); }
      apply(j, list);
    }
  } finally { tyBusy = false; }
  return map;
}
/* One card after one change of its types. e: what it was after the changes before, if any. */
const TYPE_ORDER = ['Kindred', 'Tribal', 'Enchantment', 'Artifact', 'Land', 'Planeswalker', 'Battle', 'Creature'];
function retype(e, c, j) {
  const tc = j.tc, kind = CardDB.subtypeKind, f = ownFace(c), from = j.hand ? 'by hand' : j.eb ? 'earthbend' : face(j.p).n;
  const [left, right = ''] = (e?.t ?? f.t ?? '').split('//')[0].split('—').map(x => x.trim());
  let a = left.split(/\s+/).filter(Boolean), b = right.replace(/Time Lord/, 'Time_Lord').split(/\s+/).filter(Boolean);
  const more = [...(tc.b || []), ...(tc.ch && j.p.ctype ? [j.p.ctype] : []), ...(tc.bl ? CardDB.BASIC_LANDS : []), ...(tc.ld ? CardDB.LAND_TYPES : [])].map(x => x.replace('Time Lord', 'Time_Lord'));
  const n = { ...(e || { c, f }), src: [...(e?.src || []), { from, tc, ty: tc.ch ? j.p.ctype : null, eb: j.eb }] };
  if (tc.all) {
    // Subtypes of a type it still has stay, unless this names others of that kind (Darksteel Mutation on an Equipment).
    b = b.filter(x => tc.t?.includes(kind(x)) && !more.some(y => kind(y) === kind(x)));
    a = [...a.filter(x => !TYPE_ORDER.includes(x)), ...(tc.t || [])];
    n.all = true; n.bare = true; n.ec = false; n.cr = false;
  }
  if (tc.rc) { b = b.filter(x => kind(x) !== 'Creature'); n.bare = true; n.ec = false; }
  if (tc.rl) b = b.filter(x => kind(x) !== 'Land');
  if ((tc.rl || tc.all) && more.some(x => CardDB.BASIC_LANDS.includes(x))) n.lost = from;
  if (tc.no) { a = a.filter(x => !tc.no.includes(x)); if (tc.no.includes('Creature')) { b = b.filter(x => kind(x) !== 'Creature'); n.cr = false; } }
  if (tc.t?.some(x => !a.includes(x))) a = [...a.filter(x => !TYPE_ORDER.includes(x)), ...TYPE_ORDER.filter(x => a.includes(x) || tc.t.includes(x))];
  if (tc.lg && !a.includes('Legendary')) a.unshift('Legendary');
  for (const x of more) if (!b.includes(x)) b.push(x);
  if (tc.ec) n.ec = true;
  if (tc.t?.includes('Creature') && j.at >= (c.ts || 0)) n.cr = true;
  n.t = a.join(' ') + (b.length ? ` — ${b.join(' ').replace('Time_Lord', 'Time Lord')}` : '');
  return n;
}
/* What a change does, in words, for the enlarged card: "Also a Land (Toph, the First Metalbender)". */
function typeText({ from, tc, ty }) {
  const an = w => `${/^[aeiou]/i.test(w) ? 'an' : 'a'} ${w}`;
  const what = tc.ec ? 'every creature type' : tc.bl ? 'every basic land type' : tc.ld ? 'every land type'
    : an([tc.lg ? 'legendary' : '', ...(tc.b || []), ty || '', ...(tc.t || [])].filter(Boolean).join(' '));
  const lost = tc.rl || tc.all && tc.b?.some(x => CardDB.BASIC_LANDS.includes(x)) ? ', without its own abilities' : '';
  return `${tc.ad ? 'Also' : tc.all ? 'Now only' : 'Now'} ${what}${tc.rc ? ', no other creature type' : ''}${lost}${tc.no ? `, not ${an(tc.no[0])}` : ''} (${from})`;
}
function typePanel(c) {
  const e = typesOf(c), list = (e?.src || []).filter(x => !x.eb);
  if (!list.length) return null;
  const id = c.id, hand = c.types || [];
  let k = -1;
  return el('div', { class: 'typesnow' }, el('p', { class: 'where' }, el('b', {}, e.ec ? `${e.t.split('—')[0].trim()} — every creature type` : e.t)),
    ...list.map(x => {
      if (x.from !== 'by hand') return el('p', { class: 'where' }, typeText(x));
      const h = hand[++k], text = typeText(x).replace(' (by hand)', '');
      return h && !h.cw ? el('div', { class: 'noterow keptboost typerowhand' }, el('span', {}, el('b', {}, text), el('small', {}, h.till === 'x' ? ' until removed' : ' until end of turn')),
        btn('✕', () => { change(() => { S.cards[id].types.splice(hand.indexOf(h), 1); if (!S.cards[id].types.length) delete S.cards[id].types; }, `${face(c).n}: types changed back`); showCard(id); }, { 'aria-label': `Remove: ${text}` })) : null;
    }));
}
/* v60: Crewed, on the enlarged card of a Vehicle: an artifact creature until end of turn, as an entry of c.types with `cw` (passTurn ends it). */
const crewed = c => !!c.types?.some(x => x.cw);
function crew(id) {
  const c = S.cards[id], on = !crewed(c);
  change(() => {
    const k = S.cards[id];
    k.types = [...(k.types || []).filter(x => !x.cw), ...(on ? [{ t: ['Creature'], ad: 1, till: 'e', cw: 1, at: newestTime() }] : [])];
    if (!k.types.length) delete k.types;
    k.group = newGroup(); dropFx(); normalize(); joinPile(k);   // normalize: its row first, then the stack there
  }, `${face(c).n}: ${on ? 'crewed until end of turn' : 'no longer crewed'}`);
}
function crewRow(c) {
  if (c.phased || c.fd || c.host || !hasTribe(c, 'Vehicle')) return null;
  const on = crewed(c);
  return el('div', { class: 'stationbox crewbox' }, btn('Crewed', () => { crew(c.id); showCard(c.id); }, { class: 'toggle crewbtn' + (on ? ' on' : ''), 'aria-pressed': String(on) }),
    el('small', { class: 'where' }, on ? 'An artifact creature until end of turn.' : isCreature(c) ? 'A creature already, because of something else.' : 'Not a creature until crewed.'));
}
const LOST_SO_FAR = { has: id => !!TY?.get(id)?.lost, get: id => { const e = TY?.get(id); return e?.lost ? { t: -1, from: e.lost } : undefined; } };
/* Cards that lose all abilities (Humility, Frogify): id → { t: when, from }. Their own rules count for nothing. */
function noAbilities() {
  if (tyBusy) return LOST_SO_FAR;
  if (NA) return NA;
  // A land that became a basic land type (Blood Moon) lost its own abilities; what others give it stays, so it counts as the oldest.
  const ty = typesNow(), out = new Map([...ty].filter(([, e]) => e.lost).map(([id, e]) => [id, { t: -1, from: e.lost }]));
  if (naBusy) return out;
  naBusy = true;
  try {
    const live = Object.values(S.cards).filter(inPlay);
    for (const p of live) {
      if (p.fd || ty.get(p.id)?.lost) continue;
      for (const r of printedRules(p)) {
        if (!r.la) continue;
        if (typeRule(r)) { for (const t of ty.on?.get(p.id)?.get(r) || []) if ((p.ts || 0) >= (out.get(t.id)?.t ?? -1)) out.set(t.id, { t: p.ts || 0, from: face(p).n }); continue; }
        if (needsFx(r.w) || !holds(r, p)) continue;
        for (const t of live) if (reaches(r.w, p, t) && holds(r, p, t) && (p.ts || 0) >= (out.get(t.id)?.t ?? -1)) out.set(t.id, { t: p.ts || 0, from: face(p).n });
      }
    }
  } finally { naBusy = false; }
  return (NA = out);
}
/* "Lose flying" and the like, until end of turn. A later boost that grants it again wins. */
const lostKw = c => {
  const out = new Set();
  for (const b of c.eot || []) { for (const k of b.lose || []) out.add(k); for (const k of b.kw || []) out.delete(k); }
  return out;
};
const printedKw = c => { const kw = scryKw(c); return !c.fd && rulesOf(c).some(r => r.k === 'ub') ? [...kw, 'unblockable'] : kw; };   // v53: "can't be blocked"
const scryKw = c => c.fd || noAbilities().has(c.id) ? [] : c.ex?.kw ? [...new Set([...CardDB.info(c.o)?.kw || [], ...c.ex.kw])] : CardDB.info(c.o)?.kw || [];
// Haste of a copy ("except it has haste") or from earthbend; the latter goes when the land loses its abilities afterwards.
const ownHaste = c => !!c.haste || !!c.eb && !c.fd && !((noAbilities().get(c.id)?.t ?? -1) > c.eb.t);
const hasKw = (c, k) => !lostKw(c).has(k) && !fxOf(c).lk.has(k) && (k === 'haste' && ownHaste(c) || fxOf(c).kw.has(k) || printedKw(c).includes(k));
const cap = k => k[0].toUpperCase() + k.slice(1);
const kwLabel = k => k === 'unblockable' ? 'Can’t be blocked' : cap(k);   // v53
/* One fixed colour per kind of effect, so players learn them. 'pt' is any +N/+N bonus. Others fall back to a colour picked by name. */
const FX_ORDER = ['pt', 'trample', 'flying', 'haste', 'first strike', 'double strike', 'deathtouch', 'lifelink', 'vigilance', 'menace', 'reach', 'indestructible', 'hexproof', 'unblockable'];
const FX_COLORS = { pt: '#ffd23f', trample: '#2fb86a', flying: '#3d9bff', haste: '#ff5547', 'first strike': '#ff962b', 'double strike': '#ff5fc8',
  deathtouch: '#9a6cff', lifelink: '#f2f2f2', vigilance: '#22d3c5', menace: '#b8623f', reach: '#8fdc3c', indestructible: '#c9a96a', hexproof: '#00a6a6', unblockable: '#d9a0ff' };
const FX_EXTRA = ['#e04f9a', '#4c6ef5', '#c2762b', '#2ea3a3', '#a64dd6', '#d4d93c', '#5f8f3a', '#d1495b'];
const FX_REST = '#8a8f9c';   // the slice that stands for "and more"
const MAX_SLICES = 6;
const fxColor = k => FX_COLORS[k] || (/^ward/i.test(k) ? '#6fd3ff' : FX_EXTRA[[...k].reduce((n, ch) => n + ch.charCodeAt(0), 0) % FX_EXTRA.length]);
const fxRank = k => { const i = FX_ORDER.indexOf(k); return i < 0 ? 100 : i; };
const fxKeys = e => [...(e.pt.length || e.sb ? ['pt'] : []), ...e.kw.keys(), ...(e.q.length ? ['ability'] : []), ...(e.la ? ['no abilities'] : [])].sort((a, b) => fxRank(a) - fxRank(b) || a.localeCompare(b));
const fxLabel = (k, e) => k === 'ability' ? `Gains ${e.q.length > 1 ? 'abilities' : 'an ability'}` : k === 'no abilities' ? 'Loses all abilities' : k === 'pt' ? (e.pt.length ? `${signed(e.dp)}/${signed(e.dt)}` : `Base ${e.sb.p}/${e.sb.h}`) : kwLabel(k);
/* One solid colour, or equal slices of a colour wheel (two slices are a half-and-half split). */
function fxPaint(keys) {
  let cols = keys.map(fxColor);
  if (cols.length > MAX_SLICES) cols = [...cols.slice(0, MAX_SLICES - 1), FX_REST];
  if (cols.length === 1) return cols[0];
  const step = 360 / cols.length;
  return `conic-gradient(from 180deg, ${cols.map((c, i) => `${c} ${+(i * step).toFixed(2)}deg ${+((i + 1) * step).toFixed(2)}deg`).join(', ')})`;
}
const tally = list => { const m = new Map(); for (const x of list) m.set(x, (m.get(x) || 0) + 1); return [...m].map(([x, n]) => n > 1 ? `${x} ×${n}` : x); };
const subtypesOf = c => ((face(c).t || '').split('//')[0].split('—')[1] || '').trim().split(/\s+/).filter(Boolean).map(x => x.toLowerCase());
const ODD = { mice: 'mouse', oxen: 'ox', geese: 'goose', children: 'child' };
const forms = w => { w = w.toLowerCase(); return [w, ...(ODD[w] ? [ODD[w]] : []), w.replace(/s$/, ''), w.replace(/es$/, ''), w.replace(/ves$/, 'f'), w.replace(/ves$/, 'fe'), w.replace(/ies$/, 'y'), w.replace(/men$/, 'man')]; };
const hasTribe = (c, word) => { const e = typesOf(c); return !c.fd && (!!e?.ec || !!CardDB.info(c.o)?.cl && !e?.bare && !noAbilities().has(c.id)) && !LAND_OR_OBJECT.some(x => forms(word).includes(x)) || subtypesOf(c).some(t => forms(word).includes(t)); };
// "Not a legendary" is for copies that are not legendary even though the original is.
const legendType = c => !c.fd && /\bLegendary\b/.test(frontTypes(c));
const legendary = c => legendType(c) && !c.nonleg;
function reaches(w, p, t) {
  if (w.s === 's') return p.id === t.id;
  if (w.s === 'h') return p.host === t.id && (!!w.y || isCreature(t));
  if (w.x && p.id === t.id) return false;
  if (w.s === 'y' && sideOf(t) !== sideOf(p)) return false;
  if (w.s === 'o' && allies(sideOf(t), sideOf(p))) return false;
  if (w.t && !w.t.every(x => is(t, x))) return false;
  if (w.b && !w.b.every(x => hasTribe(t, x))) return false;
  if (w.c) { const col = CardDB.info(t.o)?.c ?? ''; if (w.c === 'C' ? col !== '' : !col.includes(w.c)) return false; }
  if (w.n?.some(x => x === 'token' ? t.token : x === 'legendary' ? legendary(t) : is(t, cap(x)))) return false;
  if (w.l && !legendary(t)) return false;
  if (w.k && !t.token) return false;
  if (w.p && (w.p === 'tapped') !== !!t.tapped) return false;
  if (w.any && !w.any.some(o => (o.t || []).every(x => is(t, x)) && (o.b || []).every(x => hasTribe(t, x)) && !(o.nb && hasTribe(t, o.nb)))) return false;
  if (w.mv) { const v = manaValue(t); if (w.mv[0] === 'ge' ? v < w.mv[1] : w.mv[0] === 'le' ? v > w.mv[1] : v !== w.mv[1]) return false; }
  if (w.mc && (w.mc === 2 ? colorsOf(t).length < 2 : colorsOf(t).length !== 1)) return false;
  if (w.nc && colorsOf(t).includes(w.nc)) return false;
  if (w.nb && hasTribe(t, w.nb)) return false;
  if (w.cc && !(COLOR_KEYS[p.ctype] && colorsOf(t).includes(COLOR_KEYS[p.ctype]))) return false;
  if (w.atk && !t.atk) return false;
  if (w.blk && !t.blk) return false;
  if (w.cb && !t.atk && !t.blk) return false;
  if (w.eq && !kids(t.id).some(isEquipment)) return false;
  if (w.en && !kids(t.id).some(isAura)) return false;
  // Modified: a counter on it, Equipment on it, or an Aura its controller controls.
  if (w.mod && !(t.counters || t.generic || customList(t).length || kids(t.id).some(k => isEquipment(k) || isAura(k) && sideOf(k) === t.field))) return false;
  if (w.hi && !(legendary(t) || is(t, 'Artifact') || subtypesOf(t).includes('saga'))) return false;
  if (w.sn && !/\bSnow\b/.test(frontTypes(t))) return false;
  if (w.bs !== undefined && /\bBasic\b/.test(frontTypes(t)) !== !!w.bs) return false;
  if (w.cmd && !t.commander) return false;
  if (w.fd && !t.fd) return false;
  if (w.ctr && countersOn(t, w.ctr[0]) < w.ctr[1]) return false;
  if (w.kf && !hasKw(t, w.kf)) return false;
  if (w.na && !plain(t)) return false;
  if (w.pt) {
    const v = sizeOf(t, w.pt[0]);
    if (v === null || (w.pt[1] === 'ge' ? v < w.pt[2] : w.pt[1] === 'le' ? v > w.pt[2] : v !== w.pt[2])) return false;
  }
  return true;
}
// A token has none, unless it is a copy; a face-down card has none.
const manaValue = c => c.fd || c.token && !c.tcopy && !c.orig ? 0 : CardDB.info(c.o)?.m ?? 0;
/* Counters of one name on a card; '' is any kind. */
function countersOn(c, name) {
  if (!name) return Math.abs(c.counters) + c.generic + customList(c).reduce((n, [, v]) => n + v, 0);
  if (name === '+1/+1') return Math.max(0, c.counters);
  if (name === '-1/-1') return Math.max(0, -c.counters);
  return customList(c).reduce((n, [k, v]) => n + (k.toLowerCase() === name ? v : 0), 0);
}
// Current power ('p') or toughness ('h') with everything counted in; null when it is * or not a number.
const sizeOf = (c, k) => {
  const base = k === 'p' ? liveP(c) : liveH(c), e = fxOf(c);
  return num(base) ? Number(base) + c.counters + (k === 'p' ? c.dp + e.dp : c.dt + e.dt) : null;
};
// No abilities: nothing printed (or all of it lost) and nothing given.
const plain = c => (c.fd || noAbilities().has(c.id) || !!CardDB.info(c.o)?.na && !c.ex?.kw && !c.ex?.keep) && !fxOf(c).kw.size && !fxOf(c).q.length && !ownHaste(c);
const BASICS = ['plains', 'island', 'swamp', 'mountain', 'forest'];
/* What "for each …" and "the number of …" come to. p: the card with the ability, t: the card that gets the bonus. */
function amountOf(k, p, t) {
  if (k.gy) {
    const me = sideOf(p), owners = playersIn().filter(i => k.gy === 'a' || (k.gy === 'y' ? i === me : !allies(i, me)));
    const recs = owners.flatMap(i => S.piles[k.ex ? 'exile' : 'grave'][i]);
    if (k.types) return new Set(recs.flatMap(pileTypes)).size;
    if (k.tb) return recs.reduce((n, r) => n + (new RegExp(`—.*\\b${k.tb}\\b`).test(r.faces?.[0]?.t || '') ? r.count : 0), 0);
    return recs.reduce((n, r) => n + (!k.ty || pileTypes(r).some(x => k.ty.includes(x)) ? r.count : 0), 0);
  }
  const it = k.of === 's' ? p : t;
  if (k.ctr) return countersOn(it, k.ctr);
  if (k.at) return kids(it.id).filter(x => k.at.includes('Aura') && isAura(x) || k.at.includes('Equipment') && isEquipment(x)).length;
  if (k.col) return colorsOf(t).length;
  const live = Object.values(S.cards).filter(x => inPlay(x) && !isEmblem(x) && x.field < S.players);
  if (k.dom) { const have = new Set(live.filter(x => is(x, 'Land') && sideOf(x) === sideOf(p)).flatMap(subtypesOf)); return BASICS.filter(b => have.has(b)).length; }
  return live.filter(x => reaches(k.w, p, x)).length;
}
/* Are all conditions of a rule met? t: the card that gets it, for conditions on each such card (of 't');
   without t those count as met, and are checked again per card. */
const perCard = r => !!r.if?.some(c => c.of === 't');
const holds = (r, p, t = null) => !r.if || r.if.every(c => {
  const host = p.host && S.cards[p.host];
  if (c.of === 't' && !t) return true;
  if (c.k === 'turn') return hasTurn(sideOf(p)) !== !!c.no;
  if (c.k === 'mon') return S.monarch === sideOf(p);
  if (c.k === 'host') return !!host && reaches({ ...c.w, s: 'a', x: 0 }, p, host) !== !!c.no;
  if (c.k === 'is') { const x = c.of === 'h' ? host : c.of === 't' ? t : p; return !!x && reaches({ s: 'a', [c.a[0]]: c.a[1] }, { ...p, id: null }, x) !== !!c.no; }
  if (c.k === 'ctr') return countersOn(p, c.c) >= c.n;
  const n = amountOf(c.c, p, p);
  return c.max != null ? n <= c.max : n >= c.n;
});
/* ---------- v43: is what a reminder asks for met? ----------
   "At the beginning of each end step, if you gained life this turn, …": the parts are in the rule (nd; see needOf in cards.js). true, false, or null when
   the app cannot tell: a wording it does not read, or something nobody enters because that feature is off. Only a sure "no" hides the reminder. */
const allOf = list => list.includes(false) ? false : list.includes(null) ? null : true;
const anyOf = list => list.includes(true) ? true : list.includes(null) ? null : false;
/* v at least q.n and at most q.max. Not sure: v may be too low, because not everything is entered. */
const within = (v, q, sure = true) => sure ? (q.n === undefined || v >= q.n) && (q.max === undefined || v <= q.max) : q.max !== undefined ? (v > q.max ? false : null) : v >= q.n || null;
// A player whose library and hand are kept in the app.
const hasDeck = i => uses('library') && !!(S.zones.lib[i]?.length || S.zones.hand[i]?.length);
/* An amount of a player: [number, sure], or null when the app does not keep it. */
function amountFor(v, i) {
  const deck = hasDeck(i);
  if (v === 'life') return uses('life') ? [teamLife(i), true] : null;
  if (v === 'poison') return uses('pcount') ? [teamPoison(i), true] : null;
  if (v === 'hand' || v === 'lib') return deck ? [S.zones[v][i].length, true] : null;
  if (v === 'lost') return [lostSum(i), uses('life')];
  return [didList(i).reduce((n, d) => n + (d.v === v ? d.c : 0), 0), v === 'gain' ? uses('life') : deck];
}
const nOf = (n, word) => `${n || 'no'} ${word}${n === 1 ? '' : 's'}`;
const AMOUNTS = { life: n => `has ${n} life`, poison: n => `has ${n} poison`, hand: n => `has ${nOf(n, 'card')} in hand`, lib: n => `has ${nOf(n, 'card')} in the library`,
  gain: n => `gained ${n || 'no'} life this turn`, lost: n => `lost ${n || 'no'} life this turn`, drew: n => `drew ${nOf(n, 'card')} this turn`, disc: n => `discarded ${nOf(n, 'card')} this turn` };
/* The record of the turn (combat.js didList): which entries a part means, and how the reminder says it. */
const DID = {
  died: [d => d.v === 'left' && d.d === 'grave', 'died this turn'], left: [d => d.v === 'left', 'left the battlefield this turn'],
  home: [d => d.v === 'left' && d.d === 'hand', 'went back to hand this turn'], sac: [d => !!d.s, 'sacrificed this turn'],
  came: [d => d.v === 'came', 'entered this turn'], atk: [d => d.v === 'atk', 'attacked this turn'],
  grave: [d => d.v === 'grave', 'put into the graveyard this turn'], dug: [d => d.v === 'dug', 'left the graveyard this turn']
};
// A card from the record, as far as it is known, to test like one on the board.
const ghostOf = (d, i) => ({ id: null, o: d.o, face: d.f || 0, faces: [{ n: d.n, t: d.t, p: null, h: null }], token: !!d.k, fd: d.o === 'facedown', field: i, owner: d.w ?? i,
  host: null, tapped: false, counters: 0, generic: 0, dp: 0, dt: 0, custom: {}, eot: [], notes: [], holds: [] });
/* Each creature type of a party (Cleric, Rogue, Warrior, Wizard) from a different creature. */
function fullParty(list) {
  const go = roles => !roles.length || list.some((t, at) => !go.used.has(at) && hasTribe(t, roles[0]) && (go.used.add(at), go(roles.slice(1)) || (go.used.delete(at), false)));
  go.used = new Set();
  return go(['Cleric', 'Rogue', 'Warrior', 'Wizard']);
}
/* One part q for card c, whose controller is player `me`. why: collects what the reminder says. early: tested as the turn starts, before anything untapped. */
function meets(q, c, me, why, early) {
  const everyone = playersIn(), foes = everyone.filter(i => !allies(i, me));
  const who = p => ({ y: [me], p: teamMembers(S.active), o: foes, O: foes, a: everyone, e: everyone, b: everyone })[p] || [me];
  const host = c.host && S.cards[c.host] || null, it = q.of === 'h' ? host : c;
  const live = () => Object.values(S.cards).filter(t => t.field < S.players && inPlay(t) && !isEmblem(t));
  const names = list => `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` +${list.length - 3} more` : ''}`;
  switch (q.k) {
    case 'or': return anyOf(q.l.map(l => allOf(l.map(x => meets(x, c, me, why, early)))));
    case 'turn': return hasTurn(me) !== !!q.no;
    case 'foes': return foes.length >= q.n;
    case 'mon': return q.p === 'n' ? S.monarch === null : q.p === 'o' ? S.monarch !== null && !allies(S.monarch, me) : q.p === 'p' ? hasTurn(S.monarch) : S.monarch === me;
    case 'host': return holds({ if: [q] }, c);
    case 'is':
      // The active player's permanents untap before the upkeep, whether or not that was done in the app yet.
      if (early && q.a[0] === 'p') return !!it && ((it.tapped && (!hasTurn(it.field) || staysTapped(it))) === (q.a[1] === 'tapped')) !== !!q.no;
      return holds({ if: [q] }, c);
    case 'ctr': return within(countersOn(c, q.c), q);
    case 'v': {
      const need = q.up ? { n: startTotal() + q.up } : q, got = who(q.p).map(i => [i, amountFor(q.v, i)]);
      const res = got.map(([, a]) => a ? within(a[0], need, a[1]) : null), ok = (q.p === 'e' ? allOf : anyOf)(res);
      if (ok) got.forEach(([i, a], at) => { if (res[at]) why.push(`${S.fields[i].name} ${AMOUNTS[q.v](a[0])}`); });
      return ok;
    }
    case 'more': {
      const val = i => q.w ? live().filter(t => sideOf(t) === i && reaches(q.w, c, t)).length : (a => a?.[1] ? a[0] : null)(amountFor(q.v, i));
      const v = everyone.map(val), beats = (a, b) => v[a] === null || v[b] === null ? null : v[a] > v[b];
      return anyOf(who(q.a).map(a => (q.b === 'E' ? allOf : anyOf)((q.b === 'y' ? [me] : q.b === 'o' ? foes : everyone).filter(b => b !== a).map(b => beats(a, b)))));
    }
    case 'num': {
      if (q.c) return within(amountOf(q.c, { ...c, host: null, field: me }, c), q, hasDeck(me));
      if (FIGHT.some(k => q.w[k]) && !live().some(t => t.atk)) return null;   // no attackers yet
      const n = who(q.p).map(i => live().filter(t => sideOf(t) === i && reaches(q.w, c, t)).length);
      return q.p === 'b' || q.p === 'O' ? within(n.reduce((a, b) => a + b, 0), q) : (q.p === 'e' ? allOf : anyOf)(n.map(x => within(x, q)));
    }
    case 'did': {
      const [test, word] = DID[q.v], fits = t => !q.w || reaches(q.w, c, t), list = [];
      for (const i of q.own ? everyone : who(q.p)) for (const d of didList(i))
        if (test(d) && !(q.nb && d.b) && !(q.own && (d.w ?? i) !== me) && fits(ghostOf(d, i))) list.push(...Array(d.c).fill(d.n));
      if (q.v === 'atk') list.push(...live().filter(t => t.atk && who(q.p).includes(t.field) && fits(t)).map(t => face(t).n));
      const n = list.length - (q.x && q.v === 'came' && c.came === S.seq && fits(c) ? 1 : 0);   // "another"
      const ok = within(n, q, q.v === 'atk' ? uses('phases') : q.v === 'grave' || q.v === 'dug' ? hasDeck(me) : true);
      if (!ok) return ok;
      if (n) why.push(`${names(tally(list))} ${word}`);
      return q.q ? null : true;   // "a modified creature died": only that a creature did is known
    }
    case 'now': {
      const p = live().filter(t => t.atk && sideOf(t) === me).map(t => sizeOf(t, 'p'));
      return !p.length || p.includes(null) ? null : p.reduce((a, b) => a + b, 0) >= q.pw;
    }
    case 'me': {
      if (!it) return null;
      const yes = q.v === 'in' || (q.v === 'came' ? it.came === S.seq : q.v === 'atk' ? it.went === S.seq || !!it.atk : q.v === 'cr' ? isCreature(it) : q.v === 'tk' ? !!it.token : hasKw(it, q.w));
      return q.v === 'atk' && !yes && !uses('phases') ? null : yes !== !!q.no;
    }
    case 'size': { const v = it && sizeOf(it, q.v); return v === null ? null : within(v, q); }
    case 'sum': case 'pows': case 'party': case 'top': {
      const all = live().filter(isCreature), mine = all.filter(t => sideOf(t) === me);
      if (q.k === 'party') return fullParty(mine);
      const size = list => list.map(t => sizeOf(t, q.v || 'p')), v = size(mine), open = v.includes(null);
      if (q.k === 'sum') return v.reduce((a, b) => a + (b || 0), 0) >= q.n || (open ? null : false);
      if (q.k === 'pows') return new Set(v.filter(x => x !== null)).size >= q.n || (open ? null : false);
      const top = size(all), most = Math.max(...top.filter(x => x !== null));
      return top.includes(null) ? null : !!all.length && (q.all ? all.every((t, i) => top[i] !== most || sideOf(t) === me) : v.includes(most));
    }
    default: return null;
  }
}
const MET = { ok: true, why: '' };
/* A whole requirement. In "Enchanted creature has "At the beginning of your upkeep, if you …"" (nf) "you" is that creature's controller. */
function testNeed(r, c, early = false) {
  if (!r.nd) return MET;
  const why = [], ok = allOf(r.nd.map(q => meets(q, c, r.nf ? c.field : sideOf(c), why, early)));
  return { ok, why: ok ? [...new Set(why)].join('. ') : '' };
}
/* Upkeep and draw step triggers look at the board as their step begins. So theirs are tested once, as the turn starts, and kept for the turn:
   S.gate = { q: the turn, u / w: { muteKey: 0 not met, else why it is } }. A card that came later is tested as it is now. */
function setGate() {
  const gate = { q: S.seq, u: {}, w: {} };
  dropFx();
  for (const c of Object.values(S.cards)) {
    if (c.field >= S.players || !inPlay(c) || c.fd) continue;
    for (const r of rulesOf(c)) for (const key of r.nd && r.k === 'tr' ? ['u', 'w'] : []) {
      const i = r.t.indexOf(PHASES[key][2]);
      if (i < 0 || !onTurn(r.o[i], c)) continue;
      const m = testNeed(r, c, true);
      gate[key][muteKey(c.id, r.tx)] = m.ok === false ? 0 : m.why;
    }
  }
  S.gate = gate;
}
function needMet(r, c, key) {
  const kept = r.nd && S.gate?.q === S.seq ? S.gate[key]?.[muteKey(c.id, r.tx)] : undefined;
  return kept === undefined ? testNeed(r, c) : { ok: kept !== 0, why: kept || '' };
}
/* A card's bonus sized by counting (Rat Colony, Relentless Rats, Pack Rat). Every card in a stack counts. */
const LAND_OR_OBJECT = ['forest', 'island', 'swamp', 'mountain', 'plains', 'equipment', 'aura', 'vehicle', 'treasure', 'food', 'clue', 'gate', 'desert', 'shrine'];
function isA(c, word) {
  if (c.fd) return forms(word).includes('creature') || forms(word).includes('permanent');
  const w = forms(word);
  if (w.includes('permanent')) return true;
  if (w.includes('token')) return !!c.token;
  const type = CARD_TYPES.find(t => w.includes(t.toLowerCase()));
  if (type) return is(c, type);
  return w.some(x => LAND_OR_OBJECT.includes(x)) ? subtypesOf(c).some(t => w.includes(t)) : hasTribe(c, word);
}
function counted(r, p, live) {
  return live.filter(t => !isEmblem(t) && !(r.x && t.id === p.id) && (r.s === 'a' || t.field === p.field)
    && (r.nm ? isCreature(t) && !t.fd && sameName(t, p) : isA(t, r.t))).length;
}
/* Cards in graveyards that work from there (Anger). Two copies add nothing. */
function buried() {
  const out = [];
  for (const i of playersIn()) for (const r of S.piles?.grave?.[i] || []) {
    if (!CardDB.rulesFor(r.o, 0).some(x => x.gy)) continue;
    out.push({ id: null, o: r.o, faces: r.faces, face: 0, field: i, owner: i, host: null, custom: {}, ts: 0, buried: true, ...(r.pn ? { pn: r.pn } : {}) });
  }
  return out;
}
const grantText = (r, n = 1) => [r.tc ? typeText({ from: '', tc: r.tc }).replace(/ \(\)$/, '') : null, r.mv ? 'size of its mana value' : null, ('p' in r) ? `${signed(r.p * n)}/${signed(r.h * n)}` : null, r.sb ? `base ${r.sb.join('/')}` : null, ...(r.kw || []).map(cap),
  ...(r.lk || []).map(k => `loses ${k}`), r.q ? 'an ability' : null, r.la ? 'loses all abilities' : null].filter(Boolean).join(', ');
function effects() {
  if (FX) return FX;
  const na = noAbilities(), ty = typesNow();
  const fx = FX = new Map();
  const at = id => { let e = fx.get(id); if (!e) fx.set(id, e = blankFx()); return e; };
  const live = Object.values(S.cards).filter(inPlay);
  const give = (r, p, list, sure = false) => {   // sure: a rule that changes types; whom it reaches was settled by typesNow
    const from = face(p).n + (p.buried ? ' (graveyard)' : '');
    if (!sure && !holds(r, p)) { for (const t of list) at(t.id).off.push({ from, text: grantText(r), why: r.ift || '' }); return; }
    let mult = 1;
    if (r.k === 'cg' && r.cn) { mult = Object.entries(p.custom || {}).reduce((n, [k, v]) => n + (k.toLowerCase() === r.cn.toLowerCase() ? v : 0), 0); if (!mult) return; }
    const each = r.per && (r.per.of === 't' || r.per.col);   // counted on the card that gets it
    if (r.per && !each) mult = amountOf(r.per, p, p);
    const per = !sure && perCard(r);
    for (const t of list) {
      if (per && !holds(r, p, t)) { at(t.id).off.push({ from, text: grantText(r), why: r.ift || '' }); continue; }
      const e = at(t.id), n = each ? amountOf(r.per, p, t) : mult;
      // "Has base power and toughness N/N": the newest one wins.
      if ((r.sb || r.mv) && (!e.sb || (p.ts || 0) >= e.sb.t)) e.sb = { p: String(r.mv ? manaValue(t) : r.sb[0]), h: String(r.mv ? manaValue(t) : r.sb[1]), t: p.ts || 0, from };
      if ('p' in r && n) { e.dp += r.p * n; e.dt += r.h * n; e.pt.push({ from: r.per ? `${from} (×${n})` : from, p: r.p * n, h: r.h * n }); }
      if (r.la && na.get(t.id)) e.la = na.get(t.id).from;
      for (const k of r.lk || []) e.lk.set(k, from);
      // Abilities given before everything was lost are lost too.
      if (!na.has(t.id) || (p.ts || 0) >= na.get(t.id).t) {
        for (const k of r.kw || []) { if (!e.kw.has(k)) e.kw.set(k, []); e.kw.get(k).push(from); }
        for (const q of r.q || []) e.q.push({ from, t: q });
      }
    }
  };
  // Filters on power, keywords or "no abilities" look at the result of everything else, so those come last.
  const later = [];
  for (const p of [...live, ...buried()]) {
    if (p.fd) continue; // a face-down permanent has no abilities
    // What started with its types or with "lose all abilities" goes on, also when its source loses its own abilities on the way (rule 613.6: Humility and Opalescence).
    const own = p.buried ? CardDB.rulesFor(p.o, 0) : !na.has(p.id) ? printedRules(p) : ty.get(p.id)?.lost ? [] : printedRules(p).filter(r => r.k === 'g' && (r.la || typeRule(r)));
    for (const r of own) {
      if (!!r.gy !== !!p.buried) continue;
      if (r.k === 'n') {
        const e = at(p.id);
        if (r.c) {
          const n = amountOf(r.c, p, p);
          e.set = { p: r.sp != null ? n + r.sp : null, h: r.sh != null ? n + r.sh : null };
          (e.own ??= []).push(`P/T = ${[e.set.p, e.set.h].filter(v => v != null).join('/')}: ${countLabel(r.c, n)}`);
          continue;
        }
        const n = counted(r, p, live);
        const what = r.nm ? `other creature${n === 1 ? '' : 's'} named ${face(p).n}` : `${r.x ? 'other ' : ''}${cap(r.t)}${n === 1 ? '' : 's'}`;
        const where = r.s === 'y' ? ' you control' : ' on the battlefield';
        if (r.set) { e.set = { p: n, h: n }; (e.own ??= []).push(`P/T = ${n}: ${what}${where}`); }
        else { e.dp += r.p * n; e.dt += r.h * n; (e.own ??= []).push(`${signed(r.p * n)}/${signed(r.h * n)}: ${n} ${what}${where}`); }
        continue;
      }
      if (r.k !== 'g' && r.k !== 'cg') continue;
      if (r.k === 'cg' && !p.ctype) continue;         // no type chosen yet
      if (typeRule(r)) {
        const got = ty.on?.get(p.id)?.get(r) || [];
        give(r, p, got, true);
        if (!got.length && r.if && !holds(r, p)) for (const t of live) if (!isEmblem(t) && reaches(r.w, p, t)) at(t.id).off.push({ from: face(p).n, text: grantText(r), why: r.ift || '' });
        continue;
      }
      if (needsFx(r.w) || needsFx(r.per?.w) || r.if?.some(c => needsFx(c.w) || needsFx(c.c?.w))) { later.push([r, p]); continue; }
      give(r, p, live.filter(t => reaches(r.w, p, t) && (r.k !== 'cg' || isCreature(t) && hasTribe(t, p.ctype))));
    }
  }
  // Boosts are stored on the card itself and end with the turn (or when that player's next turn starts).
  for (const t of live) {
    for (const b of t.eot || []) {
      const e = at(t.id), from = until(b.till);
      if (b.p || b.h) { e.dp += b.p; e.dt += b.h; e.pt.push({ from, p: b.p, h: b.h }); }
      for (const k of b.kw || []) { if (!e.kw.has(k)) e.kw.set(k, []); e.kw.get(k).push(from); }
    }
  }
  const strip = () => {
    for (const t of live) {
      const e = fx.get(t.id);
      if (!e) continue;
      for (const k of lostKw(t)) e.kw.delete(k);
      for (const k of e.lk.keys()) e.kw.delete(k);
    }
  };
  strip();
  // Everyone is measured first, then the bonuses are added once, so a bonus cannot set itself off.
  const plan = later.map(([r, p]) => [r, p, live.filter(t => reaches(r.w, p, t))]);
  plan.forEach(args => give(...args));
  if (plan.length) strip();
  return FX;
}
const countLabel = (k, n) => k.ex ? `${n} card${n === 1 ? '' : 's'} ${k.gy === 'y' ? 'you own' : 'your opponents own'} in exile`
  : k.types ? `${n} card type${n === 1 ? '' : 's'} in ${k.gy === 'y' ? 'your graveyard' : 'graveyards'}`
  : k.gy ? `${n} ${k.ty ? `${k.ty.join('/').toLowerCase()} ` : ''}card${n === 1 ? '' : 's'} in ${k.gy === 'y' ? 'your graveyard' : 'graveyards'}`
  : k.dom ? `${n} basic land type${n === 1 ? '' : 's'}` : `${n} counted on the battlefield`;
const fxOf = c => effects().get(c.id) || NO_FX;
/* "Becomes N/N": set by hand (c.setpt) or by another card; the newer one wins. Counters and bonuses go on top. */
const setterOf = c => [c.setpt, fxOf(c).sb, c.eb && !c.fd ? { p: '0', h: '0', t: c.eb.t, from: 'earthbend' } : null].reduce((a, b) => b && (!a || b.t >= a.t) ? b : a, null) || null;
const liveP = c => setterOf(c)?.p ?? c.base?.p ?? (fxOf(c).set?.p != null ? String(fxOf(c).set.p) : face(c).p);
const liveH = c => setterOf(c)?.h ?? c.base?.h ?? (fxOf(c).set?.h != null ? String(fxOf(c).set.h) : face(c).h);
const currentPT = c => { const e = fxOf(c); return `${stat(liveP(c), c.counters + c.dp + e.dp)}/${stat(liveH(c), c.counters + c.dt + e.dt)}`; };
/* On the card face only: a * / * creature with bonuses reads +N/+N instead of *+N/*+N. */
function badgePT(c) {
  const e = fxOf(c);
  const dp = c.counters + c.dp + e.dp, dt = c.counters + c.dt + e.dt;
  const star = v => v === '*';
  if (star(liveP(c)) && star(liveH(c)) && (dp || dt)) return `${signed(dp)}/${signed(dt)}`;
  return currentPT(c);
}
// A Spacecraft that has become a creature always shows its P/T (its printed box is only for the creature side).
const ptShown = c => ptChanged(c) || !!(fxOf(c).dp || fxOf(c).dt) || fxOf(c).set != null || !!setterOf(c) || stationOn(c);

/* ---------- zero toughness ----------
   A creature with toughness 0 or less dies. Creatures whose printed toughness is not above 0 (0/0, or * ) are left alone:
   they enter with counters, which are handled by hand. An earthbent land gets its counters from the app, so it does die. */
const toughness = c => num(liveH(c)) ? Number(liveH(c)) + c.counters + c.dt + fxOf(c).dt : null;
function stateBased() {
  const names = [];
  for (let pass = 0; pass < 12; pass++) {
    dropFx();
    const dead = Object.values(S.cards).filter(c => inPlay(c) && !isEmblem(c) && isCreature(c) && num(liveH(c)) && (Number(liveH(c)) > 0 || c.eb) && toughness(c) <= 0);
    if (!dead.length) break;
    names.push(...dead.map(c => face(c).n));
    removeCards(dead.map(c => c.id), 'grave', 'Died, 0 toughness');
  }
  dropFx();
  return names;
}

/* ---------- loyalty (planeswalkers) and defense (battles) ----------
   Starts at the printed number until it is changed; c.loy holds the number once it has been. */
const loyKind = c => !c.fd && is(c, 'Planeswalker') ? 'Loyalty' : !c.fd && is(c, 'Battle') ? 'Defense' : null;
function startLoy(c) {
  const f = face(c), info = CardDB.info(c.o)?.f?.[c.face];
  const v = loyKind(c) === 'Defense' ? (f.df ?? info?.df) : (f.ly ?? info?.ly);
  return num(v) ? Number(v) : null;
}
const loyaltyOf = c => loyKind(c) ? (c.loy ?? startLoy(c)) : null;

/* ---------- the legend rule ----------
   Two or more legendary permanents with the same name under one player: all of them are flagged, the player chooses which to keep.
   "The legend rule doesn't apply" effects switch it off. Phased-out permanents are ignored. */
let LG = null;
const sameName = (a, b) => face(a).n.toLowerCase() === face(b).n.toLowerCase();
function legendExempt(c) {
  const from = [];
  for (const p of Object.values(S.cards)) {
    if (!inPlay(p) || p.fd) continue;
    for (const r of rulesOf(p)) {
      if (r.k !== 'nl') continue;
      if (r.s === 'y' && p.field !== c.field) continue;
      if (r.s === 'o' && p.field === c.field) continue;
      if (r.nm && r.nm !== face(c).n.toLowerCase()) continue;
      from.push(face(p).n);
    }
  }
  return from;
}
function legends() {
  if (LG) return LG;
  LG = new Set();
  const seen = new Map();
  for (const c of Object.values(S.cards)) {
    if (!inPlay(c) || isEmblem(c) || !legendary(c)) continue;
    const key = `${c.field}|${face(c).n.toLowerCase()}`;
    if (!seen.has(key)) seen.set(key, []);
    seen.get(key).push(c);
  }
  for (const list of seen.values()) if (list.length > 1 && !legendExempt(list[0]).length) list.forEach(c => LG.add(c.id));
  return LG;
}
// Other legendary permanents (by type line) with this one's name under the same player.
const twins = c => Object.values(S.cards).filter(x => x.id !== c.id && x.field === c.field && inPlay(x) && !isEmblem(x) && legendType(x) && sameName(x, c));

/* ---------- stacks ----------
   Every card has a group id. Cards that are exactly alike may share one, up to MAX_PILE.
   v32: tapped and untapped copies share a stack (tapped is not part of `identity`). */
const identity = c => JSON.stringify([c.o, c.face, c.token, c.tcopy, c.owner, c.base, c.counters, c.generic, customList(c), c.dp, c.dt, c.phased, c.nonleg, c.fd, c.loy, c.eot, c.holds, c.flag, c.ctype,
  c.orig?.o ?? null, c.setpt ?? null, !!c.haste, !!c.eb, !!c.arr && /\bCreature\b/.test(face(c).t || ''), c.notes || [], c.atk, !!c.back, c.hid?.o ?? null, c.blk || null, c.dmg || 0, !!c.dtd, c.ex ?? null, c.cu ?? null, c.types ?? null]);
const signature = c => JSON.stringify([c.field, c.section, identity(c)]);
const alike = (a, b) => identity(a) === identity(b);
const newGroup = () => 'g' + S.nextId++;
const members = g => Object.values(S.cards).filter(c => c.group === g).sort((a, b) => a.order - b.order);
const canPile = c => !c.commander && !c.host && !kids(c.id).length && !c.holds?.length;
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
  dropFx();
  S.version = 2;
  S.piles ??= emptyPiles();
  S.layout ??= { mode: 'table', left: false, right: false, top: null };
  S.layout.mode = 'table'; // v24: Rows seating is gone; games saved with it open in Table seating
  S.monarch ??= null;
  S.turn ??= 1; S.active ??= 0; S.first ??= 0;
  if (S.active >= S.players) S.active = 0;
  if (S.first >= S.players) S.first = 0;
  S.log ??= []; S.recent ??= []; S.ack ??= {};
  S.dir ??= 1; S.seq ??= 0; S.done ??= {}; S.mute ??= {}; S.shown ??= {}; S.heard ??= {}; S.out ??= {}; S.extra ??= [];
  normalizeExtras();
  normalizeCombat();
  // A game from before turn order could be reversed: the players from the first one up to now have had their turn.
  S.had ??= Array.from({ length: (S.active - S.first + S.players) % S.players }, (_, i) => (S.first + i) % S.players);
  for (const c of Object.values(S.cards)) {
    c.eot ??= []; c.holds ??= []; c.flag ??= null;
    c.notes ??= []; c.atk ??= false; c.back ??= false; c.hid ??= null;
    c.generic ??= 0; c.base ??= null; c.custom ??= {}; c.owner ??= c.field;
    c.phased ??= false; c.nonleg ??= false; c.fd ??= false; c.loy ??= null; c.ctype ??= null; c.snapped ??= false;
    // Token copies made before the badge existed: tokens whose printed type isn't a token.
    c.commander ??= false; c.onField ??= false; c.tax ??= 0;
    c.tcopy ??= c.token && !/\b(Token|Emblem)\b/.test(face(c).t || '');
    if (c.section === 'Battles') c.section = 'Other';
    if (c.section === 'Tokens') c.section = naturalSection(c);   // the Tokens area is gone: tokens sort by card type
    // A commander on the field sits with the other cards of its type, not in the command zone.
    if (c.commander && c.onField && c.section === 'Commander') c.section = naturalSection(c);
    if (upgrading && c.section === 'Artifacts' && isEquipment(c)) c.section = 'Equipment';
    if (!c.group) continue;
    if (!groups.has(c.group)) groups.set(c.group, []);
    groups.get(c.group).push(c);
  }
  // An exiled card that someone moved out of exile by hand is no longer waiting to return.
  const linked = new Map();
  for (const c of Object.values(S.cards)) {
    c.holds = c.holds.filter(h => {
      const key = `${h.owner}|${h.o}`, n = (linked.get(key) || 0) + 1;
      if (n > pileCount(S, 'exile', h.owner, h.o)) return false;
      linked.set(key, n);
      return true;
    });
  }
  // A devotion god or Spacecraft moves when it starts or stops being a creature. Otherwise it stays where it was put (c.nat).
  // v52: so does any card that another card makes a creature, or no longer one (March of the Machines); v54: or whose types are replaced (Song of the Dryads).
  for (const c of Object.values(S.cards)) {
    const turned = !c.fd && inPlay(c) && (c.nat || typesOf(c) && naturalSection(c) !== ownSection(c));
    const homes = godRule(c) ? ['Creatures', 'Enchantments'] : stationRule(c) && face(c).p != null ? ['Creatures', 'Artifacts'] : turned ? ['Creatures', quietSection(c), ownSection(c)] : null;
    if (c.host || waiting(c) || !homes) continue;
    const want = naturalSection(c);
    if (c.nat === want) continue;
    const was = c.nat;
    c.nat = want;
    if ((homes.includes(c.section) || c.section === was) && c.section !== want) { c.section = want; c.order = S.nextId++; }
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
    face: 0, tapped: false, counters: 0, generic: 0, dp: 0, dt: 0, base: null, token: !!data.token, group: null,
    phased: false, nonleg: false, fd: false, loy: null, eot: [], holds: [], flag: null, ctype: null, snapped: false,
    arr: true, haste: false, ts: S.nextId, setpt: null, notes: [], atk: false, back: false, hid: null, ...(data.pn ? { pn: data.pn } : {}) };
  c.section = naturalSection(c);
  S.cards[id] = c;
  return c;
}
/* Normal art for a card whose listed picture is a special one. True when a new picture was found. */
async function findPlainArt(entry) {
  if (!entry.s || artOf(entry.o)) return false;
  const better = await CardDB.plainPrinting(entry);
  if (!better) return false;
  ART[entry.o] = better;
  try { localStorage.setItem(ART_STORE, JSON.stringify(ART)); } catch {}
  return true;
}
// The tokens used last in this game, offered before anything is typed. Used inside change().
function keepRecent(t) {
  S.recent = [structuredClone({ o: t.o, n: t.n, f: t.f, k: 1, c: t.c, x: t.x, s: t.s }), ...S.recent.filter(x => x.o !== t.o)].slice(0, MAX_RECENT);
}
async function addFromSearch(entry, field, amount = 1, asCommander = false) {
  let made;
  const madeIds = [];
  // Found by a name printed on another printing ("Shadowbringers"): these copies show that printing.
  const printed = !entry.k && CardDB.viaName(entry) ? CardDB.printedOf(CardDB.viaName(entry)) : null;
  change(() => {
    if (entry.k && !/^Emblem\b/.test(entry.f[0].t)) {
      keepRecent(entry);
    }
    for (let i = 0; i < amount; i++) {
      const c = newCard({ o: entry.o, n: entry.n, faces: printed?.f || entry.f, token: entry.k, pn: printed?.pn }, field);
      if (asCommander) { c.commander = true; c.section = 'Commander'; }
      c.group = newGroup(); normalize(); joinPile(c);
      made = c.id; madeIds.push(c.id);
    }
  });
  toast(`${amount > 1 ? `${amount} × ` : ''}${printed?.pn || entry.n} added to ${S.fields[field].name}`);
  if (!entry.k && !asCommander && madeIds.length && chooserRule(S.cards[madeIds[0]])) askType(madeIds);
  if (printed || !await findPlainArt(entry)) return;
  if (drag) return; // the end of the drag redraws
  render();
  if (openId === made) showCard(made);
}
/* Copies of one card, added to its field. Used inside change(); returns their ids. */
function copyInner(id, { amount, keepCounters, keepMods = false, p = '', h = '', asToken, nonleg = false, haste = false }) {
  const c = S.cards[id], madeIds = [];
  for (let i = 0; i < amount; i++) {
    const n = newCard(c, c.field);
    n.face = c.face; n.fd = !!c.fd; n.nonleg = !!nonleg; n.haste = !!haste;
    if (c.hid) { n.hid = structuredClone(c.hid); delete n.hid.types; }
    if (c.ex) n.ex = structuredClone(c.ex);   // a copy of the copy has it too; how long the first one lasts (c.cu) stays behind
    // A plain copy stays what the original is; a token copy is always a token and wears the T badge.
    n.token = asToken || c.token; n.tcopy = asToken || c.tcopy;
    n.section = c.host || c.section === 'Commander' || c.eb || c.types ? naturalSection(n) : c.section;
    if (keepCounters) { n.counters = c.counters; n.generic = c.generic; n.custom = { ...c.custom }; EV?.asis.add(n.id); }
    if (keepMods) { n.dp = c.dp; n.dt = c.dt; }   // not the until-end-of-turn boosts
    // A copy keeps the chosen type; a counter snapshot is taken again unless the counters were copied.
    if (c.ctype) {
      n.ctype = c.ctype; n.snapped = true;
      const sn = chooserRule(n)?.sn, cnt = sn && !keepCounters ? sameType(n, n.ctype) : 0;
      if (cnt) n.custom = { ...n.custom, [sn]: cnt };
    }
    madeIds.push(n.id);
    if (p !== '' || h !== '') n.base = { p: p === '' ? null : p, h: h === '' ? null : h };
    n.group = newGroup(); joinPile(n);
  }
  return madeIds;
}
async function copyCards(id, opts) {
  // Copies a card makes (not those added by hand) are tokens an effect creates (v44).
  const c0 = S.cards[id], plan = opts.made ? await tokenPlan({ o: c0.o, n: face(c0).n, f: [ownFace(c0)] }, c0.field, opts.amount) : null;
  if (!S.cards[id]) return;
  if (plan) {
    const copy = plan.list.find(x => x.t.o === c0.o), rest = plan.list.filter(x => x !== copy);
    opts = { ...opts, amount: copy?.n || 0, rest, note: `${opts.note || ''}${rest.length ? `, with ${planText(rest)}` : ''}${plan.why.length ? ` (${plan.why.join(', ')})` : ''}${plan.lost.length ? `. ${plan.lost.join('. ')}` : ''}` };
  }
  const c = S.cards[id], { amount, asToken, note: extra = '' } = opts;
  let madeIds = [];
  change(() => { madeIds = copyInner(id, opts); if (opts.rest?.length) tokensInner(opts.rest, c.field); });
  toast(`${amount} ${asToken ? 'token ' : ''}cop${amount > 1 ? 'ies' : 'y'} of ${face(c).n} added${extra}`);
  if (!c.ctype && madeIds.length && chooserRule(S.cards[madeIds[0]])) askType(madeIds);
}
function copyDialog(id) {
  const c = S.cards[id];
  const amount = el('input', { type: 'number', min: 1, max: 50, value: 1, inputmode: 'numeric', 'aria-label': 'How many copies' });
  const count = () => Math.min(50, Math.max(1, Math.floor(Number(amount.value)) || 1));
  const nudge = d => () => { amount.value = Math.min(50, Math.max(1, count() + d)); };
  const keep = el('input', { type: 'checkbox' });
  const keepMods = el('input', { type: 'checkbox' });
  if (!c.dp && !c.dt) keepMods.disabled = true;
  const ptInput = (label, value, printed) => el('input', { type: 'text', value: value ?? '', placeholder: printed ?? '–',
    maxlength: 4, inputmode: 'numeric', 'aria-label': label });
  const p = ptInput('Custom power', c.base?.p, face(c).p), h = ptInput('Custom toughness', c.base?.h, face(c).h);
  dialog(`Copy ${face(c).n}`,
    el('div', { class: 'amount' }, el('span', {}, 'How many'), btn('−', nudge(-1), { 'aria-label': 'One fewer' }), amount,
      btn('+', nudge(1), { 'aria-label': 'One more' })),
    el('label', { class: 'check' }, keep, `Keep counters (${[`+1/+1: ${c.counters}`, `generic: ${c.generic}`,
      ...customList(c).map(([k, v]) => `${k}: ${v}`)].join(', ')})`),
    el('label', { class: 'check' }, keepMods, `Keep mods (${signed(c.dp)}/${signed(c.dt)})`),
    el('div', { class: 'custom' }, el('span', {}, 'Custom P/T'), p, el('b', {}, '/'), h),
    el('small', { class: 'hint' }, 'Leave blank to use the printed values.'),
    btn('Add copy', () => add(false), { class: 'add' }),
    btn('Add token copy', () => add(true), { class: 'add tokencopy' }));
  function add(asToken) {
    const opts = { amount: count(), keepCounters: keep.checked, keepMods: keepMods.checked, asToken, p: p.value.trim(), h: h.value.trim() };
    closeOverlay(); copyCards(id, opts);
  }
}
/* ---------- chosen-type cards ("As ~ enters, choose a creature type.") ---------- */
const chooserRule = c => !c || c.fd || c.token && !c.tcopy && !c.orig ? null : rulesOf(c).find(r => r.k === 'ct') || null;
// Creatures of that type this card's controller has, phased-out ones excluded, changelings included.
const sameType = (c, type) => Object.values(S.cards).filter(t => t.field === c.field && t.id !== c.id && inPlay(t) && !isEmblem(t) && isCreature(t) && hasTribe(t, type)).length;
// Used inside change(). The first time a type is chosen, a card that counts creatures when it enters gets its counters once.
function applyType(c, type) {
  const first = !c.ctype && !c.snapped;
  c.ctype = type || null;
  const rule = chooserRule(c);
  if (type && first) {
    c.snapped = true;
    const n = rule?.sn ? sameType(c, type) : 0;
    if (n) c.custom = { ...c.custom, [rule.sn]: n };
  }
}
const subtypeWords = c => ((face(c).t || '').split('//')[0].split('—')[1] || '').replace(/Time Lord/, 'Time_Lord').trim().split(/\s+/).filter(Boolean).map(w => w.replace('_', ' '));
function typeCounts(field) {
  const m = new Map();
  for (const x of Object.values(S.cards)) {
    if (x.field !== field || x.fd || !inPlay(x) || isEmblem(x) || !isCreature(x)) continue;
    for (const w of new Set(subtypeWords(x))) m.set(w, (m.get(w) || 0) + 1);
  }
  return m;
}
/* The picker: types already on that player's field with counts, then other fields, then a search over every type. Skip leaves it unset. */
function askType(ids, opts = {}) {
  ids = ids.filter(id => S.cards[id]);
  const first = S.cards[ids[0]], rule = chooserRule(first);
  if (!rule) return;
  const done = opts.then || closeOverlay;
  const creature = rule.ty === 'cr', color = rule.ty === 'co', land = rule.ty === 'bl';
  const pick = type => {
    change(() => ids.forEach(id => S.cards[id] && applyType(S.cards[id], type)));
    const n = S.cards[ids[0]]?.custom ? Object.entries(S.cards[ids[0]].custom).find(([k]) => k === rule.sn)?.[1] : 0;
    toast(type ? `${face(first).n}: ${type}${rule.sn && n ? ` (${n} ${rule.sn.toLowerCase()} counter${n > 1 ? 's' : ''})` : ''}` : `${face(first).n}: choice cleared`);
    done();
  };
  const here = typeCounts(first.field);
  const elsewhere = new Map();
  for (let i = 0; i < S.players; i++) if (i !== first.field) for (const [t, n] of typeCounts(i)) if (!here.has(t)) elsewhere.set(t, (elsewhere.get(t) || 0) + n);
  const chips = (map, key) => [...map].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t, n]) =>
    btn(`${t} ×${n}`, () => pick(t), { class: 'typechip' + (first.ctype === t ? ' now' : ''), data: { type: t } }));
  const all = creature ? CardDB.creatureTypes() : color ? Object.keys(COLOR_KEYS) : land ? CardDB.BASIC_LANDS : CARD_TYPES_PICK;
  const results = el('div', { class: 'chips typeres' });
  const input = el('input', { type: 'search', placeholder: creature ? 'Search creature types' : 'Search card types', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Search types' });
  const fill = () => {
    const q = input.value.trim().toLowerCase();
    const list = !q ? (creature ? [] : all) : [...all.filter(t => t.toLowerCase().startsWith(q)), ...all.filter(t => !t.toLowerCase().startsWith(q) && t.toLowerCase().includes(q))].slice(0, 40);
    results.replaceChildren(...list.map(t => btn(t, () => pick(t), { class: 'typechip', data: { type: t } })),
      ...(q && !list.length ? [el('p', { class: 'where' }, 'No such type.')] : []));
  };
  input.addEventListener('input', fill);
  fill();
  openId = null;
  overlay('center', el('div', { class: 'dialog typepick', role: 'dialog', 'aria-label': 'Choose a type' },
    el('h2', {}, color ? 'Choose a color' : `Choose a ${creature ? 'creature' : land ? 'basic land' : 'card'} type`),
    el('p', { class: 'status' }, `${face(first).n}${ids.length > 1 ? ` ×${ids.length}` : ''}${first.ctype ? ` · now ${first.ctype}` : ''}`),
    creature && here.size ? el('h4', {}, `On ${S.fields[first.field].name}'s field`) : null, creature && here.size ? el('div', { class: 'chips' }, ...chips(here)) : null,
    creature && elsewhere.size ? el('h4', {}, 'On other fields') : null, creature && elsewhere.size ? el('div', { class: 'chips' }, ...chips(elsewhere)) : null,
    creature ? el('h4', {}, 'Any type') : null, color || land ? null : input, results,
    el('div', { class: 'confirmrow' }, first.ctype ? btn('Clear', () => pick(null)) : null, btn('Skip', done, { class: 'cancel' }))),
    opts.then ? done : null);
  if (creature) input.focus();
}

/* ---------- graveyard and exile (one of each per player, identical cards counted together) ---------- */
/* A pile entry is one kind of card with one set of counters: { o, n, faces, count, ct? }. */
const ctKey = ct => JSON.stringify(Object.entries(ct || {}).filter(([, v]) => v > 0).sort());
const recKey = r => `${r.o}|${ctKey(r.ct)}${r.bl ? `|b${r.bl.q}.${r.bl.n || 0}` : ''}`;   // bl: comes back at an end step (blink)
const findRec = (zone, owner, key) => S.piles[zone][owner].find(r => recKey(r) === key);
/* Tokens never go to a pile: they simply disappear. Cards always go to their owner, without counters. */
function addToPile(zone, owner, card, amount = 1) {
  const pile = S.piles[zone][owner];
  if (card.fd) card = UNKNOWN; // a face-down card nobody has identified
  let found = pile.find(r => recKey(r) === `${card.o}|[]`);
  if (found) found.count += amount;
  else pile.push(found = { o: card.o, n: card.n, faces: structuredClone(card.faces), count: amount, ...(card.pn ? { pn: card.pn } : {}) });
  found.z = S.pz = (S.pz || 0) + 1;   // the newest lies on top
}
/* A card that would go to a graveyard: there, or to exile when a card says so ("exile it instead", v44). */
function bury(zone, owner, card, amount = 1) {
  const x = zone === 'grave' && !card.fd ? insteadOf(owner, card) : null;
  addToPile(x ? 'exile' : zone, owner, card, amount);
  if (x) exiledWith(owner, x, amount);
}
/* The counters it is exiled with ("exile it with a void counter on it") go on the pile record just made, which is the newest one. */
function exiledWith(owner, x, amount = 1) {
  const pile = S.piles.exile[owner], rec = pile.find(r => r.z === S.pz);
  if (!x.ct || !rec) return;
  const next = structuredClone({ ...rec, count: amount, ct: { [cap(x.ct)]: x.cn || 1 } }), have = pile.find(r => recKey(r) === recKey(next));
  takeFromPile('exile', owner, recKey(rec), amount);
  if (have) { have.count += amount; have.z = next.z; } else pile.push(next);
}
/* Is there a card that exiles this one instead? card: { o, faces }; c: the permanent itself, when it leaves the battlefield. Gives its rule, or null. */
function insteadOf(owner, card, c = null) {
  const types = c ? null : pileTypes(card), colors = c ? colorsOf(c) : CardDB.info(card.o)?.c ?? '';
  const own = (c ? c.fd ? [] : rulesOf(c) : CardDB.rulesFor(card.o, 0)).find(r => r.k === 'xi' && r.own && (r.on === 'gy' || c && isCreature(c)));
  if (own) return own;
  for (const [r, p] of liveRules('xi')) {
    if (r.own) continue;
    const mine = sideOf(p);
    if (r.on === 'die') { if (c && isCreature(c) && reaches(r.w, p, r.ow ? { ...c, field: owner, host: null } : c)) return r; continue; }
    if (r.on === 'perm') { if (c) return r; continue; }
    if (r.p === 'y' && owner !== mine || r.p === 'o' && allies(owner, mine) || c?.token && !r.tk || r.nb && c || r.nc && c && sideOf(c) === mine) continue;
    if (r.ty && !r.ty.some(t => c ? is(c, t) : types.includes(t)) || r.col && ![...r.col].some(k => colors.includes(k))) continue;
    return r;
  }
  return null;
}
/* Rules of one kind on the battlefield now, with their card. */
const liveRules = k => Object.values(S.cards).filter(p => p.field < S.players && inPlay(p) && !p.fd).flatMap(p => rulesOf(p).filter(r => r.k === k).map(r => [r, p]));
function takeFromPile(zone, owner, key, amount) {
  const pile = S.piles[zone][owner];
  const rec = pile.find(r => recKey(r) === key);
  rec.count -= amount;
  if (rec.count <= 0) pile.splice(pile.indexOf(rec), 1);
}
/* Card types by the rules: the main side only, except split cards, which have both halves. */
function pileTypes(rec) {
  const faces = artOf(rec.o) || rec.faces;
  let halves = (faces[0].t || '').split('//');
  if (halves.length > 1 && /\b(Adventure|Omen)\b/.test(halves[1])) halves = halves.slice(0, 1);
  const words = halves.flatMap(h => h.split('—')[0].trim().split(/\s+/)).map(w => w === 'Tribal' ? 'Kindred' : w);
  return CARD_TYPES.filter(t => words.includes(t));
}
const pileGroup = rec => pileTypes(rec).includes('Creature') ? 'Creature' : pileTypes(rec).includes('Land') ? 'Land' : 'Noncreature';
const pileTotal = (zone, owner) => S.piles[zone][owner].reduce((n, r) => n + r.count, 0);

/* Back to the owner's command zone, as a fresh card. Only the tax is remembered. */
function sendHome(c) {
  unhide(c); uncopy(c);
  Object.assign(c, { field: c.owner, section: 'Commander', onField: false, host: null, face: 0, tapped: false,
    counters: 0, generic: 0, dp: 0, dt: 0, base: null, custom: {}, phased: false, nonleg: false, loy: null, ctype: null, snapped: false,
    eot: [], holds: [], flag: null, arr: false, haste: false, setpt: null, notes: [], atk: false, back: false, group: newGroup(), order: S.nextId++ });
  delete c.came; delete c.went; delete c.ctl; delete c.eb; delete c.types;
}
/* Cards leave the field for `dest`: 'grave', 'exile', or null (hand, library or a mistake).
   Auras attached to a leaving card go to the graveyard; other attachments stay on the field.
   Commanders return to the command zone, unless simply removed. */
/* Printed on the card, or handed to it by another card or a boost. */
const indestructible = c => !c.fd && !lostKw(c).has('indestructible') && !fxOf(c).lk.has('indestructible') && (rulesOf(c).some(r => r.k === 'ind') || fxOf(c).kw.has('indestructible'));
/* Destroy, Sacrifice ('sac'), Exile or Remove the given cards as one Undo step. Destroy leaves indestructible cards where they are,
   and offers to destroy them anyway (`force`). Sacrifice ignores indestructible. */
function sendOff(ids, dest, force = false) {
  ids = ids.filter(id => S.cards[id]);
  dropFx();
  const sac = dest === 'sac';
  if (sac) dest = 'grave';
  const stay = dest === 'grave' && !sac && !force ? ids.filter(id => indestructible(S.cards[id])) : [];
  const go = ids.filter(id => !stay.includes(id));
  let n = 0;
  if (go.length) change(() => { n = removeCards(go, dest, sac ? 'Sacrificed' : null); });
  if (stay.length) addNotice(stay.length === 1 ? `${face(S.cards[stay[0]]).n} is indestructible.` : `${stay.length} cards are indestructible.`,
    { label: stay.length === 1 ? 'Destroy it too' : 'Destroy them too', run: () => sendOff(stay, 'grave', true) }, noticeAt(stay));
  const done = n ? `${n} card${n === 1 ? '' : 's'} ${sac ? 'sacrificed' : dest === 'grave' ? 'destroyed' : dest === 'exile' ? 'exiled' : HIDDEN_DEST[dest] ? `to ${HIDDEN_DEST[dest]}` : 'removed'}. Undo brings them back.` : '';
  if (done) toast(done);
}
function removeCards(ids, dest = null, why = null) {
  const picked = new Set(ids);
  const gone = new Set(ids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of Object.values(S.cards)) {
      if (!gone.has(c.id) && c.host && gone.has(c.host) && isAura(c)) { gone.add(c.id); grew = true; }
    }
  }
  // Before anything moves, so that everything leaving together still sees each other (and its host). v44: some are exiled instead, and do not die.
  dropFx();
  const exiled = new Map([...gone].filter(id => (picked.has(id) ? dest : 'grave') === 'grave' && !isEmblem(S.cards[id]))
    .map(id => [id, insteadOf(S.cards[id].owner, S.cards[id].hid || S.cards[id], S.cards[id])]).filter(([, r]) => r));
  alertDied([...gone].filter(id => (picked.has(id) ? dest : 'grave') === 'grave' && !exiled.has(id)).map(id => S.cards[id]));
  for (const c of Object.values(S.cards)) {
    if (!gone.has(c.id) && c.host && gone.has(c.host)) { c.host = null; c.section = naturalSection(c); }
  }
  const again = v45Returns([...gone].filter(id => (picked.has(id) ? dest : 'grave') === 'grave' && !exiled.has(id)));
  const bent = [], held = [], sides = new Map([...gone].map(id => [id, sideOf(S.cards[id])]));   // an Aura's controller is only known while its creature is here
  gone.forEach(id => {
    const c = S.cards[id];
    const instead = exiled.get(id), to = instead ? 'exile' : picked.has(id) ? dest : 'grave';
    const home = c.commander && (dest || !picked.has(id));
    EV?.gone.add(id);
    recordGone(c, to, why === 'Sacrificed' && picked.has(id), home, sides.get(id));
    const name = c.hid ? c.hid.n : face(c).n;   // a card turned face down by hand is still known
    note(`${home ? 'Back to command zone' : to === 'grave' ? (picked.has(id) && why) || 'To graveyard' : to === 'exile' ? 'Exiled' : HIDDEN_DEST[to] ? `To ${HIDDEN_DEST[to]}` : 'Removed'} (${S.fields[c.field].name})`, name);
    held.push(...(c.holds || []));
    c.holds = [];
    if (home) return sendHome(c);
    unhide(c); uncopy(c);
    if (c.eb && !c.token && !EV?.blinking && (to === 'grave' || to === 'exile')) bent.push({ o: c.o, owner: c.owner, side: sides.get(id), to, chain: causeOf(c.id) });
    if (to && !c.token) HIDDEN_DEST[to] ? stash(to, c.owner, c) : addToPile(to, c.owner, c);
    if (instead && !c.token) exiledWith(c.owner, instead);
    delete S.cards[id];
  });
  comeBack(again);
  bent.forEach(unbend);
  returnHeld(held); // after everything has left, so a board wipe does not take them again
  return gone.size;
}
/* ---------- earthbend (v51) ----------
   "Target land you control becomes a 0/0 creature with haste that's still a land. Put N +1/+1 counters on it. When it dies or is exiled, return it to the
   battlefield tapped." By hand, with a button on the player's own lands; the app does the rest. No time is named, so c.eb stays until the land leaves. */
const canBend = c => !!c && c.field < S.players && ownBoard(c.field) && inPlay(c) && !c.fd && !c.host && is(c, 'Land');
function earthbend(id, n) {
  if (!canBend(S.cards[id])) return;
  const c0 = S.cards[id], name = face(c0).n;
  let put = n;
  change(() => {
    const c = S.cards[id], was = c.section;
    c.eb = { t: S.nextId++ };
    dropFx();
    if (c.section !== 'Commander') c.section = naturalSection(c);
    if (c.section !== was) c.order = S.nextId++;
    if (n) { put = countersPut(c, '+1/+1', n); putCounters(c, '+1/+1', put); }
    c.group = newGroup(); joinPile(c);
  }, `Earthbend ${n} (${S.fields[c0.field].name}): ${name}`);
  const c = S.cards[id];
  if (c) toast(`${name}: earthbend ${n}${put !== n ? `, ${put} counters` : ''}. Now ${currentPT(c)}.`);
}
/* The land is back as a plain card, tapped, under whoever controlled it. Used inside change(), once everything has left. */
function unbend({ o, owner, side, to, chain }) {
  const rec = S.piles[to][owner].filter(r => r.o === o && !r.bl)
    .sort((a, b) => (b.z || 0) - (a.z || 0) || Object.keys(b.ct || {}).length - Object.keys(a.ct || {}).length)[0];   // one exiled with a counter lies beside its record
  // The back of a card whose front is an instant or sorcery cannot come back: it stays where it went.
  if (!rec || !pileTypes(rec).some(t => PERMANENT.includes(t))) return;
  const c = newCard({ o: rec.o, n: rec.n, faces: rec.faces, token: false, pn: rec.pn }, owner);
  c.field = side; c.tapped = true;
  takeFromPile(to, owner, recKey(rec), 1);
  c.group = newGroup(); joinPile(c);
  note(`Earthbend: back on the field, tapped (${S.fields[side].name})`, face(c).n);
  if (!EV?.again.includes(face(c).n)) EV?.again.push(face(c).n);
  EV?.backIds.add(c.id);
  if (chain?.length) EV?.why.set(c.id, chain);
}
const BEND_KEY = 'battlefield-earthbend-v1';   // the number used last on this device
function bendDialog(id, back = null) {
  const c = S.cards[id];
  if (!canBend(c)) return;
  const input = el('input', { type: 'number', min: 0, max: 999, value: readStore(BEND_KEY, {}).n ?? 1, inputmode: 'numeric', id: 'bendn', 'aria-label': 'Earthbend how much' });
  const value = () => /^\d{1,3}$/.test(input.value.trim()) ? Number(input.value) : null;
  const nudge = d => () => { input.value = Math.min(999, Math.max(0, (value() ?? 0) + d)); warn.hidden = true; };
  const warn = el('p', { class: 'warn', id: 'bendnote', hidden: '' }, 'Type a whole number, 0 to 999.');
  const go = () => {
    const n = value();
    if (n === null) { warn.hidden = false; return input.focus(); }
    writeStore(BEND_KEY, { n });
    closeOverlay();
    earthbend(id, n);
  };
  input.addEventListener('input', () => { warn.hidden = true; });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  layerDialog(back, `Earthbend: ${face(c).n}`,
    el('div', { class: 'amount quantity bend' }, el('span', {}, 'Earthbend'), btn('−', nudge(-1), { 'aria-label': 'One less' }), input, btn('+', nudge(1), { 'aria-label': 'One more' })),
    warn,
    el('small', { class: 'hint' }, ownIs(c, 'Land') ? 'It becomes a 0/0 creature with haste that is still a land. When it dies or is exiled, it comes back tapped, as a plain land.'
      : 'It becomes a 0/0 creature with haste, besides what it is. When it dies or is exiled, it comes back tapped, as the plain card.'),
    btn('Earthbend', go, { class: 'add', id: 'bendgo' }));
  input.focus(); input.select();
}
/* ---------- undying and persist (v45) ----------
   A creature that dies without a +1/+1 (undying) or -1/-1 (persist) counter comes back to its owner's field with one. Not tokens; a commander goes to
   the command zone as before. Asked before anything leaves, done once everything has. */
const v45Returns = ids => ids.map(id => S.cards[id]).filter(c => c && !c.token && !c.commander && !c.fd && !c.orig && !c.eb && isCreature(c)).map(c => {
  const how = hasKw(c, 'undying') && countersOn(c, '+1/+1') === 0 ? '+1/+1' : hasKw(c, 'persist') && countersOn(c, '-1/-1') === 0 ? '-1/-1' : null;
  return how && { o: c.o, owner: c.owner, how, n: face(c).n, chain: causeOf(c.id) };
}).filter(Boolean);
function comeBack(list) {
  for (const { o, owner, how, n, chain } of list) {
    const key = `${how}|${o}|${owner}`, name = how === '+1/+1' ? 'Undying' : 'Persist';
    if (chain && EV) {
      if (chain.filter(k => k === key).length >= EV.allow) { EV.loops.push({ key, chain, n, side: owner, back: { o, owner, how, n } }); continue; }
      EV.ran.set(key, { n, text: `${name}: it comes back` });
    }
    const rec = S.piles.grave[owner].filter(r => r.o === o && !Object.keys(r.ct || {}).length).sort((a, b) => (b.z || 0) - (a.z || 0))[0];
    if (!rec) continue;
    const c = newCard({ o: rec.o, n: rec.n, faces: rec.faces, token: false, pn: rec.pn }, owner);
    takeFromPile('grave', owner, recKey(rec), 1);
    dropFx();
    putCounters(c, how, countersPut(c, how, 1));
    c.group = newGroup(); joinPile(c);
    note(`${name}: back on the field (${S.fields[owner].name})`, face(c).n);
    if (!EV?.again.includes(face(c).n)) EV?.again.push(face(c).n);
    EV?.backIds.add(c.id);
    EV?.why.set(c.id, [...(chain || []), key]);
  }
}
/* For the record of the turn (combat.js). A commander that would go to a graveyard died, even though it goes home. */
function recordGone(c, to, sac = false, home = false, side = sideOf(c)) {
  if (isEmblem(c)) return;
  const card = cardMark(c);
  if (c.atk) didAttack(c);
  addDid(side, { v: 'left', d: to || '', ...(sac ? { s: 1 } : {}), ...(c.owner !== side ? { w: c.owner } : {}), ...card });
  if (to !== 'grave' || c.token) return;
  if (home) addDid(c.owner, { v: 'grave', b: 1, ...card });
  else { const k = `${c.owner}|${(c.hid || c.orig || (c.fd ? UNKNOWN : c)).o}`; EV?.fell.set(k, (EV.fell.get(k) || 0) + 1); }
}
/* ---------- "exiled until this leaves the battlefield" ----------
   The source remembers what it exiled; when it leaves (not when it phases out) the cards come back to their owners. */
function returnHeld(list) {
  for (const h of list) {
    const recs = S.piles.exile[h.owner].filter(r => r.o === h.o);
    const rec = recs.find(r => !r.ct && !r.bl) || recs.find(r => !r.bl);
    if (!rec) continue; // it was moved out of exile by hand
    const c = newCard({ o: rec.o, n: rec.n, faces: rec.faces, token: false, pn: rec.pn }, h.owner);
    takeFromPile('exile', h.owner, recKey(rec), 1);
    c.group = newGroup(); joinPile(c);
    note(`Returned from exile (${S.fields[h.owner].name})`, face(c).n);
    EV?.back.push(`${face(c).n} to ${S.fields[h.owner].name}`);
    EV?.backIds.add(c.id);
  }
}
const canExileWith = (srcId, id) => srcId !== id && !!S.cards[srcId] && !!S.cards[id] && !isEmblem(S.cards[id]) && !waiting(S.cards[id]);
function exileWith(srcId, id) {
  identifyThen(id, () => {
    const t = S.cards[id], src = S.cards[srcId];
    if (!t || !src) return;
    const name = face(t).n, from = face(src).n;
    const why = t.token ? 'Tokens do not come back.' : t.commander ? 'It went to the command zone, so it will not come back.'
      : t.fd ? 'Unidentified, so it will not come back.' : t.eb ? 'It came back tapped: it was earthbent.' : null;
    change(() => {
      if (!why) src.holds.push({ o: t.o, n: t.n, owner: t.owner });
      removeCards([id], 'exile');
    });
    // If the source left at the same moment, the "returned" notice already says so.
    if (why || S.cards[srcId]) toast(why ? `${name} exiled. ${why}` : `${name} exiled until ${from} leaves.`, 4000);
  });
}
/* ---------- blink (v47): exile a card, then return it ----------
   Displacer Kitten, Flickering Hound, Brago. By hand: the player picks the cards. A blinked card comes back as a new one on its owner's field: untapped, without
   counters, damage and boosts, out of combat, and it enters. Its Auras go to the graveyard, its Equipment stays. A commander comes back to the field too, a token
   does not. late: at the next end step (Astral Slide): the mark bl = { q: this turn, n: 1 when it is the end step already } lies on the pile record, or on a commander
   in its command zone. other: with its other side up (Sagas), for cards that transform. */
const END_STEP = 8;
const canBlink = c => !!c && c.field < S.players && !isEmblem(c) && !waiting(c);
/* The back of a card that transforms has no mana cost; that of a modal card has one, or is a land. */
const turnsOver = c => { const f = c.faces || [], real = c.orig || c.hid; return !real && !c.fd && !c.token && f.length > 1 && !f[1].mc && (!/\bLand\b/.test(f[1].t || '') || (CardDB.info(c.o)?.kw || []).includes('transform')); };
const blinkMark = () => ({ q: S.seq, ...(uses('phases') && stepNow() === END_STEP ? { n: 1 } : {}) });
const blinkDue = (b, ending) => { const end = ending || uses('phases') && stepNow() === END_STEP; return b.n ? S.seq > b.q + 1 || S.seq > b.q && end : S.seq > b.q || end; };
function blink(ids, how = {}) {
  ids = ids.filter(id => canBlink(S.cards[id]));
  if (!ids.length) return;
  const ask = ids.filter(id => S.cards[id].fd && !S.cards[id].hid), picked = ids.some(id => sel.has(id));
  const next = () => ask.length ? identifyThen(ask.shift(), next) : run();
  const run = () => {
    const list = ids.filter(id => S.cards[id]), names = list.map(id => face(S.cards[id]).n), gone = list.filter(id => S.cards[id].token);
    let made = [];
    change(() => { made = blinkInner(list, how); });
    if (picked) { sel = new Set(); render(); }
    const what = names.length > 1 ? `${names.length} cards` : names[0];
    toast(`${what} ${how.late ? 'exiled until the end step' : `blinked${how.other ? ', other side up' : ''}`}.${gone.length ? ` ${gone.length > 1 ? 'Tokens do' : 'A token does'} not come back.` : ''}`, gone.length || how.late ? 3500 : undefined);
    const pick = made.find(id => S.cards[id] && chooserRule(S.cards[id]));
    if (pick) askType([pick]);
  };
  next();
}
/* Used inside change(). Gives the ids of the cards that are back. */
function blinkInner(ids, { late = false, other = false } = {}) {
  const list = ids.map(id => S.cards[id]).filter(Boolean).map(c => ({ id: c.id, o: (c.hid || c.orig || c).o, owner: c.owner, cmd: c.commander, lost: c.token || c.fd && !c.hid, name: c.hid ? c.hid.n : face(c).n, eb: !!c.eb }));
  const said = EV.moves.length, names = new Set(list.filter(x => !x.lost).map(x => x.name)), made = [];
  EV.blinking = !late;
  removeCards(list.map(x => x.id), 'exile');
  EV.blinking = false;
  EV.moves = EV.moves.filter(([label, name], k) => k < said || !(names.has(name) && /^(?:Exiled|Back to command zone) /.test(label)));
  for (const x of list) {
    if (x.lost || late && x.eb && !x.cmd) continue;   // an earthbent land is back already
    note(late ? `Exiled until the end step (${S.fields[x.owner].name})` : `Blinked (${S.fields[x.owner].name})`, x.name);
    if (x.cmd) { if (late) S.cards[x.id].bl = blinkMark(); else made.push(cameHome(S.cards[x.id], other)); continue; }
    const rec = newestExiled(x.owner, x.o);
    if (!rec) continue;
    if (late) markExiled(x.owner, rec); else made.push(fromExile(x.owner, rec, other));
  }
  return made;
}
const newestExiled = (owner, o) => S.piles.exile[owner].filter(r => r.o === o && !r.bl && !Object.keys(r.ct || {}).length).sort((a, b) => (b.z || 0) - (a.z || 0))[0];
function markExiled(owner, rec, bl = blinkMark()) {
  const next = { ...structuredClone(rec), count: 1, bl };
  takeFromPile('exile', owner, recKey(rec), 1);
  next.z = S.pz = (S.pz || 0) + 1;
  const have = findRec('exile', owner, recKey(next));
  if (have) { have.count++; have.z = next.z; } else S.piles.exile[owner].push(next);
}
/* One card of an exile pile record, back on its owner's field. */
function fromExile(owner, rec, other = false) {
  const c = newCard({ o: rec.o, n: rec.n, faces: rec.faces, token: false, pn: rec.pn }, owner);
  takeFromPile('exile', owner, recKey(rec), 1);
  if (other && c.faces.length > 1) { c.face = 1; c.section = naturalSection(c); }
  c.group = newGroup(); joinPile(c);
  EV?.backIds.add(c.id);
  return c.id;
}
function cameHome(c, other = false) {
  c.onField = true; delete c.bl;
  if (other && c.faces.length > 1) c.face = 1;
  c.section = naturalSection(c); c.order = S.nextId++; c.ts = S.nextId++;
  EV.home.add(c.id);
  return c.id;
}
/* Cards whose end step has come. ending: the turn is about to pass. */
function blinkBack(ending = false) {
  const recs = [], cmds = Object.values(S.cards).filter(c => c.bl && waiting(c) && ownBoard(c.owner) && blinkDue(c.bl, ending));
  for (let i = 0; i < S.players; i++) if (ownBoard(i)) recs.push(...S.piles.exile[i].filter(r => r.bl && blinkDue(r.bl, ending)).map(r => [i, r]));
  if (!recs.length && !cmds.length) return false;
  const names = [...recs.flatMap(([, r]) => Array(r.count).fill(r.n)), ...cmds.map(c => face(c).n)], made = [];
  change(() => {
    for (const c of cmds) made.push(cameHome(S.cards[c.id]));
    for (const [i, r] of recs) for (let k = r.count; k > 0; k--) made.push(fromExile(i, r));
  }, `Back at the end step: ${tally(names).join(', ')}`);
  toast(`${tally(names).join(', ')} ${names.length > 1 ? 'are' : 'is'} back.`, 3000);
  const pick = made.find(id => S.cards[id] && chooserRule(S.cards[id]));
  if (pick) setTimeout(() => askType([pick]), 0);
  return true;
}
/* The buttons on the enlarged card and in the menu. */
function blinkButtons(cards, go, all = true) {
  if (!cards.length || !cards.every(canBlink)) return [];
  const ids = cards.map(c => c.id);
  return [btn('Blink', go(() => blink(ids)), { class: 'exilebtn blinkbtn', title: 'Exile it, then return it' }),
    all ? btn('Blink until end step', go(() => blink(ids, { late: true })), { class: 'exilebtn blinklate', title: 'Exile it, back at the next end step' }) : null,
    all && cards.every(turnsOver) ? btn('Blink, other side up', go(() => blink(ids, { other: true })), { class: 'exilebtn blinkother', title: 'Exile it, then return it transformed' }) : null].filter(Boolean);
}
/* Back to the command zone by hand. Used inside change(). */
function commandInner(id) {
  const c = S.cards[id];
  removeCards([...kids(id).filter(isAura).map(k => k.id)], 'grave');
  kids(id).forEach(k => { k.host = null; k.section = naturalSection(k); });
  const held = c.holds;
  recordGone(c, null);
  sendHome(c);
  returnHeld(held);
}
function toggleCommander(id) {
  change(() => {
    const c = S.cards[id];
    if (!waiting(c)) commandInner(id);
    else { c.onField = true; c.section = naturalSection(c); c.order = S.nextId++; }
  });
}
const bumpTax = (id, d) => change(() => { S.cards[id].tax = Math.max(0, S.cards[id].tax + d); });
const targets = (fieldList, type) => Object.values(S.cards)
  .filter(c => fieldList.includes(c.field) && inPlay(c) && !isEmblem(c) && (!type || (type === 'token' ? c.token : is(c, type)))).map(c => c.id);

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
function moveInner(ids, field, section, before) {
  const lead = S.cards[ids[0]];
  const sameField = lead.field === field;
  const wasAttached = !!lead.host;
  const home = waiting(lead);
  // Dropped on its owner's command zone: the commander goes back.
  if (section === 'Commander') {
    if (lead.commander && lead.owner === field) { if (!home) commandInner(lead.id); return; }
    section = null;
  }
  const leavesStack = members(lead.group).length > ids.length;
  if (sameField && !section && !wasAttached && !leavesStack) return;
  if (lead.commander) lead.onField = true; // dragging a commander out means it is in play
  // The area you drop on wins. Without one (a player's name in the dock), the card is sorted by type.
  const natural = naturalSection(lead);
  let dest = section || (wasAttached || !sameField || home ? natural : lead.section);
  if (natural === 'Emblems' || dest === 'Emblems') dest = natural;
  const group = leavesStack ? newGroup() : lead.group;
  for (const id of ids) {
    const c = S.cards[id];
    c.host = null; c.section = dest; c.group = group;
    setField(id, field);
    c.nat = naturalSection(c);
  }
  place(group, field, dest, section === dest ? before : null);
}
function moveCards(ids, field, section, before) {
  const away = S.cards[ids[0]]?.field !== field;
  change(() => moveInner(ids, field, section, before));
  if (away) offerBack(ids);
}
/* Several selected cards at once. Cards riding on a selected host travel with it; each stack moves as one. */
function moveMany(ids, field, section, before) {
  const set = new Set(ids);
  const where = id => { const c = S.cards[id]; return [c.field, Math.max(0, SHOWN.indexOf(c.section)), c.order]; };
  // In the order they stand now, so a selection keeps its order wherever it is dropped.
  const roots = ids.filter(id => S.cards[id] && !(S.cards[id].host && set.has(S.cards[id].host)))
    .sort((a, b) => { const x = where(a), y = where(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
  const byGroup = new Map();
  for (const id of roots) { const g = S.cards[id].group; if (!byGroup.has(g)) byGroup.set(g, []); byGroup.get(g).push(id); }
  const away = ids.filter(id => S.cards[id] && S.cards[id].field !== field);
  change(() => byGroup.forEach(list => moveInner(list, field, section, before)));
  offerBack(away);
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
const canAttach = (id, hostId) => id !== hostId && S.cards[id] && !isEmblem(S.cards[id]) && S.cards[hostId] && !isEmblem(S.cards[hostId]) && S.cards[hostId] && !S.cards[id].commander && !waiting(S.cards[hostId]) && !subtree(id).some(c => c.id === hostId) && S.cards[id].host !== hostId;
/* The card at the bottom of an attachment chain: something dropped on an attachment goes on this card instead (v32). */
function rootHost(id) { let c = S.cards[id]; const seen = new Set(); while (c?.host && S.cards[c.host] && !seen.has(c.id)) { seen.add(c.id); c = S.cards[c.host]; } return c?.id ?? id; }
function attach(id, hostId) {
  hostId = rootHost(hostId);
  if (!canAttach(id, hostId)) return;
  const name = face(S.cards[id]).n, host = face(S.cards[hostId]).n;
  change(() => {
    const c = S.cards[id], side = sideOf(c);
    c.host = hostId; c.order = S.nextId++; c.group = newGroup(); c.ts = S.nextId++;
    if (side === c.owner) delete c.ctl; else c.ctl = side;
    setField(id, S.cards[hostId].field);
  });
  toast(`${name} attached to ${host}`);
}
function detach(id) {
  change(() => { const c = S.cards[id]; c.host = null; c.section = naturalSection(c); c.order = S.nextId++; });
}

/* ---------- phasing ----------
   A phased-out permanent takes whatever is attached to it along, and they come back together. */
function togglePhase(id) {
  change(() => { const next = !S.cards[id].phased; subtree(id).forEach(c => { c.phased = next; }); });
}
// Every permanent a field's Phase button reaches (commanders waiting in the command zone and emblems are not permanents on the field).
const phaseable = field => Object.values(S.cards).filter(c => c.field === field && !waiting(c) && !isEmblem(c));
// Only ever all or nothing: if anything is still in, everything goes out; if everything is out, everything comes back.
function phaseField(field) {
  const list = phaseable(field);
  if (!list.length) return nope('Nothing on this field to phase.');
  const out = list.some(c => !c.phased);
  change(() => { list.forEach(c => { c.phased = out; }); });
  toast(out ? `${list.length} phased out on ${S.fields[field].name}` : `${list.length} phased in on ${S.fields[field].name}`);
}

/* ---------- face-down cards ---------- */
function addFaceDown(field, amount = 1) {
  change(() => {
    for (let i = 0; i < amount; i++) {
      const c = newCard({ o: 'facedown', n: FACE_DOWN.n, faces: [FACE_DOWN], token: false }, field);
      c.fd = true;
      c.group = newGroup(); normalize(); joinPile(c);
    }
  });
  toast(`${amount > 1 ? `${amount} × ` : ''}face-down card added to ${S.fields[field].name}`);
}
/* The card turns out to be `entry`. Position, counters, tapped state, attachments and phasing all stay. */
async function turnFaceUp(id, entry) {
  change(() => {
    const c = S.cards[id];
    if (!c?.fd) return;
    Object.assign(c, { fd: false, hid: null, o: entry.o, n: entry.n, faces: structuredClone(entry.f), face: 0, loy: null, nonleg: false });
    if (!c.host && c.section !== 'Commander') c.section = naturalSection(c);
  });
  toast(`Turned face up: ${entry.n}`);
  if (!await findPlainArt(entry)) return;
  if (drag) return;
  render();
  if (openId === id) showCard(id);
}
/* A card turned face down by hand: c.hid remembers what it is, so turning it face up needs no search. */
function unhide(c) {
  if (!c.hid) return;
  Object.assign(c, c.hid, { fd: false, hid: null });
}
function faceDown(c) {
  if (c.fd || isEmblem(c) || waiting(c)) return;
  c.hid = { o: c.o, n: c.n, faces: c.faces, face: c.face, loy: c.loy, ctype: c.ctype, base: c.base, ...(c.ex ? { ex: c.ex } : {}), ...(c.types ? { types: c.types } : {}) };
  delete c.ex; delete c.types;
  Object.assign(c, { fd: true, o: 'facedown', n: FACE_DOWN.n, faces: [FACE_DOWN], face: 0, loy: null, ctype: null, base: null });
  if (!c.host && c.section !== 'Commander') c.section = naturalSection(c);
}
function showAgain(c) { unhide(c); if (!c.host && c.section !== 'Commander') c.section = naturalSection(c); }
/* Before a face-down card dies, ask what it was; Skip files it as an unknown card. */
function identifyThen(id, then) {
  const c = S.cards[id];
  if (!c?.fd || c.hid || !CardDB.ready) return then();
  openSearch(c.field, false, false, { title: 'What was it?', skip: then, onPick: entry => { turnFaceUp(id, entry); then(); } });
}

/* ---------- monarch (one player at a time) ---------- */
const setMonarch = (field, on) => change(() => { S.monarch = on ? field : null; });

/* ---------- loyalty ---------- */
function bumpLoyalty(id, d) {
  change(() => { const c = S.cards[id]; c.loy = (loyaltyOf(c) ?? 0) + d; });
}
/* Keep this legendary permanent; the others with its name go to their graveyards. */
function keepLegend(id) {
  const others = twins(S.cards[id]).filter(legendary).map(c => c.id);
  change(() => { removeCards(others, 'grave'); });
  toast(`Kept ${face(S.cards[id]).n}; ${others.length} other${others.length === 1 ? '' : 's'} to the graveyard`);
}
/* ---------- until end of turn, or until a player's next turn ---------- */
/* '' is the end of this turn; a number is the player whose next turn ends it. `forever` adds "Until removed". */
const spanSelect = (forever = false) => el('select', { 'aria-label': 'How long it lasts' },
  forever ? el('option', { value: 'x' }, 'Until removed') : null, el('option', { value: '' }, 'Until end of turn'),
  ...Array.from({ length: S.players }, (_, i) => el('option', { value: i }, `Until ${S.fields[i].name}'s next turn`)));
const spanValue = node => node.value === '' ? null : Number(node.value);
const boostable = ids => ids.map(id => S.cards[id]).filter(c => c && inPlay(c) && !isEmblem(c) && isCreature(c));
function boostDialog(ids, what) {
  const list = boostable(ids);
  if (!list.length) return nope('No creatures to boost.');
  const signedInput = label => {
    const input = el('input', { type: 'number', min: -99, max: 99, value: 0, 'aria-label': label });
    const value = () => Math.min(99, Math.max(-99, Math.trunc(Number(input.value)) || 0));
    const nudge = d => () => { input.value = Math.min(99, Math.max(-99, value() + d)); };
    return { value, node: el('div', { class: 'amount' }, el('span', {}, label),
      btn('−', nudge(-1), { 'aria-label': `${label} minus one` }), input, btn('+', nudge(1), { 'aria-label': `${label} plus one` })) };
  };
  const p = signedInput('Power'), h = signedInput('Toughness');
  const picked = new Set();
  const words = el('div', { class: 'chips' }, ...BOOST_WORDS.map(k => {
    const b = btn(kwLabel(k), () => { picked.has(k) ? picked.delete(k) : picked.add(k); b.setAttribute('aria-pressed', String(picked.has(k))); },
      { class: 'toggle', 'aria-pressed': 'false' });
    return b;
  }));
  const dropped = new Set();
  const losing = el('div', { class: 'chips losing' }, ...BOOST_WORDS.map(k => {
    const b = btn(kwLabel(k), () => { dropped.has(k) ? dropped.delete(k) : dropped.add(k); b.setAttribute('aria-pressed', String(dropped.has(k))); },
      { class: 'toggle', 'aria-pressed': 'false', 'aria-label': `Lose ${k}` });
    return b;
  }));
  const span = spanSelect(true);
  span.value = '';   // end of turn stays the default
  dialog(`Boost: ${what}`,
    el('p', { class: 'status' }, `${list.length} creature${list.length > 1 ? 's' : ''}`), p.node, h.node, el('h4', {}, 'Gain'), words,
    el('h4', {}, 'Lose'), losing,
    el('label', { class: 'span' }, 'Lasts', span),
    btn('Apply', () => {
      const boost = { p: p.value(), h: h.value(), kw: BOOST_WORDS.filter(k => picked.has(k)), lose: BOOST_WORDS.filter(k => dropped.has(k)) };
      if (!boost.p && !boost.h && !boost.kw.length && !boost.lose.length) return nope('Set a number or pick a keyword.');
      const till = span.value === 'x' ? 'x' : spanValue(span);   // 'x' = until removed
      if (till !== null) boost.till = till;
      closeOverlay();
      change(() => list.forEach(c => S.cards[c.id]?.eot.push(structuredClone(boost))));
      toast(`${boostText(boost)} on ${list.length} ${until(boost.till).replace('Until', 'until')}`);
    }, { class: 'add' }));
}
const fieldBoost = i => boostDialog(Object.values(S.cards).filter(c => c.field === i).map(c => c.id), S.fields[i].name);
/* Who plays after `from`, in the current direction. */
const nextPlayer = (from = S.active) => {   // players who are out are passed over (v45)
  let i = from;
  for (let k = 0; k < S.players; k++) { i = (i + (S.dir < 0 ? S.players - 1 : 1)) % S.players; if (isIn(i) && !(S.teams && allies(i, from))) return leadOf(i); }
  return leadOf(from);
};
/* Who has the turn after this one (v45). S.extra: extra turns waiting, the last one added goes first; S.norm: whose normal turn it was before the extra
   ones, so the order goes on from there; S.xt: this is an extra turn. due: whose "until your next turn" ends now, with the players passed over. */
function whoNext() {
  const waiting_ = S.extra.filter(isIn);
  if (waiting_.length) return { next: leadOf(waiting_.at(-1)), who: waiting_.at(-1), extra: true, norm: S.norm ?? S.active, due: new Set(teamMembers(waiting_.at(-1))) };
  const base = S.norm ?? S.active, next = nextPlayer(base), due = new Set(teamMembers(next)), step = S.dir < 0 ? S.players - 1 : 1;
  for (let i = (base + step) % S.players, k = 0; i !== next && k < S.players; i = (i + step) % S.players, k++) if (!S.teams || !allies(i, base)) due.add(i);
  return { next, extra: false, due };
}
/* Ends the active player's turn. Boosts are cleared. "new" (haste) marks go now; "sick" marks go when their controller's turn starts.
   Boosts and notes "until X's next turn" end as X's turn starts. Cards marked to go back return to their owners. */
function endTurn() {
  clearNotices();
  // Cards that are back at the end step, when the turn passes without the tracker reaching it. Their alerts stay over the change of turn.
  if (blinkBack(true)) for (const box of alertBoxes.values()) for (const n of box.rows.children) n.stay = true;
  dropFx();
  const turn = whoNext(), from = S.active;
  let got;
  clearNotices();
  change(() => { got = passTurn(turn); }, `End turn: ${teamName(from)} → ${teamName(turn.next)}${turn.extra ? ' (extra turn)' : ''}`);
  afterTurn(got);
}
/* The turn goes on to turn.next (see whoNext). Used inside change(). */
function passTurn(turn) {
  const from = S.active, next = turn.next;
  const stays = b => b.till === 'x' || b.till != null && !turn.due.has(b.till) && b.till < S.players;   // boosts: no `till` means this turn, 'x' until removed
  const keeps = x => x.till === undefined || x.till !== null && !turn.due.has(x.till);   // notes: no `till` means until removed
  const all = Object.values(S.cards);
  const boosted = all.filter(c => c.eot.some(b => !stays(b)));
  const typed = all.filter(c => c.types?.some(x => x.till !== 'x')).map(c => c.id);   // Types… until end of turn (v52)
  // Haste is read before the boosts are cleared.
  const fresh_ = all.filter(c => c.arr && (allies(c.field, next) || hasKw(c, 'haste'))).map(c => c.id);
  const marked = all.filter(c => c.atk || c.notes.some(x => !keeps(x))).map(c => c.id);
  const back = all.filter(c => c.back && c.owner !== c.field).map(c => c.id);
  // Copies that end now: "until end of turn", or "until your next turn" of the player whose turn starts (v48).
  const copies = all.filter(c => c.orig && c.cu != null && (c.cu === 'e' || turn.due.has(c.cu) || c.cu >= S.players)).map(c => c.id);
  let untapped = null;
  EV.ending = true;
  boosted.forEach(c => { S.cards[c.id].eot = S.cards[c.id].eot.filter(stays); });
  typed.forEach(id => { const c = S.cards[id]; c.types = c.types.filter(x => x.till === 'x'); if (!c.types.length) delete c.types; });
  marked.forEach(id => { const c = S.cards[id]; c.atk = false; c.notes = c.notes.filter(keeps); });
  fresh_.forEach(id => { S.cards[id].arr = false; });
  // A card that returns to the player whose turn starts now is ready to attack.
  EV.settled = new Set(back.filter(id => allies(S.cards[id].owner, next)));
  sendBack(back);
  teamMembers(from).forEach(loreLate);
  pruneMutes(from);
  const wasExtra = !!S.xt;
  if (turn.extra) { S.extra.splice(S.extra.lastIndexOf(turn.who), 1); S.norm = turn.norm; S.xt = 1; } else { delete S.norm; delete S.xt; }
  S.active = next; S.seq++;
  if (S.done[S.seq]) delete S.done[S.seq].lore;   // this turn began before and was undone
  endTurnExtras();
  copies.forEach(id => { if (S.cards[id]) stopCopy(S.cards[id]); });
  for (const i of teamMembers(next)) if (S.fields[i].au && isIn(i)) { const got = untapInner(i); if (!untapped || ownBoard(i)) untapped = got; }
  teamMembers(next).forEach(loreEarly);
  // An extra turn is not part of the round, and neither are players who are out.
  if (!wasExtra) S.had = [...new Set([...S.had, ...teamMembers(from)])].filter(i => i < S.players);
  const inside = playersIn();
  if (!wasExtra && inside.length && inside.every(i => S.had.includes(i))) { S.turn++; S.had = []; }
  for (const k of Object.keys(S.done)) if (Number(k) < S.seq - 5) delete S.done[k];
  restack([...fresh_, ...marked, ...copies, ...typed]);
  setGate();
  return { next, extra: turn.extra, boosted, back, untapped };
}
function afterTurn({ next, extra, boosted, back, untapped }) {
  toast(`${teamName(next)}'s ${extra ? 'extra ' : ''}turn${untapped ? untapText(untapped, true) : ''}${boosted.length ? `. Boosts cleared from ${boosted.length}` : ''}${back.length ? `. ${back.length} back to ${back.length > 1 ? 'their owners' : 'its owner'}` : ''}`);
  setDue('u');
  // Without the phase tracker the draw step has no moment of its own: its reminders come now too (v43).
  if (mayRemind()) for (const key of uses('phases') ? ['u'] : ['u', 'w']) {
    const list = phaseItems(key);
    if (list.length) addNotice(`${PHASES[key][1]}: ${itemNames(list)}`, { label: 'Open', run: () => phaseDialog(key) });
  }
}
/* End turn as the buttons and the space bar do it: end step reminders come first, once. v40: not when every one is muted, and again when
   one came that was not on the list yet when it was last looked at this turn. */
function tryEndTurn() {
  const seen = S.done[S.seq]?.eKeys || [];
  if (endKeys().some(k => !isMuted(k) && !seen.includes(k))) phaseDialog('e', true);
  else endTurn();
}
/* ---------- muted end step reminders (v40) ----------
   "Do not remind me" on one trigger: S.mute[player] = its keys ('card id|text', or 'monarch'), for that player's own turns. S.shown[player]
   = the keys that player's list has shown (an unmuted one not in it is marked New). Neither is in Undo; both go with Reset. */
const muteKey = (id, text) => `${id}|${text}`;
const rowKeys = x => x.ids.map(id => muteKey(id, x.text));
const endKeys = (every = false) => [...phaseItems('e', every).flatMap(rowKeys), ...(monarchDraws('e') ? ['monarch'] : [])];
const isMuted = k => !!S.mute[S.active]?.includes(k);
function setMuted(keys, on) {
  const rest = (S.mute[S.active] || []).filter(k => !keys.includes(k));
  S.mute[S.active] = on ? [...rest, ...keys] : rest;
  persist();
}
/* Whose turn it is mutes their own reminders. PlayCommander: only on that player's device. */
function mayMute() { return true; }
/* A card that left, or went back to its command zone, and a lost monarchy count as new when they come back. As a player's turn ends (from),
   whatever is no longer on their list goes too; a trigger whose requirement is not met this turn counts as still on it (v43). Used inside change()
   and by render(). */
function pruneMutes(from = null) {
  const now = from === null ? null : endKeys(true);
  for (const store of [S.mute, S.shown]) for (const p of Object.keys(store)) store[p] = store[p].filter(k => {
    if (Number(p) === from && !now.includes(k)) return false;
    if (k === 'monarch') return S.monarch === Number(p);
    const c = S.cards[k.split('|')[0]];
    return !!c && !waiting(c);
  });
}
function reverseOrder() {
  change(() => { S.dir = -S.dir; });
  toast(S.dir < 0 ? `Turn order reversed: ${teamName(nextPlayer())} is next` : `Turn order clockwise: ${teamName(nextPlayer())} is next`);
}
/* Cards go to their owners' fields, with whatever is attached. Used inside change(). Hosts first, then anything still away. */
function sendBack(ids) {
  for (const attached of [false, true]) {
    const groups = new Map();
    for (const id of ids) {
      const c = S.cards[id];
      if (!c || !!c.host !== attached || c.field === c.owner) continue;
      const key = `${c.group}|${c.owner}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(id);
    }
    groups.forEach(list => moveInner(list, S.cards[list[0]].owner, null, null));
  }
}
/* After cards changed field: offer to send them back when the turn ends. */
function offerBack(ids) {
  const list = ids.map(id => S.cards[id]).filter(c => c && c.field !== c.owner && !c.host && !c.back && !isEmblem(c));
  if (!list.length) return;
  clearNotices();
  addNotice(`${list.length === 1 ? face(list[0]).n : `${list.length} cards`} now on ${S.fields[list[0].field].name}'s field.`,
    { label: 'Only until end of turn', plain: true, run: () => setBack(list.map(c => c.id), true) }, noticeAt(list.map(c => c.id)));
}
function setBack(ids, on) {
  change(() => ids.forEach(id => { const c = S.cards[id]; if (c && c.field !== c.owner) c.back = on; }));
}

/* ---------- reminders for the active player's turn: upkeep, draw step, main phases (v43), combat, end step ----------
   Not a phase tracker: nothing has to be stepped through. Chips beside the turn counter show only phases with something in them.
   key: [chip, name, the step in a rule]. 's', 'a' and 'd' are parts of combat, so they are not used as keys. */
const PHASES = { u: ['UP', 'Upkeep', 'upkeep'], w: ['DRAW', 'Draw step', 'draw'], m: ['M1', 'Main 1', 'main1'], c: ['COM', 'Combat', 'combat'],
  p: ['M2', 'Main 2', 'main2'], e: ['END', 'End step', 'end'] };
/* Is this card's reminder for the active player's turn? o: see turnOf in cards.js; without it (card data from before SCHEMA 13) its controller's.
   The enchanted player ('e') or opponent ('q') is the one on whose field the card lies, when that is not its owner's. */
function onTurn(o, c) {
  const mine = hasTurn(sideOf(c)), here = hasTurn(c.field);
  return o === 'a' ? true : o === 'f' ? here : o === 'o' ? !mine : o === 'm' ? hasTurn(S.monarch)
    : o === 'e' || o === 'q' ? (c.field !== c.owner ? here : o === 'e' || !mine) : mine;
}
/* Whose screen shows them. PlayCommander: notices and halo only the active player's, a chip also where one of your own cards triggers. */
function mayRemind() { return true; }
function seesChip() { return true; }
const FIGHT = ['atk', 'blk', 'cb'];
const caresAttack = r => ['g', 'cg'].includes(r.k) && (FIGHT.some(k => r.w?.[k]) || r.if?.some(c => FIGHT.includes(c.a?.[0]) || FIGHT.some(k => c.c?.w?.[k]))) || !!r.ap?.w?.atk;
/* What a phase holds: [{ c, n: cards with that name, ids, text, ap, part, why }]. part (combat): 's' start, 'a' attacking, 'd' damage.
   why: what met its requirement. every: also the ones whose requirement is not met. */
function phaseItems(key, every = false) {
  const found = new Map();
  const add = (c, part, text, ap = null, why = '', act = null) => {
    const k = `${c.field}|${face(c).n}|${part}|${text}`;
    if (!found.has(k)) found.set(k, { c, ids: [], text, ap, part, why, act });
    const { ids } = found.get(k);
    if (ids.at(-1) !== c.id) ids.push(c.id);
  };
  const need = (r, c) => every ? MET : needMet(r, c, key);
  for (const c of Object.values(S.cards)) {
    if (c.field >= S.players || !inPlay(c)) continue;
    const rules = c.fd ? [] : rulesOf(c), auto = rules.some(r => r.k === 'tr' && r.t.includes(PHASES[key][2])), on = c.flag?.[key] ?? auto;
    if (on && !auto) { if (hasTurn(c.field)) add(c, 's', 'Reminder set by hand'); }
    else if (on) {
      for (const r of rules) {
        const i = r.k === 'tr' ? r.t.indexOf(PHASES[key][2]) : -1;
        if (i < 0 || !onTurn(r.o?.[i], c)) continue;
        const m = need(r, c);
        if (m.ok !== false) add(c, 's', r.tx || '', key === 'c' ? r.ap : null, m.why, r.act || null);
      }
    }
    if (key === 'm' && c.lq === S.seq && hasTurn(c.field) && !c.fd) { const n = countersOn(c, 'lore'), t = chaptersOf(c)[n]; if (t) { add(c, 's', `Chapter ${roman(n)}: ${t}`); found.get(`${c.field}|${face(c).n}|s|Chapter ${roman(n)}: ${t}`).quiet = 1; } }
    if (key !== 'c') continue;
    for (const r of rules) {
      if (r.k === 'at' && onTurn(r.o, c) && !(r.h && !c.host) && !(r.self && !isCreature(c))) { const m = need(r, c); if (m.ok !== false) add(c, r.g, r.t, r.ap, m.why); }
      if (r.k === 'g' && r.w?.atk && onTurn(r.w.s === 's' || r.w.s === 'h' ? 'f' : r.w.s, c)) add(c, 'a', `Attacking creatures: ${grantText(r)}. Applied once attackers are picked.`);
    }
  }
  return [...found.values()];
}
function monarchDraws(key) { return key === 'e' && hasTurn(S.monarch); }
const itemNames = list => {
  const names = tally(list.flatMap(x => x.ids.map(() => face(x.c).n)));
  return `${names.slice(0, 4).join(', ')}${names.length > 4 ? ` +${names.length - 4} more` : ''}`;
};
const phaseCount = key => new Set(phaseItems(key).flatMap(x => x.ids)).size + (monarchDraws(key) ? 1 : 0);
/* Looked at this turn. Combat can be looked at whole (the COM chip) or in parts by the tracker's Attack ('sa') and Damage ('d') steps;
   it counts as looked at once every part that has reminders was. */
function phaseDone(key, parts) {
  const d = S.done[S.seq] || {};
  if (d[key]) return true;
  if (parts) return !!d[`${key}:${parts}`];
  if (key !== 'c') return false;
  const items = phaseItems('c');
  return ['sa', 'd'].every(p => d[`c:${p}`] || !items.some(x => p.includes(x.part))) && ['sa', 'd'].some(p => d[`c:${p}`]);
}
function drawPhases() {
  $('#phases').replaceChildren(...Object.keys(PHASES).map(key => {
    const n = phaseCount(key);
    if (!n || !seesChip(key)) return null;
    return btn(el('span', {}, `${PHASES[key][0]} `, el('b', {}, String(n))), () => phaseDialog(key), { class: 'phasechip' + (phaseDone(key) ? ' done' : ''), data: { phase: key },
      'aria-label': `${PHASES[key][1]}: ${n} reminder${n > 1 ? 's' : ''}${phaseDone(key) ? ', looked at' : ''}`, title: `${PHASES[key][1]} reminders` });
  }).filter(Boolean));
}
/* v43: what met a reminder's requirement ("Ben gained 5 life this turn"). */
const whyLine = why => why ? el('p', { class: 'metby' }, `✓ ${why}`) : null;
function phaseDialog(key, ending = false, only = null) {
  const items = phaseItems(key).filter(x => !only || only.includes(x.part));
  const mark = only ? `${key}:${only}` : key, end_ = key === 'e', mayTick = end_ && mayMute();
  const before = S.shown[S.active] || [], isNew = keys => mayTick && keys.some(k => !before.includes(k) && !isMuted(k));
  const looked = !!S.done[S.seq]?.[mark];
  if (!looked || end_) {
    const d = S.done[S.seq] ??= {};
    d[mark] = 1;
    if (end_) { d.eKeys = endKeys(); if (mayTick) S.shown[S.active] = [...new Set([...before, ...d.eKeys])]; }
    persist(); drawPhases();
  }
  setDue(key);
  const who = teamName(S.active);
  const back = () => phaseItems(key).some(x => !only || only.includes(x.part)) || ending ? phaseDialog(key, ending, only) : closeOverlay();
  const row = x => {
    const go = x.ap ? btn('Apply', () => { if (applyCombat(x)) { go.textContent = 'Applied ✓'; go.disabled = true; } }, { class: 'boostbtn', 'aria-label': `Apply ${face(x.c).n}` }) : null;
    return el('div', { class: 'phaserow' },
      el('div', { class: 'phasehead' }, dot(x.c.field), btn(`${face(x.c).n}${x.ids.length > 1 ? ` ×${x.ids.length}` : ''}`, () => showCard(x.c.id), { class: 'link' }), go),
      x.text ? el('p', { class: 'where' }, x.text) : null, whyLine(x.why), actRow(x), copyRow(x, back));
  };
  /* v40, end step: a box on every trigger, in the same rectangle as the name. A ticked row dims at once and moves down next time. */
  const muteRow = (keys, name, head, open, text, act = null, why = '') => {
    const muted = keys.every(isMuted), box = mayTick ? el('input', { type: 'checkbox', 'aria-label': `Do not remind me: ${name}` }) : null;
    const row_ = el('div', { class: 'phaserow endrow' + (muted && mayTick ? ' muted' : ''), data: { keys: keys.length } },
      el('div', { class: 'phasehead' }, head, el('div', { class: 'remindbox' },
        open ? btn(el('span', {}, name, isNew(keys) ? el('span', { class: 'newtag' }, 'New') : null), open, { class: 'link', 'aria-label': name }) : el('b', {}, name, isNew(keys) ? el('span', { class: 'newtag' }, 'New') : null),
        box ? el('label', {}, box) : null)),
      text ? el('p', { class: 'where' }, text) : null, whyLine(why), act);
    if (box) { box.checked = muted; box.addEventListener('change', () => { setMuted(keys, box.checked); row_.classList.toggle('muted', box.checked); }); }
    return { row: row_, muted, fresh: isNew(keys) };
  };
  const parts = key === 'c' ? [['s', 'Start of combat'], ['a', 'When attacking'], ['d', 'On combat damage']].filter(([p]) => !only || only.includes(p)) : [['s', null]];
  const endRows = () => [...items.map(x => muteRow(rowKeys(x), `${face(x.c).n}${x.ids.length > 1 ? ` ×${x.ids.length}` : ''}`, dot(x.c.field), () => showCard(x.c.id), x.text, lossRow(x) || actRow(x) || copyRow(x, back), x.why)),
    ...(monarchDraws(key) ? [muteRow(['monarch'], '♛ The monarch draws a card', null, null, null)] : [])]
    .sort((a, b) => a.muted - b.muted || b.fresh - a.fresh).map(x => x.row);
  lossPaint.length = 0;
  const body = end_ ? endRows() : parts.flatMap(([part, label]) => {
    const list = items.filter(x => x.part === part);
    return list.length ? [label ? el('h4', {}, label) : null, ...list.map(row)] : [];
  });
  const picks = key === 'c' && (!only || only.includes('a')) && attackersMatter();
  const n = Object.values(S.cards).filter(c => c.atk).length;
  const end = ending ? btn('End turn anyway', () => { closeOverlay(); endTurn(); }, { class: 'add', id: 'endanyway' }) : null;
  openId = null;
  overlay('center', el('div', { class: 'dialog phases', role: 'dialog', 'aria-label': PHASES[key][1] },
    el('h2', {}, dot(S.active), ` ${only ? STEP_NAMES[only] : PHASES[key][1]}: ${who}`),
    picks ? btn(n ? `Pick attackers (${n} now)` : 'Pick attackers', startPicking, { class: 'add', id: 'pickattackers' }) : null,
    mayTick && body.length ? el('div', { class: 'remindcap' }, 'Do not remind me') : null,
    el('div', { class: 'copylist tall' }, ...(body.length ? body : [el('p', { class: 'where' }, 'Nothing to remind.')])),
    end, btn(ending ? 'Not yet' : 'Close', closeOverlay, { class: 'cancel' })));
  end?.focus();
}
/* "Other creatures you control get +1/+1 until end of turn": put on the creatures that match right now. One Undo step. */
function applyCombat(x) {
  dropFx();
  const atk = !!x.ap.w.atk;
  if (atk && !Object.values(S.cards).some(c => c.atk)) { nope('Pick the attackers first.'); return false; }
  const boost = { p: x.ap.p || 0, h: x.ap.h || 0, kw: x.ap.kw || [], lose: x.ap.lk || [] };
  const hits = x.ids.map(id => S.cards[id]).filter(Boolean)
    .flatMap(p => Object.values(S.cards).filter(t => t.field < S.players && inPlay(t) && !isEmblem(t) && isCreature(t) && reaches(x.ap.w, p, t)).map(t => t.id));
  if (!hits.length) { nope('No creature matches right now.'); return false; }
  change(() => hits.forEach(id => S.cards[id].eot.push(structuredClone(boost))));
  const count = new Set(hits).size;
  toast(`${boostText(boost)} on ${count} creature${count > 1 ? 's' : ''} until end of turn`);
  return true;
}
/* ---------- attackers: only asked for when a card on the board gives attacking creatures something ---------- */
const attackersMatter = () => Object.values(S.cards).some(c => c.field < S.players && inPlay(c) && !c.fd && rulesOf(c).some(caresAttack));
let picking = false;
const mayAttack = c => !!c && hasTurn(c.field) && inPlay(c) && !isEmblem(c) && isCreature(c);
function startPicking() {
  closeOverlay();
  picking = true; selecting = true; boxMode = false; focus = focus === null || hasTurn(focus) ? focus : null;
  sel = new Set(Object.values(S.cards).filter(c => c.atk && mayAttack(c)).map(c => c.id));
  render();
}
function stopPicking() { if (!picking) return; picking = false; selecting = false; boxMode = false; sel = new Set(); }
function finishPicking() {
  const ids = [...sel].filter(id => mayAttack(S.cards[id])), skipped = sel.size - ids.length;
  stopPicking();
  const was = Object.values(S.cards).filter(c => c.atk).map(c => c.id);
  change(() => {
    was.forEach(id => { S.cards[id].atk = false; });
    ids.forEach(id => { S.cards[id].atk = true; });
    restack(was.filter(id => !ids.includes(id)));
    if (!uses('phases')) exaltedInner();
    else dropExalted();
  });
  render();
  toast(`${ids.length} attacker${ids.length === 1 ? '' : 's'}${skipped ? `. ${skipped} skipped: only ${teamName(S.active)}'s creatures can attack now` : ''}`);
}

/* ---------- notes on cards: a short reminder, it changes no rules ---------- */
function noteDialog(ids, back = null) {
  const list = () => ids.map(id => S.cards[id]).filter(c => c && !waiting(c));
  const cards = list();
  if (!cards.length) return;
  const input = el('input', { type: 'text', maxlength: 24, placeholder: 'e.g. Named Sol Ring', 'aria-label': 'Note' });
  const span = spanSelect(true);
  const again = () => list().length ? noteDialog(ids, back) : closeOverlay();
  const save = () => {
    const t = input.value.trim();
    if (!t) return nope('Type a note or pick one.');
    const x = { t, ...(span.value === 'x' ? {} : { till: spanValue(span) }) };
    change(() => list().forEach(c => { c.notes = [...c.notes.filter(y => y.t !== t), structuredClone(x)]; }));
    back ? back() : closeOverlay();
    toast(`Note: ${t}`);
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
  const have = new Map(cards.flatMap(c => c.notes).map(x => [x.t, x]));
  layerDialog(back, `Note: ${cards.length > 1 ? `${cards.length} cards` : face(cards[0]).n}`,
    ...[...have.values()].map(x => el('div', { class: 'noterow' }, el('span', {}, x.t, el('small', {}, x.till === undefined ? ' until removed' : ` ${until(x.till).toLowerCase() === 'until end of turn' ? 'until end of turn' : until(x.till).replace('Until', 'until')}`)),
      btn('✕', () => { change(() => { list().forEach(c => { c.notes = c.notes.filter(y => y.t !== x.t); }); restack(ids); }); again(); }, { 'aria-label': `Remove note ${x.t}` }))),
    el('div', { class: 'chips' }, ...NOTE_PICKS.map(t => btn(t, () => {
      input.value = t;
      // Goad lasts until the next turn of the player who goaded it, which is nearly always the active player.
      if (t === 'Goaded') span.value = String(S.active);
    }, { class: 'toggle' }))),
    input, el('label', { class: 'span' }, 'Lasts', span),
    btn('Add note', save, { class: 'add' }));
}
/* Cards that were only apart because of a mark go back into one stack. */
function restack(ids) {
  const keys = new Set(ids.map(id => S.cards[id]).filter(c => c && canPile(c)).map(signature));
  for (const key of keys) {
    const list = Object.values(S.cards).filter(c => canPile(c) && signature(c) === key).sort((a, b) => a.order - b.order);
    for (let at = 0; at < list.length; at += MAX_PILE) {
      const g = list[at].group;
      list.slice(at, at + MAX_PILE).forEach(c => { c.group = g; });
    }
  }
}

/* ---------- return to owners ----------
   Attached cards start unticked: an Aura on an opponent's creature belongs where it is. */
function ownersDialog() {
  const away = Object.values(S.cards).filter(c => c.owner !== c.field && !isEmblem(c))
    .sort((a, b) => !!a.host - !!b.host || a.field - b.field || face(a).n.localeCompare(face(b).n));
  if (!away.length) return nope('Nothing is on another player’s field.');
  const rows = away.map(c => {
    const tick = el('input', { type: 'checkbox' });
    tick.checked = !c.host;
    return { c, tick, node: el('label', { class: 'check' }, tick,
      el('span', {}, face(c).n, el('small', {}, ` ${S.fields[c.field].name} → ${S.fields[c.owner].name}${c.host && S.cards[c.host] ? ` · attached to ${face(S.cards[c.host]).n}` : ''}`))) };
  });
  dialog('Return to owners', el('div', { class: 'copylist' }, ...rows.map(r => r.node)),
    btn('Return ticked', () => {
      const ids = rows.filter(r => r.tick.checked).map(r => r.c.id);
      closeOverlay();
      if (!ids.length) return;
      change(() => sendBack(ids));
      toast(`${ids.length} returned`);
    }, { class: 'add' }));
}

/* ---------- reminders and log ---------- */
/* Cards on the field with ongoing text the app does not apply. "Got it" hides one card's entry for the rest of the game. */
function handList(live) {
  const out = [];
  for (let i = 0; i < S.players; i++) {
    const seen = new Map();
    for (const c of live.filter(c => c.field === i && !c.fd)) {
      const key = `${i}|${c.o}|${c.face}`;
      if (S.ack[key]) continue;
      const lines = rulesOf(c).filter(r => r.k === 'x').map(r => r.t);
      if (lines.length) seen.set(key, { c, lines });
    }
    if (!seen.size) continue;
    out.push(el('section', { class: 'handsec' }, el('h3', {}, dot(i), S.fields[i].name), ...[...seen].map(([key, { c, lines }]) =>
      el('div', { class: 'handentry' },
        btn(face(c).n, () => showCard(c.id), { class: 'copyrow' }),
        btn('Got it', () => { S.ack[key] = 1; persist(); triggersDialog(); }, { class: 'gotit', 'aria-label': `Got it: ${face(c).n}` }),
        ...lines.map(t => el('p', {}, t))))));
  }
  return out;
}
function triggersDialog() {
  const live = Object.values(S.cards).filter(c => c.field < S.players && inPlay(c));
  const blocks = [];
  for (let i = 0; i < S.players; i++) {
    const parts = Object.entries(PHASES).map(([key, [, label]]) => {
      const seen = new Map();
      for (const c of live.filter(c => c.field === i && flagsOf(c)[key])) {
        const name = face(c).n;
        if (!seen.has(name)) seen.set(name, { c, n: 0 });
        seen.get(name).n++;
      }
      if (!seen.size) return null;
      return el('div', { class: 'trigpart' }, el('h4', {}, label), ...[...seen].map(([name, { c, n }]) =>
        btn(`${name}${n > 1 ? ` ×${n}` : ''}`, () => showCard(c.id), { class: 'copyrow' })));
    }).filter(Boolean);
    for (const [g, label] of [['a', 'When attacking'], ['d', 'On combat damage']]) {
      const names = new Map();
      for (const c of live) if (c.field === i && !c.fd && rulesOf(c).some(r => r.k === 'at' && r.g === g)) names.set(face(c).n, { c, n: (names.get(face(c).n)?.n || 0) + 1 });
      if (names.size) parts.push(el('div', { class: 'trigpart' }, el('h4', {}, label), ...[...names].map(([name, { c, n }]) =>
        btn(`${name}${n > 1 ? ` ×${n}` : ''}`, () => showCard(c.id), { class: 'copyrow' }))));
    }
    if (parts.length) blocks.push(el('section', {}, el('h3', {}, dot(i), S.fields[i].name), ...parts));
  }
  const hand = handList(live);
  dialog('Triggers', el('div', { class: 'copylist tall' }, ...(blocks.length ? blocks : [el('p', { class: 'where' }, 'Nothing is flagged.')]),
      hand.length ? el('h3', { class: 'handhead' }, 'Check by hand') : null, ...hand),
    CardDB.ready && !CardDB.current ? btn('Update card data to flag cards automatically', dataDialog) : null);
  pinHead();
}
/* Every line is one Undo step, so tapping a line undoes everything above it. Steps no longer kept cannot be reached. */
function logDialog() {
  const last = S.log.length - 1;
  const rows = S.log.map((e, i) => {
    const steps = last - i, can = steps > 0 && steps <= history_.length;
    const body = [el('time', {}, new Date(e.t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })), el('span', {}, e.m)];
    return el('li', { class: [e.turn ? 'turnline' : '', steps > history_.length ? 'old' : ''].filter(Boolean).join(' ') },
      can ? el('button', { type: 'button', class: 'logline', data: { steps }, onclick: () => goBackDialog(steps, e.m) }, ...body) : el('div', { class: 'logline' }, ...body));
  }).reverse();
  dialog('Game log', rows.length ? el('ol', { class: 'log' }, ...rows) : el('p', { class: 'where' }, 'Nothing yet.'),
    el('small', { class: 'hint' }, 'Newest first. Tap a line to go back to that point. Dimmed lines are too old to go back to.'));
  $('#overlay .dialog').classList.add('wide');
  pinHead();
}
function goBackDialog(steps, line) {
  layerDialog(logDialog, 'Go back to this point?',
    el('p', { class: 'status' }, short_(line)),
    el('p', { class: 'where' }, `Undoes ${steps} step${steps === 1 ? '' : 's'}. Redo brings them back until you change something.`),
    btn(`Undo ${steps} step${steps === 1 ? '' : 's'}`, () => { closeOverlay(); undoMany(steps); }, { class: 'add' }));
}

/* ---------- compact tokens ----------
   Only how they are drawn: COMPACT_AT or more identical tokens show as one tile. */
// v32: lands collapse into a tile too, like tokens.
const compactKind = c => (c.token || ownIs(c, 'Land')) && canPile(c);
function compactSets(field, section) {
  const sets = new Map();
  for (const c of units(field, section).flat()) {
    if (!compactKind(c)) continue;
    const key = signature(c);
    if (!sets.has(key)) sets.set(key, []);
    sets.get(key).push(c);
  }
  return new Map([...sets].filter(([, list]) => list.length >= COMPACT_AT));
}
const tileIds = node => node.closest('.stack.compact')?.dataset.ids.split(',') || null;
function compactNode(list) {
  const c = list[0];
  const picked = list.filter(x => sel.has(x.id)).length;
  const node = el('div', { class: 'card' + cardClass(c).replace(' tapped', ' dimmed').replace(' sel', '') + (picked ? ' sel' : ''), data: { id: c.id }, 'aria-label': `${list.length} ${face(c).n}` },
    el('div', { class: 'turn' }, cardImage(c)), badges(c), fxBadge(c), ownerDot(c), tokenBadge(c), creatureBadge(c), markTag(c), legBadge(c), phaseTag(c),
    el('span', { class: 'count' }, `×${list.length}`),
    picked && picked < list.length ? el('span', { class: 'pickedtag' }, `${picked} picked`) : null,
    c.tapped ? el('span', { class: 'tappedtag' }, 'TAPPED') : null);
  const stack = el('div', { class: 'stack compact', data: { unit: c.id, ids: list.map(x => x.id).join(',') } }, node);
  stack.style.setProperty('--n', 0);
  return stack;
}
function compactDialog(ids) {
  const list = ids.map(id => S.cards[id]).filter(Boolean);
  if (!list.length) return;
  const c = list[0];
  const many = howMany(list.length, 1);
  const chosen = () => list.slice(-many.value()).map(x => x.id);
  const live = () => chosen().map(id => S.cards[id]).filter(Boolean);
  const act = fn => () => { const these = chosen(); closeOverlay(); fn(these); };
  const gone = dest => act(these => sendOff(these, dest));
  dialog(`${face(c).n} ×${list.length}`,
    el('p', { class: 'status' }, 'How many?'), many.node,
    el('div', { class: 'actions' },
      btn(c.tapped ? 'Untap' : 'Tap', () => { const l = live(), to = !c.tapped; closeOverlay(); change(() => l.forEach(x => { x.tapped = to; })); }),
      btn('Counters', () => counterDialog({ ids: chosen() }), { class: 'counterbtn' }),
      isCreature(c) && inPlay(c) ? btn('Boost…', () => boostDialog(chosen(), face(c).n), { class: 'boostbtn' }) : null,
      btn('Note…', () => noteDialog(chosen()), { class: 'notebtn' }),
      btn(c.phased ? 'Phase in' : 'Phase out', () => { const l = live(), to = !c.phased; closeOverlay(); change(() => l.forEach(x => { x.phased = to; })); }, { class: 'phasebtn' }),
      btn('Destroy', gone('grave'), { class: 'danger' }),
      btn('Sacrifice', gone('sac'), { class: 'sacbtn' }),
      btn('Exile', gone('exile'), { class: 'exilebtn' }),
      btn('Move to…', () => { const these = chosen(); moveSomeDialog(these, c.field); }),
      btn('Remove', gone(null)),
      btn('Add copy', () => copyDialog(c.id), { class: 'add' }),
      btn('Open one', () => showCard(chosen()[0]))));
}
function moveSomeDialog(ids, from) {
  layerDialog(null, `Move ${ids.length} to…`, fieldChoices(from, i => { closeOverlay(); moveMany(ids, i, null, null); }));
}
/* A tile dragged somewhere else: ask how many of them go. */
function tileDropDialog(ids, t) {
  const many = howMany(ids.length, ids.length);
  dialog(`${t.label || 'Move'}: how many?`, many.node,
    btn('Move', () => { const n = many.value(); closeOverlay(); moveMany(ids.slice(-n), t.field, t.section, t.before); }, { class: 'add' }));
}

/* ---------- selection ----------
   One system for mouse and touch: pick cards (Select mode, Ctrl/Shift-click, box, a section heading), then act on all of them
   from the bar at the bottom or the right-click menu. Every action is a single Undo step. */
const selectedList = () => [...sel].map(id => S.cards[id]).filter(Boolean);
const selPerm = () => selectedList().filter(c => !isEmblem(c) && !waiting(c));
function setSel(ids, add = false) {
  const next = add ? new Set(sel) : new Set();
  ids.forEach(id => S.cards[id] && next.add(id));
  sel = next; render();
}
function toggleSel(ids) {
  const next = new Set(sel);
  const all = ids.every(id => next.has(id));
  ids.forEach(id => { if (S.cards[id]) all ? next.delete(id) : next.add(id); });
  sel = next; render();
}
function clearSel() { if (sel.size) { sel = new Set(); render(); } }
function leaveSelect() {
  if (picking) return finishPicking();
  selecting = false; boxMode = false; sel = new Set(); render(); }
function selTap() {
  const l = selPerm(); if (!l.length) return;
  const to = l.some(c => !c.tapped);
  change(() => l.forEach(c => { S.cards[c.id].tapped = to; }));
}
function selPhase() {
  const l = selPerm(); if (!l.length) return;
  const out = l.some(c => !c.phased);
  change(() => l.forEach(c => subtree(c.id).forEach(x => { x.phased = out; })));
}
function selRemove(dest) {
  const ids = (dest === null ? selectedList() : selPerm()).map(c => c.id);
  if (!ids.length) return;
  sendOff(ids, dest);
  sel = new Set(); render();
}
function selMoveDialog() {
  const ids = selectedList().map(c => c.id);
  if (!ids.length) return;
  layerDialog(null, `Move ${ids.length} card${ids.length === 1 ? '' : 's'} to…`,
    fieldChoices(S.cards[ids[0]].field, i => { closeOverlay(); moveMany(ids, i, null, null); }));
}
/* The buttons for whatever is selected; `done` runs first (closes the right-click menu). */
function selActions(done, after) {
  const l = selectedList(), perm = selPerm();
  const one = l.length === 1 ? l[0] : null;
  const go = fn => () => { done(); fn(); after?.(); };
  const b = [];
  if (one) b.push(btn('Open', go(() => showCard(one.id))));
  if (perm.length) {
    b.push(btn(perm.some(c => !c.tapped) ? 'Tap' : 'Untap', go(selTap)));
    b.push(btn(perm.some(c => !c.phased) ? 'Phase out' : 'Phase in', go(selPhase), { class: 'phasebtn' }));
    b.push(btn('Counters', go(() => counterDialog({ ids: perm.map(c => c.id) })), { class: 'counterbtn' }));
    if (boostable(perm.map(c => c.id)).length) b.push(btn('Boost…', go(() => boostDialog(perm.map(c => c.id), 'selected')), { class: 'boostbtn' }));
    if (one && canBend(one)) b.push(btn('Earthbend…', go(() => bendDialog(one.id)), { class: 'bendbtn' }));
    if (one && canType(one)) b.push(btn('Types…', go(() => typesDialog(one.id)), { class: 'typesbtn' }));
    b.push(btn('Note…', go(() => noteDialog(perm.map(c => c.id))), { class: 'notebtn' }));
    b.push(btn('Destroy', go(() => selRemove('grave')), { class: 'danger' }));
    b.push(btn('Sacrifice', go(() => selRemove('sac')), { class: 'sacbtn' }));
    b.push(btn('Exile', go(() => selRemove('exile')), { class: 'exilebtn' }), ...blinkButtons(perm, go, !!after));
    if (uses('library')) for (const [dest, label] of [['hand', 'To hand'], ['top', 'Library top'], ['bottom', 'Library bottom']]) b.push(btn(label, go(() => binDrop(perm.map(c => c.id), dest)), { class: 'zonebtn' }));
  }
  if (l.length) {
    b.push(btn('Move to…', go(selMoveDialog)));
    b.push(btn('Remove', go(() => selRemove(null))));
  }
  if (one && !one.commander && !isEmblem(one)) b.push(btn('Attach to…', go(() => { attaching = one.id; exiling = null; render(); })));
  if (perm.length) b.push(btn(perm.length > 1 ? `Draw ${perm.length} lines…` : 'Draw line…', go(() => startArrow(perm.map(c => c.id)))));
  if (one && uses('stack') && !waiting(one) && !one.fd) b.push(btn('Ability to stack', go(() => abilityToStack([one.id]))));
  if (one?.host) b.push(btn('Detach', go(() => detach(one.id))));
  if (one?.commander) b.push(btn(waiting(one) ? 'To field' : 'To command zone', go(() => toggleCommander(one.id)), waiting(one) ? { class: 'add' } : {}));
  if (one && waiting(one) && uses('stack')) b.push(btn('To the stack', go(() => castCommander(one.id)), { class: 'stackbtn' }));
  if (one && !one.fd && !isEmblem(one)) b.push(btn('Add copy', go(() => copyDialog(one.id)), { class: 'add' }));
  return b;
}
function drawSelbar() {
  const bar = $('#selbar');
  document.body.classList.toggle('selecting', selecting);
  document.body.classList.toggle('boxing', selecting && boxMode);
  document.body.classList.toggle('hasbar', selecting || sel.size > 0);
  $('#selectmode').setAttribute('aria-pressed', String(selecting));
  bar.hidden = !(selecting || sel.size && !handleSel);
  if (bar.hidden) return bar.replaceChildren();
  const fill = (...parts) => bar.replaceChildren(...parts.filter(Boolean));   // replaceChildren would write "null"
  if (picking) return fill(
    el('strong', {}, sel.size ? `${sel.size} attacking` : `Tap ${teamName(S.active)}'s attackers`),
    btn('All creatures', () => setSel(Object.values(S.cards).filter(mayAttack).map(c => c.id))),
    sel.size ? btn('Clear', clearSel) : null,
    btn('Cancel', () => { stopPicking(); render(); }, { class: 'cancel' }),
    btn('Done', finishPicking, { class: 'add', id: 'pickdone' }));
  fill(
    el('strong', {}, sel.size ? `${sel.size} selected` : 'Tap cards, or a section heading'),
    ...(sel.size ? selActions(() => {}) : []),
    selecting ? btn('Box', () => { boxMode = !boxMode; render(); }, { class: 'toggle', 'aria-pressed': String(boxMode), title: 'Draw a box with one finger. Switch off to scroll.' }) : null,
    sel.size ? btn('Clear', clearSel) : null,
    selecting ? btn('Done', leaveSelect, { class: 'add' }) : null);
}
/* Right-click menu, also opened by tapping a stack's handle: the same buttons, at the pointer.
   A stack picked only to open its handle menu is let go again when the menu closes (handleSel). */
let ctx = null, lastPointer = 'touch', handleSel = false;
// No redraw here: this also runs on pointerdown, and replacing the card under the finger would lose the press.
function dropHandleSel() {
  if (!handleSel) return;
  handleSel = false; sel = new Set();
  document.querySelectorAll('#board .card.sel').forEach(n => n.classList.remove('sel'));
}
function closeCtx() { ctx?.remove(); ctx = null; dropHandleSel(); }
function openCtx(x, y, id, tile = null, handle = false) {
  closeCtx();
  const ids = tile || [id];
  if (!ids.some(i => sel.has(i))) { handleSel = handle && !selecting; sel = new Set(ids); render(); }
  // Picking an action hides the menu first; the temporary selection lasts until the action has read it.
  const hide = () => { ctx?.remove(); ctx = null; };
  const buttons = selActions(hide, dropHandleSel);
  if (handle && sel.size > 1) {
    const top = ids.at(-1);
    if (!S.cards[top].fd) buttons.push(btn('Add copy', () => { closeCtx(); copyDialog(top); }, { class: 'add' }));
    buttons.push(btn('Open front card', () => { closeCtx(); showCard(top); }));
    if (tappable(ids).length > 1) buttons.splice(1, 0, btn('Tap / untap how many…', () => { closeCtx(); tapSomeDialog(ids); }));
  }
  ctx = placeMenu(x, y, sel.size > 1 ? `${sel.size} selected` : face(S.cards[id]).n, buttons);
  groupMenu(ctx, x, y);
}
/* v60: the card menu in groups, each in rows of three (one or two left over share a row), so it is short enough not to scroll. */
const MENU_GROUPS = [/^(Open|Tap|Untap|Phase)/, /^(Counters|Boost|Earthbend|Types|Note)/, /^(Destroy|Sacrifice|Exile|Blink)/, /^(To hand|Library|Move to|Remove)/, /./];
function groupMenu(menu, x, y) {
  const parts = MENU_GROUPS.map(() => []);
  for (const b of menu.querySelectorAll(':scope > button')) parts[MENU_GROUPS.findIndex(g => g.test(b.textContent))].push(b);
  parts.filter(l => l.length).forEach((list, k) => {
    const threes = list.length === 4 ? 0 : Math.floor(list.length / 3) * 3, left = list.length - threes;
    list.forEach((b, i) => { b.classList.toggle('t', i < threes); b.classList.toggle('w', left === 1 && i === list.length - 1); });
    if (k) menu.append(el('hr', { class: 'menusep' }));
    menu.append(...list);
  });
  menu.classList.add('grouped');
  putMenu(menu, x, y);
}
function putMenu(menu, x, y) {
  menu.style.left = Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4)) + 'px';
  menu.style.top = Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4)) + 'px';
}
function placeMenu(x, y, title, buttons) {
  const menu = el('div', { id: 'ctx', role: 'menu' }, el('div', { class: 'ctxhead' }, title), ...buttons);
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 4)) + 'px';
  menu.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 4)) + 'px';
  return menu;
}
/* v32: tap or untap some of a stack. */
function tapSomeDialog(ids) {
  const l = tappable(ids);
  if (!l.length) return;
  const up = l.filter(c => !c.tapped), down = l.filter(c => c.tapped);
  const many = howMany(l.length, 1);
  const set = (from, to) => () => { const n = Math.min(many.value(), from.length); closeOverlay(); if (n) change(() => from.slice(-n).forEach(c => { S.cards[c.id].tapped = to; })); };
  dialog(`Tap or untap: ${face(l[0]).n}`, el('p', { class: 'where' }, `${down.length} of ${l.length} tapped`), many.node,
    el('div', { class: 'row' }, up.length ? btn('Tap', set(up, true), { class: 'add', id: 'tapsome' }) : null, down.length ? btn('Untap', set(down, false), { id: 'untapsome' }) : null));
}
function handleMenu(node) {
  const ids = members(node.dataset.group).map(c => c.id);
  if (!ids.length) return;
  const r = node.getBoundingClientRect();
  openCtx(r.left, r.bottom + 4, ids[0], ids, true);
}
/* Box select: a mouse drags on empty field space; touch does it in Select mode with Box on. */
let box = null;
function boxHits(b) {
  const L = Math.min(b.x, b.x2), R = Math.max(b.x, b.x2), T = Math.min(b.y, b.y2), B = Math.max(b.y, b.y2);
  const ids = [];
  document.querySelectorAll('#board .stack').forEach(unit => {
    const nodes = [...unit.querySelectorAll('.card')];
    nodes.forEach((n, i) => {
      const a = n.getBoundingClientRect();
      // Cards fanned out behind another show only a strip.
      const bottom = nodes[i + 1] && !n.classList.contains('tab') ? Math.min(a.bottom, nodes[i + 1].getBoundingClientRect().top) : a.bottom;
      if (a.left < R && a.right > L && a.top < B && bottom > T) ids.push(...(tileIds(n) || [n.dataset.id]));
    });
  });
  return ids;
}
function paintBox() {
  let m = $('#marquee');
  if (!m) { m = el('div', { id: 'marquee' }); document.body.append(m); }
  Object.assign(m.style, { left: Math.min(box.x, box.x2) + 'px', top: Math.min(box.y, box.y2) + 'px',
    width: Math.abs(box.x2 - box.x) + 'px', height: Math.abs(box.y2 - box.y) + 'px' });
  const hits = new Set(boxHits(box));
  document.querySelectorAll('#board .card').forEach(n => n.classList.toggle('boxhit', hits.has(n.dataset.id)));
}
document.addEventListener('pointerdown', e => {
  lastPointer = e.pointerType;
  if (ctx && !e.target.closest('#ctx')) closeCtx();
  if (!e.isPrimary || e.button > 0) return;
  if (!(e.pointerType === 'mouse' || (selecting && boxMode))) return;
  if (arrowing || !e.target.closest('#board .field .body') || e.target.closest('.card, .handle, button, input, select, label, h3')) return;
  box = { x: e.clientX, y: e.clientY, x2: e.clientX, y2: e.clientY, add: e.ctrlKey || e.metaKey || e.shiftKey, started: false, pointer: e.pointerId };
}, true);
document.addEventListener('pointermove', e => {
  if (!box || e.pointerId !== box.pointer) return;
  box.x2 = e.clientX; box.y2 = e.clientY;
  if (!box.started && Math.hypot(box.x2 - box.x, box.y2 - box.y) > SLOP) box.started = true;
  if (box.started) paintBox();
});
document.addEventListener('pointerup', e => {
  if (!box || e.pointerId !== box.pointer) return;
  const b = box; box = null;
  $('#marquee')?.remove();
  document.querySelectorAll('.boxhit').forEach(n => n.classList.remove('boxhit'));
  if (b.started) { swallowClick = true; setSel(boxHits(b), b.add); }
  else if (!b.add) clearSel();
}, true);
document.addEventListener('pointercancel', () => { box = null; $('#marquee')?.remove(); });
// In Select mode a section heading picks everything in that section.
document.addEventListener('click', e => {
  if (!selecting) return;
  const h = e.target.closest('#board .sec h3');
  if (!h) return;
  const sec = h.closest('.sec'), fieldNode = h.closest('.field');
  const f = Number(fieldNode.dataset.field), name = sec.dataset.section;
  toggleSel(Object.values(S.cards).filter(c => c.field === f && c.section === name && !c.host).map(c => c.id));
});

/* ---------- seating: how the fields are laid out on a wide screen ----------
   "Table" puts the players where they sit: along the top, a seat at either end, along the bottom.
   Fields are numbered clockwise from the top left. */
const gcd = (a, b) => b ? gcd(b, a % b) : a;
function seatMap() {
  const L = S.layout, n = S.players;
  const ends = (L.left ? 1 : 0) + (L.right ? 1 : 0);
  const rest = n - ends;
  const top = L.top == null ? Math.ceil(rest / 2) : Math.min(Math.max(L.top, 0), rest);
  const bottom = rest - top;
  const sides = [top, bottom].filter(x => x > 0);
  const rows = sides.length;
  const K = sides.reduce((a, b) => a * b / gcd(a, b), 1); // shared columns so both sides line up
  const m = Math.max(...sides);
  const off = L.left ? 2 : 1;
  const seats = [];
  for (let j = 0; j < top; j++) seats.push({ col: `${off + j * K / top} / span ${K / top}`, row: '1' });
  if (L.right) seats.push({ col: String(off + K), row: `1 / ${rows + 1}` });
  for (let j = bottom - 1; j >= 0; j--) seats.push({ col: `${off + j * K / bottom} / span ${K / bottom}`, row: String(rows) });
  if (L.left) seats.push({ col: '1', row: `1 / ${rows + 1}` });
  const cols = [L.left ? 'minmax(0, .9fr)' : null, `repeat(${K}, minmax(0, ${m / K}fr))`, L.right ? 'minmax(0, .9fr)' : null].filter(Boolean).join(' ');
  return { seats, cols, rows };
}
function seatingDialog() {
  const L = S.layout;
  const set = patch => { Object.assign(S.layout, patch); persist(); render(); seatingDialog(); };
  const ends = (L.left ? 1 : 0) + (L.right ? 1 : 0);
  const rest = S.players - ends;
  const top = L.top == null ? Math.ceil(rest / 2) : Math.min(Math.max(L.top, 0), rest);
  const end = (label, key) => btn(label, () => set({ [key]: !L[key], top: null }), { class: 'toggle', 'aria-pressed': String(!!L[key]) });
  const map = seatMap();
  const preview = el('div', { class: 'seatprev', style: `grid-template-columns:${map.cols};grid-template-rows:repeat(${map.rows}, 44px)` },
    ...map.seats.map((s, i) => el('div', { style: `grid-column:${s.col};grid-row:${s.row}` }, dot(i), String(i + 1))));
  openId = null;
  overlay('center', el('div', { class: 'dialog', role: 'dialog', 'aria-label': 'Seating' },
    el('h2', {}, 'Seating'),
    el('div', { class: 'seatmode' }, end('Seat at left end', 'left'), end('Seat at right end', 'right')),
    el('div', { class: 'stepper' }, el('span', {}, 'Top side'),
      btn('−', () => set({ top: Math.max(0, top - 1) }), { 'aria-label': 'One fewer on the top side', disabled: top <= 0 ? '' : false }),
      el('output', {}, String(top)),
      btn('+', () => set({ top: Math.min(rest, top + 1) }), { 'aria-label': 'One more on the top side', disabled: top >= rest ? '' : false })),
    el('p', { class: 'status' }, `Bottom side: ${rest - top}`),
    preview,
    el('small', { class: 'hint' }, 'Seats are numbered clockwise from the top left. On a phone the fields still stack in one column.'),
    btn('Done', closeOverlay, { class: 'add' })));
}

/* ---------- rendering ---------- */
function cardImage(c, big) {
  if (c.fd) return el('div', { class: 'art fdart', role: 'img', 'aria-label': 'Face-down card' }, el('b', {}, '?'), el('small', {}, 'face down'));
  const f = knowFace(face(c), c.o, c.face), box = el('div', { class: 'art' });
  box.peek = peekOf(c, f);   // what the large preview shows (preview.js, keywords.js)
  return fillArt(box, f, picList(f, big), shownName(f), big);
}
function badges(c, big = false) {
  const tax = waiting(c) && c.tax > 0;
  const charge = chargeOf(c);
  const fx = fxOf(c);
  const loy = loyaltyOf(c);
  const flags = flagKeys(waiting(c) ? NO_FLAGS : flagsOf(c));
  const holds = c.holds?.length || 0;
  const lost = [...new Set([...lostKw(c), ...[...fx.lk.keys()].filter(k => printedKw(c).includes(k))])];
  // v60: every creature shows its size; a Vehicle only while it is a creature. The enlarged card: as before, only when something changed it.
  const pt = c.fd || (ptShown(c) || !big && !waiting(c) && isCreature(c)) && (hasPT(c) || isCreature(c)) && !stationOff(c) && (big || isCreature(c) || !hasTribe(c, 'Vehicle'));
  if (!modified(c) && !tax && loy === null && !pt && !flags.length && !holds && !c.ctype && !lost.length && !c.orig && !c.notes?.length && !c.atk && !c.back && !c.blk && !c.dmg) return null;
  const b = el('div', { class: 'badges' });
  if (flags.length) b.append(el('span', { class: 'chip trig' }, `⏰ ${flags.map(k => PHASES[k][0]).join(' ')}`));
  if (c.atk) b.append(el('span', { class: 'chip atk', title: attackTarget(c) ? `Attacking ${targetName(attackTarget(c))}` : 'Attacking' }, '⚔ ATK'));
  if (c.blk) b.append(el('span', { class: 'chip blk', title: S.cards[c.blk] ? `Blocking ${face(S.cards[c.blk]).n}` : 'Blocking' }, '🛡 BLK'));
  if (c.dmg) b.append(el('span', { class: 'chip dmgchip' + (c.dtd || toughOf(c) !== null && c.dmg >= toughOf(c) ? ' lethal' : ''), title: `${c.dmg} damage this turn${c.dtd ? ' (deathtouch)' : ''}` }, `💥 ${c.dmg}`));
  if (c.back) b.append(el('span', { class: 'chip back', title: `Goes back to ${S.fields[c.owner].name} at end of turn` }, '↩ end of turn'));
  (c.notes || []).slice(0, 2).forEach(x => b.append(el('span', { class: 'chip note', title: x.t }, `✎ ${x.t}`)));
  if (c.notes?.length > 2) b.append(el('span', { class: 'chip note' }, `+${c.notes.length - 2} notes`));
  if (holds) b.append(el('span', { class: 'chip holds' }, `Holds ${holds}`));
  if (c.orig) {
    const name = realName(c).split(',')[0];   // v48: what it really is, in up to two lines; smaller letters for a long word (style.css)
    b.append(el('span', { class: 'chip copying', title: `${c.orig.tk ? '' : 'Copy; '}Really ${realName(c)}`, style: `--k:${Math.max(...name.split(/[\s-]+/).map(w => w.length))}` }, name));
  }
  lost.slice(0, 2).forEach(k => b.append(el('span', { class: 'chip lost' }, `−${kwLabel(k)}`)));
  if (lost.length > 2) b.append(el('span', { class: 'chip lost' }, `−${lost.length - 2} more`));
  if (c.ctype) b.append(el('span', { class: 'chip ctype', title: `Chosen: ${c.ctype}` }, `⚑ ${c.ctype}`));
  if (charge) b.append(el('span', { class: 'chip charge', title: 'Charge counters' }, `⚡ ${charge}`));
  if (loy !== null) b.append(el('span', { class: 'chip loy' + (loy <= 0 ? ' zero' : '') }, `${loyKind(c) === 'Defense' ? 'Def' : 'Loy'} ${loy}`));
  if (tax) b.append(el('span', { class: 'chip taxchip' }, `Tax +${c.tax}`));
  if (c.generic) b.append(el('span', { class: 'chip generic' }, `◆ ${c.generic}`));
  const saga = lastChapter(c), lore = saga ? countersOn(c, 'lore') : 0;
  if (lore) b.append(el('span', { class: 'chip saga' + (lore >= saga ? ' last' : ''), title: `Chapter ${lore} of ${saga}` }, `${roman(lore)} / ${roman(saga)}`));
  const custom = customList(c).filter(([k]) => k.toLowerCase() !== 'charge' && !(lore && k.toLowerCase() === 'lore'));
  custom.slice(0, 3).forEach(([k, v]) => b.append(el('span', { class: 'chip custom-chip' }, `${k} ${v}`)));
  if (custom.length > 3) b.append(el('span', { class: 'chip custom-chip' }, `+${custom.length - 3} more`));
  if (c.counters) b.append(el('span', { class: 'chip counter' + (c.counters < 0 ? ' neg' : '') },
    `● ${Math.abs(c.counters)}× ${c.counters > 0 ? '+1/+1' : '-1/-1'}`));
  if (c.dp || c.dt) b.append(el('span', { class: 'chip mod' }, `mod ${signed(c.dp)}/${signed(c.dt)}`));
  // A face-down card has no printed P/T on show, so its 2/2 is always written out.
  if (pt) b.append(el('span', { class: 'pt' + (fx.dp || fx.dt || fx.sb ? ' fx' : ''), ...(big && !c.fd ? { onclick: () => whyDialog(c.id), title: 'Why this number?' } : {}) }, big ? currentPT(c) : badgePT(c)));
  return b;
}
/* Effects from other cards: one solid colour for one effect, half and half for two, colour-wheel slices for more.
   It sits bottom left so it never covers the power and toughness. */
function fxBadge(c) {
  const e = fxOf(c);
  const keys = fxKeys(e);
  if (!keys.length) return null;
  const n = el('i', { class: 'fxb', title: `Effects: ${keys.map(k => fxLabel(k, e)).join(', ')}. Tap the card to see them.` }, '✦');
  n.style.background = fxPaint(keys);
  return n;
}
const legBadge = c => legends().has(c.id) ? el('i', { class: 'legbadge', title: 'Legend rule: another legendary permanent with this name. Tap the card to choose.' }, 'LEG') : null;
const phaseTag = c => isOut(c) && isIn(c.field) ? el('span', { class: 'phasetag' }, OUT_WORDS[S.out[c.owner]]) : c.phased ? el('span', { class: 'phasetag' }, 'PHASED') : null;
function dot(field, cls = '') {
  const d = el('i', { class: 'dot ' + cls, title: `${COLORS[field][0]}: ${S.fields[field].name}` });
  d.style.background = COLORS[field][1];
  return d;
}
const ownerDot = c => c.owner !== c.field ? dot(c.owner, 'owner') : null;
// v52: on every token, not only on token copies. Not on emblems, or on a real card that became a token (that one has its real name in blue).
const tokenBadge = c => c.token && !isEmblem(c) ? el('i', { class: 'tbadge', title: c.tcopy ? 'Token copy' : 'Token' }, 'T') : null;
// A devotion god wears this only while it is a creature.
const creatureBadge = c => (godRule(c) || stationRule(c)) && !waiting(c) && isCreature(c) ? el('i', { class: 'tbadge cbadge', title: godRule(c) ? 'Devotion met: this is a creature' : 'Enough charge counters: this is an artifact creature' }, 'C') : null;
// "sick": arrived and its controller has not started a turn since. With haste it reads "new".
const markTag = c => {
  if (!c.arr || waiting(c) || c.phased || !isCreature(c)) return null;
  const quick = hasKw(c, 'haste');
  return el('i', { class: 'mark ' + (quick ? 'new' : 'sick'), title: quick ? 'New this turn (has haste)' : 'Summoning sick' }, quick ? 'new' : 'sick');
};
const commanderBadge = c => c.commander && !waiting(c) ? el('i', { class: 'cmdmark', title: 'Commander' }, '★') : null;
const cardClass = c => (c.tapped ? ' tapped' : '') + (sel.has(c.id) ? ' sel' : '') + (c.phased || isOut(c) && isIn(c.field) ? ' phased' : '') + (loyaltyOf(c) !== null && loyaltyOf(c) <= 0 ? ' loy0' : '');
function cardNode(c) {
  return el('div', { class: 'card' + cardClass(c), data: { id: c.id }, 'aria-label': face(c).n },
    el('div', { class: 'turn' }, cardImage(c)), badges(c), fxBadge(c), ownerDot(c), tokenBadge(c), creatureBadge(c), commanderBadge(c), markTag(c), legBadge(c), phaseTag(c));
}
/* A host card with everything attached to it. v31: attachments are tucked: a thin tab in the card's color peeks out of the host's
   right edge for each one (at most TABS show; the clip badge has the real count). An Aura or Equipment of another player has a
   red edge and its owner's dot. Tapping a tab or the badge lists them all; dragging a tab pulls that card off as before. */
const TABS = 4;
const TAB_COLORS = { W: '#f5efcf', U: '#8ec6ee', B: '#8d8592', R: '#f09a7f', G: '#8fce9c' };
const tabColor = c => { const k = colorsOf(c); return k.length > 1 ? '#d9b45a' : TAB_COLORS[k] || '#c9c5c0'; };
const foreign = (a, root) => a.owner !== root.field;
function stackNode(root) {
  const attached = subtree(root.id).slice(1);
  const stack = el('div', { class: 'stack' + (attached.length ? ' tucked' : '') + (root.tapped ? ' hosttapped' : ''), data: { unit: root.id } });
  stack.style.setProperty('--n', Math.min(attached.length, TABS));
  attached.forEach((a, i) => {
    const node = cardNode(a);
    node.classList.add('attached', 'tab');
    if (i >= TABS) node.classList.add('tabmore');
    if (foreign(a, root)) node.classList.add('foe');
    node.style.setProperty('--i', i);
    node.style.setProperty('--tc', tabColor(a));
    node.title = face(a).n;
    node.append(el('span', { class: 'tabname', 'aria-hidden': 'true' }, shownName(face(a))));
    stack.append(node);
  });
  const host = cardNode(root);
  host.classList.add('host');
  if (attached.length) host.append(el('span', { class: 'clip', title: 'Attached: tap to list', 'aria-label': `${attached.length} attached` }, `📎${attached.length}`));
  stack.append(host);
  return stack;
}
/* v31: what is attached to a card, one row each. Pointing at a row shows the card large; tapping it opens the card. */
function attachList(rootId) {
  const root = S.cards[rootId];
  if (!root) return;
  const list = subtree(rootId).slice(1);
  if (!list.length) return showCard(rootId);
  const kind = a => isAura(a) ? 'Aura' : isEquipment(a) ? 'Equipment' : face(a).t?.split('—')[0].trim() || '';
  dialog(`Attached to ${face(root).n}`,
    el('div', { class: 'attachrows' }, ...list.map(a => {
      const row = el('div', { class: 'attachrow' + (foreign(a, root) ? ' foe' : ''), data: { id: a.id } },
        el('span', { class: 'swatch', style: `background:${tabColor(a)}` }),
        foreign(a, root) ? dot(a.owner) : null, tokenBadge(a),
        btn(face(a).n, () => { closeOverlay(); showCard(a.id); }, { class: 'link' }),
        el('small', {}, [kind(a), a.tapped ? 'tapped' : ''].filter(Boolean).join(' · ')),
        btn('Detach', () => { detach(a.id); attachList(rootId); }));
      row.peek = peekOf(a, artOf(a.o)?.[0] || face(a));
      return row;
    })),
    btn('Open ' + face(root).n, () => { closeOverlay(); showCard(rootId); }));
}
/* Matching cards overlapped top to bottom, with a handle that drags them all.
   v32: untapped copies behind, tapped ones in front and turned sideways; the stack is as wide as a tapped card while any is. */
function pileNode(list) {
  list = [...list.filter(c => !c.tapped), ...list.filter(c => c.tapped)];
  const tapped = list.filter(c => c.tapped).length;
  const pile = el('div', { class: 'stack pile' + (tapped ? ' hastapped' : '') + (list.at(-1).tapped ? ' fronttapped' : ''), data: { unit: list[0].id } },
    btn(`⠿ ×${list.length}${tapped && tapped < list.length ? ` · ${tapped} tapped` : ''}`, null, { class: 'handle', data: { group: list[0].group },
      'aria-label': `${list.length} ${face(list[0]).n}${tapped ? `, ${tapped} tapped` : ''}: tap for actions, drag to move` }));
  pile.style.setProperty('--n', list.length - 1);
  pile.style.setProperty('--u', list.length - tapped);
  list.forEach((c, i) => {
    const front = i === list.length - 1;
    const node = el('div', { class: 'card' + (front ? ' front' : ' piled') + (c.tapped ? ' tapped' : '') + (c.phased ? ' phased' : '') + (sel.has(c.id) ? ' sel' : ''), data: { id: c.id }, 'aria-label': face(c).n + (c.tapped ? ', tapped' : '') },
      el('div', { class: 'turn' }, cardImage(c)), front ? badges(c) : null, front ? fxBadge(c) : null, ownerDot(c), tokenBadge(c), creatureBadge(c),
      front ? markTag(c) : null, front ? legBadge(c) : null, front ? phaseTag(c) : null,
      null);
    node.style.setProperty('--i', i);
    pile.append(node);
  });
  return pile;
}
/* The command zone itself is drawn in the strip (strip.js). */
const commandersOf = i => Object.values(S.cards).filter(c => c.commander && c.owner === i).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
function sectionNodes(field, section, list) {
  const sets = compactSets(field, section);
  const drawn = new Set(), out = [];
  for (const u of list) {
    const key = compactKind(u[0]) ? signature(u[0]) : null;
    if (key && sets.has(key)) {
      if (!drawn.has(key)) {
        drawn.add(key);
        // Tapped and untapped copies share stacks, but a tile shows one picture: two tiles, untapped first.
        for (const part of [sets.get(key).filter(c => !c.tapped), sets.get(key).filter(c => c.tapped)]) if (part.length) out.push(compactNode(part));
      }
    } else out.push(u.length > 1 ? pileNode(u) : stackNode(u[0]));
  }
  return out;
}
function fieldNode(i, seat) {
  const f = S.fields[i];
  const body = el('div', { class: 'body' });
  ROWS.forEach((row, r) => {
    if (r) body.append(el('div', { class: 'rowbreak' }));
    for (const name of row) {
      const list = units(i, name);
      const total = list.flat().length;
      body.append(el('section', { class: total ? 'sec' : 'sec empty', data: { section: name } },
        el('h3', {}, name, total ? el('span', {}, String(total)) : null),
        el('div', { class: 'row' }, ...sectionNodes(i, name, list))));
    }
  });
  if (!Object.values(S.cards).some(c => c.field === i)) body.append(el('p', { class: 'nocards' }, 'No cards yet'));
  const active = hasTurn(i);
  // v35: one quiet row. The count, the monarch tick box and the field-wide buttons are gone from here: Counters, Boost,
  // the monarch, Destroy and Exile are in ⋯ (strip.js moreMenu). End turn only on the active field, the crown only on the monarch's.
  // v36: full screen has one bar: this header, with the top bar's most used buttons in .barleft and .barmid (extras.js fillBar).
  const full = focus === i;
  const adds = [btn('+ Card', () => openSearch(i, false), { class: 'add' }), btn('+ Token', () => openSearch(i, true), { class: 'token' })];
  return el('article', { class: 'field' + (S.monarch === i ? ' monarch' : '') + (active ? ' active' : '') + (isIn(i) ? '' : ' out'), data: { field: i }, style: (seat ? `grid-column:${seat.col};grid-row:${seat.row};` : '') + `--pc:${COLORS[i][1]}` },
    el('header', full ? { class: 'onebar' } : {},
      el('div', { class: 'ident' }, dot(i),
        // The monarch banner: from just right of the dot up to the buttons.
        el('div', { class: 'mbanner' },
          el('button', { type: 'button', class: 'name', title: focus === i ? 'Back to all fields' : 'Show this field full screen',
            onclick: () => { focus = focus === i ? null : i; render(); } }, f.name),
          S.teams ? el('span', { class: 'teamtag', title: `Team ${'ABCD'[teamOf(i)]}: ${teamName(i)}` }, 'ABCD'[teamOf(i)]) : null,
          S.monarch === i ? el('span', { class: 'crown', title: 'Monarch', 'aria-label': `${f.name} is the monarch` }, '♛') : null,
          isIn(i) ? null : el('span', { class: 'outtag', title: S.out[i] === 'dead' ? 'Out of the game: treated as if not there. ⋯ → Back in the game' : 'Away: treated as if not there. ⋯ → Back in the game' }, OUT_WORDS[S.out[i]]))),
      // v38: + Card and + Token on the left, after life, in both views (PlayCommander hides .tools > .add: keep them in a .tools).
      el('div', { class: 'tools addtools' }, ...adds), quickTools(i), full ? el('div', { class: 'barleft' }) : null, full ? el('div', { class: 'barmid' }) : null,
      active && (isIn(i) || !S.teams) && endLabel(i) ? btn(endLabel(i), () => tryEndTurn(), { class: 'endturn now', 'aria-label': `End ${f.name}'s turn` }) : null,
      btn(focus === i ? '✕ Close' : '⛶', () => { focus = focus === i ? null : i; render(); },
        { class: 'zoom', 'aria-label': focus === i ? 'Back to all fields' : 'Show this field full screen' }),
      full ? btn('Follow', toggleFollow, { class: 'follow', 'aria-pressed': String(follow), title: 'Full screen moves to whoever’s turn it is' }) : null,
      full ? btn('☰', e => barMenu(e.currentTarget), { class: 'barmenubtn', title: 'Everything else from the top bar', 'aria-label': 'More buttons' }) : null,
      el('div', { class: 'tools' }, full ? el('div', { class: 'barundo' }) : null,
        btn('⋯', e => moreMenu(i, e.currentTarget), { class: 'morebtn', title: 'Counters, boost, monarch, emblem, phase all, rename, destroy, exile', 'aria-label': `More for ${f.name}` }))),
    playerBar(i), body, stripNode(i));
}
/* PlayCommander, Two-Headed Giant: both players of a team end the turn. i: the button on that field; '' = none there. */
function endLabel(i = null) { return 'End turn'; }
function render() {
  dropFx();
  const moved = motionLook();   // v57: what moved since the last drawing (motion.js)
  pruneMutes();
  for (const id of [...sel]) if (!S.cards[id]) sel.delete(id);
  const board = $('#board');
  const scrolls = [...board.querySelectorAll('.field')].map(n => [n.dataset.field, n.querySelector('.body').scrollTop]);
  const top = board.scrollTop;
  if (focus !== null && focus >= S.players) focus = null;
  followTurn();
  setCardSize(shownSize());
  const list = focus === null ? [...Array(S.players).keys()] : [focus];
  const table = focus === null;
  const seats = table ? seatMap() : null;
  board.className = focus === null ? `p${S.players}${table ? ' table' : ''}` : 'focused';
  if (seats) {
    board.style.setProperty('--cols', seats.cols);
    board.style.setProperty('--rows', `repeat(${seats.rows}, minmax(300px, 1fr))`);
  }
  barHome();
  board.replaceChildren(...list.map(i => fieldNode(i, seats?.seats[i])));
  fillBar();
  fitHeaders();
  fitManaTrays();
  syncBack();
  for (const [i, y] of scrolls) { const n = board.querySelector(`.field[data-field="${i}"] .body`); if (n) n.scrollTop = y; }
  board.scrollTop = top;
  $('#players').value = S.players;
  $('#undo').disabled = !history_.length;
  $('#redo').disabled = !redo_.length;
  $('#turn').textContent = `Turn ${S.turn}`;
  const turnWay = $('#dir');
  turnWay.textContent = S.dir < 0 ? 'Reversed' : 'Clockwise';   // v52: words, an arrow looked like Undo / Redo
  turnWay.classList.toggle('reversed', S.dir < 0);
  turnWay.setAttribute('aria-label', S.dir < 0 ? 'Turn order: reversed. Tap for clockwise' : 'Turn order: clockwise. Tap to reverse');
  turnWay.title = S.dir < 0 ? 'Turn order: reversed' : 'Turn order: clockwise';
  drawPhases();
  renderExtras();
  paintFind();
  peekSoon();
  drawSelbar();
  const bar = $('#banner');
  if (attaching && !S.cards[attaching]) attaching = null;
  if (exiling && !S.cards[exiling]) exiling = null;
  if (arrowing && !(arrowing = arrowing.filter(arrowName)).length) arrowing = null;
  document.body.classList.toggle('targeting', !!(attaching || exiling || arrowing));
  placeAlerts();
  paintCaution();
  bar.hidden = !attaching && !exiling && !arrowing;
  if (arrowing) bar.replaceChildren(el('span', {}, `Tap what ${arrowing.length > 1 ? `the ${arrowing.length} cards point` : `${arrowName(arrowing[0])} points`} at: a card, or a player's field`),
    btn('Cancel', () => { arrowing = null; render(); }));
  if (attaching) bar.replaceChildren(el('span', {}, `Tap the card to attach ${face(S.cards[attaching]).n} to`),
    btn('Cancel', () => { attaching = null; render(); }));
  else if (exiling) bar.replaceChildren(el('span', {}, `Tap the card to exile with ${face(S.cards[exiling]).n}`),
    btn('Cancel', () => { exiling = null; render(); }));
  // v28.1: the banner and the selection bar above change the board's place, so the lines are drawn again after them.
  drawArrows();
  paintAuras();   // v60: hexproof, shroud, ward (aura.js)
  motionGo(moved);
}

/* ---------- Android back button: closes the popup, attach mode or full screen field ---------- */
let guarded = false, popping = false;
const somethingOpen = () => !$('#overlay').hidden || focus !== null || !!attaching || !!exiling || !!arrowing || picking || !$('#findbar').hidden;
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
  else if (picking) { stopPicking(); render(); }
  else if (attaching || exiling || arrowing) { attaching = null; exiling = null; arrowing = null; render(); }
  else if (!$('#findbar').hidden) closeFind();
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

/* ---------- v44: token doublers ----------
   For tokens a card makes by its own button. What is typed under + Token stays as typed. Gives [{ t: token, n }] and the cards that changed it. */
/* The tokens a card makes, when they were looked up before; null means: ask first (CardDB.tokensFor). LOOKED: answers of this session, a rough one (offline) for a minute. */
const LOOKED = new Map();
const tokensAt = o => { const x = LOOKED.get(o); return x && x.till > Date.now() ? x.list : CardDB.tokensNow(o); };
async function lookTokens(o) { const { list, approximate } = await CardDB.tokensFor(o); LOOKED.set(o, { list, till: approximate ? Date.now() + 60000 : Infinity }); }
/* At once (v47), or { need: the card whose tokens have to be looked up first }. */
/* from: the card (oracle id) whose own button makes the token. Its "those tokens plus an additional Thopter" is what the button is for, so it does not add
   another one. A card that also creates that token itself (Jolene, the Plunder Queen) keeps its bonus. */
const createsItself = (o, nm) => (CardDB.info(o)?.f || []).some((_, i) => (CardDB.textOf(o, i) || '').split('\n').some(l => !/\binstead\b/i.test(l) && new RegExp(`\\bcreates?\\b.*\\b${nm}\\b.*\\btokens?\\b`, 'i').test(l)));
function planTokens(t, field, n, from = null) {
  dropFx();
  let list = [{ t, n }];
  const why = [], lost = [], rules = liveRules('tt').filter(([r, p]) => (r.s === 'a' || sideOf(p) === field)
    && !(from && p.o === from && r.nm && !r.as && r.nm.toLowerCase() === t.n.toLowerCase() && !createsItself(from, r.nm)));
  const fits = (r, x) => !r.w || (r.w === 'creature' || r.w === 'artifact' ? new RegExp(r.w, 'i').test((x.f[0].t || '').split('—')[0]) : x.n.toLowerCase() === r.w.toLowerCase());
  let need = null;
  const named = (r, p) => {
    const all = tokensAt(p.o);
    if (!all) { need = p.o; return null; }
    const hit = all.find(x => x.n.toLowerCase() === r.nm.toLowerCase());
    if (!hit) lost.push(`${face(p).n}: add ${r.nm} by hand`);
    return hit;
  };
  for (const [r, p] of rules.filter(([r]) => r.as)) if (list.some(x => fits(r, x.t))) { const x = named(r, p); if (x) { list = list.map(y => fits(r, y.t) ? { ...y, t: x } : y); why.push(face(p).n); } }
  for (const [r, p] of rules.filter(([r]) => r.nm && !r.as)) {
    const base = list.filter(x => fits(r, x.t)).reduce((k, x) => k + x.n, 0);
    if (!base) continue;
    const x = named(r, p);
    if (x) { list.push({ t: x, n: r.many ? base : 1 }); why.push(face(p).n); }
  }
  if (need) return { need };
  for (const [r, p] of rules.filter(([r]) => r.x)) if (list.some(x => fits(r, x.t))) { list = list.map(x => fits(r, x.t) ? { ...x, n: x.n * r.x } : x); why.push(face(p).n); }
  const sum = new Map();
  for (const x of list) sum.has(x.t.o) ? sum.get(x.t.o).n += x.n : sum.set(x.t.o, { ...x });
  return { list: [...sum.values()], why: tally(why), lost };
}
async function tokenPlan(t, field, n, from = null) {
  for (let k = 0; ; k++) {
    const plan = planTokens(t, field, n, from);
    if (!plan.need) return plan;
    await lookTokens(plan.need);
  }
}
/* Used inside change(). Returns their ids. */
function tokensInner(list, field) {
  const ids = [];
  normalize();
  for (const { t, n } of list) for (let i = 0; i < n; i++) {
    const c = newCard({ o: t.o, n: t.n, faces: t.f, token: true }, field), last = S.cards[ids.at(-1)];
    c.group = newGroup();
    // The next one of the same kind goes on the stack of the last one while there is room (v47: a loop makes many).
    if (i && last && members(last.group).length < MAX_PILE) c.group = last.group; else joinPile(c);
    ids.push(c.id);
  }
  return ids;
}
const planText = list => list.map(x => `${x.n > 1 ? `${x.n} × ` : ''}${x.t.n}`).join(', ');
async function makeTokens(t, field, n, from = null) {
  const { list, why, lost } = await tokenPlan(t, field, n, from);
  change(() => {
    S.recent = [...list.map(({ t: x }) => structuredClone({ o: x.o, n: x.n, f: x.f, k: 1, c: x.c, x: x.x, s: x.s })), ...S.recent.filter(r => !list.some(x => x.t.o === r.o))].slice(0, MAX_RECENT);
    tokensInner(list, field);
  });
  toast(`${planText(list)} added to ${S.fields[field].name}${why.length ? ` (${why.join(', ')})` : ''}${lost.length ? `. ${lost.join('. ')}` : ''}`, why.length ? 3500 : undefined);
  for (const x of list) findPlainArt(x.t).then(found => { if (found && !drag) render(); });
}
/* The tokens and emblems a card makes, added straight to the field the card is on. */
function tokenMaker(c) {
  if (!CardDB.ready || c.token && !c.tcopy && !c.orig) return null;
  if (!CardDB.hasLinks) return btn('Update card data to add this card’s tokens', dataDialog);
  if (!CardDB.makesTokens(c.o)) return null;
  const qty = quantity();
  const box = el('div', { class: 'makes' }, el('h4', {}, 'Makes'), el('p', { class: 'where' }, 'Looking them up…'));
  CardDB.tokensFor(c.o).then(({ list, approximate }) => {
    if (!box.isConnected) return;
    const emblems = list.filter(t => /^Emblem\b/.test(t.f[0].t));
    const tokens = list.filter(t => !emblems.includes(t));
    const entry = (t, amount, cls) => {
      const f = t.f[0];
      const detail = cls === 'makeemblem' ? null : [t.c ? t.c.split('').join('/') : 'Colorless', f.p != null ? `${f.p}/${f.h}` : null].filter(Boolean).join(' · ');
      return el('button', { type: 'button', class: `maketoken ${cls}`, onclick: () => cls === 'maketok' ? makeTokens(t, c.field, amount(), c.o) : addFromSearch(t, c.field, amount()) },
        f.img ? el('img', { src: f.img, alt: '' }) : null,
        el('span', {}, el('b', {}, `+ ${t.n}`), detail ? el('small', {}, detail) : null, t.x ? el('small', {}, t.x) : null));
    };
    box.replaceChildren(
      ...(tokens.length ? [el('h4', {}, 'Makes tokens'), qty.node, ...tokens.map(t => entry(t, qty.value, 'maketok'))] : []),
      ...(emblems.length ? [el('h4', {}, emblems.length > 1 ? 'Makes emblems' : 'Makes an emblem'), ...emblems.map(t => entry(t, () => 1, 'makeemblem'))] : []),
      ...(!list.length ? [el('h4', {}, 'Makes'), el('p', { class: 'where' }, 'Could not load them. Use + Token or + Emblem on the field.')] : []),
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
  peekSoon();
}
let bareId = null;   // the enlarged card whose badges are hidden
function closeOverlay() { lvReset(); layerBack = null; openId = null; bareId = null; $('#overlay').style.visibility = ''; $('#overlay').hidden = true; $('#overlay').replaceChildren(); syncBack(); peekSoon(); }
let toastTimer;
function toast(msg, ms = 2200, no = false) {
  const t = $('#toast');
  t.textContent = msg; t.classList.toggle('no', no); t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
/* v54: something you asked for did not happen, and why: the same place, with an amber edge and larger text. */
function nope(msg, ms = 3000) { toast(msg, ms, true); }
/* v54: a rules check (an attack or block that the cards do not allow). It is done all the same, but said large at the top, for 6 seconds or until
   you tap it, with a ring around the cards it is about. A toast never replaces it. Take back undoes that step; when something else happened since,
   it calls `off` (only this attack or block is taken back). `still` says whether what it is about is still so: checked at every drawing. */
let CAUTION = null;
const CAUTION_MS = 6000;
function caution(msg, ids, still, off) {
  cautionOff();
  const n = $('#caution'), step = history_.at(-1)?.id;
  CAUTION = { ids: new Set(ids), still, timer: setTimeout(cautionOff, CAUTION_MS) };
  const back = btn('Take back', e => { e.stopPropagation(); cautionOff(); if (history_.at(-1)?.id === step) undo(); else off(); }, { id: 'cautionback' });
  n.replaceChildren(el('span', { class: 'cautionmark', 'aria-hidden': 'true' }, '⚠'), el('span', { class: 'cautiontext' }, msg), back);
  n.onclick = cautionOff;
  n.hidden = false;
  paintCaution();
}
function cautionOff() {
  if (CAUTION) clearTimeout(CAUTION.timer);
  CAUTION = null; $('#caution').hidden = true;
  document.querySelectorAll('#board .warnring').forEach(x => x.remove());
}
/* Every drawing makes new card nodes, so the rings go on again; the place follows the bars above the fields. */
function paintCaution() {
  if (!CAUTION) return;
  if (!CAUTION.still()) return cautionOff();
  document.querySelectorAll('#board .warnring').forEach(x => x.remove());
  document.querySelectorAll('#board .card[data-id]').forEach(n => {
    if ((tileIds(n) || [n.dataset.id]).some(id => CAUTION.ids.has(id))) (n.querySelector(':scope > .turn') || n).append(el('i', { class: 'warnring', 'aria-hidden': 'true' }));
  });
  const bottoms = [$('#board').getBoundingClientRect().top, ...['.onebar', '#steps'].map($).filter(x => x?.offsetParent).map(x => x.getBoundingClientRect().bottom)];
  $('#caution').style.top = `${Math.round(Math.max(...bottoms)) + 6}px`;
}
function dialog(title, ...content) { layerDialog(null, title, ...content); }
/* v60: title and Close stay at the top of the window that is open, only its list scrolls. */
function pinHead() {
  const d = $('#overlay .dialog');
  d.querySelector(':scope > .cancel')?.remove();
  d.prepend(el('div', { class: 'stickyhead' }, d.querySelector('h2'), btn('Close', dismiss)));
  d.classList.add('pinned');
}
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
      sendOff(targets(fieldList, type), dest);
    }, { class: dest === 'grave' ? 'danger' : 'exilebtn', disabled: n ? false : '' });
  }));
}

/* ---------- viewing a pile ---------- */
const counterChips = r => [...(r.bl ? ['Until end step'] : []), ...Object.entries(r.ct || {}).filter(([, v]) => v > 0).map(([k, v]) => `${k} ×${v}`)];
function pileView(zone, owner) {
  const pile = S.piles[zone][owner];
  const total = pileTotal(zone, owner);
  const types = CARD_TYPES.map(t => [t, pile.reduce((n, r) => n + (pileTypes(r).includes(t) ? r.count : 0), 0)]).filter(([, n]) => n);
  const groups = pileSections(zone, owner).map(([name, list]) => {
    return el('section', { class: 'pilegroup', data: { group: name || 'All' } },
      name ? el('h3', {}, `${name} (${list.reduce((n, r) => n + r.count, 0)})`) : null,
      el('div', { class: 'pilegrid' }, ...list.map(r => {
        const chips = counterChips(r);
        return el('button', { type: 'button', class: 'pilecard', data: { src: zone, i: owner, key: recKey(r) }, 'aria-label': `${r.n}, ${r.count}${chips.length ? `, ${chips.join(', ')}` : ''}`,
          onclick: () => pileCard(zone, owner, recKey(r)) },
          cardImage({ o: r.o, faces: r.faces, face: 0, pn: r.pn }), r.count > 1 ? el('span', { class: 'times' }, `×${r.count}`) : null,
          chips.length ? el('span', { class: 'pilechips' }, ...chips.map(t => el('b', {}, t))) : null);
      })));
  });
  openId = null;
  overlay('center', el('div', { class: 'pileview', role: 'dialog', 'aria-label': ZONES[zone] },
    el('div', { class: 'pilehead' }, el('h2', {}, dot(owner), `${S.fields[owner].name} · ${ZONES[zone]}`), total ? pileSortPick(() => pileView(zone, owner)) : null, btn('Close', closeOverlay)),
    el('p', { class: 'typecount' }, el('b', {}, `Total ${total}`), types.length ? ` · ${types.map(([t, n]) => `${t} ${n}`).join(' · ')}` : ''),
    total ? el('div', { class: 'pileactions' },
      zone === 'grave' ? btn('Move all to exile', () => {
        change(() => {
          for (const r of S.piles.grave[owner]) addToPile('exile', owner, r, r.count);
          S.piles.grave[owner] = [];
        });
        pileView(zone, owner);
        toast(`${total} card${total === 1 ? '' : 's'} moved to exile`);
      }, { class: 'exilebtn' }) : null,
      uses('library') ? btn('Shuffle into library', () => pileToLibrary(zone, owner), { class: 'zonebtn' }) : null,
      btn('Remove all', () => removeAllDialog(zone, owner), { class: 'removeall' })) : null,
    listMode() ? listView(pileItems(zone, owner), { text: true, win: `${zone}${owner}` })
      : el('div', { class: 'pilebody' }, ...groups, total ? null : el('p', { class: 'nocards' }, 'Empty'))));
  withToggle($('#overlay .pileview'), () => pileView(zone, owner));
}
/* v35: how a graveyard or exile window is sorted. Only the view: the pile itself stays in the order the cards arrived (z).
   Copies of one card share a record, so "newest" goes by the copy that arrived last. Remembered on this device. */
const PILE_SORT = 'battlefield-pilesort-v1';
const PILE_SORTS = [['type', 'Type'], ['new', 'Newest first'], ['old', 'Oldest first'], ['name', 'Name'], ['mv', 'Mana value']];
const pileSort = () => { try { const v = localStorage.getItem(PILE_SORT); return PILE_SORTS.some(([k]) => k === v) ? v : 'type'; } catch { return 'type'; } };
function pileSortPick(again) {
  const pick = el('select', { class: 'pilesort', 'aria-label': 'Sort by' }, ...PILE_SORTS.map(([k, label]) => el('option', { value: k }, `Sort: ${label}`)));
  pick.value = pileSort();
  pick.addEventListener('change', () => { try { localStorage.setItem(PILE_SORT, pick.value); } catch {} again(); });
  return pick;
}
const pileByName = (a, b) => a.n.localeCompare(b.n) || ctKey(a.ct).localeCompare(ctKey(b.ct));
/* [[heading or null, records]]: Type keeps the old groups (creatures, other spells, lands, each by name); the rest is one list. */
function pileSections(zone, owner) {
  const pile = S.piles[zone][owner], how = pileSort();
  if (how === 'type') return ['Creature', 'Noncreature', 'Land'].map(g => [g, pile.filter(r => pileGroup(r) === g).sort(pileByName)]).filter(([, l]) => l.length);
  const mv = r => CardDB.info(r.o)?.m ?? 0;
  const order = { new: (a, b) => (b.z || 0) - (a.z || 0), old: (a, b) => (a.z || 0) - (b.z || 0), name: pileByName, mv: (a, b) => mv(a) - mv(b) || pileByName(a, b) }[how];
  return pile.length ? [[null, [...pile].sort(order)]] : [];
}
/* Rows for the list view (v27): the same order as the grid. */
const pileItems = (zone, owner) => pileSections(zone, owner).flatMap(([, l]) => l)
  .map(r => ({ key: recKey(r), o: r.o, faces: r.faces, pn: r.pn, count: r.count, chips: counterChips(r),
    from: () => ({ src: zone, i: owner, key: recKey(r) }), open: () => pileCard(zone, owner, recKey(r)), menu: (x, y) => pileMenu(zone, owner, recKey(r), x, y) }));
/* Everything leaves the pile for hand, library or anywhere else that is not tracked here. */
function removeAllDialog(zone, owner) {
  const total = pileTotal(zone, owner);
  layerDialog(() => pileView(zone, owner), `Remove all from ${ZONES[zone].toLowerCase()}?`,
    el('p', { class: 'status' }, `All ${total} card${total === 1 ? '' : 's'} leave ${S.fields[owner].name}'s ${ZONES[zone].toLowerCase()} and go to neither pile (hand, library…). Undo brings them back.`),
    btn(`Remove all ${total}`, () => {
      change(() => { S.piles[zone][owner] = []; });
      pileView(zone, owner);
      toast(`${total} card${total === 1 ? '' : 's'} removed from ${ZONES[zone].toLowerCase()}`);
    }, { class: 'danger' }));
}
/* One card from a pile, enlarged: a second layer over the pile. */
function pileCard(zone, owner, key) {
  pileFromList = false;
  const rec = findRec(zone, owner, key);
  if (!rec) return pileView(zone, owner);
  const other = zone === 'grave' ? 'exile' : 'grave';
  const pseudo = { o: rec.o, faces: rec.faces, face: 0, pn: rec.pn };
  const chips = counterChips(rec);
  const unknown = rec.o === UNKNOWN.o;
  openId = null;
  overlay('preview', el('div', { class: 'view' },
    el('div', { class: 'pilebig' }, cardImage(pseudo, true), rec.count > 1 ? el('span', { class: 'times' }, `×${rec.count}`) : null,
      chips.length ? el('span', { class: 'pilechips' }, ...chips.map(t => el('b', {}, t))) : null),
    el('div', { class: 'panel' },
      el('h2', {}, face(pseudo).n),
      el('p', { class: 'where' }, S.fields[owner].name),
      el('p', { class: 'now' }, `In ${ZONES[zone].toLowerCase()}: ${rec.count}`),
      unknown ? btn('Identify…', () => identifyPile(zone, owner, key), { class: 'add' }) : btn('Return to field', () => returnDialog(zone, owner, key), { class: 'add' }),
      btn(`Move to ${ZONES[other].toLowerCase()}`, () => movePile(zone, owner, key, other), { class: other === 'exile' ? 'exilebtn' : '' }),
      unknown ? null : btn('Counters', () => pileCounters(zone, owner, key), { class: 'counterbtn' }),
      unknown ? null : btn('Add copy', () => pileCopyDialog(zone, owner, key)),
      ...(uses('library') && !unknown ? [['hand', 'To hand'], ['top', 'To library top'], ['bottom', 'To library bottom']].map(([dest, label]) =>
        btn(label, () => pileToZone(zone, owner, key, dest), { class: 'zonebtn' })) : []),
      textPanel(rec.o, 0),
      btn('Remove', () => removeFromPile(zone, owner, key)),
      el('small', { class: 'hint' }, 'Remove: it goes to neither pile (hand, library…).'),
      btn('Close', dismiss, { class: 'cancel' }))),
    () => pileView(zone, owner));
}
/* A face-down card that died unseen: say what it was once it is known. One card at a time. */
function identifyPile(zone, owner, key) {
  openSearch(owner, false, false, { title: 'What was it?', skip: () => pileCard(zone, owner, key), onPick: entry => {
    change(() => { takeFromPile(zone, owner, key, 1); addToPile(zone, owner, { o: entry.o, n: entry.n, faces: entry.f }, 1); });
    toast(`Identified: ${entry.n}`);
    afterMove(zone, owner, key);
  } });
}
/* How many, with an All button; starts at `start`. */
function howMany(max, start = 1) {
  const q = quantity();
  const input = q.node.querySelector('input');
  input.max = max; input.value = Math.min(max, Math.max(1, start));
  const clamp = () => Math.min(max, q.value());
  q.node.addEventListener('click', () => { input.value = clamp(); });
  q.node.append(btn('All', e => { e.stopPropagation(); input.value = max; }));
  return { node: q.node, value: () => Math.min(max, Math.max(1, Math.floor(Number(input.value)) || 1)), input };
}
let pileFromList = false;   // a move chosen in the list view's menu goes back to the pile window, not the card
function afterMove(zone, owner, key) {
  if (pileFromList) { pileFromList = false; return pileView(zone, owner); }
  if (findRec(zone, owner, key)) pileCard(zone, owner, key);
  else pileView(zone, owner);
}
/* Fields to send a card to, the owner's first. */
const fieldChoices = (owner, pick) => el('div', { class: 'fieldpick' },
  ...[...new Set([owner, ...Array(S.players).keys()])].map(i =>
    el('button', { type: 'button', data: { field: i }, onclick: () => pick(i) }, dot(i), S.fields[i].name, i === owner ? ' (owner)' : null)));
function returnDialog(zone, owner, key) {
  const rec = findRec(zone, owner, key);
  const many = rec.count > 1 ? howMany(rec.count) : null;
  layerDialog(() => pileCard(zone, owner, key), `Return ${rec.n}`,
    many?.node, el('p', { class: 'status' }, 'To which field?'),
    fieldChoices(owner, i => {
      const amount = many ? many.value() : 1;
      const ids = [];
      change(() => {
        for (let k = 0; k < amount; k++) {
          const c = newCard({ o: rec.o, n: rec.n, faces: rec.faces, token: false, pn: rec.pn }, i);
          c.owner = owner; c.group = newGroup(); ids.push(c.id);
          if (i === owner) { normalize(); joinPile(c); }
        }
        takeFromPile(zone, owner, key, amount);
      });
      toast(`${amount > 1 ? `${amount} × ` : ''}${rec.n} returned to ${S.fields[i].name}`);
      if (ids.length && chooserRule(S.cards[ids[0]])) askType(ids, { then: () => afterMove(zone, owner, key) });
      else afterMove(zone, owner, key);
    }));
}
function movePile(zone, owner, key, to) {
  const rec = findRec(zone, owner, key);
  const go = amount => {
    change(() => { addToPile(to, owner, rec, amount); takeFromPile(zone, owner, key, amount); });
    afterMove(zone, owner, key);
    toast(`${amount > 1 ? `${amount} × ` : ''}${rec.n} moved to ${ZONES[to].toLowerCase()}`);
  };
  if (rec.count === 1) return go(1);
  const many = howMany(rec.count);
  layerDialog(() => pileCard(zone, owner, key), `Move ${rec.n} to ${ZONES[to].toLowerCase()}`,
    many.node, btn('Move', () => go(many.value()), { class: 'add' }));
}
/* Cards that went to hand or library: they leave the pile and are not kept anywhere. */
function removeFromPile(zone, owner, key) {
  const rec = findRec(zone, owner, key);
  const go = amount => {
    change(() => takeFromPile(zone, owner, key, amount));
    afterMove(zone, owner, key);
    toast(`${amount > 1 ? `${amount} × ` : ''}${rec.n} removed from ${ZONES[zone].toLowerCase()}`);
  };
  if (rec.count === 1) return go(1);
  const many = howMany(rec.count);
  layerDialog(() => pileCard(zone, owner, key), `Remove ${rec.n}`,
    el('p', { class: 'status' }, 'They leave the pile and go to neither pile (hand, library…).'),
    many.node, btn('Remove', () => go(many.value()), { class: 'add' }));
}
/* Counters on cards in a pile, e.g. a card exiled with a time counter. Cards with different counters
   are separate entries; changing counters on some of a stack splits those cards off. */
function pileCounters(zone, owner, key, n = 1) {
  const rec = findRec(zone, owner, key);
  if (!rec) return pileView(zone, owner);
  const many = rec.count > 1 ? howMany(rec.count, n) : null;
  let known = [];
  try { known = JSON.parse(localStorage.getItem(NAMES_STORE)) || []; } catch {}
  const apply = fn => () => {
    const amount = many ? many.value() : 1;
    let next = key;
    change(() => {
      const r = findRec(zone, owner, key);
      const ct = { ...(r.ct || {}) };
      fn(ct);
      for (const k of Object.keys(ct)) if (!(ct[k] > 0)) delete ct[k];
      const newKey = `${r.o}|${ctKey(ct)}`;
      if (newKey === key) return;
      takeFromPile(zone, owner, key, amount);
      const dest = findRec(zone, owner, newKey);
      if (dest) dest.count += amount;
      else S.piles[zone][owner].push({ o: r.o, n: r.n, faces: r.faces, count: amount, z: r.z, ...(Object.keys(ct).length ? { ct } : {}), ...(r.pn ? { pn: r.pn } : {}) });
      next = newKey;
    });
    pileCounters(zone, owner, next, amount);
  };
  const bump = (name, d) => apply(ct => { ct[name] = (ct[name] || 0) + d; });
  const row = (label, name) => el('div', { class: 'stepper' }, el('span', {}, label),
    btn('−', bump(name, -1), { 'aria-label': `${label} minus one` }), el('output', {}, String(rec.ct?.[name] || 0)),
    btn('+', bump(name, 1), { 'aria-label': `${label} plus one` }));
  const fixed = ['+1/+1', '◆', CHARGE];
  const names = Object.keys(rec.ct || {}).filter(k => !fixed.includes(k)).sort();
  const input = el('input', { type: 'text', maxlength: 14, placeholder: 'e.g. Time', 'aria-label': 'Custom counter name' });
  const addNamed = name => {
    name = name.trim();
    if (name.toLowerCase() === 'charge') name = CHARGE;
    if (!name || name === '__proto__') return;
    try { localStorage.setItem(NAMES_STORE, JSON.stringify([name, ...known.filter(k => k !== name)].slice(0, 12))); } catch {}
    bump(name, 1)();
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') addNamed(input.value); });
  const unused = known.filter(k => !names.includes(k) && !fixed.includes(k) && k.toLowerCase() !== 'charge');
  layerDialog(() => pileCard(zone, owner, key), `Counters: ${rec.n}`,
    many ? el('p', { class: 'status' }, 'Apply to how many of these cards?') : null, many?.node,
    row('+1/+1 counters', '+1/+1'), row('Generic ◆', '◆'), row('⚡ Charge', CHARGE),
    ...names.map(name => row(name, name)),
    el('div', { class: 'newcounter' }, input, btn('Add custom', () => addNamed(input.value))),
    unused.length ? el('div', { class: 'chips' }, ...unused.map(k => btn(k, () => addNamed(k)))) : null,
    el('small', { class: 'hint' }, 'Counters are lost when a card changes zone, as in the rules.'),
    btn('Done', () => pileCard(zone, owner, key), { class: 'add' }));
}
/* Copies are new cards on the field; the pile keeps its count. */
function pileCopyDialog(zone, owner, key) {
  const rec = findRec(zone, owner, key);
  const o = rec.o;
  const printed = (artOf(o) || rec.faces)[0];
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
        const c = newCard({ o: rec.o, n: rec.n, faces: rec.faces, token: asToken, pn: rec.pn }, target);
        c.tcopy = asToken;
        if (power !== '' || tough !== '') c.base = { p: power === '' ? null : power, h: tough === '' ? null : tough };
        c.group = newGroup(); normalize(); joinPile(c);
      }
    });
    pileCard(zone, owner, key);
    toast(`${amount} ${asToken ? 'token ' : ''}cop${amount > 1 ? 'ies' : 'y'} added to ${S.fields[target].name}`);
  };
  layerDialog(() => pileCard(zone, owner, key), `Copy ${rec.n}`, qty.node,
    el('p', { class: 'status' }, 'Onto which field?'), choices,
    el('div', { class: 'custom' }, el('span', {}, 'Custom P/T'), p, el('b', {}, '/'), h),
    btn('Add copy', () => add(false), { class: 'add' }), btn('Add token copy', () => add(true), { class: 'add' }));
}

/* ---------- reset ---------- */
function resetDialog() {
  const keep = el('input', { type: 'checkbox' });
  const extra = resetExtras();
  openId = null;
  let first = S.first < S.players ? S.first : 0;
  const order = el('div', { class: 'fieldpick firstpick' }, ...Array.from({ length: S.players }, (_, i) =>
    btn('', () => { first = i; mark(); }, { data: { first: i } })));
  const mark = () => [...order.children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === first)));
  [...order.children].forEach((b, i) => b.append(dot(i), S.fields[i].name));
  mark();
  overlay('center', el('div', { class: 'dialog', role: 'dialog', 'aria-label': 'Reset game' },
    el('h2', {}, 'Reset game?'),
    el('p', { class: 'status' }, 'Clears every field, graveyard and exile pile, life and counters, the log and recent tokens. This cannot be undone.'),
    el('h4', {}, 'Who goes first?'), order,
    el('label', { class: 'check' }, keep, 'Keep commanders'),
    ...extra.nodes,
    el('div', { class: 'confirmrow' }, btn('Cancel', closeOverlay), btn('Confirm', () => {
      extra.before();
      const kept = keep.checked ? Object.values(S.cards).filter(c => c.commander) : [];
      motionReset();
      S.cards = {};
      for (const c of kept) { sendHome(c); c.tax = 0; S.cards[c.id] = c; }
      S.piles = emptyPiles(); S.monarch = null; S.log = []; S.recent = [];
      S.turn = 1; S.first = first; S.active = first; S.dir = 1; S.had = []; S.seq = 0; S.done = {};
      S.out = {}; S.extra = []; delete S.norm; delete S.xt; S.fields.forEach(f => { delete f.alive; });
      clearNotices(); closeFind();
      history_.length = 0; redo_.length = 0;
      S.ack = {}; S.mute = {}; S.shown = {}; S.heard = {}; delete S.gate;
      extra.after();
      attaching = null; exiling = null; arrowing = null; focus = null; stopPicking();
      closeOverlay(); commit(); render();
      toast(`New game: ${S.fields[first].name} goes first`);
    }, { class: 'danger' }))));
}

/* What other cards currently hand to this one, each effect with the colour it wears on the badge. */
function fxPanel(c) {
  const e = fxOf(c);
  const keys = fxKeys(e);
  const exempt = legendExempt(c);
  const showExempt = exempt.length && legendType(c) && !c.nonleg && twins(c).some(legendary);
  const lost = [...lostKw(c)], taken = [...e.lk];
  if (!keys.length && !showExempt && !lost.length && !taken.length && !e.off.length) return null;
  const swatch = k => { const i = el('i', { class: 'swatch' }); i.style.background = fxColor(k); return i; };
  return el('div', { class: 'fxlist' }, keys.length || showExempt ? el('h4', {}, '✦ Effects') : null,
    ...keys.map(k => el('p', {}, swatch(k), el('b', {}, fxLabel(k, e)), ': ',
      (k === 'ability' ? e.q.map(x => `“${x.t}” (${x.from})`) : k === 'no abilities' ? [e.la] : k !== 'pt' ? tally(e.kw.get(k)) : e.pt.length ? tally(e.pt.map(x => `${x.from} ${signed(x.p)}/${signed(x.h)}`)) : [e.sb.from]).join(', '))),
    e.sb && e.pt.length ? el('p', {}, el('b', {}, `Base ${e.sb.p}/${e.sb.h}`), `: ${e.sb.from}`) : null,
    lost.length ? el('p', {}, el('b', {}, 'Lost for now'), `: ${lost.map(cap).join(', ')}`) : null,
    ...taken.map(([k, from]) => el('p', {}, el('b', {}, `Can't have ${k}`), `: ${from}`)),
    ...e.off.map(x => el('p', { class: 'where' }, `Not active: ${x.text} (${x.from})`)),
    showExempt ? el('p', {}, el('b', {}, 'Legend rule off'), `: ${tally(exempt).join(', ')}`) : null);
}
/* Cards that make a token copy of a creature (Helm of the Host, Kiki-Jiki, Splinter Twin): the button copies the right creature. */
const copyRule = c => c.fd || waiting(c) ? null : rulesOf(c).find(r => r.k === 'cp') || null;
const copyOpts = (r, qty, nonleg) => ({ made: true, amount: qty.value(), keepCounters: false, p: '', h: '', asToken: true, nonleg: nonleg ?? !!r.nl, haste: !!r.hs, note: r.hs ? ' (it gains haste)' : '' });
function copyPanel(c) {
  const r = copyRule(c);
  if (!r) return null;
  const qty = quantity();
  if (r.t === 'host') {
    const host = c.host && S.cards[c.host];
    return el('div', { class: 'makes' }, el('h4', {}, 'Copies'),
      ...(host ? [qty.node, btn(`Token copy of ${face(host).n}`, () => copyCards(host.id, copyOpts(r, qty)), { class: 'add tokencopy' })]
        : [el('p', { class: 'where' }, 'Attach it to a creature to copy that creature.')]));
  }
  return el('div', { class: 'makes' }, el('h4', {}, 'Copies'), btn('Token copy of a creature…', () => copyPicker(c.id, r), { class: 'add tokencopy' }));
}
/* Pick which creature to copy: any field, quantity, and whether the copy is not legendary. Identical creatures are listed once. */
function copyPicker(srcId, r) {
  const src = S.cards[srcId];
  if (!src) return;
  const qty = quantity();
  const pick = el('select', { 'aria-label': 'Copy a creature from which field' },
    ...Array.from({ length: S.players }, (_, i) => el('option', { value: i }, S.fields[i].name)));
  pick.value = String(src.field);
  const nl = el('input', { type: 'checkbox' });
  nl.checked = !!r.nl;
  const list = el('div', { class: 'copylist' });
  const fill = () => {
    const seen = new Map();
    for (const x of Object.values(S.cards).filter(x => x.field === Number(pick.value) && inPlay(x) && !isEmblem(x) && isCreature(x))
      .sort((a, b) => face(a).n.localeCompare(face(b).n))) {
      const k = identity(x);
      if (!seen.has(k)) seen.set(k, { c: x, n: 0 });
      seen.get(k).n++;
    }
    list.replaceChildren(...(seen.size ? [...seen.values()].map(({ c, n }) =>
      btn(`${face(c).n} · ${currentPT(c)}${n > 1 ? ` ×${n}` : ''}`, () => { closeOverlay(); copyCards(c.id, copyOpts(r, qty, nl.checked)); }, { class: 'copyrow' }))
      : [el('p', { class: 'where' }, 'No creatures on that field.')]));
  };
  pick.addEventListener('change', fill);
  fill();
  layerDialog(() => showCard(srcId), `Token copy: ${face(src).n}`, pick, qty.node,
    el('label', { class: 'check' }, nl, 'Not a legendary'),
    el('small', { class: 'hint' }, r.hs ? 'The copy gains haste.' : null), list);
}
function godPanel(c) {
  const g = godRule(c);
  if (!g || waiting(c)) return null;
  const have = devotion(c.field, g.c);
  const names = g.c.split('').map(k => ({ W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' })[k]).join(' and ');
  return el('p', { class: 'devotion' }, `Devotion to ${names}: ${have} of ${g.n}. `, el('b', {}, have >= g.n ? 'It is a creature.' : 'Not a creature.'));
}
/* Reminder ticks, and what this card is holding in exile. */
function trackPanel(c, solid) {
  if (waiting(c)) return null;
  const flags = flagsOf(c), auto = autoFlags(c);
  const tick = (key, label) => {
    const box = el('input', { type: 'checkbox' });
    box.checked = flags[key];
    box.addEventListener('change', () => {
      change(() => {
        const next = { ...flagsOf(S.cards[c.id]), [key]: box.checked };
        S.cards[c.id].flag = Object.keys(PHASES).every(k => next[k] === auto[k]) ? null : next;
      });
      showCard(c.id);
    });
    return el('label', { class: 'check' }, box, label);
  };
  return el('div', { class: 'track' },
    el('div', { class: 'remind' }, el('h4', {}, 'Remind me'), ...Object.entries(PHASES).map(([k, [, label]]) => tick(k, label))),
    c.holds.length ? el('p', { class: 'where' }, `Exiled until this leaves: ${c.holds.map(h => `${h.n} (${S.fields[h.owner].name})`).join(', ')}`) : null,
    solid && !c.phased ? btn('Exile with this…', () => { exiling = c.id; attaching = null; closeOverlay(); render(); }, { class: 'exilebtn' }) : null);
}
/* Station: tap one of your untapped creatures, put charge counters on the Spacecraft equal to its power. One Undo step each time. */
function stationDialog(id) {
  const c = S.cards[id], r = c && stationRule(c);
  if (!r) return c ? showCard(id) : closeOverlay();
  const have = chargeOf(c);
  const power = x => { const v = currentPT(x).split('/')[0]; return num(v) ? Math.max(0, Number(v)) : null; };
  const groups = new Map();
  for (const x of Object.values(S.cards)) {
    if (x.field !== c.field || x.id === id || x.tapped || x.fd || !inPlay(x) || isEmblem(x) || !isCreature(x)) continue;
    const k = identity(x);
    if (!groups.has(k)) groups.set(k, { c: x, n: 0 });
    groups.get(k).n++;
  }
  const add = (n, tapId) => {
    change(() => {
      if (tapId) S.cards[tapId].tapped = true;
      const s = S.cards[id];
      s.custom = { ...s.custom, [CHARGE]: (s.custom[CHARGE] || 0) + n };
    }, 'Station');
    const total = chargeOf(S.cards[id]);
    toast(`${tapId ? `${face(S.cards[tapId]).n} tapped: ` : ''}+${n} charge, ${total}${r.n ? ` of ${r.n}` : ''}${r.n && total >= r.n ? '. It is an artifact creature now' : ''}`, 3000);
    stationDialog(id);
  };
  const rows = [...groups.values()].sort((a, b) => (power(b.c) ?? -1) - (power(a.c) ?? -1) || face(a.c).n.localeCompare(face(b.c).n)).map(({ c: x, n }) => {
    const pw = power(x);
    return btn(`${face(x).n} · power ${pw ?? currentPT(x).split('/')[0]}${n > 1 ? ` ×${n}` : ''}`,
      () => pw === null ? nope('Its power is not a number. Use the box below.') : add(pw, x.id), { class: 'copyrow', data: { power: pw ?? '' } });
  });
  const by = el('input', { type: 'number', min: 1, max: 99, value: 1, inputmode: 'numeric', 'aria-label': 'Charge counters to add' });
  layerDialog(() => showCard(id), `Station: ${face(c).n}`,
    el('p', { class: 'status' }, `Charge ${have}${r.n ? ` of ${r.n}` : ''}. ${!r.n ? 'The threshold could not be read from the card text; counters still work by hand.'
      : stationOn(c) ? 'It is an artifact creature.' : `Becomes an artifact creature at ${r.n}.`}`),
    el('h4', {}, 'Tap a creature'),
    el('div', { class: 'copylist' }, ...(rows.length ? rows : [el('p', { class: 'where' }, 'No untapped creatures.')])),
    el('div', { class: 'amount' }, el('span', {}, 'Add by hand'), by,
      btn('Add', () => add(Math.min(99, Math.max(1, Math.floor(Number(by.value)) || 1)), null))),
    btn('Done', () => showCard(id), { class: 'add' }));
}
let moreFor = null; // the card whose "More" section the person opened
function showCard(id) {
  const c = S.cards[id];
  if (!c) return closeOverlay();
  openId = id;
  const redo = fn => () => { fn(); showCard(id); };
  const attached = kids(id);
  const host = c.host && S.cards[c.host];
  const idle = waiting(c);
  const emblem = isEmblem(c);
  const solid = !idle && !emblem; // emblems are not permanents: they cannot be tapped, destroyed or attached
  const phasedByHost = !!host && host.phased;
  const loyalty = loyaltyOf(c), lk = loyKind(c);
  let loyBy = null;
  if (lk) {
    const amount = el('input', { type: 'number', min: 1, max: 99, value: 2, inputmode: 'numeric', 'aria-label': 'Custom amount' });
    const n = () => Math.min(99, Math.max(1, Math.floor(Number(amount.value)) || 1));
    loyBy = el('div', { class: 'loybox' },
      el('div', { class: 'stepper' }, el('span', {}, lk),
        btn('−', redo(() => bumpLoyalty(id, -1)), { 'aria-label': `${lk} minus one` }),
        el('output', { class: loyalty !== null && loyalty <= 0 ? 'zero' : '' }, loyalty === null ? '–' : String(loyalty)),
        btn('+', redo(() => bumpLoyalty(id, 1)), { 'aria-label': `${lk} plus one` })),
      el('div', { class: 'amount' }, el('span', {}, 'By'), btn('−', redo(() => bumpLoyalty(id, -n())), { 'aria-label': 'Subtract amount' }), amount,
        btn('+', redo(() => bumpLoyalty(id, n())), { 'aria-label': 'Add amount' })),
      loyalty !== null && loyalty <= 0 ? el('small', { class: 'warn' }, `${lk} is 0: this goes to the graveyard.`) : null);
  }
  // The "not a legendary" box stays while it is ticked, so it can be unticked again.
  let legBox = null;
  if (solid && !c.fd && legendType(c) && (c.nonleg || twins(c).length)) {
    const tick = el('input', { type: 'checkbox' });
    tick.checked = !!c.nonleg;
    tick.addEventListener('change', () => { change(() => { S.cards[id].nonleg = tick.checked; }); showCard(id); });
    legBox = el('div', { class: 'legbox' },
      legends().has(id) ? el('p', { class: 'warn' }, 'Legend rule: you control another legendary permanent with this name.') : null,
      el('label', { class: 'check' }, tick, 'Not a legendary'),
      legends().has(id) ? btn('Keep this one', () => { closeOverlay(); keepLegend(id); }, { class: 'danger' }) : null);
  }
  // Counters: +1/+1 stays in reach, everything else is behind More…
  const counterRow = solid ? el('div', { class: 'ctrrow' }, el('span', {}, '+1/+1'),
    btn('−', redo(() => change(() => { S.cards[id].counters -= 1; })), { 'aria-label': '+1/+1 counters minus one' }),
    el('output', {}, String(c.counters)),
    btn('+', redo(() => change(() => { S.cards[id].counters += 1; })), { 'aria-label': '+1/+1 counters plus one' }),
    btn('More…', () => counterDialog({ id }), { class: 'counterbtn small' })) : null;
  const sr = solid ? stationRule(c) : null;
  const stationRow = sr ? el('div', { class: 'stationbox' },
    el('div', { class: 'ctrrow' }, el('span', {}, '⚡ Charge'),
      btn('−', redo(() => change(() => { const s = S.cards[id]; s.custom = { ...s.custom, [CHARGE]: Math.max(0, (s.custom[CHARGE] || 0) - 1) }; if (!s.custom[CHARGE]) delete s.custom[CHARGE]; })), { 'aria-label': 'Charge counters minus one' }),
      el('output', {}, `${chargeOf(c)}${sr.n ? `/${sr.n}` : ''}`),
      btn('+', redo(() => change(() => { const s = S.cards[id]; s.custom = { ...s.custom, [CHARGE]: (s.custom[CHARGE] || 0) + 1 }; })), { 'aria-label': 'Charge counters plus one' })),
    face(c).p != null ? el('small', { class: 'where' }, sr.n ? (stationOn(c) ? 'An artifact creature now.' : `Not a creature until ${sr.n} charge counters.`) : 'Threshold not found in the card text.') : null,
    c.phased ? null : btn('Station…', () => stationDialog(id), { class: 'add stationbtn' })) : null;
  const cr = solid ? chooserRule(c) : null;
  const typeRow = cr ? el('div', { class: 'typerow' },
    el('span', {}, cr.ty === 'cr' ? 'Chosen creature type' : cr.ty === 'co' ? 'Chosen color' : cr.ty === 'bl' ? 'Chosen land type' : 'Chosen card type', el('b', {}, c.ctype || 'not set')),
    btn(cr.ty === 'co' ? 'Choose color…' : 'Choose type…', () => askType([id], { then: () => showCard(id) }))) : null;
  const flagsNow = idle ? NO_FLAGS : flagsOf(c);
  const moreKids = [trackPanel(c, solid),
    solid ? btn(c.notes.length ? `Notes (${c.notes.length})…` : 'Add note…', () => noteDialog([id], () => showCard(id)), { class: 'notebtn' }) : null,
    solid && !c.fd ? btn('Turn face down', redo(() => change(() => faceDown(S.cards[id])))) : null,
    solid && !c.fd ? btn('Becomes…', () => becomeDialog(id), { class: 'becomesbtn' }) : null,
    canType(c) ? btn('Types…', () => typesDialog(id, () => showCard(id)), { class: 'typesbtn' }) : null,
    c.fd ? null : btn('Choose printing…', () => printingDialog(c.o, () => showCard(id))),
    idle ? null : btn('Draw line…', () => { closeOverlay(); startArrow([id]); }),
    uses('stack') && !idle && !c.fd ? btn('Ability to stack', () => { closeOverlay(); abilityToStack([id]); }) : null,
    solid && (hasPT(c) || isCreature(c) || c.setpt) ? btn('Set base P/T…', () => baseDialog(id)) : null,
    c.commander || emblem ? null : btn('Attach to…', () => { attaching = id; exiling = null; closeOverlay(); render(); }),
    host ? btn('Detach', redo(() => detach(id))) : null].filter(Boolean);
  const more = moreKids.length ? el('details', { class: 'more morebox', ...(moreFor === id || flagKeys(flagsNow).length || c.holds.length || c.setpt ? { open: '' } : {}) },
    el('summary', {}, 'More', chevron()), el('div', { class: 'moregrid' }, ...moreKids)) : null;
  more?.addEventListener('toggle', () => { moreFor = more.open ? id : (moreFor === id ? null : moreFor); });
  const panel = el('div', { class: 'panel' },
    el('h2', {}, shownName(face(c)), face(c).pn ? el('small', { class: 'realname' }, face(c).n) : null),
    el('p', { class: 'where' }, `${S.fields[c.field].name}${host ? ` · attached to ${face(host).n}` : ''}`),
    (ptShown(c) || hasPT(c) || isCreature(c)) && !stationOff(c) ? el('p', { class: 'now' }, `Now ${currentPT(c)}`,
      btn('Why?', () => whyDialog(id), { class: 'whybtn', 'aria-label': 'Why this number?' }),
      c.counters ? el('small', {}, ` includes ${Math.abs(c.counters)} ${c.counters > 0 ? '+1/+1' : '-1/-1'} counter(s)`) : null,
      fxOf(c).pt.length ? el('small', {}, ` includes ${signed(fxOf(c).pt.reduce((n, x) => n + x.p, 0))}/${signed(fxOf(c).pt.reduce((n, x) => n + x.h, 0))} from other cards`) : null) : null,
    ...(fxOf(c).own || []).map(t => el('p', { class: 'where' }, `Counted ${t}`)),
    c.orig ? el('p', { class: 'where' }, `${c.orig.tk ? 'Now' : 'Copying'} ${copiedName(c)}. Really ${realName(c)}; it changes back ${c.cu === 'e' ? 'at end of turn' : c.cu != null && S.fields[c.cu] ? `when ${S.fields[c.cu].name}'s next turn starts` : 'when it leaves the field'}.`) : null,
    solid && !c.fd ? typePanel(c) : null,
    c.eb && !c.fd ? el('p', { class: 'where bentline' }, ownIs(c, 'Land') ? 'Earthbent: a 0/0 creature with haste that is still a land. When it dies or is exiled, it comes back tapped, as a plain land.'
      : 'Earthbent: a 0/0 creature with haste, besides what it is. When it dies or is exiled, it comes back tapped, as the plain card.') : null,
    ...(solid && !c.fd ? keptPanel(c) : []),
    ...(solid && !c.fd ? copyRules(c).map(how => btn(copyLabel(how.r), () => becomeDialog(id, how), { class: 'add becomebtn' })) : []),
    c.orig ? btn(c.orig.tk ? 'Change back' : 'Stop copying', redo(() => change(() => stopCopy(S.cards[id])))) : null,
    godPanel(c),
    c.fd ? el('p', { class: 'where' }, 'Face down: a 2/2 with no name, colour, types or abilities. Turn it face up when it is revealed.') : null,
    isOut(c) ? el('p', { class: 'where' }, `${S.fields[isIn(c.field) ? c.owner : c.field].name} is ${S.out[isIn(c.field) ? c.owner : c.field] === 'dead' ? 'out of the game' : 'away'}: treated as if it is not there.`) : null,
    canTakeBack(c) ? btn(`Take back to ${S.fields[c.owner].name}'s field`, () => { closeOverlay(); takeBack(id); }, { class: 'add takeback' }) : null,
    byItselfRow(c),
    c.phased ? el('p', { class: 'where' }, 'Phased out: treated as if it is not there.') : null,
    fxPanel(c),
    loyBy,
    legBox,
    c.owner !== c.field ? el('p', { class: 'where' }, dot(c.owner), `Owned by ${S.fields[c.owner].name}`) : null,
    c.owner !== c.field && solid && !c.host ? (() => {
      const tick = el('input', { type: 'checkbox' }); tick.checked = !!c.back;
      tick.addEventListener('change', () => { setBack([id], tick.checked); showCard(id); });
      return el('label', { class: 'check' }, tick, 'Goes back at end of turn');
    })() : null,
    ...c.notes.map(x => el('p', { class: 'where' }, el('b', {}, `✎ ${x.t}`), x.till === undefined ? '' : ` ${until(x.till).replace('Until', 'until')}`)),
    ...c.eot.map((b, k) => b.till === 'x' ? el('div', { class: 'noterow keptboost' }, el('span', {}, el('b', {}, boostText(b)), el('small', {}, ' until removed')),
      btn('✕', redo(() => change(() => { S.cards[id].eot.splice(k, 1); }, `${face(c).n}: boost removed (${boostText(b)})`)), { 'aria-label': `Remove boost ${boostText(b)}` })) : null),
    c.commander ? el('p', { class: 'where' }, `Commander · ${idle ? 'in command zone' : 'on field'} · tax +${c.tax}`) : null,
    idle ? costLine(costNow(c.o, c.owner, c)) : null,
    c.bl ? el('p', { class: 'where' }, 'Comes back to the field at the end step.') : null,
    c.commander ? btn(idle ? 'To field' : 'To command zone', redo(() => toggleCommander(id)), idle ? { class: 'add' } : {}) : null,
    c.commander && idle && uses('stack') ? btn('To the stack', () => { closeOverlay(); castCommander(id); }, { class: 'stackbtn' }) : null,
    c.commander && commandersOf(c.owner).length < MAX_COMMANDERS ? btn('Add partner', () => openSearch(c.owner, false, true), { class: 'add' }) : null,
    counterRow,
    solid && isCreature(c) ? el('div', { class: 'noterow dmgrow' }, el('span', {}, el('b', {}, `💥 Damage ${c.dmg || 0}`), el('small', {}, ' this turn')),
      btn('−', redo(() => change(() => { const x = S.cards[id]; x.dmg = Math.max(0, (x.dmg || 0) - 1); if (!x.dmg) delete x.dtd; }, null, `dmg${id}`)), { 'aria-label': 'Less damage', disabled: c.dmg ? false : '' }),
      btn('+', redo(() => change(() => { const x = S.cards[id]; x.dmg = (x.dmg || 0) + 1; }, null, `dmg${id}`)), { 'aria-label': 'More damage' })) : null,
    stationRow,
    solid ? crewRow(c) : null,
    typeRow,
    boostable([id]).length ? btn('Boost…', () => boostDialog([id], face(c).n), { class: 'boostbtn' }) : null,
    canBend(c) ? btn('Earthbend…', () => bendDialog(id, () => showCard(id)), { class: 'bendbtn' }) : null,
    c.hid ? btn(`Turn face up (${c.hid.n})`, redo(() => change(() => showAgain(S.cards[id]))), { class: 'add' })
    : c.fd ? btn('Turn face up', () => { closeOverlay(); openSearch(c.field, false, false, { title: 'Turn face up: which card?', onPick: entry => turnFaceUp(id, entry) }); }, { class: 'add' }) : null,
    solid || c.faces.length > 1 ? el('div', { class: 'actions row3' + (solid ? ' tapphase' : '') },
      solid ? btn(c.tapped ? 'Untap' : 'Tap', redo(() => change(() => { S.cards[id].tapped = !S.cards[id].tapped; }))) : null,
      solid ? btn(c.phased ? 'Phase in' : 'Phase out', redo(() => togglePhase(id)), { class: 'phasebtn', disabled: phasedByHost ? '' : false,
        title: phasedByHost ? 'Phased out with the card it is attached to' : false }) : null,
      c.faces.length > 1 ? btn('Flip', redo(() => change(() => flipCard(S.cards[id])))) : null) : null,
    el('div', { class: `actions ${solid ? 'leave' : 'row3'}` },
      solid ? btn('Destroy', () => { closeOverlay(); identifyThen(id, () => sendOff([id], 'grave')); }, { class: 'danger' }) : null,
      solid ? btn('Sacrifice', () => { closeOverlay(); identifyThen(id, () => sendOff([id], 'sac')); }, { class: 'sacbtn' }) : null,
      solid ? btn('Exile', () => { closeOverlay(); identifyThen(id, () => change(() => removeCards([id], 'exile'))); }, { class: 'exilebtn' }) : null,
      btn('Remove', () => { closeOverlay(); change(() => removeCards([id])); })),
    solid ? el('div', { class: 'actions row3 blinks' }, ...blinkButtons([c], fn => () => { closeOverlay(); fn(); })) : null,
    solid && uses('library') ? el('div', { class: 'actions row3' }, ...[['hand', 'To hand'], ['top', 'Library top'], ['bottom', 'Library bottom']].map(([dest, label]) =>
      btn(label, () => { closeOverlay(); binDrop([id], dest); }, { class: 'zonebtn' }))) : null,
    c.fd ? null : btn('Add copy', () => copyDialog(id), { class: 'add copybtn' }),
    more,
    c.fd ? null : textPanel(c.o, c.face),
    c.fd ? null : tokenMaker(c),
    copyPanel(c),
    attached.length ? el('div', { class: 'attachlist' }, el('h4', {}, 'Attached'),
      ...attached.map(a => el('div', {}, btn(face(a).n, () => showCard(a.id), { class: 'link' }),
        btn('Detach', redo(() => detach(a.id)))))) : null,
    btn('Close', closeOverlay, { class: 'cancel' }));
  // v60: a caption above each group.
  for (const [q, text] of [['.ctrrow, .dmgrow, .stationbox, .boostbtn', 'Counters, damage and boosts'], ['.tapphase', 'Tap and phase'], ['.leave', 'Leave the battlefield'], ['.copybtn, .morebox', 'More']])
    [...panel.children].find(n => n.matches(q))?.before(el('div', { class: 'mcap' }, text));
  if (bareId !== id) bareId = null;
  const big = el('div', { class: 'big' + cardClass(c) + (bareId ? ' bare' : ''), data: { id } }, cardImage(c, true), badges(c, true), fxBadge(c), ownerDot(c), tokenBadge(c), creatureBadge(c), commanderBadge(c), markTag(c), legBadge(c), phaseTag(c));
  const bare = btn(bareId ? 'Show badges' : 'Hide badges', () => {
    bareId = bareId ? null : id;
    big.classList.toggle('bare', !!bareId);
    bare.textContent = bareId ? 'Show badges' : 'Hide badges';
    bare.setAttribute('aria-pressed', String(!!bareId));
  }, { class: 'barebtn', 'aria-pressed': String(!!bareId) });
  overlay('preview', el('div', { class: 'view' }, el('div', { class: 'bigwrap' }, big, bare), panel));
}

/* One popup for counters and P/T, used for a single card ({ id }) or every creature on a field ({ field }). */
function counterDialog(target) {
  const whole = target.id === undefined;
  const list = () => target.ids ? target.ids.map(id => S.cards[id]).filter(Boolean)
    : whole ? Object.values(S.cards).filter(c => c.field === target.field && inPlay(c) && isCreature(c))
    : [S.cards[target.id]].filter(Boolean);
  const cards = list();
  if (!cards.length) { closeOverlay(); return whole && !target.ids ? nope('No creatures on that field.') : undefined; }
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
  const names = [...new Set(cards.flatMap(c => Object.keys(c.custom)))].filter(k => k.toLowerCase() !== 'charge').sort();
  const input = el('input', { type: 'text', maxlength: 14, placeholder: 'e.g. Shield', 'aria-label': 'Custom counter name' });
  const addNamed = name => {
    name = name.trim();
    if (name.toLowerCase() === 'charge') name = CHARGE;
    if (!name || name === '__proto__') return;
    try { localStorage.setItem(NAMES_STORE, JSON.stringify([name, ...known.filter(k => k !== name)].slice(0, 12))); } catch {}
    again(bump(name, 1))();
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') addNamed(input.value); });
  const unused = known.filter(k => !names.includes(k) && k.toLowerCase() !== 'charge');
  const c = cards[0];
  const title = target.ids ? `Counters: ${cards.length} selected card${cards.length > 1 ? 's' : ''}` : whole ? `Counters: all creatures, ${S.fields[target.field].name}` : `Counters: ${face(c).n}`;
  const note = whole ? `Each tap changes all ${cards.length} ${target.ids ? 'selected card' : 'creature'}${cards.length > 1 ? 's' : ''}.`
    : hasPT(c) || isCreature(c) ? `Now ${currentPT(c)}` : '';
  openId = null;
  overlay('center', el('div', { class: 'dialog', role: 'dialog', 'aria-label': 'Counters' },
    el('h2', {}, title), el('p', { class: 'status' }, note),
    field('+1/+1 counters', 'counters'), field('Power', 'dp'), field('Toughness', 'dt'), field('Generic', 'generic', true),
    row('⚡ Charge', shared(x => have(x, CHARGE), String), bump(CHARGE, -1), bump(CHARGE, 1)),
    ...names.map(name => row(name, shared(x => have(x, name), String), bump(name, -1), bump(name, 1))),
    el('div', { class: 'newcounter' }, input, btn('Add custom', () => addNamed(input.value))),
    unused.length ? el('div', { class: 'chips' }, ...unused.map(k => btn(k, () => addNamed(k)))) : null,
    btn('Done', () => whole ? closeOverlay() : showCard(target.id), { class: 'add' })));
}

/* One card in a list of search results. */
function searchRow(h, tokenMode, pick) {
  const f = h.f[0];
  const colors = [...'WUBRG'].filter(k => h.c?.includes(k)).join('/') || 'Colorless';
  const detail = [tokenMode === 'emblem' ? null : colors,
    !tokenMode && h.m !== undefined ? `MV ${h.m}` : null,
    f.p != null ? `${f.p}/${f.h}` : null, f.t].filter(Boolean).join(' · ');
  const node = el('button', { type: 'button', role: 'option', onclick: () => pick(h) },
    tokenMode && f.img ? el('img', { src: f.img, alt: '', loading: 'lazy' }) : null,
    el('span', {}, el('b', {}, h.n), CardDB.viaName(h) ? el('small', { class: 'via' }, `Printed as ${CardDB.viaName(h)}`) : null,
      el('small', {}, detail), h.x ? el('small', { class: 'rules' }, h.x) : null));
  node.peek = knowFace(artOf(h.o)?.[0] || f, h.o);
  return el('li', {}, node);
}
function openSearch(field, tokenMode, commander = false, opts = {}) {
  if (!CardDB.ready) return dataDialog();
  const list = el('ul', { class: 'results', role: 'listbox' });
  const emblemMode = tokenMode === 'emblem';
  const input = el('input', { type: 'search', placeholder: emblemMode ? 'Emblem, e.g. elspeth' : tokenMode ? 'Token name, e.g. soldier' : 'Card name', autocomplete: 'off',
    autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go', 'aria-label': 'Search' });
  let hits = [], timer, toStack = false;
  const filters = { type: '', subtype: '', mv: '', colors: [], multi: false, exact: false };
  const qty = quantity();
  const pick = h => {
    if (opts.onPick) { closeOverlay(); return opts.onPick(h); }
    if (toStack) { closeOverlay(); return addToStack(h, field); }
    const n = commander ? 1 : qty.value(); closeOverlay(); addFromSearch(h, field, n, commander);
  };
  const LIMIT = tokenMode ? 60 : 40;
  const run = () => {
    hits = CardDB.search(input.value, tokenMode, LIMIT, filters);
    const row = h => searchRow(h, tokenMode, pick);
    list.replaceChildren(...hits.map(row));
    // Before anything is typed, the token search offers this game's recent tokens.
    if (tokenMode === true && !opts.onPick && !input.value.trim() && !CardDB.filtering(filters) && S.recent.length) {
      list.append(el('li', { class: 'none' }, 'Recent this game'), ...S.recent.map(row));
    }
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
      toggle('Multi', 'Multicolor', () => (filters.multi = !filters.multi)),
      toggle('Exact', 'Only the selected colors', () => (filters.exact = !filters.exact))),
    !tokenMode && !CardDB.hasValues ? btn('Update card data to filter by mana value', dataDialog) : null);
  const showFilters = btn('Filters', () => { panel.hidden = !panel.hidden; if (!panel.hidden) input.blur(); }, { class: 'filterbtn' });
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 120); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(timer); run(); if (hits[0]) pick(hits[0]); } });
  // Face down: for a permanent nobody can see, such as an opponent's morph. It is turned face up when revealed.
  const faceDown = !tokenMode && !commander && !opts.onPick
    ? btn('Face down', () => { const n = qty.value(); closeOverlay(); addFaceDown(field, n); }, { class: 'fdbtn' }) : null;
  // With the stack in use a card can be cast instead of put on the field.
  const cast = !tokenMode && !commander && !opts.onPick && uses('stack')
    ? btn('To the stack', () => { toStack = !toStack; cast.setAttribute('aria-pressed', String(toStack)); qty.node.hidden = toStack; input.focus(); }, { class: 'toggle caststack', 'aria-pressed': 'false' }) : null;
  overlay('top', el('div', { class: 'search' },
    el('div', { class: 'searchhead' }, el('strong', {}, opts.title ?? `${commander ? 'Commander' : emblemMode ? 'Emblem' : tokenMode ? 'Token' : 'Card'} → ${S.fields[field].name}`),
      el('span', { class: 'searchbtns' }, cast, faceDown, emblemMode ? null : showFilters,
        opts.skip ? btn('Skip', () => { closeOverlay(); opts.skip(); }) : null),
      btn(opts.back ? 'Back' : 'Close', opts.back || closeOverlay)),
    input, commander || opts.onPick ? null : qty.node, emblemMode ? null : panel, list));
  if (opts.query) input.value = opts.query;
  if (tokenMode || opts.query) run(); // emblems are all listed, and recent tokens, until you type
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
    normalize(); persist(); render();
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
    el('label', { class: 'file' }, 'Or load a downloaded Default Cards or Oracle Cards file', file),
    CardDB.ready && !CardDB.current ? el('small', { class: 'hint' }, CardDB.hasRules
      ? CardDB.schemaNow >= 25 ? 'Update from Scryfall so “can’t be blocked” counts as a keyword, on the card itself and when another card gives it (new in version 53).'
      : CardDB.schemaNow >= 24 ? 'Update from Scryfall so card types that other cards give or change count: Toph, the First Metalbender, Arcane Adaptation, Blood Moon, Urborg, March of the Machines, Song of the Dryads (new in version 52).'
      : CardDB.schemaNow >= 23 ? 'Update from Scryfall so Umbris, Fear Manifest and Cosmogoyf count the cards in exile (new in version 50).'
      : CardDB.schemaNow >= 22 ? 'Update from Scryfall so Taskmaster, Artisan of Forms, Cryptoplasm and other cards that become a copy keep what their text says (new in version 48).'
      : CardDB.schemaNow >= 21 ? 'Update from Scryfall so cards make their tokens by themselves as they enter or die, the hand shows what spells cost now, and prevented damage and protection count in combat (new in version 47).'
      : CardDB.schemaNow >= 19 ? 'Update from Scryfall so cards enter tapped and with their counters, doublers and “exile it instead” count, and cards make their tokens by themselves (new in versions 44 to 47).'
      : CardDB.schemaNow >= 18 ? 'Update from Scryfall so reminders come only on the turns they trigger and only when what they ask for is met (“if you gained life this turn”), and so draw step and main phase triggers have reminders too (new in version 43).'
      : CardDB.schemaNow >= 17 ? 'Update from Scryfall so combat damage is doubled by cards like Mjölnir, Furnace of Rath and Gratuitous Violence, and Wound Reflection and Archfiend of Despair can be applied in the End step (new in version 42).'
      : CardDB.schemaNow >= 16 ? 'Update from Scryfall so bonuses that last “as long as it’s not attacking or blocking” (The Muckslinger Gang) and Auras like Tahngarth’s Rage and Spectral Cloak check each creature (new in version 30).'
      : CardDB.schemaNow >= 15 ? 'Update from Scryfall so cards imported by a printed name, such as “Shadowbringers”, show as that printing on the field (new in version 26).'
      : CardDB.schemaNow >= 14 ? 'Update from Scryfall so deck lists and search know the names printed on special printings, such as “Shadowbringers” for Dovin’s Veto, and show those cards as printed (new in versions 25 and 26).'
      : CardDB.schemaNow >= 13 ? 'Update from Scryfall to see each card’s rules text on the enlarged card, and so Untap all can skip cards that say they don’t untap (new in version 19).'
      : 'Update from Scryfall to read card text, graveyard bonuses (Anger), conditions, “for each” counting, power filters, lost and given abilities, attack and combat damage reminders, and whose upkeep it is.'
      : 'Update from Scryfall to turn on automatic effects, devotion, upkeep and end step flags, ward, Station, counting bonuses and chosen-type cards, and emblem lists.') : null,
    keepPanel(), matchedPanel(), creditPanel(),
    el('small', { class: 'hint' }, 'Unofficial fan content, not approved or endorsed by Wizards of the Coast. Card data and pictures from Scryfall.'),
    el('small', { class: 'hint' }, `App version ${VERSION}`));
  job.show();
}
/* Names matched by hand in deck lists (v25), each with ✕ to forget it. */
function matchedPanel(open = false) {
  const list = CardDB.matchedNames();
  if (!list.length) return null;
  const box = el('details', { class: 'more matched', ...(open ? { open: '' } : {}) }, el('summary', {}, `Names you matched by hand (${list.length})`),
    ...list.map(x => el('div', { class: 'noterow' }, el('span', {}, `${x.n} → ${x.card || 'a card not in this list'}`),
      btn('✕', () => { CardDB.forgetName(x.key); box.replaceWith(matchedPanel(true) || ''); toast(`${x.n} forgotten`); }, { 'aria-label': `Forget ${x.n}` }))));
  return box;
}

/* Chrome may clear a site's data when the device runs low on space, unless it agreed to keep it. It decides by itself, without asking. */
async function keepData() {
  try { return await navigator.storage.persisted() || await navigator.storage.persist(); } catch { return null; }
}
function keepPanel() {
  const line = el('p', { class: 'where', id: 'keepdata' }, 'Checking storage…');
  const show = ok => line.replaceChildren(...(ok ? [el('b', {}, 'Protected. '), 'Android will not clear the game and card list to free up space.']
    : ok === null ? ['This browser cannot say whether the saved data is protected.']
    : [el('b', {}, 'Not protected. '), 'Chrome did not agree to keep the data, so Android may clear it when space runs very low. Installing the app to the Home screen helps. ',
      btn('Ask again', () => keepData().then(show))]));
  keepData().then(show);
  return line;
}

/* ---------- becomes a copy of another card ----------
   The card stays the same card (owner, counters, attachments); c.orig holds what it really is until it leaves the field.
   v48: some cards keep part of themselves (cards.js becomesOf, rule bc): c.ex is what the copy has besides what it copies (see face()), and c.cu how
   long it lasts: 'e' until end of turn, a player's number until that player's next turn, nothing until it copies again (passTurn ends the others).
   v49: a card can also become a token (Treasure, Food, Elk) by hand. That works the same way; c.orig.tk only says so, for the words on screen. */
function uncopy(c) {
  if (!c.orig) return;
  const at = c.fd && c.hid ? c.hid : c;   // face down meanwhile: what lies under it changes back
  delete at.ex;
  const { tk, ...real } = c.orig;
  Object.assign(at, real);
  delete c.cu; delete c.orig;
}
function stopCopy(c) { uncopy(c); if (!c.host && c.section !== 'Commander') c.section = naturalSection(c); }
const faceName = x => x.faces?.[x.face]?.n || x.n;
const realName = c => faceName(c.orig);
// The name of what it copies, also when it kept its own name.
const copiedName = c => c.ex?.n && c.ex.n === realName(c) ? faceName(c) : face(c).n;
const ownName = how => CardDB.info(how.o)?.f?.[how.fi]?.n || CardDB.info(how.o)?.n || '';
/* The copy abilities a card has now: [{ r: rule, o, fi: the card it is from }]. Its own, the kept ones, and while it is a copy that kept none (Taskmaster) those of
   the real card, so that a wrong pick can be put right. */
function copyRules(c) {
  if (c.fd || noAbilities().has(c.id)) return [];
  const of = (o, fi, kept) => CardDB.rulesFor(o, fi).filter(r => r.k === 'bc' && (!kept || r.ka)).map(r => ({ r, o, fi }));
  const list = [...of(c.o, c.face), ...(c.ex?.keep || []).filter(k => k.o !== c.o || k.fi !== c.face).flatMap(k => of(k.o, k.fi, true))];
  return list.length || !c.orig || c.orig.tk ? list : of(c.orig.o, c.orig.face);
}
/* What a copy of s has besides the copied card: what s itself has that way, then what this card's own ability says. Null for nothing. */
function exOf(s, how) {
  const b = s.ex || {}, r = how?.r || {}, ex = {};
  const n = r.nm ? ownName(how) : b.n, ty = [...(b.ty || []), ...(r.lg || r.cr ? [{ ...(r.lg ? { lg: 1 } : {}), ...(r.cr ? { cr: 1, su: r.su } : {}), ...(r.ad ? { ad: 1 } : {}) }] : [])];
  const pt = r.p != null ? r : b, kw = [...new Set([...(b.kw || []), ...(r.kw || [])])];
  const keep = [...(b.keep || []), ...(r.ab ? [{ o: how.o, fi: how.fi }] : [])].filter((k, i, all) => all.findIndex(x => x.o === k.o && x.fi === k.fi) === i);
  if (n) ex.n = n;
  if (ty.length) ex.ty = ty;
  if (pt.p != null) { ex.p = pt.p; ex.h = pt.h; }
  if (kw.length) ex.kw = kw;
  if (keep.length) ex.keep = keep;
  return Object.keys(ex).length ? structuredClone(ex) : null;
}
/* src: a card's id, or the record of a card in a graveyard or in exile. how: one of copyRules(), or nothing for a plain copy made by hand.
   token: the entry of the token list that src is, when it becomes a token. */
function becomeCopy(id, src, how = null, token = null) {
  change(() => {
    const c = S.cards[id], s = typeof src === 'string' ? S.cards[src] : src;
    if (!c || !s) return;
    c.orig ??= structuredClone({ o: c.o, n: c.n, faces: c.faces, face: c.face, base: c.base, ctype: c.ctype, ...(c.ex ? { ex: c.ex } : {}) });
    delete c.orig.tk;
    if (token) { c.orig.tk = 1; keepRecent(token); }
    const ex = exOf(s, how);
    delete c.ex; delete c.cu;
    Object.assign(c, { o: s.o, n: s.n, faces: structuredClone(s.faces), face: s.face || 0, base: how?.r.p != null ? null : structuredClone(s.base ?? null), ctype: null, loy: null, ...(ex ? { ex } : {}) });
    if (how?.r.un) c.cu = how.r.un === 'e' ? 'e' : sideOf(c);
    if (!c.host && c.section !== 'Commander') c.section = naturalSection(c);
  });
}
/* The line a copy kept, as printed ("Heroic — Whenever …, except it has this ability."). Vesuvan Doppelganger gives it in quotes. */
function keptText(k) {
  const line = (CardDB.textOf(k.o, k.fi) || '').replace(/ ?\([^)]*\)/g, '').split('\n').find(l => /\bthis ability\b/i.test(l)) || '';
  return (line.match(/"([^"]*\bthis ability\b[^"]*)"/i)?.[1] || line).trim();
}
/* For the box beside the large preview and for the enlarged card: { n: the real name, also: kept abilities, is: what else it keeps }, or null. */
function keptOf(c) {
  if (!c.ex || c.fd) return null;
  const { keep = [], n, ty, p, h, kw } = c.ex, also = keep.map(keptText).filter(Boolean);
  const is = also.length ? '' : [ty ? face(c).t : null, p != null ? `${p}/${h}` : null, kw?.join(', ')].filter(Boolean).join(' · ');
  return { n: c.orig ? realName(c) : n || (keep[0] ? ownName(keep[0]) : ''), also, is };
}
const keptPanel = c => { const k = keptOf(c); return !k ? [] : [...k.also.map(t => el('p', { class: 'where alsohas' }, el('b', {}, 'Also has: '), t)), k.is ? el('p', { class: 'where alsohas' }, el('b', {}, 'Keeps: '), k.is) : null]; };
/* What an ability can copy, in words: "a creature", "an artifact, enchantment or land". */
function copyWhat(r) {
  const list = r.tb ? [r.tb] : (r.ty || ['permanent']).map(x => x.toLowerCase());
  const words = list.length > 1 ? `${list.slice(0, -1).join(', ')} or ${list.at(-1)}` : list[0];
  return `${/^[aeiou]/i.test(words) ? 'an' : 'a'} ${words}${r.b ? '' : ' card'}`;
}
const copyLabel = r => `Copy ${copyWhat(r)}…`;
/* The button in a reminder list, for a reminder about becoming a copy (Taskmaster in Main 1, Cryptoplasm in the upkeep). */
function copyRow(x, back) {
  const c = S.cards[x.ids[0]];
  if (!c || !/\bbecomes? a copy of\b/i.test(x.text) || !ownBoard(c.field)) return null;
  const how = copyRules(c)[0];
  return how ? el('div', { class: 'lossrow copypick' }, el('span', {}, ''), btn(copyLabel(how.r), () => becomeDialog(c.id, how, back), { class: 'boostbtn' })) : null;
}
/* The cards an ability can copy, by place: [{ k, label, list: [{ n, side, src }] }]. Without `how`: creatures on every field. */
function copyPlaces(me, how) {
  const r = how?.r || { b: 1, s: 'a', ty: ['Creature'] }, out = [];
  const line = f => r.ty?.length === 1 && r.ty[0] === 'Creature' ? '' : ` · ${(f.t || '').split('//')[0].split('—')[0].trim()}`;
  if (r.b) for (let i = 0; i < S.players; i++) {
    const seen = new Map();
    for (const x of Object.values(S.cards)) {
      if (x.id === me.id || x.fd || x.field !== i || !inPlay(x) || isEmblem(x)) continue;
      if (r.ty && !r.ty.some(t => is(x, t)) || r.na && isAura(x) || r.tb && !hasTribe(x, r.tb.toLowerCase())) continue;
      if (r.s === 'y' && sideOf(x) !== sideOf(me) || r.s === 'o' && allies(sideOf(x), sideOf(me))) continue;
      if (r.ct && !x.counters && !x.generic && !customList(x).length && !loyaltyOf(x)) continue;
      if (!seen.has(identity(x))) seen.set(identity(x), x);
    }
    out.push({ k: String(i), label: S.fields[i].name, list: [...seen.values()].map(x => ({ n: `${face(x).n}${hasPT(x) || isCreature(x) ? ` · ${currentPT(x)}` : line(face(x))}`, src: x.id })) });
  }
  const fits = f => (!r.ty || r.ty.some(t => new RegExp(`\\b${t}\\b`).test((f.t || '').split('//')[0].split('—')[0]))) && !(r.na && /\bAura\b/.test(f.t || ''));
  for (const [zone, on, word] of [['grave', r.gy, 'graveyard'], ['exile', r.x, 'exile']]) if (on) for (let i = 0; i < S.players; i++) {
    if (on === 'y' && i !== sideOf(me) || on === 'o' && allies(i, sideOf(me)) || !isIn(i)) continue;
    const list = S.piles[zone][i].filter(x => x.o !== UNKNOWN.o && x.faces?.[0] && fits(x.faces[0]));
    if (list.length) out.push({ k: `${zone}${i}`, label: `${S.fields[i].name}'s ${word}`, list: list.map(x => ({ n: `${x.faces[0].n}${x.faces[0].p != null ? ` · ${x.faces[0].p}/${x.faces[0].h}` : line(x.faces[0])}`, src: { o: x.o, n: x.n, faces: x.faces, face: 0 } })) });
  }
  return out;
}
function becomeDialog(id, how = null, back = () => showCard(id)) {
  const me = S.cards[id];
  if (!me) return;
  const places = copyPlaces(me, how), mine = String(me.field);
  // The own field first; when nothing there fits, the first place that has something.
  const first = how && !places.find(x => x.k === mine)?.list.length ? places.find(x => x.list.length) : null;
  const pick = el('select', { 'aria-label': 'Copy a creature from which field' }, ...places.map(x => el('option', { value: x.k }, how ? `${x.label} (${x.list.length})` : x.label)));
  if (places.length) pick.value = first?.k ?? (places.some(x => x.k === mine) ? mine : places[0].k);
  const list = el('div', { class: 'copylist' });
  const fill = () => {
    const now_ = places.find(x => x.k === pick.value);
    list.replaceChildren(...(now_?.list.length ? now_.list.sort((a, b) => a.n.localeCompare(b.n)).map(x => btn(x.n, () => {
      const was = face(S.cards[id]).n;
      becomeCopy(id, x.src, how);
      toast(`${was} is now a copy of ${copiedName(S.cards[id])}`);
      back();
    }, { class: 'copyrow' })) : [el('p', { class: 'where' }, how ? 'Nothing here that it can copy.' : 'No other creatures on that field.')]));
  };
  pick.addEventListener('change', fill);
  fill();
  const until_ = how?.r.un === 'n' ? `, and changes back when ${S.fields[sideOf(me)].name}'s next turn starts` : how?.r.un === 'e' ? ', and changes back at end of turn' : ', and changes back when it leaves the field';
  const hint = el('small', { class: 'hint' }, `It keeps its counters and attachments${until_}.${how ? ' Costs and targets are yours to check.' : ''}`);
  if (how) return layerDialog(back, `${face(me).n} becomes a copy of…`, places.length ? pick : null, list, hint);
  // By hand (v49): a copy of a creature, or a token.
  const copy = el('div', { class: 'becomepart' }, places.length ? pick : null, list), token = tokenPart(id, back);
  const show = part => {
    copy.hidden = part !== copy; token.hidden = part !== token;
    for (const [b, x] of [[ofBtn, copy], [tokBtn, token]]) { b.classList.toggle('on', x === part); b.setAttribute('aria-pressed', String(x === part)); }
    if (part === token) token.querySelector('input').focus();
  };
  const ofBtn = btn('Copy of', () => show(copy), { id: 'becomecopy' }), tokBtn = btn('Token', () => show(token), { id: 'becometoken' });
  layerDialog(back, `${face(me).n} becomes…`, el('div', { class: 'diepick becomepick' }, ofBtn, tokBtn), copy, token, hint);
  $('#overlay .dialog').classList.add('becomes');
  show(copy);
}
/* The token half of that window: a search, and before anything is typed the tokens used in this game. */
function tokenPart(id, back) {
  const LIMIT = 60, list = el('ul', { class: 'results', role: 'listbox' });
  const input = el('input', { type: 'search', placeholder: 'Token name, e.g. treasure', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go', 'aria-label': 'Search for a token' });
  let hits = [], timer;
  const pick = h => {
    const was = face(S.cards[id]).n;
    becomeCopy(id, { o: h.o, n: h.n, faces: h.f, face: 0 }, null, h);
    toast(`${was} is now ${copiedName(S.cards[id])}`);
    findPlainArt(h).then(found => { if (found && !drag) render(); });
    back();
  };
  const none = text => el('li', { class: 'none' }, text);
  const run = () => {
    const typed = input.value.trim();
    hits = typed ? CardDB.search(typed, true, LIMIT) : S.recent;
    list.replaceChildren(...(!typed && hits.length ? [none('Recent this game')] : []), ...hits.map(h => searchRow(h, true, pick)),
      ...(!hits.length ? [none(typed ? 'No match. Try fewer letters.' : 'Type the name of a token.')] : hits.length === LIMIT ? [none(`Showing the first ${LIMIT}. Type more to narrow.`)] : []));
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 120); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(timer); run(); if (input.value.trim() && hits[0]) pick(hits[0]); } });
  run();
  return el('div', { class: 'becomepart becometokens' }, input, list);
}

/* ---------- Types… by hand (v52) ----------
   For what the app does not read: "becomes an artifact in addition to its other types until end of turn" (Karn, Silver Golem). c.types = [{ t: card types,
   b: subtypes, ad (added) or all / rc / rl (instead), till: 'x' until removed, else until end of turn, at: when }]; see typesNow. It stays behind when the card leaves
   the field, and a copy does not take it over. Its size is Set base P/T…. */
const canType = c => !!c && c.field < S.players && ownBoard(c.field) && !c.fd && !isEmblem(c) && !waiting(c);
const HAND_TYPES = ['Artifact', 'Creature', 'Enchantment', 'Land', 'Planeswalker'];
const newestTime = () => S.nextId++;   // later than everything on the field
function typesDialog(id, back = null) {
  const c = S.cards[id];
  if (!canType(c)) return;
  const t = new Set(), b = new Set();
  let how = 'add';
  const toggle = (set, x, node) => { set.has(x) ? set.delete(x) : set.add(x); node.setAttribute('aria-pressed', String(set.has(x))); paint(); };
  const chip = (set, x) => { const n = btn(x, () => toggle(set, x, n), { class: 'typechip toggle', 'aria-pressed': String(set.has(x)), data: { type: x } }); return n; };
  const kinds = el('div', { class: 'chips' }, ...HAND_TYPES.map(x => chip(t, x)));
  const picked = el('div', { class: 'chips typepicked' }), results = el('div', { class: 'chips typeres' });
  const all = [...CardDB.creatureTypes(), ...CardDB.BASIC_LANDS, 'Clue', 'Equipment', 'Food', 'Treasure', 'Vehicle', 'Aura', 'Shrine'].filter((x, i, l) => l.indexOf(x) === i);
  const input = el('input', { type: 'search', placeholder: 'Search creature types and other subtypes', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'done', 'aria-label': 'Search types' });
  const near = [...typeCounts(c.field).keys()].slice(0, 8);
  const fill = () => {
    const q = input.value.trim().toLowerCase();
    const list = !q ? near : [...all.filter(x => x.toLowerCase().startsWith(q)), ...all.filter(x => !x.toLowerCase().startsWith(q) && x.toLowerCase().includes(q))].slice(0, 30);
    results.replaceChildren(...list.filter(x => !b.has(x)).map(x => btn(x, () => { b.add(x); input.value = ''; fill(); paint(); }, { class: 'typechip', data: { type: x } })),
      ...(q && !list.length ? [el('p', { class: 'where' }, 'No such type.')] : []));
  };
  const what = () => {
    const x = { ...(t.size ? { t: HAND_TYPES.filter(k => t.has(k)) } : {}), ...(b.size ? { b: [...b] } : {}) };
    if (how === 'add') return { ...x, ad: 1 };
    if (t.size) return { ...x, all: 1 };
    const kind = new Set([...b].map(CardDB.subtypeKind));
    return { ...x, ...(kind.has('Creature') ? { rc: 1 } : {}), ...(kind.has('Land') ? { rl: 1 } : {}), ...(!kind.has('Creature') && !kind.has('Land') ? { ad: 1 } : {}) };
  };
  const span = el('select', { 'aria-label': 'How long it lasts' }, el('option', { value: '' }, 'Until end of turn'), el('option', { value: 'x' }, 'Until removed'));
  const says = el('p', { class: 'status', id: 'typessay' });
  const go = btn('Apply', () => {
    if (!t.size && !b.size) return;
    const x = { ...what(), till: span.value || 'e' }, name = face(S.cards[id]).n, text = typeText({ from: '', tc: x }).replace(' ()', '');
    change(() => { const k = S.cards[id]; k.types = [...(k.types || []), { ...x, at: newestTime() }]; k.group = newGroup(); dropFx(); joinPile(k); }, `${name}: ${text}${x.till === 'x' ? '' : ' until end of turn'}`);
    toast(`${name}: ${text}`);
    back ? back() : closeOverlay();
  }, { class: 'add', id: 'typesgo' });
  const add = btn('Add', () => set('add'), { id: 'typesadd' }), instead = btn('Replace', () => set('replace'), { id: 'typesreplace' });
  const set = x => { how = x; paint(); };
  const paint = () => {
    for (const [n, k] of [[add, 'add'], [instead, 'replace']]) { n.classList.toggle('on', how === k); n.setAttribute('aria-pressed', String(how === k)); }
    picked.replaceChildren(...[...b].map(x => btn(`${x} ✕`, () => { b.delete(x); fill(); paint(); }, { class: 'typechip toggle', 'aria-pressed': 'true', 'aria-label': `${x}: take away`, data: { type: x } })));
    picked.hidden = !b.size;
    says.textContent = t.size || b.size ? typeText({ from: '', tc: what() }).replace(' ()', '') : 'Pick one or more types.';
    go.disabled = !t.size && !b.size;
  };
  input.addEventListener('input', fill);
  input.addEventListener('keydown', e => { if (e.key !== 'Enter') return; e.preventDefault(); const first = results.querySelector('button'); if (input.value.trim() && first) first.click(); });
  fill(); paint();
  layerDialog(back, `Types: ${face(c).n}`, el('p', { class: 'where' }, `Now ${face(c).t || 'no type'}`),
    el('div', { class: 'diepick typeshow' }, add, instead), el('h4', {}, 'Card types'), kinds, el('h4', {}, 'Creature types and other subtypes'), picked, input, results,
    el('label', { class: 'span' }, 'Lasts', span), says, go,
    el('small', { class: 'hint' }, 'Replace with a card type takes away every other type; with only a creature type, just the other creature types. Its size is under Set base P/T.'));
}

/* ---------- "becomes N/N" by hand ---------- */
function baseDialog(id) {
  const c = S.cards[id];
  if (!c) return;
  const input = (label, v) => el('input', { type: 'number', min: 0, max: 999, value: v ?? '', inputmode: 'numeric', 'aria-label': label });
  const p = input('Base power', c.setpt?.p), h = input('Base toughness', c.setpt?.h);
  const set = () => {
    if (p.value === '' || h.value === '') return nope('Fill in both numbers.');
    const next = { p: String(Math.trunc(Number(p.value))), h: String(Math.trunc(Number(h.value))) };
    change(() => { const x = S.cards[id]; x.setpt = { ...next, t: S.nextId++ }; });
    showCard(id);
  };
  layerDialog(() => showCard(id), `Base P/T: ${face(c).n}`,
    el('div', { class: 'custom' }, el('span', {}, 'Becomes'), p, el('b', {}, '/'), h),
    el('small', { class: 'hint' }, 'Counters and bonuses still apply on top. It stays until you clear it or the card leaves the field.'),
    btn('Set', set, { class: 'add' }),
    c.setpt ? btn('Clear', () => { change(() => { S.cards[id].setpt = null; }); showCard(id); }) : null);
}

/* ---------- "Why this number?" ---------- */
function whyDialog(id) {
  const c = S.cards[id];
  if (!c) return;
  const e = fxOf(c), rows = [];
  const row = (label, value) => rows.push(el('li', {}, el('span', {}, label), el('b', {}, value)));
  const set = setterOf(c);
  if (set) row(set === c.setpt ? 'Base, set by hand' : `Base, set by ${set.from}`, `${set.p}/${set.h}`);
  else if (c.base) row('Base, custom (copy)', `${baseP(c) ?? '–'}/${baseH(c) ?? '–'}`);
  else if (e.set) row('Base, counted by the card', `${liveP(c)}/${liveH(c)}`);
  else row(c.fd ? 'Face-down card' : 'Printed', `${face(c).p ?? '–'}/${face(c).h ?? '–'}`);
  if (c.counters) row(`${Math.abs(c.counters)} ${c.counters > 0 ? '+1/+1' : '-1/-1'} counter${Math.abs(c.counters) > 1 ? 's' : ''}`, `${signed(c.counters)}/${signed(c.counters)}`);
  if (c.dp || c.dt) row('Changed by hand (mod)', `${signed(c.dp)}/${signed(c.dt)}`);
  for (const x of e.pt) row(x.from, `${signed(x.p)}/${signed(x.h)}`);
  for (const t of e.own || []) { const [value, what] = t.split(': '); if (!t.startsWith('P/T =')) row(what, value); }
  layerDialog(() => showCard(id), `Why ${currentPT(c)}?`,
    el('p', { class: 'status' }, face(c).n),
    el('ul', { class: 'why' }, ...rows, el('li', { class: 'total' }, el('span', {}, 'Now'), el('b', {}, currentPT(c)))),
    e.off.length ? el('h4', {}, 'Not active now') : null,
    e.off.length ? el('ul', { class: 'why off' }, ...e.off.map(x => el('li', {}, el('span', {}, `${x.from}: needs “${x.why.replace(/~/g, x.from.replace(' (graveyard)', ''))}”`), el('b', {}, x.text)))) : null);
}

/* ---------- alerts: enter and dies abilities ----------
   Read from the rules of whatever is on the battlefield at that moment. They only remind; nothing is applied. */
function alertFor(event, subjects) {
  if (!subjects.length || !EV) return;
  dropFx();
  const live = Object.values(S.cards).filter(p => p.field < S.players && inPlay(p) && !p.fd), once = new Set();
  for (const t of subjects) {
    if (!t || isEmblem(t) || t.field >= S.players || t.phased || isOut(t)) continue;
    for (const p of live) {
      for (const r of rulesOf(p)) {
        if (r.k !== 'ev' || r.e !== event) continue;
        const own = !!r.self && p.id === t.id;
        const seen = own ? 'yes' : watches(r, p, t, event);
        if (!seen) continue;
        let act = r.act && seen === 'yes' && !r.q && mayAct(r.act) ? r.act : null, open = false;
        // v47: "if you attacked this turn, create …": surely not met: nothing at all. The app cannot tell: an alert to check.
        if (r.nd && seen === 'yes') { const met = event === 'd' ? null : testNeed(r, p).ok; if (met === false) continue; if (met === null) { act = null; open = true; } }
        const one = r.ob && `${p.id}|${JSON.stringify(r)}`, more = one && once.has(one);   // "one or more": once for all of them
        if (one) once.add(one);
        // Tokens always come by themselves (v47), other effects after "Always do it".
        if (act && (act.t || byItself.has(p.o)) && ownBoard(sideOf(p))) { if (!more) queueAct({ id: p.id, o: p.o, n: face(p).n, side: sideOf(p), act }, causeOf(t.id)); continue; }
        const key = `${event}|${own ? 'own' : 'sees'}|${p.field}|${sideOf(p)}|${face(p).n}`;
        let a = EV.alerts.get(key);
        if (!a) EV.alerts.set(key, a = { event, own, field: p.field, at: sideOf(p), name: face(p).n, from: new Set(), subjects: new Map(), check: false });
        a.from.add(p.id);
        a.subjects.set(t.id, face(t).n);
        if (act) { a.act = act; a.o = p.o; a.times = (a.times || 0) + (more ? 0 : 1); a.by = sideOf(p); if (causeOf(t.id).length) a.chain = causeOf(t.id); }
        if (r.q || seen === 'maybe' || open) a.check = true;
      }
    }
  }
}
/* Does this ability see that card? 'maybe': its size is not certain (a *, or it enters with counters that are added by hand). */
function watches(r, p, t, event) {
  let maybe = false;
  for (const w of r.ws || []) {
    const unsure = w.pt && (sizeOf(t, w.pt[0]) === null || event === 'e' && printedRules(t).some(x => x.k === 'ec'));
    if (unsure ? reaches({ ...w, pt: undefined }, p, t) : reaches(w, p, t)) { if (!unsure) return 'yes'; maybe = true; }
  }
  return maybe ? 'maybe' : null;
}
const alertDied = subjects => alertFor('d', subjects);
const alertEntered = ids => alertFor('e', ids.map(id => S.cards[id]));
/* ---------- v44: as a card enters ----------
   Tapped or untapped, the counters it enters with, a Saga's first lore counter, a planeswalker's loyalty when something doubles it, the monarch.
   Only the first time a card is on the battlefield (c.came is not set yet), so a card that changes hands gets nothing again. Cards entering together do
   not change each other. Used inside change(), before the alerts. */
function asTheyEnter(ids) {
  const fresh = new Set(ids), list = ids.map(id => S.cards[id]).filter(c => c && c.field < S.players && !c.fd && !isEmblem(c));
  if (!list.length) return;
  dropFx();
  const more = [];
  for (const c of list) {
    if (entersTapped(c, fresh)) c.tapped = true;
    if (EV.asis.has(c.id)) continue;
    const with_ = rulesOf(c).filter(r => r.k === 'ew').map(r => [r.c, r.n, true]);
    if (lastChapter(c)) with_.push(['lore', 1, false]);
    if (loyKind(c) === 'Loyalty' && c.loy === null && startLoy(c)) { const n = countersPut(c, 'loyalty', startLoy(c), true, fresh); if (n !== startLoy(c)) c.loy = n; }
    for (const [name, n, ef] of with_) putCounters(c, name, countersPut(c, name, n, ef, fresh));
    if (with_.length) more.push(c);
    if (rulesOf(c).some(r => r.k === 'em')) S.monarch = sideOf(c);
  }
  dropFx();
  // They no longer match the stack they were put on; alike ones that came together stay together.
  more.forEach(c => { c.group = newGroup(); });
  restack(more.map(c => c.id));
}
/* "Enters tapped", its own or because of another card. "Unless …" and "If …": only when the app can tell; else it comes in untapped, as before v44. */
function entersTapped(c, fresh) {
  let tapped = rulesOf(c).some(r => r.k === 'et' && (!r.nd || testNeed(r, c).ok === !r.un));
  for (const [r, p] of liveRules('ea')) {
    if (fresh.has(p.id) || !holds(r, p) || !r.ws.some(w => reaches(w, p, c))) continue;
    if (r.un) return false;   // its controller may let this one count last
    tapped = true;
  }
  return tapped;
}
/* How many counters really go on a card when n are put there: "that many plus one" first, then "twice that many". ef: an effect puts them (Doubling
   Season asks for that). skip: cards that enter at the same time. Counters put on by hand are not changed. */
function countersPut(c, name, n, ef = true, skip = null) {
  let plus = 0, times = 1, half = false;
  for (const [r, p] of liveRules('cx')) {
    if (skip?.has(p.id) || r.ef && !ef || r.c && r.c !== name.toLowerCase() || r.by && (r.by === 'y' ? sideOf(p) !== sideOf(c) : allies(sideOf(p), sideOf(c))) || !reaches(r.w, p, c)) continue;
    if (r.a) plus += r.a; else if (r.half) half = true; else times *= r.x;
  }
  n = (n + plus) * times;
  return half ? Math.floor(n / 2) : n;
}
function putCounters(c, name, n) {
  if (!n) return;
  if (name === '+1/+1') c.counters += n;
  else if (name === '-1/-1') c.counters -= n;
  else { const k = Object.keys(c.custom).find(x => x.toLowerCase() === name.toLowerCase()) || cap(name); c.custom = { ...c.custom, [k]: (c.custom[k] || 0) + n }; }
}
/* Cards that came onto the battlefield during the change. A change of controller makes a card sick again, but does not "enter". */
function arrivals(prev) {
  const out = [];
  for (const c of Object.values(S.cards)) {
    if (waiting(c)) continue;
    const was = prev.cards[c.id];
    const cameIn = !EV.in.has(c.id) && (!was || was.commander && was.section === 'Commander' && !was.onField || EV.home.has(c.id));   // home: a commander that was blinked
    if (cameIn) { EV.in.add(c.id); out.push(c.id); delete c.bl; if (c.came === undefined) EV.first.push(c.id); }
    if (cameIn || was && was.field !== c.field) { c.arr = !EV.settled?.has(c.id); c.atk = false; c.blk = null; delete c.atap; }
    if (cameIn) { c.dmg = 0; delete c.dtd; }
    if (cameIn && !isEmblem(c)) { c.came = S.seq; addDid(sideOf(c), { v: 'came', ...cardMark(c) }); }
    if (c.field === c.owner) c.back = false;
  }
  return out;
}
function alertLines(map) {
  return [...map.values()].map(a => {
    const who = `${a.name}${a.from.size > 1 ? ` ×${a.from.size}` : ''}`;   // whose it is, is where the box stands (v46)
    const check = a.check ? ' Check its condition.' : '';
    const line = text => ({ text, act: a.act && !a.check ? a : null, at: a.at ?? a.field, name: a.name, id: [...a.from][0] });
    if (a.own) return line(`${who}: ${a.event === 'd' ? 'its “dies” ability' : 'ETB'}.${check}`);
    const names = tally([...a.subjects.values()]);
    return line(`${who} saw ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` +${names.length - 3} more` : ''} ${a.event === 'd' ? 'die' : 'enter'}.${check}`);
  });
}
/* The notice boxes: they stay a while, longer than a toast, and can be closed. v46: one for each player, over the top of that player's field
   (never below three quarters of it). They live in #alerts, a layer above the board, so a redraw leaves them alone; placeAlerts puts them in place. */
const ALERT_MS = 12000, ALERT_W = 460;
const alertBoxes = new Map();   // player → { node, rows, timer }
function closeAlerts(i) {
  const box = alertBoxes.get(i);
  if (!box) return;
  clearTimeout(box.timer); box.node.remove(); alertBoxes.delete(i);
  $('#alerts').hidden = !alertBoxes.size;
  placeAlerts();
  paintCaution();
}
/* What a turn or step change leaves standing. PlayCommander: alerts that another device just sent. */
function keepNotice(node) { return false; }
function clearNotices() {
  for (const [i, box] of [...alertBoxes]) {
    const keep = [...box.rows.children].filter(n => n.stay || keepNotice(n));
    keep.forEach(n => { n.stay = false; });
    if (keep.length) box.rows.replaceChildren(...keep); else closeAlerts(i);
  }
}
function alertBox(i) {
  let box = alertBoxes.get(i);
  if (!box) {
    const rows = el('div', { class: 'rows' });
    // A tap anywhere in it closes it, except on a button.
    const node = el('div', { class: 'alertbox', data: { field: i }, onclick: e => { if (!e.target.closest('button')) closeAlerts(i); } },
      el('b', { class: 'whose' }, dot(i), S.fields[i].name), rows, btn('✕', () => closeAlerts(i), { class: 'noticeclose', 'aria-label': `Close alerts of ${S.fields[i].name}` }));
    alertBoxes.set(i, box = { node, rows });
    $('#alerts').append(node);
    $('#alerts').hidden = false;
  }
  clearTimeout(box.timer);
  // Not while a window covers it.
  const end = () => { if ($('#overlay').hidden) closeAlerts(i); else box.timer = setTimeout(end, 4000); };
  box.timer = setTimeout(end, ALERT_MS);
  return box;
}
function addNotice(text, action, i = turnField()) {
  if (!(i >= 0 && i < S.players)) i = turnField();
  const box = alertBox(i);
  // "Open" leaves the other notices: upkeep and draw step can come together (v43).
  const node = el('div', { class: 'notice' }, el('span', {}, text),
    action ? btn(action.label, () => { node.remove(); if (action.label !== 'Open' && !action.keep || !box.rows.children.length) closeAlerts(i); else placeAlerts(); action.run(); },
      { class: action.plain || action.label === 'Open' ? 'add' : 'danger' }) : null);
  box.rows.append(node);
  placeAlerts();
  paintCaution();
  return node;
}
/* The field for a notice about these cards: theirs, or the active player's when they are on several fields (one button does them all at once). */
function noticeAt(ids) { const l = new Set(ids.map(id => S.cards[id]?.field)); return l.size === 1 ? [...l][0] : turnField(); }
/* New alerts take the place of that player's old ones. The others keep theirs. */
function showNotices(lines) {
  for (const i of new Set(lines.map(x => x.at))) closeAlerts(i);
  lines.forEach(addAlert);
  if (lines.length) persist();   // the Alerts log
}
/* An alert whose effect the app can carry out has a button for it (v45, extras.js). */
function addAlert(x) {
  logAlert(x);
  return addNotice(x.text, x.act ? { label: 'Always do it', plain: true, keep: true, run: () => alwaysDo(x.act) } : undefined, x.at);
}
function placeAlerts() {
  if (!alertBoxes.size) return;
  const board = $('#board').getBoundingClientRect();
  for (const { node } of alertBoxes.values()) node.hidden = true;
  for (const f of document.querySelectorAll('#board > .field')) {
    const i = Number(f.dataset.field);
    // With one field full screen the other players' boxes are there too, with their names.
    const list = [...alertBoxes].filter(([j]) => j === i || focus !== null).sort(([a], [b]) => (b === i) - (a === i));
    if (!list.length) continue;
    const r = f.getBoundingClientRect(), under = [f.querySelector('header'), f.querySelector(':scope > .pbar')].map(n => n ? n.getBoundingClientRect().bottom : 0);
    const mana = Math.min(r.right, ...[...f.querySelectorAll('.manatray:not(.shut) .mrow')].map(n => n.getBoundingClientRect().left));
    const low = r.top + r.height * .75, width = Math.min(ALERT_W, Math.max(170, mana - r.left - 15));
    let y = Math.max(board.top, ...under) + 5;
    for (const [j, { node }] of list) {
      if (low - y < 40) break;   // no room left, or scrolled out of sight
      node.hidden = false;
      node.classList.toggle('other', j !== i);
      Object.assign(node.style, { left: `${r.left + 8}px`, top: `${y}px`, width: `${width}px`, maxHeight: `${low - y}px` });
      y += node.offsetHeight + 5;
    }
  }
}
/* The Alerts log (v46): only "enters" and "dies" alerts, for each player their own, the last ALERTS_KEPT. S.heard[player] = { l: [newest last], n: new
   since it was opened }. Like S.mute: kept after a reload, not in Undo, emptied by Reset, never sent. */
const ALERTS_KEPT = 50;
function logAlert(x) {
  if (!ownBoard(x.at)) return;
  const h = S.heard[x.at] ||= { l: [], n: 0 };
  h.l.push({ q: S.seq, t: S.turn, a: S.active, m: x.text, c: x.id, o: x.name });
  h.l = h.l.slice(-ALERTS_KEPT);
  h.n = Math.min(h.n + 1, ALERTS_KEPT);
  paintAlertsButton(x.at);
}
function alertsButton(i) {
  if (!ownBoard(i)) return null;
  const n = S.heard[i]?.n || 0;
  return btn(el('span', {}, 'Alerts', n ? el('b', {}, ` ${n}`) : null), () => alertsDialog(i), { class: 'alertsbtn' + (n ? ' new' : ''), title: 'Its “enters” and “dies” alerts', 'aria-label': `Alerts of ${S.fields[i].name}${n ? `: ${n} new` : ''}` });
}
function paintAlertsButton(i) {
  const old = document.querySelector(`#board .field[data-field="${i}"] .alertsbtn`), now = alertsButton(i);
  if (old && now) old.replaceWith(now);
}
/* The card of a line: on the battlefield, or else in a graveyard or exile. */
function alertCard(x) {
  if (S.cards[x.c]) return () => showCard(x.c);
  for (const zone of ['grave', 'exile']) for (let i = 0; i < S.players; i++) {
    const rec = S.piles[zone][i].find(r => r.faces?.some(f => f.n === x.o));
    if (rec) return () => pileCard(zone, i, recKey(rec));
  }
  return null;
}
function alertsDialog(i) {
  const h = S.heard[i] || { l: [], n: 0 }, news = h.l.length - h.n, turns = [];
  h.l.forEach((x, k) => {
    if (turns.at(-1)?.q !== x.q) turns.push({ q: x.q, name: `Turn ${x.t} · ${S.fields[x.a].name}`, rows: [] });
    const open = alertCard(x), body = [el('span', {}, x.m, k >= news ? el('span', { class: 'newtag' }, 'New') : null)];
    turns.at(-1).rows.push(el('li', {}, open ? el('button', { type: 'button', class: 'logline', onclick: open }, ...body) : el('div', { class: 'logline' }, ...body)));
  });
  if (h.n) { h.n = 0; persist(); paintAlertsButton(i); }
  closeAlerts(i);
  dialog(`${S.fields[i].name} · Alerts`, h.l.length
    ? el('div', { class: 'log alertlog' }, ...turns.reverse().flatMap(t => [el('h4', {}, t.name), el('ol', { class: 'log' }, ...t.rows.reverse())]))
    : el('p', { class: 'where' }, 'Nothing yet. “Enters” and “dies” alerts are listed here.'),
    h.l.length ? el('small', { class: 'hint' }, `Newest first, the last ${ALERTS_KEPT}. Tap a line to open the card.`) : null);
}

/* ---------- find on board ---------- */
function findHit(c, q) {
  if (c.notes?.some(x => x.t.toLowerCase().includes(q))) return true;
  if (c.fd) return 'face-down card'.includes(q) || !!c.hid && c.hid.n.toLowerCase().includes(q);
  const f = face(c);
  if (f.n.toLowerCase().includes(q)) return true;
  const lost = new Set([...lostKw(c), ...fxOf(c).lk.keys()]);
  const words = [...printedKw(c), ...fxOf(c).kw.keys(), ...(ownHaste(c) ? ['haste'] : [])].map(k => k.toLowerCase()).filter(k => !lost.has(k));
  if (words.some(k => k.startsWith(q) || k === 'unblockable' && "can't be blocked".startsWith(q.replace(/’/g, "'")))) return true;
  const types = [...(f.t || '').toLowerCase().split(/[^a-z'-]+/).filter(Boolean), ...(c.token ? ['token'] : [])];
  if (q.split(/\s+/).every(term => types.some(t => forms(term).some(x => t.startsWith(x))))) return true;
  // A changeling is every creature type.
  return !!CardDB.info(c.o)?.cl && CardDB.creatureTypes().some(t => forms(q).includes(t.toLowerCase()));
}
function paintFind() {
  const open = !$('#findbar').hidden;
  const q = open ? $('#findinput').value.trim().toLowerCase() : '';
  const hits = new Set(q ? Object.values(S.cards).filter(c => c.field < S.players && findHit(c, q)).map(c => c.id) : []);
  document.querySelectorAll('#board .card').forEach(n => {
    const hit = (tileIds(n) || [n.dataset.id]).some(id => hits.has(id));
    n.classList.toggle('found', !!q && hit);
    n.classList.toggle('dim', !!q && !hit);
  });
  $('#findcount').textContent = q ? `${hits.size} found` : '';
}
function openFind() { $('#findbar').hidden = false; $('#findinput').value = ''; paintFind(); $('#findinput').focus(); syncBack(); }
function closeFind() { if ($('#findbar').hidden) return; $('#findbar').hidden = true; paintFind(); syncBack(); }

/* ---------- tap to enlarge, hold to drag ----------
   press.src / drag.src: a card from a hand, library or pile (strip.js) instead of cards on the field.
   A finger picks the card up as soon as the hold is over. A mouse only arms it: the card comes along once the mouse moves,
   so a slow click is still a click. */
let press = null, drag = null, swallowClick = false;
const HOLD = 150, SLOP = 10, NUDGE = 4, SLOW_TAP = 500, LONG = 500, DOUBLE_TAP = 250;

document.addEventListener('pointerdown', e => {
  if (!e.isPrimary || e.button > 0) return;
  swallowClick = false;
  const handle = e.target.closest('.handle');
  const node = handle || e.target.closest('.card, .big');
  const mouse = e.pointerType === 'mouse', at = { x: e.clientX, y: e.clientY, nx: e.clientX, ny: e.clientY, t: Date.now(), mouse, pointer: e.pointerId };
  const ready = () => { if (!press) return; if (!mouse || press.far) startDrag(); else press.armed = true; };
  if (!node) {
    const src = attaching || exiling || arrowing ? null : srcOf(e.target, e.clientX);
    if (src) { press = { ...at, src, ids: [], id: null, node: src.node, timer: setTimeout(ready, HOLD),
      long: src.zone === 'lib' && src.node.matches('.zpile') ? setTimeout(() => holdLibrary(src.i), LONG) : 0 }; }
    return;
  }
  let ids = handle ? members(handle.dataset.group).map(c => c.id) : [node.dataset.id];
  const tile = handle ? null : tileIds(node);
  const picked = (tile || ids).some(id => sel.has(id));
  if (tile) ids = tile;
  // Pressing a selected card drags the whole selection, the pressed card leading.
  if (!handle && !node.classList.contains('big') && picked && sel.size > 1) {
    const lead = ids.find(id => sel.has(id));
    ids = [lead, ...[...sel].filter(id => id !== lead && S.cards[id])];
  }
  press = { ...at, id: ids[0], ids, tile, wholeTile: !!tile && ids === tile, handle: !!handle, node, big: node.classList.contains('big') };
  // v31: a tap on a tucked tab or the clip badge lists the attachments.
  if (!handle && (node.classList.contains('tab') || e.target.closest('.clip'))) press.list = node.closest('.stack')?.dataset.unit || null;
  press.timer = setTimeout(ready, HOLD);
});
document.addEventListener('pointermove', e => {
  if (drag && e.pointerId === drag.pointer) { drag.x = e.clientX; drag.y = e.clientY; moveDrag(); return; }
  if (!press || e.pointerId !== press.pointer) return;
  press.nx = e.clientX; press.ny = e.clientY;
  const far = Math.hypot(press.nx - press.x, press.ny - press.y);
  if (press.handle) { if (far > SLOP) { clearTimeout(press.timer); startDrag(); } return; }   // the handle drags straight away
  if (press.mouse) { press.far ||= far > NUDGE; if (press.far) clearTimeout(press.long); if (press.armed && press.far) startDrag(); }
  else if (far > SLOP) cancelPress();   // a finger that moves first is scrolling
});
document.addEventListener('pointerup', e => {
  if (drag && e.pointerId === drag.pointer) { drag.x = e.clientX; drag.y = e.clientY; return endDrag(true); }
  // While a line is being drawn, a player's field stands for that player.
  if (arrowing && !press) {
    const f = e.button <= 0 && e.target.closest?.('#board .field');
    if (f) { swallowClick = true; finishArrow(`p${f.dataset.field}`); }
    return;
  }
  if (press?.src) return cancelPress();   // the click that follows opens it
  if (press && press.handle) {
    if (selecting || e.ctrlKey || e.metaKey || e.shiftKey) { const ids = press.ids; cancelPress(); swallowClick = true; setTimeout(() => toggleSel(ids), 0); return; }
    const node = press.node;
    cancelPress();
    swallowClick = true;
    if (attaching || exiling || arrowing) nope('Pick a card, not the handle.');
    else setTimeout(() => handleMenu(node), 0);
  } else if (press && !press.big) {
    const p = press;
    cancelPress();
    swallowClick = true;
    const plain = !(e.ctrlKey || e.metaKey || e.shiftKey || selecting || attaching || exiling || arrowing);
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) <= SLOP) {
      if (p.list && plain) setTimeout(() => attachList(p.list), 0);
      else tapCard(p, e.ctrlKey || e.metaKey || e.shiftKey);
    }
  }
  cancelPress();
});
function tapCard({ tile, id }, add = false) {
  if (tile) id = tile[0];
  if (arrowing) finishArrow(id);
  else if (exiling) {
    const src = exiling;
    if (canExileWith(src, id)) { exiling = null; render(); setTimeout(() => exileWith(src, id), 0); }
    else nope('Pick a different card.');
  } else if (attaching) {
    const src = attaching;
    if (src !== id && canAttach(src, rootHost(id))) { attaching = null; attach(src, id); render(); }
    else nope('Pick a different card.');
  } else if (selecting || add) setTimeout(() => toggleSel(tile || [id]), 0);
  else {
    // A second tap on the same card soon after taps or untaps it; one tap alone opens it once the wait is over.
    const key = tile ? tile.join() : id;
    if (!tappable(tile || [id]).length) return setTimeout(() => tile ? compactDialog(tile) : showCard(id), 0);
    if (lastTap && lastTap.key === key) { clearTimeout(lastTap.timer); lastTap = null; return doubleTap(tile || [id]); }
    if (lastTap) clearTimeout(lastTap.timer);   // a different card: only the newest tap counts
    const open = () => { lastTap = null; if (S.cards[id] && $('#overlay').hidden) tile ? compactDialog(tile) : showCard(id); };
    lastTap = { key, open, timer: setTimeout(open, DOUBLE_TAP) };
  }
}
let lastTap = null;
const tappable = ids => ids.map(x => S.cards[x]).filter(c => c && inPlay(c) && !isEmblem(c));
function doubleTap(ids) {
  const l = tappable(ids);
  if (!l.length) return;
  const to = l.some(c => !c.tapped);
  change(() => l.forEach(c => { S.cards[c.id].tapped = to; }));
}
document.addEventListener('pointercancel', () => { cancelPress(); if (drag) endDrag(false); });
// The click that follows a tap or drag must not press whatever is now under the finger.
document.addEventListener('click', e => { if (swallowClick) { swallowClick = false; e.stopPropagation(); e.preventDefault(); } }, true);
document.addEventListener('touchmove', e => { if (drag) e.preventDefault(); }, { passive: false });
document.addEventListener('contextmenu', e => {
  if (e.target.closest('input')) return;
  e.preventDefault();
  if (lastPointer !== 'mouse' || stripMenu(e)) return;
  const handle = e.target.closest('#board .handle');
  if (handle) return handleMenu(handle);
  const card = e.target.closest('#board .card');
  if (card) openCtx(e.clientX, e.clientY, card.dataset.id, tileIds(card)); else closeCtx();
});

function cancelPress() { if (press) { clearTimeout(press.timer); clearTimeout(press.long); } press = null; }
/* The library was held without moving: its window instead of a card. */
function holdLibrary(i) {
  if (drag) endDrag(false);
  cancelPress();
  swallowClick = true;
  libraryView(i);
}
function startDrag() {
  const p = press; press = null;
  const src = p?.src;
  if (!p || (src ? !srcThere(src) : !S.cards[p.id])) return;
  const c = src ? srcStub(src) : S.cards[p.id], home = src ? src.i : c.field;
  // Hide, don't remove, the window: removing the touched element makes Chrome drop the next tap.
  const inWindow = !!p.node.closest('#overlay');
  if (inWindow) $('#overlay').style.visibility = 'hidden';
  if (!p.mouse) navigator.vibrate?.(25);
  const ghost = el('div', { id: 'ghost' }, src?.back ? cardBack() : cardImage(c), p.ids.length > 1 ? el('span', { class: 'qty' }, `×${p.ids.length}`) : null, !src && c.owner !== c.field ? dot(c.owner, 'owner') : null, tokenBadge(c), creatureBadge(c), el('div', { class: 'hint' }));
  const dock = el('div', { id: 'dock' }, ...[...Array(S.players).keys()].map(i =>
    el('div', { class: 'drop' + (i === home ? ' own' : ''), data: { field: i } }, dot(i), S.fields[i].name)));
  document.body.append(ghost, dock);
  document.body.classList.add('dragging');
  document.querySelectorAll('.hcard.up').forEach(n => n.classList.remove('up'));
  if (src) (p.node.querySelector('.zslot') || p.node).classList.add('lifted');
  p.ids.forEach(id => document.querySelector(`#board .card[data-id="${id}"]`)?.classList.add('lifted'));
  drag = { src, long: p.long, inWindow, node: p.node, t: p.t, big: p.big, tile: p.wholeTile, handle: p.handle, multi: p.ids.length > 1 && !p.handle, ids: p.ids, id: p.id, x: p.nx, y: p.ny, pointer: p.pointer, ghost, dock, target: null, moved: p.mouse, sx: p.x, sy: p.y };
  moveDrag();
  drag.raf = requestAnimationFrame(autoScroll);
}
/* Where the dropped cards go: in front of the stack the finger is left of (or above), judged by finger position.
   Also the line that shows it: before that stack, or at the end of the row when the finger is past the last stack of a row. */
function insertion(sec) {
  if (!sec) return null;
  const units = [...sec.querySelectorAll('.stack')].filter(u => ![...u.querySelectorAll('.card')].every(n => drag.ids.includes(n.dataset.id)));
  const rects = units.map(u => u.getBoundingClientRect());
  const at = rects.findIndex(r => drag.y < r.top || (drag.y <= r.bottom && drag.x < r.left + r.width / 2));
  let line = null;
  if (at >= 0) {
    const r = rects[at], prev = at > 0 ? rects[at - 1] : null;
    line = prev && prev.top < r.top - 8 && drag.y <= prev.bottom + 6
      ? { x: prev.right + 3, y: prev.top, h: prev.height }   // end of the row above
      : { x: r.left - 4, y: r.top, h: r.height };
  } else if (rects.length) {
    const r = rects.at(-1);
    line = { x: r.right + 3, y: r.top, h: r.height };
  }
  return { before: at >= 0 ? units[at].dataset.unit : null, line };
}
// Does a drop here use the position? Only when the cards end up in the section they are dropped on.
function placesInSection(t) {
  const lead = S.cards[drag.id];
  if (!lead || t.kind !== 'move' || !t.section) return false;
  const natural = naturalSection(lead), sameField = lead.field === t.field;
  let dest = t.section;
  if (natural === 'Emblems' || dest === 'Emblems') dest = natural;
  return dest === t.section && dest !== 'Commander';
}
function findTarget() {
  if (drag.src) return srcTarget(drag.src);
  const c = S.cards[drag.id];
  for (const n of document.elementsFromPoint(drag.x, drag.y)) {
    const part = stripAt(n);
    if (part) return stripDrop(part, c);
    const card = n.closest('.card');
    if (card) {
      if (drag.multi) continue; // a selection is only moved, never piled or attached
      const t = S.cards[card.dataset.id];
      const mine = drag.ids.some(id => subtree(id).some(s => s.id === t.id));
      if (mine || t.id === c.host) return null;
      if (t.group === c.group) return null; // dropped back on its own stack
      if (!kids(c.id).length && canPile(t) && alike(c, t)) {
        if (members(t.group).length < MAX_PILE) return { kind: 'pile', node: card, onto: t.id, label: 'Add to stack' };
        // A full stack: fall through and place beside it.
      } else if (t.host && rootHost(t.id) === c.host) {
        return null; // another attachment of the card it already hangs on: nothing to do
      } else if (!drag.handle && !(t.o === c.o && t.face === c.face) && canAttach(c.id, rootHost(t.id))) {
        // Near a card's left or right edge on the same field the drop reorders instead of attaching.
        const r = card.getBoundingClientRect(), fx = (drag.x - r.left) / (r.width || 1);
        if (t.field === c.field && !card.classList.contains('attached') && (fx < .22 || fx > .78)) continue;
        // A different card: attach to the main card under it. The same card with differences is placed beside it instead.
        const root = S.cards[rootHost(t.id)];
        return { kind: 'attach', node: document.querySelector(`#board .card[data-id="${root.id}"]`) || card, host: root.id, label: `Attach to ${face(root).n}` };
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
      const sec = n.closest('.sec, .zcmd');
      let section = sec?.dataset.section ?? null;
      // Only the + button makes a commander; its own commanders can be dragged back to the zone.
      if (section === 'Commander' && !(c.commander && c.owner === i)) section = null;
      // Out of the command zone: anywhere on the field will do.
      if (!section && waiting(c) && i === c.field) return { kind: 'move', node: field, field: i, section: naturalSection(c), label: 'To the field', before: null };
      const label = section === 'Commander' ? (waiting(c) ? '' : 'To command zone') :
        i === c.field ? (section ? `Move to ${section}` : c.host ? 'Detach' : '') : `Move to ${S.fields[i].name}`;
      const ins = section && section !== 'Commander' ? insertion(sec) : null;
      return { kind: 'move', node: i === c.field && section ? sec : field, field: i, section, label, before: ins?.before ?? null, line: ins?.line ?? null };
    }
  }
  return null;
}
function moveDrag() {
  if (Math.hypot(drag.x - drag.sx, drag.y - drag.sy) > SLOP) drag.moved = true;
  if (drag.moved) clearTimeout(drag.long);
  drag.ghost.style.transform = `translate(${drag.x}px, ${drag.y}px)`;
  document.querySelectorAll('.over').forEach(n => n.classList.remove('over'));
  drag.target = drag.moved ? findTarget() : null;
  drag.target?.node.classList.add('over');
  drag.ghost.querySelector('.hint').textContent = drag.target?.label ?? '';
  // The insertion line.
  const t = drag.target;
  let mark = $('#insline');
  if (t?.line && (t.kind === 'sort' || placesInSection(t))) {
    if (!mark) { mark = el('div', { id: 'insline' }); document.body.append(mark); }
    Object.assign(mark.style, { left: t.line.x + 'px', top: t.line.y + 'px', height: Math.max(24, t.line.h) + 'px' });
  } else mark?.remove();
}
function autoScroll() {
  if (!drag) return;
  if (drag.moved) {
    const under = document.elementFromPoint(drag.x, drag.y);
    for (const box of [under?.closest('.body'), $('#board')]) {
      if (!box) continue;
      const r = box.getBoundingClientRect();
      // A field ends for the eye where its strip begins.
      const low = box.matches('.body') ? box.parentElement.querySelector('.strip').getBoundingClientRect().top : r.bottom;
      const step = drag.y < r.top + 36 ? -8 : drag.y > low - 36 ? 8 : 0;
      const before = box.scrollTop;
      box.scrollTop += step;
      if (box.scrollTop !== before) { moveDrag(); break; }
    }
  }
  drag.raf = requestAnimationFrame(autoScroll);
}
function endDrag(drop) {
  const d = drag; drag = null;
  // Where the picture under the finger was let go: from there it glides to its place (motion.js). It is drawn above the finger.
  motionDrop = drop && d.moved ? { x: d.x, y: d.y - 37, ids: d.src ? [] : d.ids, src: d.src, t: performance.now() } : null;
  clearTimeout(d.long);
  cancelAnimationFrame(d.raf);
  d.ghost.remove(); d.dock.remove(); $('#insline')?.remove();
  document.body.classList.remove('dragging');
  document.querySelectorAll('.over, .lifted').forEach(n => n.classList.remove('over', 'lifted'));
  swallowClick = true;
  const t = d.target, tapped = drop && !d.moved && Date.now() - d.t < SLOW_TAP;
  // A window the card was dragged out of comes back when nothing happened.
  if (d.inWindow) { if (d.moved && (d.big || drop && t)) setTimeout(closeOverlay, 0); else $('#overlay').style.visibility = ''; }
  render();
  if (d.src) {
    if (tapped) setTimeout(() => openSrc(d.src), 0);
    else if (drop && d.moved && t) setTimeout(() => dropSrc(d.src, t), 0);
    return;
  }
  if (drop && d.handle && !d.moved) {
    const node = document.querySelector(`#board .handle[data-group="${S.cards[d.id]?.group}"]`);
    if (node) setTimeout(() => handleMenu(node), 0);
    return;
  }
  // A finger that rested a moment on a card still means to tap it.
  if (tapped && !d.big && S.cards[d.id]) return tapCard({ tile: d.tile ? d.ids : null, id: d.id });
  if (!drop || !d.moved || !t || t.kind === 'none' || !S.cards[d.id]) return;
  // After the enlarged view has closed, so a face-down card can still be asked about.
  if (t.kind === 'bin') { setTimeout(() => d.tile ? tileBin(d.ids, t) : binDrop(d.ids, t.dest), 0); return; }
  if (d.tile && t.kind === 'move' && (t.field !== S.cards[d.id].field || t.section && t.section !== S.cards[d.id].section)) tileDropDialog(d.ids, t);
  else if (t.kind === 'attach') attach(d.id, t.host);
  else if (t.kind === 'pile') pileOnto(d.ids, t.onto);
  else if (d.multi) moveMany(d.ids, t.field, t.section, t.before);
  else moveCards(d.ids, t.field, t.section, t.before);
}

/* Dropped on a pile, hand, library or the Remove slot (dest null). Commanders in the command zone stay; on Remove a commander goes home instead of being deleted. */
function binDrop(ids, dest, force = false) {
  ids = ids.filter(id => S.cards[id] && !waiting(S.cards[id]) && (dest === null || !isEmblem(S.cards[id])));
  if (!ids.length) return;
  const picked = ids.some(id => sel.has(id));
  const run = () => {
    const home = dest === null ? ids.filter(id => S.cards[id]?.commander) : [];
    const rest = ids.filter(id => !home.includes(id));
    if (home.length) {
      change(() => { removeCards(rest, null); home.forEach(commandInner); });
      toast(`${ids.length} off the field; commander${home.length > 1 ? 's' : ''} back in the command zone.`);
    } else sendOff(ids, dest, force);
    if (picked) { sel = new Set(); render(); }
  };
  // A face-down card is named before it goes to the graveyard or exile.
  const ask = dest === null ? [] : ids.filter(id => S.cards[id].fd && !S.cards[id].hid);
  const next = () => ask.length ? identifyThen(ask.shift(), next) : run();
  next();
}
/* A compact tile dropped there: ask how many. */
function tileBin(ids, t) {
  const many = howMany(ids.length, ids.length);
  dialog(`${t.label}: how many?`, many.node,
    btn(t.label, () => { const n = many.value(); closeOverlay(); binDrop(ids.slice(-n), t.dest); }, { class: t.dest === 'sac' ? 'sacbtn' : t.dest === 'grave' ? 'danger' : t.dest === 'exile' ? 'exilebtn' : 'add' }));
}

/* ---------- top bar ---------- */
$('#players').addEventListener('change', e => {
  e.target.blur();   // so the keyboard shortcuts work again
  const n = Number(e.target.value);
  const hidden = Object.values(S.cards).filter(c => c.field >= n).length;
  change(() => { S.players = n; });
  if (hidden) toast(`${hidden} card(s) on hidden fields are kept and return if you add players.`);
});
$('#seating').addEventListener('click', seatingDialog);
$('#smaller').addEventListener('click', () => sizeStep(-1));
$('#bigger').addEventListener('click', () => sizeStep(1));
$('#undo').addEventListener('click', undo);
$('#redo').addEventListener('click', redo);
$('#dir').addEventListener('click', reverseOrder);
$('#find').addEventListener('click', () => $('#findbar').hidden ? openFind() : closeFind());
$('#findclose').addEventListener('click', closeFind);
$('#findinput').addEventListener('input', paintFind);
$('#triggers').addEventListener('click', triggersDialog);
$('#owners').addEventListener('click', ownersDialog);
$('#log').addEventListener('click', logDialog);
$('#destroyAll').addEventListener('click', () => destroyDialog([...Array(S.players).keys()], 'the whole battlefield'));
$('#data').addEventListener('click', dataDialog);
$('#exileAll').addEventListener('click', () => destroyDialog([...Array(S.players).keys()], 'the whole battlefield', 'exile'));
$('#reset').addEventListener('click', resetDialog);
$('#full').addEventListener('click', () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.());
$('#overlay').addEventListener('click', e => {
  // Tapping the dark area outside a window closes it.
  if (e.target.id === 'overlay' || e.target.classList.contains('view') || e.target.classList.contains('bigwrap')) dismiss();
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (ctx) closeCtx();
  else if (!$('#overlay').hidden) dismiss();
  else if (picking) { stopPicking(); render(); }
  else if (attaching || exiling || arrowing) { attaching = null; exiling = null; arrowing = null; render(); }
  else if (!$('#findbar').hidden) closeFind();
  else if (sel.size) clearSel();
});

/* ---------- keyboard shortcuts ----------
   They act on the card under the mouse, or on the whole selection when that card is part of it (or no card is under the mouse).
   Off while typing and while a window is open. */
let mouseAt = null;
document.addEventListener('pointermove', e => { mouseAt = e.pointerType === 'mouse' ? { x: e.clientX, y: e.clientY } : null; });
document.addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse') mouseAt = null; }, true);
document.documentElement.addEventListener('pointerleave', () => { mouseAt = null; });
function keyTargets() {
  // The first card from the top. A card that lies behind the strip there is not meant.
  const top = mouseAt && document.elementsFromPoint(mouseAt.x, mouseAt.y).map(n => n.closest('#board .card, #board .strip')).find(Boolean);
  const node = top?.matches('.card') ? top : null, under = node ? tileIds(node) || [node.dataset.id] : [];
  const ids = !under.length || under.some(id => sel.has(id)) ? [...sel] : [under.at(-1)];
  return ids.map(id => S.cards[id]).filter(c => c && !isEmblem(c) && !waiting(c));
}
/* Every kind of counter a card already has goes one further (d = 1), one back (d = -1) or doubles (d = 0). True when it had any. */
function stepCounters(c, d) {
  const to = n => d === 0 ? n * 2 : Math.max(0, n + d);
  let any = false;
  if (c.counters) { any = true; c.counters = Math.sign(c.counters) * to(Math.abs(c.counters)); }
  if (c.generic) { any = true; c.generic = to(c.generic); }
  for (const [k, v] of Object.entries(c.custom)) { any = true; const next = { ...c.custom, [k]: to(v) }; if (!next[k]) delete next[k]; c.custom = next; }
  const loy = loyaltyOf(c);
  if (loy > 0) { any = true; c.loy = to(loy); }
  return any;
}
const KEYS = {
  t: l => { const to = l.some(c => !c.tapped); change(() => l.forEach(c => { c.tapped = to; })); },
  f: l => { const two = l.filter(c => !c.fd && c.faces.length > 1); if (two.length) change(() => two.forEach(flipCard)); else nope('No other side to flip to.'); },
  w: l => startArrow(l.map(c => c.id)),
  k: l => abilityToStack(l.filter(c => !c.fd).map(c => c.id)),
  h: l => binDrop(l.map(c => c.id), 'hand'),
  l: l => binDrop(l.map(c => c.id), 'top'),
  b: l => binDrop(l.map(c => c.id), 'bottom'),
  g: l => binDrop(l.map(c => c.id), 'grave', true),
  e: l => binDrop(l.map(c => c.id), 'exile'),
  c: l => blink(l.map(c => c.id)),
  r: l => binDrop(l.map(c => c.id), null),
  j: l => counterDialog({ ids: l.map(c => c.id) }),
  x: l => {
    let made = [];
    change(() => { made = l.flatMap(c => copyInner(c.id, { amount: 1, keepCounters: false, asToken: true })); });
    toast(l.length === 1 ? `Token copy of ${face(l[0]).n} added` : `${made.length} token copies added`);
  },
  z: l => {
    const down = l.some(c => !c.fd);
    const unknown = l.filter(c => c.fd && !c.hid);
    if (down) return change(() => l.forEach(faceDown));
    change(() => l.forEach(c => { if (c.hid) showAgain(c); }));
    // Nobody has said what it is yet: ask, one card at a time.
    if (unknown.length) openSearch(unknown[0].field, false, false, { title: 'Turn face up: which card?', onPick: entry => turnFaceUp(unknown[0].id, entry) });
  },
  '+': l => change(() => l.forEach(c => { c.counters += 1; })),
  '-': l => change(() => l.forEach(c => { c.counters -= 1; })),
  ctrl1: l => allCounters(l, 1), ctrl2: l => allCounters(l, 0), ctrl3: l => allCounters(l, -1),
  alt1: l => change(() => l.forEach(c => { c.dp += 1; })), alt3: l => change(() => l.forEach(c => { c.dp -= 1; })),
  alt2: l => change(() => l.forEach(c => { c.dt += 1; })), alt4: l => change(() => l.forEach(c => { c.dt -= 1; }))
};
function allCounters(l, d) {
  let any = false;
  change(() => l.forEach(c => { any = stepCounters(c, d) || any; }));
  if (!any) nope(`No counters on ${l.length > 1 ? 'those cards' : face(l[0]).n}.`);
}
const REPEATS = ['+', '-', 'ctrl1', 'ctrl3', 'alt1', 'alt2', 'alt3', 'alt4'];   // holding the key keeps going
document.addEventListener('keydown', e => {
  if (e.target.closest?.('input, textarea, select, [contenteditable]') || !$('#overlay').hidden || ctx || drag || picking) return;
  const ctrl = e.ctrlKey || e.metaKey, digit = /^(?:Digit|Numpad)([1-4])$/.exec(e.code)?.[1], key = e.key.toLowerCase();
  if (ctrl && !e.altKey && (key === 'z' || key === 'y')) { e.preventDefault(); return key === 'y' || e.shiftKey ? redo() : undo(); }
  // The space bar ends the turn, whatever button was clicked last.
  if (e.key === ' ' && !ctrl && !e.altKey) { e.preventDefault(); if (!e.repeat) tryEndTurn(); return; }
  if (globalKey(e, key, ctrl)) { e.preventDefault(); return; }
  const name = ctrl && e.altKey ? null : ctrl ? (digit && digit !== '4' ? `ctrl${digit}` : null) : e.altKey ? (digit ? `alt${digit}` : null)
    : key === '=' ? '+' : key;
  if (!name || !Object.hasOwn(KEYS, name)) return;
  if (!e.repeat && zoneKey(name)) { e.preventDefault(); return; }
  const list = keyTargets();
  if (!list.length || !keyAllowed(name, list)) return;
  e.preventDefault();
  if (e.repeat && !REPEATS.includes(name)) return;
  KEYS[name](list);
});
$('#selectmode').addEventListener('click', () => { if (selecting) leaveSelect(); else { selecting = true; render(); } });

initExtras();
initStrip();
initPreview();
normalize();
render();
undoStore.load();
keepData();
CardDB.load().then(ok => {
  if (!ok) return dataDialog();
  normalize(); persist(); render(); // rules and mana costs are known now
  if (!CardDB.current) {
    let seen = false;
    try { seen = localStorage.getItem('battlefield-rules-hint') === String(VERSION); localStorage.setItem('battlefield-rules-hint', String(VERSION)); } catch {}
    if (!seen) toast('New in this version: open Card data and update from Scryfall, so more cards apply their effects automatically. See Features in the top bar for the rest.', 7000);
  }
});
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
