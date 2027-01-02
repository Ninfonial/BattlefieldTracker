/* Battlefield tracker, optional features: life and counters, mana, phases, library and hand, the stack, lines, printings, match history.
   Loaded before app.js: nothing here may run before initExtras(), which app.js calls once at the start.
   Switched on and off in one place, the Features menu. Off hides a feature; what it holds is kept. */
'use strict';

/* ---------- the Features menu ---------- */
const OPTIONS = [
  ['life', 'Life totals', 'Starts at 40. Tap the number for larger amounts.'],
  ['cmdr', 'Commander damage', 'Per commander, red at 21. Also lowers life while Life totals is on.'],
  ['pcount', 'Player counters', 'Poison, energy, experience, rad and tickets.'],
  ['mana', 'Mana tracker', 'Empties when the turn ends. Not part of Undo.'],
  ['phases', 'Full phase tracker', 'Untap to End step, under the top bar.'],
  ['library', 'Library and hand', 'A hand and a library on every field. Tap the library to draw, hold it to open it.'],
  ['stack', 'The stack', 'K sends the card under the mouse. A small window shows what is waiting.']
];
const uses = k => !!S.opts?.[k];
function featuresDialog() {
  openId = null;
  const row = ([key, label, hint]) => {
    const tick = el('input', { type: 'checkbox', data: { option: key } });
    tick.checked = uses(key);
    tick.addEventListener('change', () => { S.opts[key] = tick.checked; persist(); render(); });
    return el('label', { class: 'check option' }, tick, el('span', {}, label, el('small', {}, hint)));
  };
  overlay('center', el('div', { class: 'dialog', role: 'dialog', 'aria-label': 'Features' },
    el('h2', {}, 'Features'),
    ...OPTIONS.map(row), seatSelect(),
    el('small', { class: 'hint' }, 'Switching one off hides it. Its numbers and cards are kept.'),
    el('h4', {}, 'Tools'),
    el('div', { class: 'actions' },
      btn('Flip a coin', () => coinDialog()), btn('Roll dice', () => diceDialog()), btn('Match history', matchesDialog),
      btn('Keyboard shortcuts', shortcutsDialog), btn('Scryfall log', scryfallDialog), btn('Clear lines', () => { closeOverlay(); clearArrows(); }, { disabled: S.arrows.length ? false : '' })),
    btn('Done', closeOverlay, { class: 'add' })));
}

/* ---------- state ----------
   S.opts: what is switched on. S.fields[i]: life, pc (player counters), cd (commander damage), mana.
   S.zones.lib / .hand: oracle ids only, first is the top card. S.mull[i]: mulligans taken, null once a hand is kept.
   S.stack: bottom first. S.phase: { seq, i, v }, counts only for the turn it was set in. S.arrows: [{ a, b }], lines from a card or stack item a to a card, a stack item or a player ('p0').
   Options, mana, phase and arrows are not part of Undo. */
const COUNTERS = [['poison', '☠', 'Poison'], ['energy', '⚡', 'Energy'], ['experience', '✪', 'Experience'], ['rad', '☢', 'Rad'], ['tickets', '🎟', 'Tickets']];
const MANA = ['W', 'U', 'B', 'R', 'G', 'C'];
const START_LIFE = 40, LETHAL = 21;
const perPlayer = make => Array.from({ length: 8 }, make);
function normalizeExtras() {
  S.opts ??= {};
  S.zones ??= { lib: perPlayer(() => []), hand: perPlayer(() => []) };
  S.mull ??= perPlayer(() => null);
  S.stack ??= []; S.arrows ??= []; S.phase ??= { seq: 0, i: 0, v: 2 }; S.started ??= null;
  if (S.phase.v !== 2) { if (S.phase.i >= 5) S.phase.i += 2; S.phase.v = 2; }   // before v28 Combat was one step
  for (const f of S.fields) { f.life ??= startLife(); f.pc ??= {}; f.cd ??= {}; f.mana ??= {}; }
}
/* Undo and Redo leave these as they are. */
function keepExtras(next) {
  next.opts = S.opts; next.arrows = S.arrows;
  if (S.phase.seq === (next.seq ?? 0)) next.phase = S.phase;
  next.fields.forEach((f, i) => { f.mana = S.fields[i].mana; if (S.fields[i].au) f.au = 1; else delete f.au; });
}
function endTurnExtras() { S.fields.forEach(f => { f.mana = {}; }); S.arrows = []; S.phase = { seq: S.seq, i: 0, v: 2 }; endTurnCombat(); }
function describeExtras(prev, ev) {
  const out = [];
  S.fields.forEach((f, i) => {
    const was = prev.fields[i], life = was.life ?? startLife();
    if (life !== f.life) out.push([`${f.name}: life ${teamLife(i) - f.life + life} → ${teamLife(i)}`, '']);
    for (const [k, , label] of COUNTERS) {
      const d = (f.pc[k] || 0) - (was.pc?.[k] || 0);
      if (d) out.push([`${f.name}: ${label.toLowerCase()} ${signed(d)}`, '']);
    }
    for (const k of new Set([...Object.keys(f.cd), ...Object.keys(was.cd || {})])) {
      const d = (f.cd[k]?.n || 0) - (was.cd?.[k]?.n || 0);
      if (d) out.push([`Commander damage to ${f.name} ${signed(d)}`, (f.cd[k] || was.cd[k]).name]);
    }
  });
  return out;
}

/* ---------- chance ---------- */
function rand(n) {
  const limit = Math.floor(0x100000000 / n) * n, box = new Uint32Array(1);
  do crypto.getRandomValues(box); while (box[0] >= limit);
  return box[0] % n;
}
function shuffled(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) { const j = rand(i + 1); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}
/* ---------- coins and dice (v33) ----------
   One entry per flip or roll: { k: 'coin' | 'd6' | 'd20', r: [results], t: time, by?: who }. Coin results are 1 heads, 2 tails.
   chanceRoll makes the results; PlayCommander replaces it so the room makes them and every device shows them (chanceGot).
   At most CHANCE_SHOWN coins or dice are animated; every result is written out underneath. */
const CHANCE_KEY = 'battlefield-chance-v1', CHANCE_SHOWN = 5, CHANCE_MS = 1000, CHANCE_GAP = 90;
const SIDES = { coin: 2, d6: 6, d20: 20 };
let chanceLog = (() => { try { const l = JSON.parse(localStorage.getItem(CHANCE_KEY)); return Array.isArray(l) ? l : []; } catch { return []; } })();
let chanceNow = null;   // the open popup: { kind: 'coin' | 'dice', stage, summary, recent }
const isCoin = k => k === 'coin';
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function chanceRoll(k, n) {
  chanceGot({ k, r: Array.from({ length: n }, () => rand(SIDES[k]) + 1), t: Date.now() });
}
function chanceGot(e) {
  chanceLog = [e, ...chanceLog.filter(x => x.t !== e.t || x.by !== e.by)].slice(0, 20);
  try { localStorage.setItem(CHANCE_KEY, JSON.stringify(chanceLog)); } catch { /* full or blocked: the list just isn't kept */ }
  if (chanceNow && chanceNow.kind === (isCoin(e.k) ? 'coin' : 'dice') && chanceNow.stage.isConnected) chancePlay(chanceNow, e);
  else chanceElsewhere(e);
}
/* Where a flip or roll goes when its popup isn't open. Solo: nowhere (only this device rolls). */
function chanceElsewhere() {}
const coinWord = (x, many) => x === 1 ? (many ? 'heads' : 'Heads') : (many ? 'tails' : 'Tails');
function chanceText(e) {
  const n = e.r.length;
  if (isCoin(e.k)) {
    if (n === 1) return coinWord(e.r[0]);
    const h = e.r.filter(x => x === 1).length;
    return `${h} heads, ${n - h} tails`;
  }
  return n === 1 ? String(e.r[0]) : `Total ${e.r.reduce((a, b) => a + b, 0)}`;
}
/* One line of the "last three" list, e.g. "Ann · 2 d20: 14, 3". */
function chanceLine(e) {
  const n = e.r.length;
  const what = isCoin(e.k) ? (n === 1 ? 'Coin' : `${n} coins`) : `${n === 1 ? '' : `${n} `}${e.k}`;
  const res = isCoin(e.k) ? (n === 1 ? coinWord(e.r[0]) : chanceText(e)) : e.r.join(', ');
  return `${e.by ? `${e.by} · ` : ''}${what}: ${res}`;
}
const nat = (e, x) => e.k === 'd20' && (x === 20 || x === 1) ? (x === 20 ? 'nat20' : 'nat1') : '';
function chanceToken(e, x, i) {
  if (isCoin(e.k)) return el('div', { class: 'coin3d', data: { r: x }, style: `--d:${i * CHANCE_GAP}ms` },
    el('span', { class: 'face heads' }, 'H'), el('span', { class: 'face tails' }, 'T'));
  return el('div', { class: `die ${e.k} ${nat(e, x)}`, data: { r: x }, style: `--d:${i * CHANCE_GAP}ms` }, el('span', {}, String(x)));
}
/* The animated coins or dice, then every result written out. */
function chancePlay(box, e, still = false) {
  const shown = e.r.slice(0, CHANCE_SHOWN), token = {};
  box.playing = token;
  const items = shown.map((x, i) => chanceToken(e, x, i));
  box.stage.replaceChildren(...items);
  box.stage.classList.toggle('many', e.r.length > CHANCE_SHOWN);
  const more = e.r.length > CHANCE_SHOWN ? el('small', { class: 'more' }, `+${e.r.length - CHANCE_SHOWN} more`) : null;
  const done = () => {
    if (box.playing !== token) return;
    box.playing = null;
    box.summary.replaceChildren(...[el('b', {}, chanceText(e)), more,
      e.r.length > 1 ? el('small', { class: 'all' }, ...e.r.flatMap((x, i) => [i ? ' ' : '', el('span', { class: nat(e, x) }, isCoin(e.k) ? (x === 1 ? 'H' : 'T') : String(x))])) : null].filter(Boolean));
    box.summary.style.visibility = '';
    chanceRecent(box);
  };
  if (still || calm()) {
    items.forEach(n => { if (isCoin(e.k)) n.style.transform = `rotateX(${n.dataset.r === '1' ? 0 : 180}deg)`; });
    return done();
  }
  box.summary.style.visibility = 'hidden';
  items.forEach((n, i) => {
    const delay = i * CHANCE_GAP;
    if (isCoin(e.k)) {
      const end = (n.dataset.r === '1' ? 1800 : 1980) + 360 * (i % 2);
      n.style.transform = `rotateX(${end}deg)`;
      n.animate([{ transform: 'translateY(0) rotateX(0deg)' }, { transform: `translateY(-46px) rotateX(${end / 2}deg)`, offset: .45 }, { transform: `translateY(0) rotateX(${end}deg)` }],
        { duration: CHANCE_MS, delay, easing: 'cubic-bezier(.3,.6,.4,1)', fill: 'backwards' });
    } else {
      const face = n.firstChild, sides = SIDES[e.k], spin = (rand(2) ? 1 : -1) * (540 + rand(4) * 90);
      n.animate([{ transform: 'translate(0,-30px) rotate(0deg) scale(.8)' }, { transform: `translate(0,0) rotate(${spin * .7}deg) scale(1.08)`, offset: .55 }, { transform: 'translate(0,0) rotate(0deg) scale(1)' }],
        { duration: CHANCE_MS, delay, easing: 'cubic-bezier(.25,.7,.35,1)', fill: 'backwards' });
      n.classList.add('rolling');
      const flick = setInterval(() => { if (box.playing !== token) return clearInterval(flick); face.textContent = String(rand(sides) + 1); }, 70);
      setTimeout(() => { clearInterval(flick); face.textContent = n.dataset.r; n.classList.remove('rolling'); }, CHANCE_MS + delay - 120);
    }
  });
  setTimeout(done, CHANCE_MS + (items.length - 1) * CHANCE_GAP + 40);
}
/* The last three flips (coin popup) or rolls (dice popup), always shown. */
function chanceRecent(box) {
  const list = chanceLog.filter(e => isCoin(e.k) === (box.kind === 'coin')).slice(0, 3);
  box.recent.replaceChildren(...(list.length ? [el('span', {}, 'Last three'), ...list.map(e => el('span', { class: 'line' }, chanceLine(e)))] : []));
}
function chanceBox(kind) {
  const box = { kind, stage: el('div', { class: `chancestage ${kind}`, role: 'button', tabindex: 0, 'aria-label': kind === 'coin' ? 'Flip again' : 'Roll again' }),
    summary: el('p', { class: 'coin chancesum', role: 'status' }), recent: el('p', { class: 'chancerecent' }) };
  chanceNow = box;
  chanceRecent(box);
  return box;
}
function coinDialog() {
  const qty = quantity(), box = chanceBox('coin');
  const flip = () => chanceRoll('coin', qty.value());
  box.stage.addEventListener('click', flip);
  dialog('Flip a coin', box.stage, box.summary, qty.node, btn('Flip again', flip, { class: 'add', id: 'coinflip' }), box.recent);
  flip();
}
const DICE_KEY = 'battlefield-die-v1';
function diceDialog() {
  const qty = quantity(), box = chanceBox('dice');
  let kind = localStorage.getItem(DICE_KEY) === 'd6' ? 'd6' : 'd20';
  const pick = el('div', { class: 'diepick', role: 'group', 'aria-label': 'Die' });
  const paint = () => pick.replaceChildren(...['d6', 'd20'].map(k => btn(k, () => { kind = k; localStorage.setItem(DICE_KEY, k); paint(); },
    { class: k === kind ? 'on' : '', 'aria-pressed': String(k === kind), data: { die: k } })));
  paint();
  const roll = () => chanceRoll(kind, qty.value());
  box.stage.addEventListener('click', roll);
  const last = chanceLog.find(e => !isCoin(e.k));
  dialog('Roll dice', pick, box.stage, box.summary, qty.node, btn('Roll', roll, { class: 'add', id: 'diceroll' }), box.recent);
  if (last) chancePlay(box, last, true);
  else box.stage.append(el('small', { class: 'hint' }, 'Pick a die, then Roll.'));
}

/* ---------- life, commander damage, player counters, mana ---------- */
/* v32: life lost or commander damage added by hand counts in "damage this turn" (S.fields[i].lost, combat.js).
   Quick taps join one Undo step, so the entry is worked out again from the board before that step: tapping back takes it away. */
function handDealt(i, merge, key, lost, src, sf) {
  const base = structuredClone(joinBase(merge).fields[i].lost || []);
  return () => {
    S.fields[i].lost = base;
    const n = lost();
    if (n > 0) addLost(i, { s: src, sf, n, k: key });
  };
}
/* v43: life gained counts for reminders that ask for it (S.fields[i].did, combat.js), worked out again the same way: +5 and −2 in one run is 3 gained. */
function bumpLife(i, d) {
  if (!d) return;
  const merge = `life${i}`, was = joinBase(merge).fields[i], start = was.life, gained = (was.did || []).filter(x => x.v === 'gain');
  const dealt = handDealt(i, merge, 'life', () => start - S.fields[i].life, 'Life lost by hand', null);
  change(() => {
    const f = S.fields[i];
    f.life += d; dealt();
    f.did = [...didList(i).filter(x => x.v !== 'gain'), ...structuredClone(gained)];
    addDid(i, { v: 'gain' }, f.life - start);
  }, null, merge);
}
/* v42: the Add / Subtract boxes in the tray, and "Set to" in the player's window. One Undo step; what is subtracted counts as lost and what is
   added as gained (v43), each in full. */
function changeLife(i, add, less) {
  if (!add && !less) return;
  change(() => { S.fields[i].life += add - less; addDid(i, { v: 'gain' }, add); if (less) addLost(i, { s: 'Life lost by hand', sf: null, n: less, k: 'life' }); },
    add && less ? `${S.fields[i].name}: life +${add} −${less}` : null);
}
const bumpPlayer = (i, k, d) => change(() => { const pc = S.fields[i].pc; pc[k] = Math.max(0, (pc[k] || 0) + d); }, null, `pc${i}${k}`);
/* A commander keeps its damage when it leaves and comes back, so it is named by owner and card, not by its place on the board. */
function commanderKeys() {
  const out = [];
  for (let j = 0; j < S.players; j++) {
    const mine = commandersOf(j);
    if (!mine.length) out.push({ key: `${j}|?`, owner: j, name: `${S.fields[j].name}'s commander` });
    for (const c of mine) {
      const real = c.orig || c.hid || c;
      out.push({ key: `${j}|${real.o}`, owner: j, name: real.n });
    }
  }
  return out;
}
function bumpCommander(i, who, d) {
  const now = S.fields[i].cd[who.key]?.n || 0;
  d = Math.max(-now, d);
  if (!d) return;
  const merge = `cd${i}${who.key}`, start = joinBase(merge).fields[i].cd[who.key]?.n || 0;
  const dealt = handDealt(i, merge, 'cd', () => S.fields[i].cd[who.key].n - start, who.name, who.owner);
  change(() => {
    const f = S.fields[i];
    f.cd[who.key] = { n: now + d, name: who.name, owner: who.owner };
    if (uses('life')) f.life -= d;
    dealt();
  }, null, merge);
}
const worstCommander = i => Object.values(teamCd(i)).filter(x => x.n > 0).sort((a, b) => b.n - a.n)[0] || null;
/* v34: mana is a floating column above the commander zone (strip.js stripNode): a circle per colour showing the amount,
   − on its left and + on its right, no panel behind it. A thin handle under it folds the column down and opens it again.
   Open or folded is kept per field on this device (MANA_TRAY), not in the game and not in Undo. */
function bumpMana(i, k, d) { const m = S.fields[i].mana; m[k] = Math.max(0, (m[k] || 0) + d); persist(); render(); }   // a function so PlayCommander can wrap it
const MANA_TRAY = 'battlefield-manatray-v1';
const MANA_NAMES = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green', C: 'colorless' };
const manaShut = i => !!readStore(MANA_TRAY, {})[i];
function toggleManaTray(i) { const t = readStore(MANA_TRAY, {}); if (t[i]) delete t[i]; else t[i] = 1; writeStore(MANA_TRAY, t); render(); }
function manaTray(i) {
  if (!uses('mana')) return null;
  const f = S.fields[i], shut = manaShut(i);
  const rows = shut ? [] : MANA.map(k => {
    const n = f.mana[k] || 0, name = MANA_NAMES[k];
    return el('div', { class: 'mrow' },
      btn('−', () => bumpMana(i, k, -1), { class: 'mstep', 'aria-label': `${f.name}: one less ${name} mana` }),
      el('output', { class: `mpip mpip${k}` + (n ? '' : ' zero'), 'aria-label': `${f.name}: ${n} ${name} mana` }, String(n)),
      btn('+', () => bumpMana(i, k, 1), { class: 'mstep', 'aria-label': `${f.name}: one more ${name} mana` }));
  });
  return el('div', { class: 'manatray' + (shut ? ' shut' : '') }, ...rows,
    btn(chevron(!shut), () => toggleManaTray(i), { class: 'mhandle', 'aria-expanded': String(!shut), 'aria-label': `${f.name}: ${shut ? 'open' : 'fold'} the mana tracker` }));
}
/* On a short field the open column would reach into the header: the circles shrink until it stops at the top of the field's cards.
   Below MANA_MIN it becomes two columns of three (W U B, R G C) and the circles grow back as far as that fits (not below MANA_MIN2).
   Heights: n rows of circles, n - 1 gaps of a quarter circle, the handle (its margin is .08 of a circle). */
const MANA_MIN = 20, MANA_MIN2 = 16;
function fitManaTrays() {
  for (const t of document.querySelectorAll('#board .manatray')) {
    t.style.removeProperty('--mp'); t.classList.remove('two'); t.style.removeProperty('translate');
    if (t.classList.contains('shut')) continue;
    const body = t.closest('.field')?.querySelector('.body');
    if (!body) continue;
    const box = () => t.getBoundingClientRect();
    const room = box().bottom - body.getBoundingClientRect().top - 4;
    if (box().height <= room) continue;
    const natural = t.querySelector('.mpip').getBoundingClientRect().width;
    const per = rows => rows + (rows - 1) * .25 + .08, fixed = box().height - natural * per(6);
    const one = Math.floor((room - fixed) / per(6));
    if (one >= MANA_MIN) { t.style.setProperty('--mp', one + 'px'); continue; }
    t.classList.add('two');
    t.style.setProperty('--mp', Math.max(MANA_MIN2, Math.min(natural, Math.floor((room - fixed) / per(3)))) + 'px');
  }
  // v35: centred over the commander card, but on a narrow field the + on the right would be cut off: move it left just enough.
  for (const t of document.querySelectorAll('#board .manatray:not(.shut)')) {
    const edge = t.closest('.field').getBoundingClientRect().right - 3;
    const right = Math.max(...[...t.querySelectorAll('.mrow')].map(r => r.getBoundingClientRect().right));
    if (right > edge) t.style.translate = `${Math.floor(edge - right)}px 0`;
  }
}
/* v24: commander damage and player counters live in a tray that drops down under the life total (the tab under it),
   or under a small tray button when Life totals is off. Tapping the life number opens a small box with By and Set to. */
const hasTray = () => uses('life') || uses('cmdr') || uses('pcount');   // v42: the Add / Subtract boxes, so life alone has one too
let trayOpen = null;   // the field whose tray is open; one at a time, not saved
const trayWhat = () => [uses('life') ? 'add or subtract life' : null, uses('cmdr') ? 'commander damage' : null, uses('pcount') ? 'counters' : null].filter(Boolean).join(', ');
function playerBar(i) {
  const f = S.fields[i], row = [];
  const worst = uses('cmdr') ? worstCommander(i) : null, life = teamLife(i);
  const lost = uses('life') && life <= 0 || uses('pcount') && teamPoison(i) >= poisonMax() || !!worst && worst.n >= LETHAL;
  const open = trayOpen === i;
  const tab = (...kids) => el('button', { type: 'button', class: 'traytab' + (open ? ' open' : ''), 'data-tray': i, onclick: () => toggleTray(i),
    'aria-expanded': String(open), 'aria-label': `${f.name}: ${open ? 'close' : 'open'} ${trayWhat()}` }, ...kids);
  if (uses('life')) row.push(el('div', { class: 'lifecol' }, el('div', { class: 'lifebox' },
    btn('−', () => bumpLife(i, -1), { 'aria-label': `${f.name}: life minus one` }),
    btn(`♥ ${life}`, () => playerDialog(i), { class: 'lifenum', 'aria-label': `${teamName(i)}: ${life} life. Tap to change by more or set it` }),
    btn('+', () => bumpLife(i, 1), { 'aria-label': `${f.name}: life plus one` })),
    hasTray() ? tab(chevron(open)) : null));
  // v36: full screen has the tab beside the + instead of under the life total.
  if (focus === i && row.length) row[0].classList.add('side');
  // v25: no chips beside the life total (the tray shows the same). Without a life total there is no tab to hang it on,
  // so a small button in its place opens the tray.
  if (hasTray() && !uses('life')) {
    const b = tab(uses('pcount') ? uses('cmdr') ? 'Cmdr dmg · counters' : 'Player counters' : 'Commander damage', chevron(open));
    b.className = 'pmore' + (open ? ' open' : '');
    row.push(b);
  }
  // v42: what this player took this turn, beside the life total (without one: beside the name).
  const took = lostChip(i);
  if (took) row.push(took);
  return row.length ? el('div', { class: 'pbar' + (lost ? ' lost' : '') }, el('div', { class: 'prow' }, ...row)) : null;
}
function toggleTray(i) { trayOpen = trayOpen === i ? null : i; render(); }
function closeTray() { if (trayOpen === null) return; trayOpen = null; render(); }
/* Rows: commander damage grouped by the player it came from (others only, unless you somehow took some from your own), then counters. */
function trayRows(i) {
  const f = S.fields[i], out = [], all = teamCd(i), team = (n, sum) => S.teams && sum !== n ? `${n} (team ${sum})` : n;   // your own, and the team's when a teammate has some too
  const row = (label, value, down, up, bad, cls = '') => el('div', { class: 'trayrow ' + cls },
    el('span', { class: 'trayname', title: label }, label), el('output', { class: bad ? 'bad' : '' }, String(value)),
    btn('−', down, { 'aria-label': `${label} minus one` }), btn('+', up, { 'aria-label': `${label} plus one` }));
  if (uses('cmdr')) {
    const list = commanderKeys(), known = new Set(list.map(x => x.key));
    for (const [key, x] of Object.entries(f.cd)) if (x.n && !known.has(key)) list.push({ key, owner: x.owner, name: x.name });
    for (let j = 0; j < S.players; j++) {
      const mine = list.filter(x => x.owner === j && (j !== i || f.cd[x.key]?.n));
      if (!mine.length) continue;
      out.push(el('h5', {}, dot(j), S.fields[j].name));
      for (const who of mine) {
        const n = f.cd[who.key]?.n || 0;
        out.push(row(who.key.endsWith('|?') ? S.fields[j].name : who.name, team(n, all[who.key]?.n || 0), () => bumpCommander(i, who, -1), () => bumpCommander(i, who, 1), (all[who.key]?.n || 0) >= LETHAL));
      }
    }
    if (uses('pcount')) out.push(el('hr'));
  }
  if (uses('pcount')) for (const [k, icon, label] of COUNTERS)
    out.push(row(`${icon} ${label}`, k === 'poison' ? team(f.pc[k] || 0, teamPoison(i)) : f.pc[k] || 0, () => bumpPlayer(i, k, -1), () => bumpPlayer(i, k, 1), k === 'poison' && teamPoison(i) >= poisonMax(), 'pcrow'));
  return out;
}
/* v42: Add and Subtract, side by side, with Submit under them (Enter submits too). The boxes stay the same nodes while the tray is open, so a
   redraw (another player's move) does not take away what is being typed. */
let lifeBoxes = null;
/* PlayCommander: only your own life. */
function mayChangeLife() { return true; }
function lifeForm(i) {
  if (!uses('life') || !mayChangeLife(i)) return lifeBoxes = null;
  if (lifeBoxes?.i === i) return lifeBoxes.node;
  const note = el('p', { class: 'lifenote', id: 'lifenote', role: 'status', hidden: '' });
  const box = (id, label) => { const n = el('input', { type: 'text', inputmode: 'numeric', maxlength: 4, autocomplete: 'off', enterkeyhint: 'done', id, 'aria-describedby': 'lifenote', 'aria-label': `${label}: life of ${S.fields[i].name}` }); n.addEventListener('input', () => { note.hidden = true; }); return n; };
  const add = box('lifeadd', 'Add'), less = box('lifesub', 'Subtract');
  const say = t => { note.textContent = t; note.hidden = false; };
  const go = () => {
    const [a, b] = [add, less].map(n => n.value.trim());
    if (!a && !b) return say('Type a number first.');
    if (![a, b].every(v => /^\d*$/.test(v))) return say('Whole numbers only.');
    add.value = less.value = '';
    changeLife(i, Number(a), Number(b));
  };
  for (const n of [add, less]) n.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); go(); } });
  const node = el('div', { class: 'lifeform' }, el('div', { class: 'two' }, el('label', {}, 'Add', add), el('label', {}, 'Subtract', less)), btn('Submit', go, { class: 'add', id: 'lifego' }), note);
  lifeBoxes = { i, node };
  return node;
}
/* Drawn after every render, over the board, under the tab that opened it. */
function drawTray() {
  let tray = $('#tray');
  if (!tray) {
    tray = el('div', { id: 'tray', role: 'region', hidden: '' });
    document.body.append(tray);
    // A tap anywhere else closes it: on the board, the header or a window.
    document.addEventListener('pointerdown', e => { if (trayOpen !== null && !e.target.closest('#tray, [data-tray]')) closeTray(); }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && trayOpen !== null && $('#overlay').hidden) closeTray(); });
  }
  if (trayOpen !== null && (trayOpen >= S.players || !hasTray())) trayOpen = null;
  const anchor = trayOpen === null ? null : document.querySelector(`#board .field[data-field="${trayOpen}"] [data-tray]`);
  if (!anchor) { tray.hidden = true; tray.replaceChildren(); lifeBoxes = null; return; }
  const y = tray.scrollTop;
  tray.setAttribute('aria-label', `${S.fields[trayOpen].name}: ${trayWhat()}`);
  const form = lifeForm(trayOpen), rows = trayRows(trayOpen);
  if (form && tray.firstChild === form) { while (form.nextSibling) form.nextSibling.remove(); tray.append(...rows); }
  else tray.replaceChildren(...(form ? [form] : []), ...rows);
  tray.hidden = false;
  const r = anchor.getBoundingClientRect(), w = Math.min(280, innerWidth - 12);
  const box = anchor.closest('.field').getBoundingClientRect();
  tray.style.width = w + 'px';
  tray.style.left = Math.max(6, Math.min(r.left, innerWidth - w - 6)) + 'px';
  tray.style.top = (r.bottom + 4) + 'px';
  // Runs past the field only when the field is too short to hold a useful amount.
  tray.style.maxHeight = Math.max(Math.min(box.bottom, innerHeight) - r.bottom - 10, Math.min(260, innerHeight - r.bottom - 10)) + 'px';
  tray.scrollTop = y;
}

/* v52, PC only: Counters, Boost, Destroy and Exile beside + Token while there is room on every field; otherwise in ⋯ (strip.js moreMenu).
   0 = all in ⋯, 1 = Counters and Boost shown, 2 = all four. The same on every field. */
let quickLevel = 0;
const isPC = () => matchMedia('(hover:hover) and (pointer:fine)').matches;
function quickTools(i) {
  const f = S.fields[i];
  return el('div', { class: 'tools quicktools' },
    btn('Counters', () => counterDialog({ field: i }), { class: 'q1 qcounters' }), btn('Boost', () => fieldBoost(i), { class: 'q1 qboost', title: 'Boost all creatures' }),
    btn('Destroy', () => destroyDialog([i], f.name), { class: 'q2 qdestroy' }), btn('Exile', () => destroyDialog([i], f.name, 'exile'), { class: 'q2 qexile' }));
}
function setQuick(n) { quickLevel = n; const b = $('#board'); b.classList.toggle('quick1', n >= 1); b.classList.toggle('quick2', n >= 2); }
/* Room for End turn is kept on every field, so that the buttons do not come and go as the turn passes. */
function fitQuick() {
  setQuick(0);
  if (!isPC() || focus !== null) return;
  const fields = [...document.querySelectorAll('#board .field')], end = document.querySelector('#board .endturn'), keep = end ? end.offsetWidth + 6 : 0;
  const tall = () => fields.map(f => f.querySelector('header').offsetHeight), was = tall();
  const fits = f => {
    const h = f.querySelector('header');
    if (!f.querySelector('.endturn')) h.style.paddingRight = `${keep + 5}px`;
    const ok = h.scrollWidth <= h.clientWidth;
    h.style.paddingRight = '';
    return ok;
  };
  for (const n of [2, 1]) {
    setQuick(n);
    fields.forEach(f => f.classList.add('fitting'));
    const ok = fields.every(fits);
    fields.forEach(f => f.classList.remove('fitting'));
    if (ok && tall().every((h, i) => h <= was[i] + 1)) return;   // a fraction of a pixel too much wraps as well
  }
  setQuick(0);
}
/* The row moves up into the header, between Exile and End turn, on every field where all of it fits there. Measured, because
   the width needed depends on the features that are on, the name and the counters. */
function fitHeaders() {
  setQuick(0);
  const list = [...document.querySelectorAll('#board .field')].map(field => ({ field, head: field.querySelector('header'), bar: field.querySelector('.pbar') })).filter(x => x.bar);
  for (const { field, head, bar } of list) { head.append(bar); field.classList.add('fitting'); }
  for (const x of list) x.fits = x.head.scrollWidth <= x.head.clientWidth && getComputedStyle(x.head).flexWrap === 'nowrap';
  for (const { field, head, bar, fits } of list) { field.classList.remove('fitting'); if (!fits) head.after(bar); }
  fitQuick();
}
/* v60: the top bar is one row. What is rarely used is always in ☰; when the row is too narrow, each reminder chip shows its number under its name and
   then more goes into ☰, in this order. Card data and ☰ always stay. A button that is hidden anyway (PlayCommander) does not come into ☰. */
const TOP_RARE = ['seating', 'owners', 'features', 'reset'];
const TOP_FOLD = [['full'], ['dir'], ['destroyAll', 'exileAll'], ['find'], ['log'], ['smaller', 'bigger'], ['triggers'], ['selectmode']];
const TOP_LAST = ['destroyAll', 'exileAll', 'reset'];   // under a line in ☰
function fitTop() {
  const top = $('#top'), away = id => $('#' + id)?.classList.add('away'), full = () => top.scrollWidth > top.clientWidth;
  top.classList.remove('shortchips', 'wraps');
  top.querySelectorAll('.away').forEach(n => n.classList.remove('away'));
  if (focus !== null) return;   // full screen: the field's own bar (fitFull)
  $('#players').closest('label').classList.add('away'); TOP_RARE.forEach(away);
  if (full() && $('#phases').children.length > 1) top.classList.add('shortchips');
  for (const ids of TOP_FOLD) { if (!full()) break; ids.forEach(away); }
  if (full()) top.classList.add('wraps');   // rather two rows than a button out of reach
  // No divider beside an empty group.
  let open = true, mark = null;
  for (const n of top.children) {
    if (n.classList.contains('spacer')) { if (open) mark?.classList.add('away'); break; }
    if (n.classList.contains('topsep')) { if (open) n.classList.add('away'); else { open = true; mark = n; } } else if (n.offsetWidth) open = false;
  }
}
function topMenu() {
  const r = $('#topmenu').getBoundingClientRect(), names = { dir: `Order: ${S.dir < 0 ? 'reversed' : 'clockwise'}`, full: '⛶ Full screen' };
  // In ☰ because there is no room or it is rare, not because it is switched off.
  const gone = n => { if (!n.classList.contains('away') || n.hidden) return false; n.classList.remove('away'); const seen = getComputedStyle(n).display !== 'none'; n.classList.add('away'); return seen; };
  const list = [...$('#top').children].filter(n => n.matches('button') && gone(n)), item = n => { const b = btn(names[n.id] || n.textContent, inMenu(() => n.click()), { class: n.className.replace('away', ''), data: { press: n.id } }); b.disabled = n.disabled; return b; };
  const sizes = list.some(n => n.id === 'smaller'), rest = list.filter(n => !['smaller', 'bigger', ...TOP_LAST].includes(n.id)), last = list.filter(n => TOP_LAST.includes(n.id));
  let players = null;
  if (gone($('#players').closest('label'))) {
    players = $('#players').cloneNode(true); players.id = 'menuplayers'; players.value = S.players;
    players.addEventListener('change', () => { closeCtx(); $('#players').value = players.value; $('#players').dispatchEvent(new Event('change')); });
  }
  menuAt(r.right, r.bottom + 4, 'Menu',
    sizes ? el('div', { class: 'barrow' }, el('span', {}, 'Card size'), btn('A−', () => sizeStep(-1), { 'aria-label': 'Smaller cards' }), btn('A+', () => sizeStep(1), { 'aria-label': 'Bigger cards' })) : null,
    players ? el('label', { class: 'barrow' }, el('span', {}, 'Players'), players) : null,
    ...rest.map(item), last.length ? el('hr', { class: 'menusep' }) : null, ...last.map(item));
  ctx.classList.add('topm');
  putMenu(ctx, r.right - ctx.offsetWidth, r.bottom + 4);
}
let lifeBy = 5;
function playerDialog(i) {
  const f = S.fields[i], y = $('#overlay .dialog.player')?.scrollTop || 0;
  const again = fn => () => { fn(); playerDialog(i); };
  const step = (label, value, down, up, cls = '') => el('div', { class: 'stepper' }, el('span', {}, label),
    btn('−', again(down), { 'aria-label': `${label} minus one` }), el('output', { class: cls }, String(value)), btn('+', again(up), { 'aria-label': `${label} plus one` }));
  const parts = [];
  if (uses('life')) {
    const by = el('input', { type: 'number', min: 1, max: 999, value: lifeBy, inputmode: 'numeric', 'aria-label': 'Life amount' });
    const n = () => (lifeBy = Math.min(999, Math.max(1, Math.floor(Number(by.value)) || 1)));
    const set = el('input', { type: 'number', value: teamLife(i), inputmode: 'numeric', 'aria-label': 'Set life to' });
    const apply = () => { const v = Math.trunc(Number(set.value)); if (set.value === '' || !Number.isFinite(v)) return nope('Type a number.'); { const d = Math.max(-999, Math.min(9999, v)) - teamLife(i); changeLife(i, Math.max(0, d), Math.max(0, -d)); } playerDialog(i); };
    set.addEventListener('keydown', e => { if (e.key === 'Enter') apply(); });
    parts.push(step('♥ Life', teamLife(i), () => bumpLife(i, -1), () => bumpLife(i, 1), teamLife(i) <= 0 ? 'zero' : ''),
      el('div', { class: 'amount' }, el('span', {}, 'By'), btn('−', again(() => bumpLife(i, -n())), { 'aria-label': 'Lose that much life' }), by, btn('+', again(() => bumpLife(i, n())), { 'aria-label': 'Gain that much life' })),
      el('div', { class: 'amount' }, el('span', {}, 'Set to'), set, btn('Set', apply, { class: 'setlife' })));
  }
  openId = null;
  overlay('center', el('div', { class: 'dialog player', role: 'dialog', 'aria-label': teamName(i) }, el('h2', {}, dot(i), teamName(i)), ...parts, btn('Done', closeOverlay, { class: 'add' })));
  $('#overlay .dialog.player').scrollTop = y;
}

/* ---------- untap all ---------- */
/* Cards that stay tapped: noted "Doesn't untap", or their own text (or an Aura's or Equipment's on them) says so. */
function staysTapped(c) {
  if (c.notes.some(x => /^doesn.t untap/i.test(x.t))) return true;
  const says = (x, attached) => !x.fd && !noAbilities().has(x.id) && (CardDB.textOf(x.o, x.face) || '').split('\n').some(line =>
    /doesn['’]t untap during/i.test(line) && !/[:"“]|\btarget\b|^(When|At|If)\b/i.test(line) && /^(Enchanted|Equipped)\b/i.test(line) === attached && !/^(Each|Creatures|Lands|Permanents)\b/i.test(line));
  return says(c, false) || kids(c.id).some(k => says(k, true));
}
function untapField(i) {
  const tapped = Object.values(S.cards).filter(c => c.tapped && sideOf(c) === i && inPlay(c));
  if (!tapped.length) return nope(`Nothing is tapped on ${S.fields[i].name}'s field.`);
  let got;
  change(() => { got = untapInner(i, true); });
  toast(untapText(got), 3200);
}
/* v44: what stops a player from untapping everything (Winter Orb, Stasis, Meekstone): its name, or null. Then nothing is untapped by itself. */
const UNTAP_STOP = /\b(?:can['’]t untap more than|(?:don|doesn)['’]t untap during|skips? (?:their|your) untap steps?)\b/i;
function untapStop(i) {
  for (const p of Object.values(S.cards)) {
    if (p.field >= S.players || !inPlay(p) || p.fd || noAbilities().has(p.id)) continue;
    for (const line of (CardDB.textOf(p.o, p.face) || '').replace(/\([^)]*\)/g, '').split('\n')) {
      if (!UNTAP_STOP.test(line) || /^(?:When|Whenever|At|If|Enchanted|Equipped)\b|\btarget\b|\bnext\b|you may choose/i.test(line) || !isEmblem(p) && /[:"“]/.test(line)) continue;
      if (/^As long as [^,]+ is untapped,/i.test(line) && p.tapped) continue;
      const said = line.replace(/^As long as [^,]+, /i, ''), mine = sideOf(p) === i;
      if (/^(?:This|~)\b/.test(said) || said.startsWith(face(p).n)) continue;   // about itself: see staysTapped
      if (/^(?:You|Skip)\b/i.test(said) ? mine : /^Your opponents|your opponents control/i.test(said) ? !allies(sideOf(p), i) : true) return face(p).n;
    }
  }
  return null;
}
/* "You may choose not to untap …": by hand it untaps like the rest, by itself it stays. */
const mayStay = c => !c.fd && !noAbilities().has(c.id) && /^You may choose not to untap/im.test(CardDB.textOf(c.o, c.face) || '');
/* Untaps a player's cards. Used inside change(). all: asked for by hand, so nothing but the cards' own text holds them. */
function untapInner(i, all = false) {
  dropFx();
  const stop = all ? null : untapStop(i);
  if (stop) return { n: 0, stay: 0, stun: 0, stop };
  const tapped = Object.values(S.cards).filter(c => c.tapped && sideOf(c) === i && inPlay(c));
  const stay = new Set(tapped.filter(c => staysTapped(c) || !all && mayStay(c)).map(c => c.id));
  const stunned = tapped.filter(c => !stay.has(c.id) && countersOn(c, 'stun') > 0).map(c => c.id);
  const go = tapped.filter(c => !stay.has(c.id) && !stunned.includes(c.id)).map(c => c.id);
  go.forEach(id => { S.cards[id].tapped = false; });
  // A stun counter comes off instead.
  for (const id of stunned) {
    const c = S.cards[id], k = Object.keys(c.custom).find(x => x.toLowerCase() === 'stun' && c.custom[x] > 0), next = { ...c.custom, [k]: c.custom[k] - 1 };
    if (!next[k]) delete next[k];
    c.custom = next;
  }
  restack(go);
  return { n: go.length, stay: stay.size, stun: stunned.length, stop: null };
}
function untapText(r, more = false) {
  if (r.stop) return `${more ? '. ' : ''}Nothing untapped: ${r.stop}`;
  if (more && !r.n && !r.stay && !r.stun) return '';
  return (more ? '. ' : '') + [`${r.n} untapped`, r.stay ? `${r.stay} stay${r.stay === 1 ? 's' : ''} tapped` : null, r.stun ? `${r.stun} lost a stun counter instead` : null].filter(Boolean).join('. ');
}
/* v44: Auto, beside Untap: this player's cards untap as their turn starts. A setting (S.fields[i].au): not an Undo step, kept by Reset. */
function setAutoUntap(i, on) {
  if (on) S.fields[i].au = 1; else delete S.fields[i].au;
  persist(); render();
  toast(on ? `${S.fields[i].name}'s cards untap as their turn starts` : `${S.fields[i].name} untaps by hand`);
}
function autoButton(i) {
  const on = !!S.fields[i].au;
  return btn('Auto', () => setAutoUntap(i, !on), { class: 'autobtn' + (on ? ' on' : ''), 'aria-pressed': String(on), title: on ? 'Untaps by itself as the turn starts: on' : 'Untap by itself as the turn starts',
    'aria-label': `Untap by itself as ${S.fields[i].name}'s turn starts` });
}

/* ---------- players who are out (v45) ----------
   S.out = { player: 'dead' | 'away' }. Like phasing everything of that player out: nothing is removed. Their cards and everything on their field count as
   not there (app.js inPlay), their turns are passed over, nobody can attack them, "each opponent" leaves them out. In Undo.
   A player goes out by themselves at 0 or less life, 10 poison or 21 damage from one commander, unless a card keeps them in (deathWatch). */
const OUT_WORDS = { dead: 'OUT', away: 'AWAY' };
const lifeSign = (i, state = S) => JSON.stringify([teamLife(i, state), teamPoison(i, state), Math.max(0, ...Object.values(teamCd(i, state)).map(x => x.n))]);
function setOut(i, how) {
  let got = null;
  // A team loses together, and comes back together. Away is each player's own: the teammate goes on alone.
  const who = how === 'dead' || !how && S.out[i] === 'dead' ? teamMembers(i) : [i], names = who.length > 1 ? teamName(i) : S.fields[i].name, are = who.length > 1 ? 'are' : 'is';
  change(() => {
    dropFx();
    if (!how) { for (const j of who) { delete S.out[j]; S.fields[j].alive = lifeSign(j); } return; }   // back at 0 life: stays in until the numbers change
    for (const j of who) S.out[j] = how;
    S.extra = S.extra.map(x => who.includes(x) ? leadOf(x) : x).filter(isIn);   // a teammate who is still in takes it
    if (who.includes(S.monarch)) { const n = isIn(leadOf(S.active)) ? leadOf(S.active) : nextPlayer(i); S.monarch = isIn(n) ? n : null; }
    if (!isIn(S.active) && isIn(leadOf(S.active))) S.active = leadOf(S.active);
    else if (who.includes(S.active) && playersIn().length) got = passTurn(whoNext());
  }, `${names} ${are} ${how === 'dead' ? 'out of the game' : how ? 'away' : 'back in the game'}`);
  if (got) afterTurn(got);
  toast(`${names} ${are} ${how === 'dead' ? 'out of the game' : how ? 'away' : 'back in the game'}${got ? `. ${teamName(S.active)}'s turn` : ''}`, 3500);
}
/* Has this player lost? "Can't lose the game" stops everything, "don't lose the game for having 0 or less life" only that. */
function hasLost(i) {
  const low = uses('life') && teamLife(i) <= 0;   // v55: in a team, what keeps one player in the game keeps the other in too
  const other = uses('pcount') && teamPoison(i) >= poisonMax() || uses('cmdr') && (worstCommander(i)?.n || 0) >= LETHAL;
  if (!low && !other) return false;
  dropFx();
  if (Object.values(S.cards).some(c => allies(c.field, i) && inPlay(c) && countersOn(c, 'enlightened') > 0)) return false;   // The Book of Exalted Deeds
  const safe = liveRules('cl').filter(([r, p]) => {
    const host = p.host && S.cards[p.host];
    if (r.h ? !(host && allies(host.field, i)) : r.op ? allies(sideOf(p), i) : !allies(sideOf(p), i)) return false;
    return (!r.att || !!host && isCreature(host)) && holds(r, p);
  });
  return !safe.some(([r]) => !r.lf) && (other || !safe.length);
}
/* After every change. By hand (tapping life) it waits a moment, so a tap too many does nothing. */
const dyingSoon = new Map();
function deathWatch(byHand = false) {
  for (let i = 0; i < S.players; i++) {
    if (!isIn(i) || !ownBoard(i) || S.fields[i].alive === lifeSign(i) || !hasLost(i)) { clearTimeout(dyingSoon.get(i)); dyingSoon.delete(i); continue; }
    if (dyingSoon.has(i) && !byHand) continue;
    clearTimeout(dyingSoon.get(i));
    dyingSoon.set(i, setTimeout(() => { dyingSoon.delete(i); if (i < S.players && isIn(i) && S.fields[i].alive !== lifeSign(i) && hasLost(i)) loses(i); }, byHand ? 3000 : 60));
  }
}
function loses(i) {
  const instead = liveRules('wl').find(([, p]) => allies(sideOf(p), i));
  if (!instead) return setOut(i, 'dead');
  S.fields[i].alive = lifeSign(i); persist();   // said once
  addNotice(`${S.fields[i].name} would lose: ${face(instead[1]).n} does something else instead. Do that by hand.`, { label: 'Open', run: () => showCard(instead[1].id) }, i);
}
/* Life after n damage. before: the life total when the damage of this combat pass began. */
function lifeAfter(i, now, n, before) {
  let next = now - n;
  for (const [r, p] of liveRules('lf')) {
    const me = sideOf(p);
    if (!allies(me, i) || r.mon && S.monarch !== me || r.cr && !Object.values(S.cards).some(c => c.field === me && inPlay(c) && isCreature(c))) continue;
    if (r.none) return now;
    if (now >= r.n && before >= (r.min || r.n) && next < r.n) next = r.n;
  }
  return next;
}
/* In ⋯. PlayCommander: only for yourself, or the room owner for somebody who is away. */
function mayOut() { return true; }
function outButtons(i) {
  const waits = S.extra.filter(x => x === i).length, own = mayOut(i);
  if (!isIn(i)) return [own ? btn('Back in the game', inMenu(() => setOut(i, null)), { class: 'mback' }) : null];
  return [btn(waits ? `Extra turn (${waits} waiting)` : 'Extra turn', inMenu(() => { change(() => { S.extra.push(i); }, `Extra turn for ${S.fields[i].name}`); toast(`${S.fields[i].name} takes an extra turn after this one`); }), { class: 'mextra' }),
    waits ? btn('Take back extra turn', inMenu(() => change(() => { S.extra.splice(S.extra.lastIndexOf(i), 1); }, `No extra turn for ${S.fields[i].name}`)), { class: 'mextraback' }) : null,
    own ? btn('Out of the game', inMenu(() => setOut(i, 'dead')), { class: 'mout' }) : null,
    own ? btn('Away (AFK)', inMenu(() => setOut(i, 'away')), { class: 'maway' }) : null];
}
/* Your card on the field of a dead player goes back to you. It was on the battlefield already, so it does not enter. */
const canTakeBack = c => c.owner !== c.field && S.out[c.field] === 'dead' && isIn(c.owner) && !waiting(c) && ownBoard(c.owner);
function takeBack(id) {
  change(() => takeBackInner(id), `${face(S.cards[id]).n} goes back to ${S.fields[S.cards[id].owner].name}`);
}
function takeBackInner(id) {
  const c = S.cards[id];
  // Attached cards of the same owner come along, the others stay behind.
  for (const k of subtree(id)) if (k.id !== id && k.owner !== c.owner) { k.host = null; k.section = naturalSection(k); k.group = newGroup(); }
  delete c.ctl;
  moveInner([id], c.owner, null, null);
  S.cards[id].back = false;
}

/* ---------- triggers the app carries out (v45) ----------
   Only effects with nothing to choose (cards.js actOf): fixed life, +1/+1 counters, named tokens. "Enters" and "dies" abilities for which "Always do it"
   was chosen on this device (by card), and the Apply buttons in the reminder lists. */
const BY_ITSELF = 'battlefield-byitself-v1';
let byItself = new Set((() => { try { const l = JSON.parse(localStorage.getItem(BY_ITSELF)); return Array.isArray(l) ? l : []; } catch { return []; } })());
function setByItself(o, on) { on ? byItself.add(o) : byItself.delete(o); writeStore(BY_ITSELF, [...byItself]); }
const lifeOf = a => !!(a.g || a.l || a.m || a.a);
// Life needs somewhere to be kept. Tokens come all the same (v47).
const mayAct = a => !!a.t || !lifeOf(a) || uses('life');
const foesOf = side => playersIn().filter(j => !allies(j, side));
/* What it comes to, in words. */
function actText(a, side) {
  const foes = foesOf(side), out = [];
  if (a.t) out.push(`create ${a.t.n > 1 ? `${a.t.n} × ` : ''}${a.t.nm}`);
  if (a.c) out.push(`${a.c.n > 1 ? `${a.c.n} ` : ''}+1/+1 counter${a.c.n > 1 ? 's' : ''}${!a.c.w ? '' : a.c.w.s === 'h' ? ' on its creature' : ' on each'}`);
  if (uses('life')) {
    if (a.g) { const { n, why } = lifeGain(side, a.g); out.push(`${S.fields[side].name} +${n}${why.length ? ` (${why.join(', ')})` : ''}`); }
    if (a.m) out.push(`${S.fields[side].name} −${a.m}`);
    if (a.l) out.push(foes.length ? `${foes.map(j => S.fields[j].name).join(', ')} −${a.l}` : 'no opponents');
    if (a.a) out.push(`each player −${a.a}`);
  }
  return out.length ? cap(out.join(', ')) : '';
}
/* Another player's life. PlayCommander sends it, because only their device changes it. */
function drain(j, n, src) { S.fields[j].life -= n; addLost(j, { s: src.n, sf: src.side, si: src.id, n, k: 'trig' }); }
/* Used inside change(). src: { id, n: name, side }. Tokens are made by the caller. */
function doAct(a, src) {
  const f = S.fields[src.side], card = S.cards[src.id];
  if (uses('life')) {
    if (a.g) { const { n } = lifeGain(src.side, a.g); f.life += n; addDid(src.side, { v: 'gain' }, n); }
    if (a.m || a.a) { const n = (a.m || 0) + (a.a || 0); f.life -= n; addLost(src.side, { s: src.n, sf: src.side, si: src.id, n, k: 'trig' }); }
    if (a.l || a.a) for (const j of a.a ? playersIn().filter(j => j !== src.side) : foesOf(src.side)) drain(j, a.l || a.a, src);
  }
  if (a.c && card) {
    dropFx();
    const on = !a.c.w ? [card] : Object.values(S.cards).filter(t => t.field < S.players && inPlay(t) && !isEmblem(t) && reaches(a.c.w, card, t));
    on.map(t => [t, countersPut(t, '+1/+1', a.c.n)]).forEach(([t, n]) => putCounters(t, '+1/+1', n));
  }
}
/* ---------- loops (v47) ----------
   Everything the app does by itself waits in EV.acts, with the chain of effects that led to it: [key, key, …], a key being one ability of one card under one
   player (by oracle id, because every new token is another card). EV.why: the chain that brought a card in, so what it sets off, or its death, belongs to it.
   When an ability is about to go off because of its own earlier effect, one cycle is done: it goes to EV.loops instead, and a window asks how many more
   (askLoop). EV.allow: how often one ability may be in a chain. Five creatures at once are five chains, not a loop.
   LOOP_MOST cycles and LOOP_CARDS new cards at a time, so the tablet does not freeze. */
const LOOP_MOST = 100, LOOP_CARDS = 500;
const causeOf = id => EV?.why.get(id) || EV?.chain || [];
const actKey = x => `${x.o}|${x.side}|${JSON.stringify(x.act)}`;
function queueAct(x, chain = []) {
  const key = actKey(x);
  if (chain.filter(k => k === key).length >= EV.allow) EV.loops.push({ ...x, key, chain });
  else EV.acts.push({ ...x, key, chain: [...chain, key] });
}
/* Which of a card's tokens an effect means: by name, and by size when several have that name. Without a link on the card: the only saved token of that name and size. */
function tokenOf(list, t) {
  const same = list.filter(y => y.n.toLowerCase() === t.nm.toLowerCase()), size = y => t.p === undefined || y.f[0].p === t.p && y.f[0].h === t.h;
  const hit = same.find(size) || same[0];
  if (hit) return hit;
  const all = CardDB.search(t.nm, true, 60).filter(y => y.n.toLowerCase() === t.nm.toLowerCase() && size(y) && !/^Emblem\b/.test(y.f[0].t));
  return all.length === 1 ? all[0] : null;
}
function planAct(x) {
  const all = tokensAt(x.o);
  if (!all) return { need: x.o };
  const hit = tokenOf(all, x.act.t);
  return hit ? planTokens(hit, x.side, x.act.t.n) : { missing: 1 };
}
/* One round of waiting effects. Used inside change(), by settle(). */
function runActs() {
  const said = new Map(), say = k => said.set(k, (said.get(k) || 0) + 1);
  const round = EV.acts.splice(0);
  EV.chain = round.reduce((best, x) => (x.chain?.length || 0) > best.length ? x.chain : best, []);
  for (const x of round) {
    if (x.back) { comeBack([{ ...x.back, chain: x.chain.slice(0, -1) }]); continue; }
    if (x.act.c && !x.act.t && !S.cards[x.id]) continue;
    let text = null;
    if (x.act.t) {
      const plan = planAct(x);
      if (plan.need) { EV.later.push(x); continue; }   // asked for after this change (tokensLater)
      if (plan.missing) { (EV.missing ??= new Set()).add(`${x.n}: ${x.act.t.nm} was not found, add it with + Token.`); continue; }
      if (EV.made + plan.list.reduce((n, y) => n + y.n, 0) > LOOP_CARDS) { EV.full = true; EV.acts.length = EV.loops.length = 0; break; }
      const rest = actText({ ...x.act, t: null }, x.side);
      text = `create ${planText(plan.list)}${plan.why.length ? ` (${plan.why.join(', ')})` : ''}${rest ? `, ${rest}` : ''}`;
      doAct(x.act, x);
      for (const id of tokensInner(plan.list, x.side)) {
        if (x.act.t.tp) S.cards[id].tapped = true;
        EV.why.set(id, x.chain); EV.backIds.add(id); EV.made++;
      }
      plan.lost.forEach(l => (EV.missing ??= new Set()).add(`${l}.`));
    } else { text = actText(x.act, x.side); doAct(x.act, x); }
    EV.ran.set(x.key, { n: x.n, text });
    EV.deep = Math.max(EV.deep || 0, x.chain?.filter(k => k === x.key).length || 0);
    say(`${x.n}: ${text}`);
  }
  said.forEach((n, k) => note(n > 1 ? `${k} (×${n})` : k));
}
/* Tokens nobody looked up yet (a tablet asks Scryfall once for each): they follow a moment later, in the same Undo step. step: that step. */
async function tokensLater(list, step, allow = 0) {
  for (let k = 0; k < 8; k++) {
    const need = new Set(list.map(x => planAct(x).need).filter(Boolean));
    if (!need.size) break;
    await Promise.all([...need].map(lookTokens));
  }
  if (!history_.some(h => h.id === step)) return;   // undone meanwhile
  const top = history_.at(-1).id === step;
  change(() => { if (allow) { EV.allow = allow; EV.asked = true; } EV.acts.push(...list); });
  if (!top || history_.at(-2)?.id !== step) return;
  history_.pop();
  const l = S.log.pop();
  if (S.log.length) S.log.at(-1).m += ` · ${l.m}`; else S.log.push(l);
  JOIN = {};
  commit();
}
/* The window after one cycle. ev: the change that found it. Drawn once the caller is done, or its own window would close it. */
function askLoop(ev) {
  const items = ev.loops, keys = new Set(items.flatMap(x => x.chain.slice(x.chain.lastIndexOf(x.key))));
  const rows = [...keys].map(k => ev.ran.get(k)).filter(Boolean);
  setTimeout(() => loopDialog(items, rows), 0);
}
function loopDialog(items, rows) {
  const names = [...new Set(rows.map(r => r.n))].join(', ');
  const input = el('input', { type: 'number', min: 1, max: LOOP_MOST, value: 1, inputmode: 'numeric', 'aria-label': 'How many more times' });
  const value = () => Math.min(LOOP_MOST, Math.max(1, Math.floor(Number(input.value)) || 1)), nudge = d => () => { input.value = Math.min(LOOP_MOST, Math.max(1, value() + d)); };
  const go = () => { const n = value(); closeOverlay(); runLoop(items, n, names); };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); go(); } });
  const stop = btn('Stop here', closeOverlay, { class: 'cancel', id: 'loopstop' });
  openId = null;
  overlay('center', el('div', { class: 'dialog loopdlg', role: 'dialog', 'aria-label': 'This repeats' }, el('h2', {}, 'This repeats'),
    el('ul', { class: 'looprows' }, ...rows.map(r => el('li', {}, el('b', {}, r.n), ` ${cap(r.text)}`))),
    el('p', {}, 'It ran once. How many more times?'),
    el('div', { class: 'amount quantity' }, btn('−', nudge(-1), { 'aria-label': 'Fewer times' }), input, btn('+', nudge(1), { 'aria-label': 'More times' }),
      ...[10, LOOP_MOST].map(n => btn(`×${n}`, () => { input.value = n; }, { 'aria-label': `${n} times` }))),
    el('div', { class: 'confirmrow' }, stop, btn('Run', go, { class: 'add', id: 'loopgo' })),
    el('small', { class: 'hint' }, `At most ${LOOP_MOST} times or ${LOOP_CARDS} new cards at once.`)));
  stop.focus();
}
/* n more cycles, as one Undo step. Then it stops without asking again. */
function runLoop(items, n, names) {
  let full = false, deep = 0;
  change(() => { EV.allow = n; EV.asked = true; EV.acts.push(...items.map(x => ({ ...x, chain: [x.key] }))); const ev = EV; setTimeout(() => { full = ev.full; deep = ev.deep || 0; toast(full ? `Stopped: more than ${LOOP_CARDS} new cards.` : deep && deep < n ? `It ended by itself after ${deep} more.` : `Ran ${n} more time${n === 1 ? '' : 's'}.`, 4000); }, 0); }, `Loop: ${names} ×${n}`);
}
/* "Always do it" on an alert: does it now, and from now on without asking. */
function alwaysDo(a) {
  setByItself(a.o, true);
  change(() => { for (let k = 0; k < a.times; k++) queueAct({ id: [...a.from][k % a.from.size], o: a.o, n: a.name, side: a.by, act: a.act }, a.chain || []); });
  toast(`${a.name}: done, and from now on by itself. Its card has a tick to stop that.`, 4000);
}
/* v47: life gained through the app itself ("If you would gain life, you gain twice that much"): plus one first, then twice, as with counters. What is typed
   or tapped stays as it is. */
function lifeGain(i, n) {
  let plus = 0, times = 1;
  const why = [];
  if (n > 0) for (const [r, p] of liveRules('lg')) {
    if (sideOf(p) !== i || r.low && !(uses('life') && teamLife(i) <= r.low)) continue;
    if (r.a) plus += r.a; else times *= r.x;
    why.push(face(p).n);
  }
  return { n: (n + plus) * times, why: tally(why) };
}
/* The tick on the enlarged card. */
function byItselfRow(c) {
  if (c.fd || waiting(c) || !ownBoard(sideOf(c)) || !rulesOf(c).some(r => r.k === 'ev' && r.act && !r.act.t && !r.q)) return null;
  const tick = el('input', { type: 'checkbox', id: 'byitself' });
  tick.checked = byItself.has(c.o);
  tick.addEventListener('change', () => setByItself(c.o, tick.checked));
  return el('label', { class: 'check' }, tick, 'Do its trigger by itself, without an alert');
}
/* Apply in a reminder list. Once per card and turn (c.ap), in Undo. */
const actDone = (c, text) => c.ap?.q === S.seq && c.ap.l.includes(text);
function actRow(x) {
  const side = sideOf(x.c);
  if (!x.act || !mayAct(x.act)) return null;
  const node = el('div', { class: 'lossrow actrow' });
  const paint = () => {
    const todo = x.ids.filter(id => S.cards[id] && !actDone(S.cards[id], x.text));
    if (!todo.length) return node.replaceChildren(el('span', { class: 'done' }, 'Applied ✓'));
    node.replaceChildren(...[el('span', {}, actText(x.act, side)), ownBoard(side) ? btn(todo.length > 1 ? `Apply ×${todo.length}` : 'Apply', () => applyAct(x, todo).then(paint), { class: 'boostbtn', 'aria-label': `Apply ${face(x.c).n}` }) : null].filter(Boolean));
  };
  paint();
  return node;
}
let applying = false;
async function applyAct(x, ids) {
  if (applying) return;
  applying = true;
  try {
    const side = sideOf(x.c), t = x.act.t, name = face(x.c).n;
    let plan = null;
    if (t) {
      const hit = tokenOf((await CardDB.tokensFor(x.c.o)).list, t);
      if (!hit) return nope(`${t.nm} was not found: add it with + Token.`, 4000);
      plan = await tokenPlan(hit, side, t.n * ids.length);
    }
    change(() => {
      for (const id of ids) {
        const c = S.cards[id];
        if (!c || actDone(c, x.text)) continue;
        doAct(x.act, { id, n: name, side });
        c.ap = { q: S.seq, l: [...(c.ap?.q === S.seq ? c.ap.l : []), x.text] };
      }
      if (plan) tokensInner(plan.list, side).forEach(id => { if (t.tp) S.cards[id].tapped = true; });
    }, `${name}: ${plan ? planText(plan.list) : actText(x.act, side)}`);
    toast(`${name}: ${plan ? `${planText(plan.list)} added${plan.why.length ? ` (${plan.why.join(', ')})` : ''}${plan.lost.length ? `. ${plan.lost.join('. ')}` : ''}` : actText(x.act, side)}`, 3000);
  } finally { applying = false; }
}

/* ---------- what a spell costs now (v47) ----------
   Read from the board (cards.js costOf): Pearl Medallion, The Wind Crystal, Thalia. Only shown: nothing is paid. For a card in a hand and for a commander in the
   command zone (with its tax). First what makes it dearer, then the discounts; generic discounts never touch colored mana, colored ones take that color first and
   then generic mana, unless the card says "only the amount of colored mana" (rules 118.7a, 118.7c). Gives null for a card without a mana cost, else
   { mc: symbols, was, d: -1 cheaper / 0 / 1 dearer, why: [text], over: discount left for {X} }. */
function costRules() {
  if (COSTS) return COSTS;
  const zone = Object.values(S.cards).filter(c => c.field < S.players && waiting(c) && !isOut(c));   // Eminence works from there too
  return (COSTS = [...liveRules('co'), ...zone.flatMap(c => printedRules(c).filter(r => r.k === 'co' && r.em).map(r => [r, c]))]);
}
function spellFits(r, p, o, e, i) {
  const f = e.f[0], mc = (e.f.map(x => x.mc).find(Boolean) || '').split('//')[0], main = (f.t || '').split('//')[0], types = pileTypes({ o, faces: e.f });
  const subs = (main.split('—')[1] || '').trim().toLowerCase().split(/\s+/).filter(Boolean), tribe = w => !!e.cl && !LAND_OR_OBJECT.some(x => forms(w).includes(x)) || subs.some(t => forms(w).includes(t));
  const seen = (e.kw || []).includes('devoid') ? '' : [...new Set((mc.match(/[WUBRG]/g) || []))].join(''), col = seen || (e.f.length === 1 && !(e.kw || []).includes('devoid') ? e.c || '' : seen);
  const has = one => (one.t || []).every(t => types.includes(t)) && (one.b || []).every(tribe) && !(one.n || []).some(t => types.includes(t)) && (!one.c || (one.c === 'C' ? !col : col.includes(one.c)))
    && (!one.mc || col.length > 1) && (!one.l || /\bLegendary\b/.test(main)) && (!one.hi || /\bLegendary\b/.test(main) || types.includes('Artifact') || subs.includes('saga'))
    && (!one.pm || types.some(t => !['Instant', 'Sorcery', 'Kindred'].includes(t)));
  if (r.fs && !r.fs.some(has)) return false;
  const by = (v, [n, how]) => how > 0 ? v >= n : v <= n;
  if (r.mv && !by(e.m, r.mv) || r.pt && !(num(f.p) && by(Number(f.p), r.pt)) || r.tp && !(num(f.p) && num(f.h) && Number(f.h) > Number(f.p))) return false;
  if (r.kw && !(e.kw || []).includes(r.kw) || r.adv && !/\bAdventure\b/.test(e.f.map(x => x.t).join(' '))) return false;
  if (r.sh && !(e.cl || subtypesOf(p).some(t => !LAND_OR_OBJECT.includes(t) && tribe(t)))) return false;
  if (r.ct && !(p.ctype && (types.includes(p.ctype) || chooserRule(p)?.ty === 'cr' && tribe(p.ctype)))) return false;
  return true;
}
function costTimes(k, p, o, i) {
  const mine = sideOf(p), who = k.p === 'O' ? playersIn().filter(j => !allies(j, mine)) : [mine];
  if (k.sz) { const c = k.of === 'h' ? p.host && S.cards[p.host] : p; return c ? Math.max(0, sizeOf(c, k.sz) ?? 0) : 0; }
  if (k.v) return who.reduce((n, j) => n + (amountFor(k.v, j)?.[0] || 0), 0);
  if (k.pc) return S.fields[mine].pc?.[k.pc] || 0;
  if (k.cw) return Object.values(S.cards).filter(c => c.field < S.players && inPlay(c) && !isEmblem(c) && sideOf(c) === i && reaches(k.cw, p, c)).length;
  if (k.nm) return S.piles.grave[mine].filter(r => r.o === o).reduce((n, r) => n + r.count, 0);
  return amountOf(k, p, p);
}
function costNow(o, i, card = null) {
  const e = CardDB.info(o), was = (e?.f.map(f => f.mc).find(Boolean) || '').split('//')[0].trim();
  if (!was) return null;
  let generic = 0, had = false;
  const xs = [], cols = [], why = [];
  for (const [, x] of was.matchAll(/\{([^}]+)\}/g)) { if (/^\d+$/.test(x)) { generic += Number(x); had = true; } else (/^[XYZ]$/.test(x) ? xs : cols).push(x); }
  const first = generic, start = cols.length;
  let less = 0;
  const off = [];
  if (card?.tax) { generic += card.tax; why.push(`tax +${card.tax}`); }
  for (const [r, p] of costRules()) {
    const mine = sideOf(p) === i;
    if (r.by === 'y' && !mine || r.by === 'o' && allies(sideOf(p), i) || r.off && hasTurn(i) || r.x && card && p.id === card.id || !holds(r, p) || !spellFits(r, p, o, e, i)) continue;
    const n = r.per ? costTimes(r.per, p, o, i) : 1;
    if (!n) continue;
    if (r.col) {
      if (r.d > 0) cols.push(...r.col.repeat(n)); else off.push([r.col.repeat(n), r.only]);
      why.push(`${face(p).n} ${r.d > 0 ? '+' : '−'}${[...r.col.repeat(n)].map(x => `{${x}}`).join('')}`);
    } else {
      if (r.d > 0) generic += r.g * n; else less += r.g * n;
      why.push(`${face(p).n} ${r.d > 0 ? '+' : '−'}${r.g * n}`);
    }
  }
  for (const [list, only] of off) for (const x of list) {
    let at = cols.indexOf(x);
    if (at < 0) at = cols.findIndex(y => y.split('/').includes(x));
    if (at >= 0) cols.splice(at, 1); else if (!only) less++;
  }
  const over = xs.length ? Math.max(0, less - generic) : 0;
  generic = Math.max(0, generic - less);
  const total = generic + cols.length - first - start, order = 'WUBRG', sorted = cols.length > start ? cols.sort((a, b) => order.indexOf(a) - order.indexOf(b)) : cols;
  const mc = [...xs, ...(generic || had && !xs.length && !cols.length || !xs.length && !cols.length ? [generic] : []), ...sorted].map(x => `{${x}}`).join('');
  return { mc, was, d: total < 0 || over ? -1 : total > 0 ? 1 : 0, why, over };
}
/* The line on the enlarged card: only when something changes the cost. */
function costLine(k) {
  if (!k?.why.length) return null;
  return el('p', { class: 'where costline' }, 'Costs ', el('span', { class: 'costpips', role: 'img', 'aria-label': k.mc }, ...nowPips(k)), ' now: ', k.why.join(', '), k.over ? `. ${k.over} less for X too` : '', '.');
}

/* ---------- exalted (v45) ----------
   Leaving the Attack step (without the tracker: when the attackers were picked) with exactly one attacker: +1/+1 until end of turn for every exalted on
   its side. ex marks that boost, so it goes again when a second creature attacks after all. */
function exaltedCount(side) {
  return Object.values(S.cards).filter(c => c.field < S.players && inPlay(c) && !c.fd && sideOf(c) === side).reduce((n, c) => {
    if (lostKw(c).has('exalted') || fxOf(c).lk.has('exalted')) return n;
    return n + (printedKw(c).includes('exalted') ? 1 : 0) + (fxOf(c).kw.get('exalted')?.length || 0);
  }, 0);
}
function exaltedDue() {
  dropFx();
  const list = Object.values(S.cards).filter(c => c.atk && hasTurn(c.field) && inPlay(c)), n = list.length === 1 && !list[0].eot.some(b => b.ex) ? exaltedCount(list[0].field) : 0;
  return n ? [list[0].id, n] : null;
}
function exaltedInner(due = exaltedDue()) { dropExalted(); if (due) S.cards[due[0]].eot.push({ p: due[1], h: due[1], kw: [], lose: [], ex: 1 }); }
function exaltedNow() { const due = exaltedDue(); if (due && ownBoard(S.cards[due[0]].field)) change(() => exaltedInner(due), `Exalted: ${face(S.cards[due[0]]).n}`); }
function dropExalted() {
  if (Object.values(S.cards).filter(c => c.atk && hasTurn(c.field)).length < 2) return;
  for (const c of Object.values(S.cards)) if (c.eot.some(b => b.ex)) c.eot = c.eot.filter(b => !b.ex);
}

/* ---------- Sagas (v44) ----------
   One lore counter as it enters (app.js asTheyEnter) and one each turn as its player's first main phase begins: with the phase tracker when Main 1
   is reached or passed, or else as the turn ends; without it as the turn starts. Once a turn (S.done, so not again after Undo). c.lq: the turn it got
   the last one, for the M1 list. It is not put away after its last chapter: that ability comes first, and many turn over. */
const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
const roman = n => ROMAN[n] || String(n);
const chapterMemo = new Map();
/* { 1: text, 2: text, … } from the rules text; {} for a card that is not a Saga. */
function chaptersOf(c) {
  if (c.fd || !subtypesOf(c).includes('saga')) return {};
  const key = `${c.o}|${c.face}`;
  if (!chapterMemo.has(key)) {
    const out = {};
    for (const line of (CardDB.textOf(c.o, c.face) || '').split('\n')) {
      const m = line.match(/^([IVX]+(?:, ?[IVX]+)*) [—–-] (.+)$/);
      if (m) for (const x of m[1].split(/, ?/)) { const n = ROMAN.indexOf(x); if (n > 0) out[n] = m[2]; }
    }
    if (CardDB.ready) chapterMemo.set(key, out); else return out;
  }
  return chapterMemo.get(key);
}
const lastChapter = c => Math.max(0, ...Object.keys(chaptersOf(c)).map(Number));
/* PlayCommander: only your own field. */
function ownBoard() { return true; }
const loreDue = i => S.done[S.seq]?.lore || !ownBoard(i) ? [] : Object.values(S.cards).filter(c => c.field === i && inPlay(c) && c.came !== S.seq && lastChapter(c) && !noAbilities().has(c.id));
function loreInner(list) {
  if (!list.length) return;
  dropFx();
  for (const c of list) { putCounters(c, 'lore', countersPut(c, 'lore', 1, false)); c.lq = S.seq; }
  (S.done[S.seq] ??= {}).lore = 1;
  restack(list.map(c => c.id));
}
/* The tracker reached or passed Main 1. */
function loreStep() {
  const list = teamMembers(S.active).flatMap(loreDue);
  if (list.length) change(() => loreInner(list.map(c => S.cards[c.id])), `Chapter: ${tally(list.map(c => face(c).n)).join(', ')}`);
}
const loreLate = from => { if (uses('phases')) loreInner(loreDue(from)); };
const loreEarly = next => { if (!uses('phases')) loreInner(loreDue(next)); };
function flipCard(c) { c.face = (c.face + 1) % c.faces.length; if (!c.host && c.section !== 'Commander') c.section = naturalSection(c); }

/* ---------- full phase tracker ----------
   [label, reminder key, combat parts]. Draw and the main phases have reminders since v43. Combat is three steps (v28): Attack shows start of
   combat and attack reminders, Damage the combat damage ones. S.phase.v = 2 marks the v28 numbering; older saves had one Combat step at 4 (it becomes Attack). */
const STEPS = [['Untap', null], ['Upkeep', 'u'], ['Draw', 'w'], ['Main 1', 'm'], ['Attack', 'c', 'sa'], ['Block', null], ['Damage', 'c', 'd'], ['Main 2', 'p'], ['End', 'e']];
const COMBAT_STEPS = [4, 5, 6], MAIN1_STEP = 3;
const SHORT_STEPS = { 4: 'Atk', 5: 'Blk', 6: 'Dmg' };
const stepNow = () => S.phase.seq === S.seq ? S.phase.i : 0;
/* The reminders a step shows: for a combat step only its part of the combat list. */
const stepItems = i => { const [, key, parts] = STEPS[i]; return key ? phaseItems(key).filter(x => !parts || parts.includes(x.part)) : []; };
const STEP_NAMES = { sa: 'Attack', d: 'Combat damage' };
function setStep(i) {
  const left = stepNow();
  S.phase = { seq: S.seq, i, v: 2 };
  stepChanged(left, i);
}
/* What comes with a new step. PlayCommander: also on the device of a teammate, when the other one pressed Next. */
function stepChanged(left, i) {
  if (i >= MAIN1_STEP && !S.done[S.seq]?.lore) loreStep();
  persist(); drawSteps(); fitTop(); clearNotices(); paintDue(); drawArrows();
  const [, key, parts] = STEPS[i];
  if (left <= ATTACK_STEP && i > ATTACK_STEP) exaltedNow();   // v45
  if (i > DAMAGE_STEP) combatOver();   // v41
  if (i === END_STEP) blinkBack();   // v47
  // v29: going past Damage another way than Next leaves the fight on the board; offer to resolve it.
  if (i > DAMAGE_STEP && combatPending()) addNotice('Combat damage was not resolved.', { label: 'Resolve', run: () => resolveAsking(drawSteps) });
  if (!key || !mayRemind() || phaseDone(key, parts)) return;
  const items = stepItems(i).filter(x => !x.quiet), monarch = monarchDraws(key);   // quiet: a Saga's chapter, in the list only
  if (items.length || monarch) addNotice(`${parts ? STEP_NAMES[parts] : PHASES[key][1]}: ${itemNames(items) || 'the monarch draws a card'}`, { label: 'Open', run: () => phaseDialog(key, false, parts) });
}
function nextStep() {
  const i = stepNow();
  if (i === DAMAGE_STEP && combatPending()) { resolveAsking(() => setStep(MAIN2_STEP)); return; }   // v29: Resolve damage
  if (i >= STEPS.length - 1) tryEndTurn(); else setStep(i + 1);
}
/* v31: the tracker sits as a pill in the top bar ("Main 1 ▾" and Next). Tapping the name opens the full bar under the top bar;
   picking a step or ▴ closes it again. Open or closed is not saved: it starts closed. */
let stepsOpen = false;
const nextLabel = now => now === STEPS.length - 1 ? endLabel() : now === DAMAGE_STEP && combatPending() ? 'Resolve damage' : 'Next';
function openSteps(on) { stepsOpen = on; drawSteps(); fitHeaders(); fitTop(); drawArrows(); placeAlerts(); }
function drawSteps() {
  const bar = $('#steps'), pill = $('#steppill');
  const on = uses('phases');
  if (!on) stepsOpen = false;
  bar.hidden = !on || !stepsOpen;
  pill.hidden = !on || stepsOpen;
  const now = stepNow();
  if (pill.hidden) pill.replaceChildren();
  else {
    const name = COMBAT_STEPS.includes(now) ? `Combat · ${STEPS[now][0]}` : STEPS[now][0];
    const assign = assignButton();
    pill.replaceChildren(dot(S.active),
      btn(`${name} ▾`, () => openSteps(true), { class: 'pillname', title: 'Show every step', 'aria-label': `Step: ${name}. Show every step`, 'aria-expanded': 'false' }),
      ...(assign ? [assign] : []),
      btn(`${nextLabel(now)} ▸`, nextStep, { class: 'add pillnext', id: 'pillnext', title: nextLabel(now) }));
  }
  if (bar.hidden) return bar.replaceChildren();
  const pick = i => { setStep(i); openSteps(false); };
  const step = (i, cls = 'step') => btn(STEPS[i][0], () => pick(i), { class: cls + (i === now ? ' now' : ''), 'aria-pressed': String(i === now) });
  // Combat steps: short labels (Atk, Blk, Dmg) when the bar is narrow.
  const sub = i => el('button', { type: 'button', onclick: () => pick(i), class: 'step sub' + (i === now ? ' now' : ''), 'aria-pressed': String(i === now), 'aria-label': STEPS[i][0] },
    el('span', { class: 'lf' }, STEPS[i][0]), el('span', { class: 'ls' }, SHORT_STEPS[i]));
  const inCombat = COMBAT_STEPS.includes(now);
  const combat = el('div', { class: 'combatgroup' + (inCombat ? ' now' : ''), role: 'group', 'aria-label': 'Combat' },
    btn('Combat', () => pick(COMBAT_STEPS[0]), { class: 'step combathead' + (inCombat ? ' now' : ''), 'aria-label': 'Combat: go to Attack' }),
    el('div', { class: 'substeps' }, ...COMBAT_STEPS.map(sub)));
  const plain = i => step(i);
  bar.replaceChildren(dot(S.active), ...[0, 1, 2, 3].map(plain), combat, ...[7, 8].map(plain), assignButton() || '',
    btn(nextLabel(now), nextStep, { class: 'add', id: 'nextstep' }),
    btn('▴', () => openSteps(false), { class: 'stepsclose', id: 'stepsclose', 'aria-label': 'Hide the steps', title: 'Hide the steps' }));
}

/* ---------- library and hand ----------
   Both hold oracle ids only, because every Undo step is a copy of the whole board. */
const HIDDEN_DEST = { hand: 'hand', top: 'library top', bottom: 'library bottom' };
/* What a card in a hand, library or pile is. With its owner (i): a card that player imported by a printed name (v26,
   S.fields[i].pa = { oracle id: printed name }) shows as that printing. */
const stub = (o, i = null) => {
  const e = CardDB.info(o), pn = i !== null ? S.fields[i]?.pa?.[o] : null, pr = pn ? CardDB.printedOf(pn) : null;
  return pr?.o === o ? { o, n: e?.n || 'Unknown card', faces: pr.f, face: 0, pn } : { o, n: e?.n || 'Unknown card', faces: e?.f || UNKNOWN.faces, face: 0 };
};
function putZone(dest, i, o) {
  if (dest === 'hand') S.zones.hand[i].push(o);
  else if (dest === 'top') S.zones.lib[i].unshift(o);
  else S.zones.lib[i].push(o);
}
/* A card leaving the field. One nobody has identified cannot be kept: there is nothing to look it up by. */
function stash(dest, owner, card) { if (!card.fd) putZone(dest, owner, card.o); }
/* Looks up normal art for cards whose listed picture is a special one. */
function plainArt(list) {
  for (const o of new Set(list)) {
    const e = CardDB.info(o);
    if (e) findPlainArt(e).then(found => { if (found && !drag) render(); });
  }
}
function drawCards(i, n) {
  n = Math.min(n, S.zones.lib[i].length);
  if (!n) { nope(`${S.fields[i].name}'s library is empty.`); return; }
  let got;
  change(() => { EV.quiet = true; got = S.zones.lib[i].splice(0, n); S.zones.hand[i].push(...got); addDid(i, { v: 'drew' }, got.length); }, `${S.fields[i].name} draws ${n}`);
  plainArt(got);
}
function shuffleLibrary(i) {
  if (!S.zones.lib[i].length) return nope(`${S.fields[i].name}'s library is empty.`);
  change(() => { EV.quiet = true; S.zones.lib[i] = shuffled(S.zones.lib[i]); }, `${S.fields[i].name} shuffles`);
  shimmy(i);
  toast(`${S.fields[i].name}'s library shuffled`);
}
/* One card out of the library or hand. `at` is its place in that list. */
function zoneMove(i, zone, at, dest, { field = i, tapped = false, host = null } = {}) {
  const o = S.zones[zone][i][at];
  if (o === undefined) return;
  const s = stub(o, i), from = zone === 'hand' ? 'hand' : 'library', who = S.fields[i].name;
  if (['field', 'stack'].includes(dest) && !CardDB.info(o)) return nope('This card is not in the saved card list.');
  let made = null;
  const label = dest === 'field' ? null : dest === 'stack' ? `${who} puts ${s.n} on the stack from ${from}`
    : dest === 'grave' && zone === 'hand' ? `${who} discards ${s.n}` : `${who}: ${s.n} from ${from} to ${dest === 'grave' ? 'graveyard' : HIDDEN_DEST[dest] || dest}`;
  change(() => {
    EV.quiet = true;
    S.zones[zone][i].splice(at, 1);
    if (zone === 'hand' && dest === 'grave') addDid(i, { v: 'disc' });
    if (dest === 'field') {
      const c = newCard({ o, n: s.n, faces: s.faces, token: false, pn: s.pn }, field);
      c.owner = i; c.tapped = tapped; c.group = newGroup();
      (EV.from = new Map()).set(c.id, `From ${from}`);
      normalize();
      if (host) hostInner(c, host);
      else if (field === i) joinPile(c);
      made = c.id;
    } else if (dest === 'stack') S.stack.push({ id: newStackId(), o, n: s.n, by: i, owner: i, kind: 'spell', fi: 0 });
    else if (dest === 'grave' || dest === 'exile') bury(dest, i, s);
    else putZone(dest, i, o);
  }, label);
  if (made) plainArt([o]);
  if (dest === 'stack') openStack();
  return made;
}
/* Several library cards at once (positions `ats`, top first), as one Undo step. Returns the ids of cards put on the field. */
function libMany(i, ats, dest, random = false) {
  const lib = S.zones.lib[i], list = ats.map(at => lib[at]).filter(o => o !== undefined);
  if (!list.length) return [];
  if (dest === 'field' && list.some(o => !CardDB.info(o))) return nope('A ticked card is not in the saved card list.'), [];
  const who = S.fields[i].name, names = list.map(o => stub(o, i).n).join(', '), made = [];
  const label = dest === 'field' ? null : ['hand', 'top', 'bottom'].includes(dest)
    ? `${who}: ${list.length} card${list.length > 1 ? 's' : ''} from library to ${HIDDEN_DEST[dest] || dest}${random ? ', random order' : ''}`
    : `${who}: ${names} from library to ${dest === 'grave' ? 'graveyard' : dest}`;
  change(() => {
    EV.quiet = true;
    for (const at of [...ats].sort((a, b) => b - a)) S.zones.lib[i].splice(at, 1);
    const l = random ? shuffled(list) : list;
    if (dest === 'field') {
      EV.from = new Map();
      for (const o of l) {
        const s = stub(o, i), c = newCard({ o, n: s.n, faces: s.faces, token: false, pn: s.pn }, i);
        c.owner = i; c.group = newGroup(); EV.from.set(c.id, 'From library'); made.push(c.id);
      }
      normalize();
      made.forEach(id => joinPile(S.cards[id]));
    } else if (dest === 'grave' || dest === 'exile') l.forEach(o => bury(dest, i, stub(o, i)));
    else if (dest === 'hand') S.zones.hand[i].push(...l);
    else if (dest === 'top') S.zones.lib[i].unshift(...l);
    else S.zones.lib[i].push(...l);
  }, label);
  if (made.length) plainArt(list);
  return made;
}
/* A grid of cards; each is { o, at, n } and a tap calls pick.
   extra.menu(x, event): a right-click with the mouse on a card. extra.ticks {has(x), flip(x)}: a tick box on every card (v23). */
const zoneGrid = (list, pick, chosen = null, src = null, extra = {}) => el('div', { class: 'pilebody' }, list.length ? el('div', { class: 'pilegrid' }, ...list.map(x => {
  const s = stub(x.o, (src || extra.from)?.i ?? null), ticked = !!extra.ticks?.has(x);
  const card = el('button', { type: 'button', class: 'pilecard' + (chosen?.has(x.at) || ticked ? ' chosen' : ''), data: { at: x.at, ...(src || {}) }, 'aria-label': src?.back ? 'Card in hand' : s.n, onclick: () => pick(x) },
    src?.back ? cardBack() : cardImage(s), x.n > 1 ? el('span', { class: 'times' }, `×${x.n}`) : null);
  if (extra.menu) card.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); if (lastPointer === 'mouse') extra.menu(x, e); });
  if (!extra.ticks) return card;
  const box = el('input', { type: 'checkbox', 'aria-label': `Tick ${s.n}` });
  box.checked = ticked;
  box.addEventListener('change', () => extra.ticks.flip(x));
  return el('div', { class: 'tickcard' }, card, el('label', { class: 'tick', title: 'Tick to move several at once' }, box));
})) : el('p', { class: 'nocards' }, 'Empty'));
function zoneShell(label, title, i, ...content) {
  return el('div', { class: 'pileview', role: 'dialog', 'aria-label': label },
    el('div', { class: 'pilehead' }, el('h2', {}, dot(i), `${S.fields[i].name} · ${title}`), btn('Close', dismiss)), ...content);
}

/* ---------- list view (v27) ----------
   The library, graveyard and exile windows can show one picture at the top and a list of names under it, instead of
   the grid. One choice for all of them, kept on this device. Pointing at a name (mouse, hovering pen) or tapping it
   shows that card at the top; tapping the picture opens it; ⋮ (or a right-click) opens the card's menu. */
const LISTVIEW = 'battlefield-listview-v1';
const listMode = () => { try { return localStorage.getItem(LISTVIEW) === '1'; } catch { return false; } };
function setListMode(on) { try { on ? localStorage.setItem(LISTVIEW, '1') : localStorage.removeItem(LISTVIEW); } catch {} }
/* Puts the List / Cards switch beside Close in a window's head. redraw() draws the window again. */
function withToggle(node, redraw) {
  const on = listMode(), head = node.querySelector('.pilehead');
  head?.insertBefore(btn(on ? '▦ Cards' : '☰ List', () => { setListMode(!on); redraw(); },
    { class: 'viewtoggle', 'aria-pressed': String(on), title: on ? 'Show the cards as pictures' : 'Show a list of names' }), head.lastElementChild);
  return node;
}
// Filters and the card shown at the top, kept while the same window is redrawn (after a card moved, Back, …).
let lv = { win: null, key: null, type: '', cmc: '', text: '' };
const lvReset = () => { lv = { win: null, key: null, type: '', cmc: '', text: '' }; };
const lvName = x => {
  const ns = x.faces.map(shownName);
  if (x.faces.length > 1 && !ns[0].includes('//')) return ns.join(' // ');
  return x.pn && ns[0] === x.faces[0].n ? x.pn : ns[0];
};
const lvCmc = x => CardDB.info(x.o)?.m ?? null;
/* items: [{ key, o, faces, pn, count, chips, open(), menu(x, y), from() }]. from(): where the card lies, as on a .pilecard ({ src, i, at or key }):
   the name and the picture carry it, so both can be dragged out (v56); the tick box and ⋮ cannot. opts: { text (own name filter, else the window has one),
   textOf (the window's filter), ticks {has, flip}, win (names the window) }. */
function listView(items, opts = {}) {
  if (lv.win !== opts.win) lv = { win: opts.win, key: null, type: '', cmc: '', text: '' };
  const typesOf = x => pileTypes({ o: x.o, faces: x.faces });
  const types = CARD_TYPES.filter(t => items.some(x => typesOf(x).includes(t)));
  const cmcs = [...new Set(items.map(lvCmc).filter(m => m !== null))].sort((a, b) => a - b);
  if (lv.type && !types.includes(lv.type)) lv.type = '';
  if (lv.cmc !== '' && !cmcs.includes(Number(lv.cmc))) lv.cmc = '';
  const wrap = el('div', { class: 'lvwrap' });
  const pic = el('button', { type: 'button', class: 'lvpic' });
  const list = el('div', { class: 'lvlist', role: 'list' });
  const status = el('small', { class: 'lvcount' });
  let cur = null;
  const show = x => {
    cur = x; lv.key = x?.key ?? null;
    pic.replaceChildren(x ? cardImage({ o: x.o, faces: x.faces, face: 0, pn: x.pn }, true) : el('p', { class: 'nocards' }, 'Empty'));
    pic.setAttribute('aria-label', x ? `Open ${lvName(x)}` : 'No card');
    pic.disabled = !x;
    for (const k of ['src', 'i', 'at', 'key']) delete pic.dataset[k];
    if (x) Object.assign(pic.dataset, x.from());
    list.querySelectorAll('.lvrow').forEach(r => r.classList.toggle('current', !!x && r.dataset.key === x.key));
  };
  pic.addEventListener('click', () => cur?.open());
  const fill = () => {
    const q = (opts.text ? lv.text : '').trim().toLowerCase();
    const shown = items.filter(x => (!lv.type || typesOf(x).includes(lv.type)) && (lv.cmc === '' || lvCmc(x) === Number(lv.cmc))
      && (!q || lvName(x).toLowerCase().includes(q) || x.faces.some(f => (f.n + ' ' + (f.t || '')).toLowerCase().includes(q))));
    list.replaceChildren(...shown.map(x => {
      const name = lvName(x), tick = opts.ticks ? el('input', { type: 'checkbox', 'aria-label': `Tick ${name}` }) : null;
      if (tick) { tick.checked = opts.ticks.has(x); tick.addEventListener('change', () => opts.ticks.flip(x)); }
      const row = el('div', { class: 'lvrow' + (tick?.checked ? ' chosen' : ''), role: 'listitem', data: { key: x.key } },
        tick ? el('label', { class: 'lvtick' }, tick) : null,
        el('button', { type: 'button', class: 'lvname', data: x.from(), onclick: () => show(x) }, el('span', {}, name),
          x.count > 1 ? el('b', { class: 'lvtimes' }, `×${x.count}`) : null,
          x.chips?.length ? el('small', { class: 'lvchips' }, x.chips.join(' · ')) : null),
        btn('⋮', e => { const r = e.currentTarget.getBoundingClientRect(); x.menu(r.left, r.bottom + 2); }, { class: 'lvmore', 'aria-label': `More: ${name}` }));
      row.addEventListener('pointerenter', e => { if (hovers(e) && cur !== x) show(x); });
      row.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); if (lastPointer === 'mouse') x.menu(e.clientX, e.clientY); });
      return row;
    }));
    if (!shown.length) list.append(el('p', { class: 'nocards' }, items.length ? 'No card matches.' : 'Empty'));
    const total = items.reduce((n, x) => n + x.count, 0), now = shown.reduce((n, x) => n + x.count, 0);
    status.textContent = now === total ? '' : `${now} of ${total} shown`;
    show(shown.find(x => x.key === lv.key) || shown[0] || null);
  };
  const sel = (label, value, choices, set) => {
    const s = el('select', { 'aria-label': label }, el('option', { value: '' }, label), ...choices.map(([v, t]) => el('option', { value: String(v) }, t)));
    s.value = value;
    s.addEventListener('change', () => { set(s.value); fill(); });
    return s;
  };
  const filters = el('div', { class: 'lvfilters' },
    sel('Filter by type', lv.type, types.map(t => [t, t]), v => lv.type = v),
    sel('CMC', lv.cmc, cmcs.map(m => [m, `CMC ${m}`]), v => lv.cmc = v));
  if (opts.text) {
    const input = el('input', { type: 'search', placeholder: 'Filter', value: lv.text, autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Filter by name' });
    input.addEventListener('input', () => { lv.text = input.value; fill(); });
    filters.append(input);
  }
  filters.append(status);
  wrap.append(pic, filters, list);
  fill();
  return wrap;
}
/* Rows for library cards (deduplicated or one per position). */
const libItems = (i, list, back) => list.map(x => {
  const s = stub(x.o, i), at = () => x.at ?? S.zones.lib[i].indexOf(x.o);
  return { key: x.at !== undefined && x.pos ? `a${x.at}` : x.o, o: x.o, faces: s.faces, pn: s.pn, count: x.n, at: x.at, src: x,
    from: () => ({ src: 'lib', i, at: at() }), open: () => zoneCard(i, 'lib', at(), back), menu: (px, py) => libCardMenu(i, at(), px, py, back) };
});

/* ---------- hand and mulligans ----------
   One rule for the whole table (S.opts.mull), picked in the Reset window or before an opening hand is drawn. */
const MULLIGANS = [['cmdr', 'First free, then one fewer card each'], ['free', 'Unlimited free'], ['ten', 'Unlimited free, draw 10, return 3']];
const mullRule = () => MULLIGANS.some(([k]) => k === S.opts.mull) ? S.opts.mull : 'cmdr';
function mullSelect(then = null) {
  const node = el('select', { 'aria-label': 'Mulligan rule' }, ...MULLIGANS.map(([k, label]) => el('option', { value: k }, label)));
  node.value = mullRule();
  if (then) node.addEventListener('change', () => { S.opts.mull = node.value; persist(); then(); });
  return node;
}
/* How many cards have to go back when this hand is kept. */
const owed = i => Math.min(S.zones.hand[i].length, Math.max(0, S.zones.hand[i].length - 7) + (mullRule() === 'cmdr' ? Math.max(0, (S.mull[i] ?? 0) - 1) : 0));
let bottoming = null;   // { i, need, picked } while a kept hand puts cards back
function newHand(i, again) {
  change(() => {
    EV.quiet = true;
    const all = shuffled([...S.zones.lib[i], ...S.zones.hand[i]]);
    S.zones.hand[i] = all.splice(0, mullRule() === 'ten' ? 10 : 7); S.zones.lib[i] = all;
    S.mull[i] = again ? (S.mull[i] ?? 0) + 1 : 0;
  }, `${S.fields[i].name} ${again ? 'mulligans' : 'draws an opening hand'}`);
  shimmy(i);
  plainArt(S.zones.hand[i]);
  handView(i);
}
function keepHand(i) {
  const need = owed(i);
  if (need) { bottoming = { i, need, picked: new Set() }; return handView(i); }
  change(() => { EV.quiet = true; S.mull[i] = null; }, `${S.fields[i].name} keeps ${S.zones.hand[i].length}`);
  closeOverlay();   // v33: a kept hand needs nothing more here
}
function finishBottom() {
  const { i, need, picked } = bottoming;
  if (picked.size !== need) return nope(`Pick ${need}.`);
  bottoming = null;
  change(() => {
    EV.quiet = true;
    const hand = S.zones.hand[i];
    S.zones.lib[i].push(...hand.filter((_, at) => picked.has(at)));
    // Draw 10, return 3: the returned cards are shuffled in, not left on the bottom.
    if (mullRule() === 'ten') S.zones.lib[i] = shuffled(S.zones.lib[i]);
    S.zones.hand[i] = hand.filter((_, at) => !picked.has(at));
    S.mull[i] = null;
  }, `${S.fields[i].name} keeps ${S.zones.hand[i].length - need}`);
  if (mullRule() === 'ten') shimmy(i);
  closeOverlay();   // v33: the cards are back, the hand is kept
}
/* Another player's hand opens as card backs, until Show cards is pressed. It closes again with the window. */
let shown = null;
function handView(i) {
  if (shown !== i || $('#overlay').hidden) shown = null;
  const shut = !seesHand(i) && shown !== i, show = () => { shown = i; handView(i); };
  if (bottoming && bottoming.i !== i) bottoming = null;
  const hand = S.zones.hand[i], lib = S.zones.lib[i], list = hand.map((o, at) => ({ o, at, n: 1 }));
  const opening = S.mull[i] !== null;
  openId = null;
  if (bottoming) {
    const b = bottoming, ten = mullRule() === 'ten';
    return overlay('center', zoneShell('Hand', 'Hand', i,
      el('p', { class: 'status' }, `${ten ? 'Return' : 'Put'} ${b.need} card${b.need > 1 ? 's' : ''} ${ten ? 'to the library' : 'on the bottom'}: ${b.picked.size} picked.`),
      el('div', { class: 'pileactions' }, btn(ten ? 'Return and shuffle' : 'Put on the bottom', finishBottom, { class: 'add', id: 'bottomdone', disabled: b.picked.size === b.need ? false : '' }), btn('Back', () => { bottoming = null; handView(i); })),
      zoneGrid(list, x => { b.picked.has(x.at) ? b.picked.delete(x.at) : b.picked.size < b.need && b.picked.add(x.at); handView(i); }, b.picked, null, { from: { src: 'hand', i } })),
      () => { bottoming = null; closeOverlay(); });
  }
  const rule = mullRule(), nextCost = rule === 'cmdr' ? S.mull[i] ?? 0 : 0, back = opening ? owed(i) : 0;
  overlay('center', zoneShell('Hand', `Hand (${hand.length})`, i,
    opening && hand.length ? el('p', { class: 'status' }, `Mulligans: ${S.mull[i]}. Another one ${nextCost ? `costs ${nextCost} card${nextCost > 1 ? 's' : ''}` : 'is free'}.${back && rule === 'ten' ? ` Keeping returns ${back}.` : ''}`) : null,
    !hand.length && lib.length ? el('label', { class: 'span' }, 'Mulligans', mullSelect(() => handView(i))) : null,
    el('div', { class: 'pileactions' },
      opening && hand.length ? btn('Keep hand', () => keepHand(i), { class: 'add', id: 'keephand' }) : null,
      opening && hand.length ? btn('Mulligan', () => newHand(i, true), { class: 'danger', id: 'mulligan' }) : null,
      !hand.length && lib.length ? btn(`Opening hand (${rule === 'ten' ? 10 : 7})`, () => newHand(i, false), { class: 'add', id: 'openinghand' }) : null,
      lib.length && !(opening && hand.length) ? btn('Draw', () => { drawCards(i, 1); handView(i); }, { class: 'add' }) : null,
      !opening && hand.length ? btn('Discard at random', () => { zoneMove(i, 'hand', rand(S.zones.hand[i].length), 'grave'); handView(i); }) : null,
      !opening && hand.length ? btn('Discard all', () => { change(() => { EV.quiet = true; S.zones.hand[i].forEach(o => bury('grave', i, stub(o, i))); addDid(i, { v: 'disc' }, S.zones.hand[i].length); S.zones.hand[i] = []; }, `${S.fields[i].name} discards ${hand.length}`); handView(i); }) : null,
      !opening && hand.length ? btn('Shuffle into library', () => { change(() => { EV.quiet = true; S.zones.lib[i] = shuffled([...S.zones.lib[i], ...S.zones.hand[i]]); S.zones.hand[i] = []; }, `${S.fields[i].name} shuffles their hand into the library`); shimmy(i); handView(i); }) : null,
      shut && hand.length ? btn('Show cards', show, { id: 'showhand' }) : null,
      !hand.length && !lib.length ? btn('Import a deck…', () => importDialog(i), { class: 'add' }) : null),
    zoneGrid(list, x => shut ? show() : zoneCard(i, 'hand', x.at, () => handView(i)), null, { src: 'hand', i, ...(shut ? { back: 1 } : {}) })));
}

/* ---------- library ---------- */
function libraryView(i) {
  lvReset();
  const lib = S.zones.lib[i], n = lib.length;
  const many = n > 1 ? howMany(n, 1) : null, x = () => many ? many.value() : 1;
  const mill = (dest, word) => () => {
    const k = x();
    change(() => { EV.quiet = true; S.zones.lib[i].splice(0, k).forEach(o => bury(dest, i, stub(o, i))); }, `${S.fields[i].name}: top ${k} to ${word}`);
    libraryView(i); toast(`Top ${k} to ${word}`);
  };
  openId = null;
  overlay('center', el('div', { class: 'dialog', role: 'dialog', 'aria-label': 'Library' },
    el('h2', {}, dot(i), `${S.fields[i].name} · Library (${n})`),
    many?.node,
    n ? el('div', { class: 'actions' },
      btn('Draw', () => { drawCards(i, x()); libraryView(i); }, { class: 'add' }), btn('Shuffle', () => { shuffleLibrary(i); libraryView(i); }, { class: 'zonebtn' }),
      btn('Look at top', () => peekView(i, 'top', x())), btn('Look at bottom', () => peekView(i, 'bottom', x())),
      btn('Top to graveyard', mill('grave', 'graveyard'), { class: 'danger' }), btn('Top to exile', mill('exile', 'exile'), { class: 'exilebtn' }),
      btn('Search library', () => searchLibrary(i), { class: 'add' }), btn(topShown(i) ? 'Hide the top card' : 'Play with top revealed', () => { S.opts.topUp = { ...S.opts.topUp, [i]: !topShown(i) }; persist(); render(); libraryView(i); }, { 'aria-pressed': String(topShown(i)) }), btn('Hand', () => handView(i), { class: 'zonebtn' }))
      : el('p', { class: 'where' }, 'The library is empty. Build the deck anywhere you like, then paste its list here.'),
    n > 1 ? el('small', { class: 'hint' }, 'Quantity counts for Draw, Look at and Top to.') : null,
    btn(n ? 'Import another deck…' : 'Import a deck…', () => importDialog(i), { class: n ? '' : 'add' }),
    btn('Close', closeOverlay, { class: 'cancel' })));
}
/* The top or bottom cards, the topmost (or lowest) first. */
function peekView(i, end, n, picked = new Set()) {
  const lib = S.zones.lib[i];
  n = Math.min(n, lib.length);
  if (n < 1) return libraryView(i);
  picked = new Set([...picked].filter(at => at < lib.length));
  plainArt(end === 'top' ? lib.slice(0, n) : lib.slice(-n));
  const list = Array.from({ length: n }, (_, k) => { const at = end === 'top' ? k : lib.length - 1 - k; return { o: lib[at], at, n: 1 }; });
  openId = null;
  const rest = word => () => {
    change(() => {
      EV.quiet = true;
      const l = S.zones.lib[i], part = shuffled(end === 'top' ? l.splice(0, n) : l.splice(-n));
      word === 'bottom' ? l.push(...part) : l.unshift(...part);
    }, `${S.fields[i].name}: ${n} to the ${word} in random order`);
    libraryView(i);
  };
  const back = dest => peekView(i, end, n - (dest && dest !== end ? 1 : 0));
  // Ticked cards move together, in library order (topmost first). The window stays open with the rest.
  const many = (dest, random = false) => () => {
    const ats = [...picked].sort((a, b) => a - b), stays = dest === end || dest === 'bottom' && end === 'bottom';
    const made = libMany(i, ats, dest, random);
    const again = () => peekView(i, end, n - (stays ? 0 : ats.length));
    if (made?.length && made.some(id => chooserRule(S.cards[id]))) askType(made.filter(id => chooserRule(S.cards[id])), { then: again });
    else again();
  };
  const ticks = { has: x => picked.has(x.at), flip: x => { picked.has(x.at) ? picked.delete(x.at) : picked.add(x.at); peekView(i, end, n, picked); } };
  const bar = picked.size ? el('div', { class: 'pileactions tickbar' },
    el('span', { class: 'tickcount' }, `${picked.size} ticked`),
    btn('To hand', many('hand'), { class: 'zonebtn' }), btn('To field', many('field'), { class: 'add' }),
    btn('Graveyard', many('grave'), { class: 'danger' }), btn('Exile', many('exile'), { class: 'exilebtn' }),
    btn('Library top', many('top'), { class: 'zonebtn' }), btn('Library bottom', many('bottom'), { class: 'zonebtn' }),
    btn('Library bottom, random order', many('bottom', true), { class: 'zonebtn' }),
    btn('Clear ticks', () => peekView(i, end, n), { class: 'cancel' })) : null;
  overlay('center', zoneShell('Library', `${end === 'top' ? 'Top' : 'Bottom'} ${n}`, i,
    el('p', { class: 'where' }, `${end === 'top' ? 'First is the top card.' : 'First is the bottom card.'} Tap a card to move it, or tick several.`),
    el('div', { class: 'pileactions' }, btn('Back', () => libraryView(i)), btn('All to bottom, random order', rest('bottom'), { class: 'zonebtn' }), btn('Shuffle library', () => { shuffleLibrary(i); libraryView(i); }, { class: 'zonebtn' })),
    bar,
    listMode() ? listView(libItems(i, list.map(x => ({ ...x, pos: true })), back), { text: true, win: `peek${i}${end}`, ticks: { has: x => picked.has(x.at), flip: x => ticks.flip(x) } })
      : zoneGrid(list, x => zoneCard(i, 'lib', x.at, back), null, { src: 'lib', i },
      { ticks, menu: (x, e) => libCardMenu(i, x.at, e.clientX, e.clientY, back) })), () => libraryView(i));
  withToggle($('#overlay .pileview'), () => peekView(i, end, n, picked));
}
let libQuery = '';
function searchLibrary(i, keep = false) {
  if (!keep) { libQuery = ''; lvReset(); }
  const input = el('input', { type: 'search', placeholder: 'Name or type', value: libQuery, autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Search library' });
  const box = el('div', { class: 'libhits' });
  const fill = () => {
    libQuery = input.value;
    const q = libQuery.trim().toLowerCase(), seen = new Map();
    S.zones.lib[i].forEach((o, at) => { if (seen.has(o)) seen.get(o).n++; else seen.set(o, { o, at, n: 1 }); });
    const list = [...seen.values()].map(x => ({ ...x, s: stub(x.o, i) })).filter(x => !q || x.s.n.toLowerCase().includes(q) || x.s.pn?.toLowerCase().includes(q) || x.s.faces.some(f => f.t.toLowerCase().includes(q)))
      .sort((a, b) => a.s.n.localeCompare(b.s.n));
    const back = () => searchLibrary(i, true);
    box.replaceChildren(listMode() ? listView(libItems(i, list.map(({ o, n }) => ({ o, n })), back), { win: `lib${i}` })
      : zoneGrid(list, x => zoneCard(i, 'lib', S.zones.lib[i].indexOf(x.o), back), null, { src: 'lib', i },
      { menu: (x, e) => libCardMenu(i, S.zones.lib[i].indexOf(x.o), e.clientX, e.clientY, back) }));
  };
  input.addEventListener('input', fill);
  openId = null;
  overlay('center', zoneShell('Library', `Library (${S.zones.lib[i].length})`, i, input,
    el('div', { class: 'pileactions' }, btn('Shuffle and close', () => { closeOverlay(); shuffleLibrary(i); }, { class: 'add', id: 'shuffleclose' }), btn('Back without shuffling', () => libraryView(i))), box), () => libraryView(i));
  withToggle($('#overlay .pileview'), () => searchLibrary(i, true));
  fill();
}
/* One card from the hand or library, enlarged. back(dest) is called after it moved, back() when it did not. */
function zoneCard(i, zone, at, back) {
  const o = S.zones[zone][i][at];
  if (o === undefined) return back();
  const s = stub(o, i), many = S.players > 1;
  const go = (dest, opts) => () => {
    const made = zoneMove(i, zone, at, dest, opts);
    if (made && chooserRule(S.cards[made])) askType([made], { then: () => back(dest) });
    else back(dest);
  };
  openId = null;
  overlay('preview', el('div', { class: 'view' },
    el('div', { class: 'pilebig' }, cardImage(s, true)),
    el('div', { class: 'panel' }, el('h2', {}, s.n),
      el('p', { class: 'where' }, `${S.fields[i].name} · ${zone === 'hand' ? 'hand' : 'library'}`),
      zone === 'hand' ? costLine(costNow(o, i)) : null,
      btn('To field', go('field'), { class: 'add' }),
      btn('To field, tapped', go('field', { tapped: true })),
      many ? btn('To another field…', () => layerDialog(() => zoneCard(i, zone, at, back), `${s.n}: which field?`, fieldChoices(i, f => go('field', { field: f })()))) : null,
      uses('stack') ? btn('To the stack', go('stack'), { class: 'stackbtn' }) : null,
      zone === 'lib' ? btn('To hand', go('hand'), { class: 'zonebtn' }) : null,
      btn(zone === 'hand' ? 'Discard' : 'To graveyard', go('grave'), { class: 'danger' }),
      btn('Exile', go('exile'), { class: 'exilebtn' }),
      btn('To library top', go('top'), { class: 'zonebtn' }), btn('To library bottom', go('bottom'), { class: 'zonebtn' }),
      textPanel(o, 0),
      btn('Choose printing…', () => printingDialog(o, () => zoneCard(i, zone, at, back))),
      btn('Back', () => back(), { class: 'cancel' }))), () => back());
}
/* From a graveyard or exile pile to hand or library. */
function pileToZone(zone, owner, key, dest) {
  const rec = findRec(zone, owner, key);
  const go = amount => {
    change(() => { EV.quiet = true; takeFromPile(zone, owner, key, amount); for (let k = 0; k < amount; k++) putZone(dest, owner, rec.o); },
      `${S.fields[owner].name}: ${amount > 1 ? `${amount} × ` : ''}${rec.n} from ${ZONES[zone].toLowerCase()} to ${HIDDEN_DEST[dest]}`);
    afterMove(zone, owner, key);
    toast(`${amount > 1 ? `${amount} × ` : ''}${rec.n} to ${HIDDEN_DEST[dest]}`);
  };
  if (rec.count === 1) return go(1);
  const many = howMany(rec.count);
  layerDialog(() => pileCard(zone, owner, key), `${rec.n} to ${HIDDEN_DEST[dest]}`, many.node, btn('Move', () => go(many.value()), { class: 'add' }));
}
function pileToLibrary(zone, owner) {
  // A card that died face down and was never identified cannot go back: it stays in the pile.
  const list = S.piles[zone][owner].filter(r => r.o !== UNKNOWN.o), n = list.reduce((k, r) => k + r.count, 0);
  if (!n) return nope('Identify those cards first.');
  change(() => {
    EV.quiet = true;
    S.zones.lib[owner] = shuffled([...S.zones.lib[owner], ...list.flatMap(r => Array(r.count).fill(r.o))]);
    S.piles[zone][owner] = S.piles[zone][owner].filter(r => r.o === UNKNOWN.o);
  }, `${S.fields[owner].name} shuffles ${n} from ${ZONES[zone].toLowerCase()} into the library`);
  shimmy(owner);
  pileView(zone, owner);
  toast(`${n} shuffled into the library`);
}

/* ---------- deck import ----------
   The last list of each player is kept on this device, to fill in the box again and to reshuffle for a new game. */
const DECK_STORE = 'battlefield-decks-v1';
const readStore = (key, blank) => { try { return JSON.parse(localStorage.getItem(key)) || blank; } catch { return blank; } };
const writeStore = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { nope('Could not save on this device.'); return false; } };
const MAX_DECK = 300;
const SKIP_PART = /^(sideboard|maybeboard|considering|tokens?|tokens? & extras|about|attractions|stickers)$/i;
const PLAIN_PART = /^(deck|main|mainboard|main deck|maindeck|creatures?|lands?|instants?|sorcer(y|ies)|artifacts?|enchantments?|planeswalkers?|battles?|spells?|other|companion)$/i;
function parseDeck(text) {
  const cards = [], cmd = [], missing = [];
  let part = 'main';
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim().replace(/^(\/\/|#+)\s*/, '');
    if (!line) continue;
    const head = line.replace(/\s*[([]\s*\d+\s*[)\]]\s*$/, '').replace(/:$/, '').trim();
    if (/^commanders?$/i.test(head)) { part = 'cmd'; continue; }
    if (SKIP_PART.test(head)) { part = 'skip'; continue; }
    if (PLAIN_PART.test(head) && !/^\d/.test(line)) { part = 'main'; continue; }
    let into = part;
    if (/^SB:/i.test(line)) continue;
    const tag = /\[([^\]]*)\]/.exec(line)?.[1] || '';   // Archidekt: [Commander{top}], [Maybeboard{noDeck}{noPrice}]
    if (/^commander\b/i.test(tag)) into = 'cmd';
    else if (/^(maybeboard|sideboard)\b|\{noDeck\}/i.test(tag)) into = 'skip';
    if (/\*CMDR\*/i.test(line)) into = 'cmd';
    if (into === 'skip') continue;
    const m = /^(\d+)\s*[xX]?\s+(.+)$/.exec(line);
    const qty = m ? Math.min(MAX_DECK, Number(m[1])) : 1;
    if (!qty) continue;
    const name = (m ? m[2] : line).replace(/\s*\^[^^]*\^/g, '').replace(/\s*\[[^\]]*\]/g, '').replace(/\s*\*[^*]*\*/g, '')
      .replace(/\s+\([A-Za-z0-9]{2,6}\)(\s+\S+)?\s*$/, '').replace(/\s+#.*$/, '').trim();
    if (!name) continue;
    const hit = CardDB.byName(name) || (/\//.test(name) ? CardDB.byName(name.split(/\s*\/+\s*/)[0]) : null);
    if (!hit) { missing.push({ name, qty, into }); continue; }
    // v26: a line written with a printed name ("Shadowbringers") keeps it, so those cards show as printed.
    const printed = CardDB.printedOf(name) || (/\//.test(name) ? CardDB.printedOf(name.split(/\s*\/+\s*/)[0]) : null);
    (into === 'cmd' ? cmd : cards).push({ o: hit.o, n: hit.n, qty, ...(printed?.o === hit.o ? { pn: printed.pn } : {}) });
  }
  return { cards, cmd, missing };
}
function importDialog(i, text = null) {
  if (!CardDB.ready) return dataDialog();
  const box = el('textarea', { rows: 10, placeholder: 'Commander\n1 Krenko, Mob Boss\n\nDeck\n1 Sol Ring\n35 Mountain', 'aria-label': 'Deck list', spellcheck: 'false', autocapitalize: 'off' });
  box.value = text ?? readStore(DECK_STORE, {})[i]?.text ?? '';
  layerDialog(() => libraryView(i), `Import a deck: ${S.fields[i].name}`,
    el('p', { class: 'where' }, 'Paste a text list, one card per line. Exports from Moxfield and Archidekt work. Sideboard and maybeboard are skipped.'),
    box, btn('Check list', () => { if (!box.value.trim()) return nope('Paste a list first.'); reviewDeck(i, box.value, parseDeck(box.value)); }, { class: 'add', id: 'checkdeck' }));
  $('#overlay .dialog').classList.add('wide');
}
const canLead = o => { const e = CardDB.info(o), t = e?.f[0].t || ''; return /\bLegendary\b/.test(t) && /\bCreature\b|\bVehicle\b|\bBackground\b|\bSpacecraft\b/.test(t) || /can be your commander/i.test(CardDB.textOf(o) || ''); };
/* What was found, before anything changes: pick the commander, fix names that were not found.
   v25: a name fixed here (the guess or any card found with Find) is kept on this device, so the same list imports cleanly next time. */
function reviewDeck(i, text, deck) {
  const total = deck.cards.reduce((n, c) => n + c.qty, 0) + deck.cmd.reduce((n, c) => n + c.qty, 0);
  const leads = [...new Map([...deck.cmd, ...deck.cards].filter((c, at) => at < deck.cmd.length || canLead(c.o)).map(c => [c.o, c])).values()];
  const pick = at => {
    const node = el('select', { 'aria-label': at ? 'Second commander' : 'Commander' }, el('option', { value: '' }, at ? 'No second commander' : 'No commander'),
      ...leads.map(c => el('option', { value: c.o }, c.n)));
    node.value = deck.cmd[at]?.o || '';
    return node;
  };
  const first = pick(0), second = pick(1);
  const fix = (x, at, card) => {
    CardDB.matchName(x.name, card.o);
    const missing = deck.missing.filter((_, k) => k !== at), add = { o: card.o, n: card.n, qty: x.qty };
    reviewDeck(i, text, x.into === 'cmd' ? { ...deck, cmd: [...deck.cmd, add], missing } : { ...deck, cards: [...deck.cards, add], missing });
  };
  const rows = deck.missing.map((x, at) => {
    const guess = CardDB.search(x.name, false, 1)[0];
    return el('div', { class: 'noterow missrow' }, el('span', {}, `${x.qty} × ${x.name}`),
      guess ? btn(`Use ${guess.n}`, () => fix(x, at, guess), { class: 'useguess' }) : el('small', {}, 'no match'),
      btn('Find…', () => openSearch(i, false, false, { title: `Match “${x.name}”`, query: x.name, onPick: card => fix(x, at, card), back: () => reviewDeck(i, text, deck) }), { class: 'findcard' }));
  });
  const replaces = S.zones.lib[i].length + S.zones.hand[i].length;
  layerDialog(() => importDialog(i, text), 'Check the deck',
    el('p', { class: 'now' }, `${total} cards found`),
    leads.length ? el('h4', {}, 'Commander') : null, leads.length ? first : null, leads.length > 1 ? second : null,
    rows.length ? el('h4', {}, `Not found (${rows.length})`) : null, rows.length ? el('div', { class: 'copylist' }, ...rows) : null,
    rows.length ? el('small', { class: 'hint' }, 'Lines that stay here are left out. A name you match is remembered on this device (Card data lists them).') : null,
    replaces ? el('p', { class: 'warn' }, `Replaces the ${replaces} cards now in ${S.fields[i].name}'s library and hand.`) : null,
    btn('Use this deck', () => {
      const lead = [...new Set([first.value, second.value].filter(Boolean))];
      const list = [...deck.cards, ...deck.cmd].flatMap(c => Array(c.qty).fill(c.o));
      for (const o of lead) list.splice(list.indexOf(o), 1);
      if (list.length > MAX_DECK) return nope(`A deck can hold ${MAX_DECK} cards here.`);
      if (!list.length) return nope('No cards to add.');
      useDeck(i, list, lead, text, printedMap([...deck.cards, ...deck.cmd]));
    }, { class: 'add', id: 'usedeck' }));
}
/* Deck lines written with a printed name: { oracle id: printed name }. */
const printedMap = lines => Object.fromEntries(lines.filter(c => c.pn).map(c => [c.o, c.pn]));
function useDeck(i, list, lead, text, pa = {}) {
  const all = readStore(DECK_STORE, {});
  all[i] = { list, cmd: lead, text, ...(Object.keys(pa).length ? { pa } : {}) };
  writeStore(DECK_STORE, all);
  let left = 0;
  motionReset();
  change(() => {
    EV.quiet = true;
    S.zones.lib[i] = shuffled(list); S.zones.hand[i] = []; S.mull[i] = null;
    if (Object.keys(pa).length) S.fields[i].pa = pa; else delete S.fields[i].pa;
    if (!lead.length) return;
    // The new deck's commanders replace those waiting in the command zone. One that is out on the field stays.
    for (const c of commandersOf(i)) if (waiting(c) && !lead.includes(c.o)) delete S.cards[c.id];
    for (const o of lead) {
      const have = commandersOf(i);
      if (have.some(c => (c.orig?.o ?? c.hid?.o ?? c.o) === o)) continue;
      if (have.length >= MAX_COMMANDERS) { left++; continue; }
      const s = stub(o, i), c = newCard({ o, n: s.n, faces: s.faces, token: false, pn: s.pn }, i);
      c.commander = true; c.section = 'Commander'; c.group = newGroup();
    }
  }, `${S.fields[i].name} imports a deck of ${list.length + lead.length}`);
  shimmy(i);
  plainArt(lead);
  handView(i);
  toast(left ? 'Deck ready. The commander on the field was kept, so the new one was not added.' : `${list.length} cards shuffled into the library`);
}

/* ---------- the stack ---------- */
const newStackId = () => 's' + S.nextId++;
const PERMANENT = ['Creature', 'Artifact', 'Enchantment', 'Planeswalker', 'Land', 'Battle'];
const stackItem = id => S.stack.find(x => x.id === id);
const stackName = x => x.kind === 'ability' ? `${x.n} (ability)` : x.kind === 'copy' ? `${x.n} (copy)` : x.n;
const stackStub = x => ({ ...stub(x.o, x.owner ?? null), n: x.n, face: x.fi || 0, ...(CardDB.info(x.o) || !x.faces ? {} : { faces: x.faces }) });
function addToStack(entry, by) {
  change(() => { S.stack.push({ id: newStackId(), o: entry.o, n: entry.n, by, owner: by, kind: 'spell', fi: 0 }); }, `${S.fields[by].name} casts ${entry.n}`);
  openStack();
  plainArt([entry.o]);
}
function abilityToStack(ids) {
  if (!ids.length) return;
  const first = S.cards[ids[0]], who = S.fields[sideOf(first)].name, what = ids.length > 1 ? `${ids.length} abilities` : `Ability of ${face(first).n}`;
  change(() => {
    for (const id of ids) {
      const c = S.cards[id], f = face(c);
      // A token looked up online is not in the saved list, so its picture is kept with the item.
      S.stack.push({ id: newStackId(), o: c.o, n: f.n, by: sideOf(c), owner: c.owner, kind: 'ability', fi: c.face, ...(CardDB.info(c.o) ? {} : { faces: structuredClone(c.faces) }) });
    }
  }, `${who}: ${what.toLowerCase().replace(face(first).n.toLowerCase(), face(first).n)} on the stack`);
  openStack();
}
/* A commander stays in the command zone until it resolves; cid says which card it is. */
function castCommander(id) {
  const c = S.cards[id];
  if (S.stack.some(x => x.cid === id)) return nope(`${face(c).n} is already on the stack.`);
  change(() => { S.stack.push({ id: newStackId(), o: c.o, n: face(c).n, by: c.owner, owner: c.owner, kind: 'cmd', fi: 0, cid: id }); }, `${S.fields[c.owner].name} casts ${face(c).n}`);
  openStack();
}
/* Leaves the stack. dest: 'resolve', 'grave', 'exile', 'hand' or null. Copies and abilities just go away, except a copy of a permanent spell, which becomes a token. */
function offStack(id, dest) {
  const x = stackItem(id);
  if (!x) return;
  const s = stackStub(x), permanent = pileTypes(s).some(t => PERMANENT.includes(t));
  let made = null;
  const how = dest === 'resolve' ? 'resolves' : dest === 'grave' ? 'countered' : dest === 'exile' ? 'exiled from the stack' : dest === 'hand' ? 'back to hand' : 'taken off the stack';
  change(() => {
    EV.quiet = true;
    S.stack = S.stack.filter(y => y.id !== id);
    if (x.kind === 'ability') return;
    if (x.kind === 'cmd') {
      const c = S.cards[x.cid];
      if (dest === 'resolve' && c && waiting(c)) { c.onField = true; c.field = x.by; c.section = naturalSection(c); c.order = S.nextId++; made = c.id; }
      return;
    }
    if (dest === 'resolve' && permanent) {
      const c = newCard({ o: x.o, n: s.n, faces: s.faces, token: x.kind === 'copy', pn: s.pn }, x.by);
      c.owner = x.owner; c.tcopy = x.kind === 'copy'; c.group = newGroup();
      (EV.from = new Map()).set(c.id, 'From the stack');
      normalize();
      if (c.owner === c.field) joinPile(c);
      made = c.id;
    } else if (x.kind === 'copy' || !dest) return;
    else if (dest === 'hand') putZone('hand', x.owner, x.o);
    else bury(dest === 'exile' ? 'exile' : 'grave', x.owner, s);
  }, `${stackName(x)} ${how}`);
  toast(`${stackName(x)}: ${how}`);
  if (made && chooserRule(S.cards[made])) askType([made]);
}
/* A small window over the board, and a button in the top bar that opens it again. Both are there only while something is on the stack.
   Whether it is open belongs to this screen, not to the game. */
let stackOpen = false, stackPos = null;
function openStack() { stackOpen = true; drawStack(); drawArrows(); }
function closeStack() { stackOpen = false; drawStack(); drawArrows(); }
function drawStack() {
  const list = uses('stack') ? [...S.stack].reverse() : [], button = $('#stackbtn'), pop = $('#stackpop');
  if (!list.length) stackOpen = false;
  button.hidden = !list.length;
  button.textContent = `Stack (${list.length})`;
  button.setAttribute('aria-pressed', String(stackOpen));
  pop.hidden = !stackOpen;
  if (!stackOpen) return pop.replaceChildren();
  const kind = { ability: 'ABILITY', copy: 'COPY' };
  pop.replaceChildren(
    el('div', { class: 'stackhead', title: 'Drag to move' }, el('strong', {}, `Stack (${list.length})`), btn('✕', closeStack, { 'aria-label': 'Close the stack' })),
    el('div', { class: 'stackrow' }, ...list.map((x, at) => el('button', { type: 'button', class: 'stackitem' + (at ? '' : ' top'), data: { item: x.id }, title: stackName(x),
      onclick: () => arrowing ? finishArrow(x.id) : stackDialog(x.id), 'aria-label': `${stackName(x)}, ${at ? `${at + 1} from the top` : 'top of the stack'}` },
      cardImage(stackStub(x)), dot(x.by, 'owner'), kind[x.kind] ? el('span', { class: 'kind' }, kind[x.kind]) : null))),
    el('small', { class: 'where' }, `Next: ${stackName(list[0])}`),
    btn('Resolve', () => offStack(S.stack.at(-1).id, 'resolve'), { class: 'add', id: 'resolvetop', title: 'Resolves the newest one' }));
  placeStack();
}
function placeStack() {
  const pop = $('#stackpop');
  if (pop.hidden) return;
  const top = $('#board').getBoundingClientRect().top, r = pop.getBoundingClientRect();
  const at = stackPos || { x: innerWidth - r.width - 14, y: top + 84 };
  pop.style.left = Math.max(4, Math.min(at.x, innerWidth - r.width - 4)) + 'px';
  pop.style.top = Math.max(4, Math.min(at.y, innerHeight - r.height - 4)) + 'px';
}
/* The window is moved by its title. */
function moveStack(e) {
  const pop = $('#stackpop');
  if (e.button > 0 || !e.target.closest('.stackhead') || e.target.closest('button')) return;
  const r = pop.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
  pop.setPointerCapture(e.pointerId);
  const go = m => { stackPos = { x: m.clientX - dx, y: m.clientY - dy }; placeStack(); drawArrows(); };
  const stop = () => { pop.removeEventListener('pointermove', go); pop.removeEventListener('pointerup', stop); pop.removeEventListener('pointercancel', stop); };
  pop.addEventListener('pointermove', go); pop.addEventListener('pointerup', stop); pop.addEventListener('pointercancel', stop);
}
function stackDialog(id) {
  const x = stackItem(id);
  if (!x) return closeOverlay();
  const s = stackStub(x), act = dest => () => { closeOverlay(); offStack(id, dest); };
  const by = el('select', { 'aria-label': 'Whose it is' }, ...Array.from({ length: S.players }, (_, i) => el('option', { value: i }, S.fields[i].name)));
  by.value = String(x.by);
  by.addEventListener('change', () => {
    const to = Number(by.value);
    // A spell from the search box belongs to whoever is picked; one from a hand keeps its owner.
    change(() => { const y = stackItem(id); if (y.owner === y.by && y.kind !== 'ability') y.owner = to; y.by = to; }, `${x.n} is ${S.fields[to].name}'s`);
    stackDialog(id);
  });
  const real = x.kind === 'spell';
  openId = null;
  overlay('preview', el('div', { class: 'view' }, el('div', { class: 'pilebig' }, cardImage(s, true)),
    el('div', { class: 'panel' }, el('h2', {}, stackName(x)), el('label', { class: 'span' }, 'Player', by),
      btn('Resolve', act('resolve'), { class: 'add' }),
      btn('Countered', act('grave'), { class: 'danger' }),
      real ? btn('Exile it', act('exile'), { class: 'exilebtn' }) : null,
      real && uses('library') ? btn('To hand', act('hand'), { class: 'zonebtn' }) : null,
      btn('Copy it', () => { closeOverlay(); change(() => { S.stack.push({ ...structuredClone(x), cid: undefined, id: newStackId(), kind: x.kind === 'ability' ? 'ability' : 'copy' }); }, `${x.n} copied on the stack`); }, { class: 'stackbtn' }),
      btn('Draw line…', () => { closeOverlay(); stackOpen = true; startArrow([id]); }),
      btn('Take off the stack', act(null)),
      textPanel(x.o, x.fi || 0),
      btn('Close', closeOverlay, { class: 'cancel' }))));
}

/* ---------- lines ----------
   Drawn over the board from a card (or something on the stack) to another card, something on the stack, or a player's name.
   They follow the cards and go when the turn ends. The first click on one selects it, a second click removes it. */
let arrowing = null;   // where the new lines start: a list of ids
const playerOf = id => /^p\d$/.test(id) && Number(id[1]) < S.players ? Number(id[1]) : null;
const arrowName = id => S.cards[id] ? face(S.cards[id]).n : stackItem(id)?.n || (playerOf(id) !== null ? S.fields[playerOf(id)].name : null);
function startArrow(ids) { attaching = null; exiling = null; arrowing = [...ids]; render(); }
function addArrows(from, b) {
  const seen = new Set();
  for (const a of from) {
    // Tokens drawn as one tile get one line.
    const node = arrowNode(a) || a;
    if (a === b || seen.has(node)) continue;
    seen.add(node);
    if (!S.arrows.some(x => x.a === a && x.b === b)) S.arrows.push({ a, b });
  }
  persist(); render();
}
function finishArrow(b) {
  const from = arrowing.filter(a => a !== b);
  if (!from.length) return nope('Pick a different card.');
  arrowing = null;
  if (combatLine(from, b)) return;   // v29: in the Attack and Block steps a line from a creature declares it
  addArrows(from, b);
}
function removeArrow(x) { S.arrows = S.arrows.filter(y => y !== x); persist(); drawArrows(); }
function clearArrows() { S.arrows = []; persist(); render(); }
// v26: a line to a player ends at their life total when it shows, otherwise at their name, and points at its middle.
const arrowNode = id => playerOf(id) !== null ? document.querySelector(`#board .field[data-field="${playerOf(id)}"] .lifenum`) || document.querySelector(`#board .field[data-field="${playerOf(id)}"] .name`)
  : tabHost(document.querySelector(`#board .card[data-id="${id}"], #stackpop [data-item="${id}"]`))
  || [...document.querySelectorAll('#board .stack.compact')].find(n => n.dataset.ids.split(',').includes(id))?.querySelector('.card') || null;
// v31: an attachment past the fourth tab has no tab; its line goes to the card it is on.
const tabHost = n => n?.classList.contains('tabmore') ? n.closest('.stack').querySelector('.card.host') : n;
/* The part of a card that shows: behind a fan only its name strip. `box` is the picture, for lines that leave or arrive at its edge.
   v58: a card scrolled out of sight gives the nearest point at the edge of what shows, with `out` = which way it lies. */
function arrowSpot(id) {
  const n = arrowNode(id);
  if (!n) return null;
  const strip = n.matches('.attached:not(.tab), .piled'), player = playerOf(id) !== null;
  // v26.1: a player is the text itself ("♥ 34" or the name), not the whole button, so the tip lands on the number.
  let r = n.getBoundingClientRect();
  if (player) { const t = document.createRange(); t.selectNodeContents(n); const q = t.getBoundingClientRect(); if (q.width && q.height) r = q; }
  let x = r.left + r.width / 2, y = strip ? r.top + 8 : r.top + r.height / 2;
  const popup = n.closest('#stackpop'), views = (popup ? [n.closest('.stackrow')] : [n.closest('.body'), $('#board')].filter(Boolean)).map(b => b.getBoundingClientRect());
  const x0 = x, y0 = y;
  for (const q of views) { x = Math.max(q.left + 6, Math.min(q.right - 6, x)); y = Math.max(q.top + 6, Math.min(q.bottom - 6, y)); }
  if (views.some(q => x0 < q.left || x0 > q.right || y0 < q.top || y0 > q.bottom)) {
    return popup || player || views.some(q => !q.width || !q.height) ? null : { x, y, r: 0, out: [x0 - x, y0 - y], box: { left: x, right: x, top: y, bottom: y } };
  }
  const art = !strip && !player && n.querySelector('.art')?.getBoundingClientRect(), b = art && art.width ? art : r;
  return { x: x0, y: y0, r: player ? 0 : strip ? 8 : Math.min(r.width, r.height) * .3, ...(player ? { hw: r.width / 2 + 3, hh: r.height / 2 + 3 } : {}),
    // What shows of it: a card half under the edge of its field has its edge there.
    box: { left: b.left, right: b.right, top: Math.max(b.top, ...views.map(q => q.top)), bottom: Math.min(strip ? b.top + 16 : b.bottom, ...views.map(q => q.bottom)) } };
}
/* v58: one fight at a time. What is pointed at (a list of ids or line keys) or was clicked (one key) keeps its lines, the others fade. Only looks:
   on this screen, never saved or sent. Every drawn part has `keys`: the cards, players and lines it belongs to. */
let lineHover = null, lineHeld = null;
function paintLines() {
  const parts = [...$('#arrows').children], has = n => n.keys.some(k => f.includes(k));
  if (lineHeld && !parts.some(n => n.keys.includes(lineHeld))) lineHeld = null;
  let f = lineHeld ? [lineHeld] : !drag && !arrowing && lineHover || [];
  if (!parts.some(has)) f = [];
  for (const n of parts) {
    const on = f.length > 0 && has(n);
    n.classList.toggle('on', on); n.classList.toggle('off', f.length > 0 && !on);
    n.classList.toggle('picked', !!lineHeld && n.line === lineHeld && lineHeld[0] !== 'T');
  }
}
const holdLine = key => { lineHeld = key; paintLines(); };
/* A line can lie over a button in a header: the button goes first. */
const underLine = e => e.isTrusted && document.elementsFromPoint(e.clientX, e.clientY).find(n => !n.closest('#arrows'))?.closest('.field > header button, .field header button, #top button');
function clickLine(e, key, remove) {
  const b = underLine(e);
  e.stopPropagation();
  if (b) return b.click();
  if (remove && lineHeld === key) { lineHeld = null; remove(); paintLines(); } else holdLine(key);
}
function watchLines() {
  const at = n => {
    const line = n.closest?.('#arrows [data-line]');
    if (line) return [line.dataset.line];
    const tile = n.closest?.('#board .stack.compact'), card = n.closest?.('#board .card[data-id], #stackpop [data-item]'), life = n.closest?.('#board .field .lifenum, #board .field header .name');
    return tile ? tile.dataset.ids.split(',') : card ? [card.dataset.id || card.dataset.item] : life ? [`p${life.closest('.field').dataset.field}`] : null;
  };
  document.addEventListener('pointerover', e => {
    const to = e.pointerType === 'mouse' ? at(e.target) : null;
    if (String(to) !== String(lineHover)) { lineHover = to; paintLines(); }
  });
  document.addEventListener('pointerdown', e => { if (lineHeld && !e.target.closest?.('#arrows')) holdLine(null); }, true);
}
/* The attackers of one target from one field are joined: a thin line from each to a point just clear of their row, and one thick arrow from there.
   Where that point lies goes by the cards on the screen alone, so every device joins them in the same way. */
function joinAttacks(list) {
  const groups = new Map();
  for (const x of list) { if (!groups.has(x.group)) groups.set(x.group, []); groups.get(x.group).push(x); }
  const out = [], level = new Map();
  for (const [key, all] of groups) {
    const t = arrowSpot(all[0].b), stems = new Map();   // tokens drawn as one tile share a line
    if (!t) continue;
    for (const x of all) {
      const n = arrowNode(x.a), p = arrowSpot(x.a);
      if (p) stems.has(n) ? stems.get(n).list.push(x) : stems.set(n, { p, list: [x] });
    }
    if (stems.size) out.push({ key, all, t, stems: [...stems.values()], field: key.split('>')[0] });
  }
  for (const g of out) {
    const seen = g.stems.filter(s => !s.p.out), by = seen.length ? seen : g.stems, mid = by.reduce((z, s) => z + s.p.x, 0) / by.length;
    const top = Math.min(...by.map(s => s.p.box.top)), low = Math.max(...by.map(s => s.p.box.bottom));
    const down = g.t.y > low, edge = down ? low : top, room = Math.abs(g.t.y - edge), x = mid + (g.t.x - mid) * .3;
    Object.assign(g, { down, edge, room, x, side: `${g.field}${down}` });
  }
  // Groups from one row meet at different heights, so that they do not lie on each other.
  for (const g of [...out].sort((a, b) => Math.abs(a.t.x - a.x) - Math.abs(b.t.x - b.x))) {
    const k = level.get(g.side) || 0;
    level.set(g.side, k + 1);
    g.y = g.edge + (g.down ? 1 : -1) * (14 + 9 * k);
  }
  return out;
}
function drawArrows() {
  const svg = $('#arrows'), before = S.arrows.length;
  S.arrows = S.arrows.filter(x => arrowName(x.a) && arrowName(x.b));
  if (S.arrows.length !== before) persist();
  const clear = $('#cleararrows');
  clear.hidden = !S.arrows.length;
  clear.textContent = `Clear lines (${S.arrows.length})`;
  const make = (tag, props, ...kids) => { const n = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(props)) n.setAttribute(k, v); n.append(...kids); return n; };
  const unit = (x, y) => { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; };
  // v58: all black edges lie under all colors, so no line cuts another one where they cross. Then the numbers, and what can be clicked.
  const edges = [], inks = [], hits = [], tags = [];
  const path = (d, w, stroke, more) => make('path', { d, fill: 'none', stroke, 'stroke-width': w, 'stroke-linecap': 'round', ...more });
  const shape = (points, fill, more) => make('polygon', { points, fill, 'stroke-linejoin': 'round', ...more });
  const tip = (x, y, ux, uy, z) => `${x},${y} ${x - ux * z - uy * z * .62},${y - uy * z + ux * z * .62} ${x - ux * z + uy * z * .62},${y - uy * z - ux * z * .62}`;
  const put = (o, { d, w, colour, dash, head, extra = [], out = [] }) => {
    const edge = make('g', {}, path(d, w + 4, '#000')), ink = make('g', { class: 'ink' }, path(d, w, colour, dash ? { 'stroke-dasharray': dash, 'stroke-linecap': 'butt' } : {}));
    // An end that is scrolled out of sight: a small head at the edge, pointing at where the card is.
    for (const p of out) if (p.out) { const [ux, uy] = unit(...p.out); extra.push(['polygon', { points: tip(p.x + ux * 5, p.y + uy * 5, ux, uy, 13) }]); }
    for (const points of head ? [head] : []) { edge.append(shape(points, '#000', { stroke: '#000', 'stroke-width': 4 })); ink.append(shape(points, colour, { class: 'tip' })); }
    for (const [tag, props] of extra) { edge.append(make(tag, { ...props, fill: '#000', stroke: '#000', 'stroke-width': 4 })); ink.append(make(tag, { ...props, class: 'tip', fill: colour })); }
    for (const n of [edge, ink]) { n.keys = o.keys; n.line = o.line; }
    edges.push(edge); inks.push(ink);
    const hit = make('g', { class: o.cls }, make('title', {}), path(o.hit || d, o.wide || 18, 'transparent', { class: 'hit' }));
    hit.firstChild.textContent = o.title; hit.dataset.line = hit.line = o.line; hit.keys = o.keys;
    hit.addEventListener('click', e => clickLine(e, o.line, o.remove));
    hits.push(hit);
  };
  // `split`: the attackers whose damage is assigned from this number.
  const tag = (x, y, text, colour, keys, line, { from, to, split = [], cls = '', title = 'Damage' }) => {
    const w = 14 + String(text).length * 9, t = make('g', { class: 'dmgtag' + (split.length ? ' split' : '') + cls, transform: `translate(${Math.round(x)},${Math.round(y)})` },
      make('title', {}, split.length ? 'Damage. Tap to split it' : title),
      make('rect', { x: -w / 2, y: -13, width: w, height: 26, rx: 13, fill: '#10131a', stroke: colour, 'stroke-width': 3 }),
      make('text', { x: 0, y: 6, 'text-anchor': 'middle', fill: '#fff', 'font-size': 17, 'font-weight': 800 }, String(text)));
    if (from) t.dataset.from = from;
    if (to) t.dataset.to = to;
    t.dataset.line = line; t.keys = keys;
    t.addEventListener('click', e => { if (split.length) { e.stopPropagation(); assignDialog(split); } else clickLine(e, line); });
    tags.push(t);
  };
  /* One line by itself. v24: a curve bent to its own left, so A→B and B→A bow apart instead of lying on top of each other. The bend depends only on
     the two ends and the line's place in S.arrows, so every device draws the same curve. */
  const single = (o, p, q, colour, nth = 0) => {
    const len = Math.hypot(q.x - p.x, q.y - p.y) || 1, ux = (q.x - p.x) / len, uy = (q.y - p.y) / len;
    const bend = Math.min(len * .22, 90) * (1 + nth * .6), cx = (p.x + q.x) / 2 + uy * bend, cy = (p.y + q.y) / 2 - ux * bend;
    const [sx0, sy0] = unit(cx - p.x, cy - p.y), [ex0, ey0] = unit(q.x - cx, q.y - cy);
    // A player's end stops at the edge of the number's text, whichever side the line comes from.
    const qr = q.hw ? Math.min(q.hw / (Math.abs(ex0) || 1e-6), q.hh / (Math.abs(ey0) || 1e-6)) : Math.min(q.r, len * .2);
    const sx = p.x + sx0 * Math.min(p.r, len * .2), sy = p.y + sy0 * Math.min(p.r, len * .2), ex = q.x - ex0 * qr, ey = q.y - ey0 * qr;
    put({ ...o, hit: `M${sx},${sy} Q${cx},${cy} ${ex},${ey}` }, { d: `M${sx},${sy} Q${cx},${cy} ${ex - ex0 * 16},${ey - ey0 * 16}`, w: 5, colour, head: tip(ex, ey, ex0, ey0, 16), out: [p] });
    return [sx, sy, cx, cy, ex, ey];
  };
  // A number on a long line stands at its middle, or a little further along where it would cover a button.
  const taken = [...document.querySelectorAll('.field header button, #top button')].map(b => b.getBoundingClientRect()).filter(r => r.width);
  const along = (x0, y0, cx, cy, x1, y1) => {
    const at = t => [(1 - t) ** 2 * x0 + 2 * t * (1 - t) * cx + t * t * x1, (1 - t) ** 2 * y0 + 2 * t * (1 - t) * cy + t * t * y1];
    return [.5, .42, .58, .34, .66, .26, .74, .2, .8].map(at).find(([x, y]) => !taken.some(r => x > r.left - 20 && x < r.right + 20 && y > r.top - 14 && y < r.bottom + 14)) || at(.5);
  };
  // v29: combat lines come from the cards (attacking, blocking), plain lines from S.arrows.
  const combat = drag ? [] : combatLines(), pairs = new Map();   // plain lines between the same two things in the same direction bow further out, one after another
  for (const x of drag ? [] : S.arrows) {
    const p = arrowSpot(x.a), q = arrowSpot(x.b), line = `${x.a}>${x.b}`;
    if (!p || !q || p.out && q.out) continue;
    const nth = pairs.get(line) || 0;
    pairs.set(line, nth + 1);
    single({ cls: 'arrow', line, keys: [x.a, x.b, line], title: `${arrowName(x.a)} → ${arrowName(x.b)}. Click to select, click again to remove`, remove: () => removeArrow(x) },
      p, q, COLORS[S.cards[x.a] ? sideOf(S.cards[x.a]) : stackItem(x.a).by][1], nth);
  }
  for (const { key, all, t, stems, x: jx, y: jy, down } of joinAttacks(combat.filter(x => x.kind === 'attackline'))) {
    const colour = COLORS[all[0].side][1], to = all[0].b, trunk = `T${key}`, dmg = all[0].part, split = all.filter(x => x.split).map(x => x.split);
    const keyOf = x => `${x.a}>${x.b}`, one = s => ({ cls: 'arrow combat attackline', line: keyOf(s.list[0]), title: s.list[0].title, remove: s.list[0].remove });
    if (stems.length === 1) {
      const [s] = stems, n = s.list.length, line = keyOf(s.list[0]), keys = [...s.list.flatMap(x => [x.a, keyOf(x)]), to];
      if (s.p.out && t.out) continue;
      const at = single({ ...one(s), keys }, s.p, t, colour);
      if (dmg || n > 1) tag(...along(...at), dmg ? partText(all.map(x => x.part)) : `×${n}`, colour, keys, line, { from: s.list[0].a, to, split, title: dmg ? 'Damage' : `${n} attackers` });
      continue;
    }
    const s = down ? 1 : -1, keys = [trunk, to, ...all.flatMap(x => [x.a, keyOf(x)])];
    for (const st of stems) {
      const { p, list } = st, y = p.out ? p.y : down ? p.box.bottom : p.box.top, own = [...list.flatMap(x => [x.a, keyOf(x)]), to, trunk];
      put({ ...one(st), keys: own, wide: 14 }, { d: `M${p.x},${y} C${p.x},${jy} ${(p.x + jx) / 2},${jy} ${jx},${jy}`, w: 3.5, colour, out: [p] });
      // Each attacker's own number, shown while this fight is in focus.
      if (dmg) tag(p.x + (list[0].split ? 34 : 0), y - s * 2, partText(list.map(x => x.part)), colour, own, keyOf(list[0]), { from: list[0].a, to, cls: ' own' });
    }
    const dx = t.x - jx, dy = t.y - jy, steep = Math.abs(dy) > Math.abs(dx) * .35;
    const cx = jx + dx * (steep ? .12 : .5), cy = steep ? jy + dy * .5 : Math.min(jy, t.y) - Math.min(40, Math.abs(dx) * .12), [ux, uy] = unit(t.x - cx, t.y - cy);
    const r = t.hw ? Math.min(t.hw / (Math.abs(ux) || 1e-6), t.hh / (Math.abs(uy) || 1e-6)) : t.r, ex = t.x - ux * r, ey = t.y - uy * r;
    put({ cls: 'trunk', line: trunk, keys, title: `${all.length} attack ${targetName(to)}. Click to see only these`, hit: `M${jx},${jy} Q${cx},${cy} ${ex},${ey}`, wide: 22 },
      { d: `M${jx},${jy} Q${cx},${cy} ${ex - ux * 20},${ey - uy * 20}`, w: 8, colour, head: tip(ex, ey, ux, uy, 23) });
    tag(...along(jx, jy, cx, cy, ex, ey), dmg ? partText(all.map(x => x.part)) : `×${all.length}`, colour, keys, trunk, { to, split, cls: ' total', title: dmg ? 'Damage that gets through' : `${all.length} attackers` });
  }
  // Blocks: one dashed line each, a dot at the blocker and a bar at the attacker. What a card takes stands beside that card.
  const fights = new Map();
  let low = 0;   // blocks between cards side by side hang under them, each at its own depth
  for (const x of combat) if (x.kind === 'blockline') { if (!fights.has(x.b)) fights.set(x.b, []); fights.get(x.b).push(x); }
  for (const [att, list] of fights) {
    const q = arrowSpot(att), wide = q ? q.box.right - q.box.left : 0, step = Math.min(18, wide / list.length), all = [att, ...list.flatMap(x => [x.a, `${x.a}>${att}`])];
    if (!q) continue;
    let far = -1;
    list.forEach((x, i) => {
      const p = arrowSpot(x.a), colour = COLORS[x.side][1], line = `${x.a}>${att}`, keys = [x.a, att, line];
      if (!p || p.out && q.out) return;
      const level = p.box.bottom > q.box.top && q.box.bottom > p.box.top, s1 = level || q.y > p.y ? 1 : -1, s2 = level ? 1 : -s1;   // which side of each card: 1 = its lower edge
      const x1 = p.x, y1 = p.out ? p.y : s1 > 0 ? p.box.bottom : p.box.top, x2 = q.x + (i - (list.length - 1) / 2) * step, y2 = q.out ? q.y : (s2 > 0 ? q.box.bottom : q.box.top) + s2 * 5;
      const pull = level ? 26 + 15 * (low++ % 5) : Math.max(24, Math.min(90, Math.abs(y2 - y1) * .5)), bar = Math.min(18, step - 2);
      put({ cls: 'arrow combat blockline', line, keys, title: x.title, remove: x.remove, wide: 16 }, { d: `M${x1},${y1} C${x1},${y1 + s1 * pull} ${x2},${y2 + s2 * pull} ${x2},${y2}`, w: 3.5, colour, dash: '11 7', out: [p, q],
        extra: [...(p.out ? [] : [['circle', { cx: x1, cy: y1, r: 5 }]]), ...(q.out ? [] : [['rect', { x: x2 - bar / 2, y: y2 - 3, width: bar, height: 6, rx: 2 }]])] });
      if (x.part && !p.out) tag(x1, y1 + s1 * 15, partText([x.part]), COLORS[sideOf(S.cards[att])][1], keys, line, { from: att, to: x.a, split: x.split ? [x.split] : [] });
      far = -s2;
    });
    if (list[0].back && !q.out) tag(q.x, far > 0 ? q.box.bottom : q.box.top, partText(list.map(x => x.back)), COLORS[list[0].side][1], all, `${list[0].a}>${att}`, { from: list.map(x => x.a).join(), to: att, title: 'Damage it takes' });
  }
  svg.replaceChildren(...edges, ...inks, ...hits, ...tags);
  paintLines();
  arrowSig = spotsSig();
}
/* v28.1: where every line end is right now. If anything moved without a redraw (the top bar or a header changed height,
   a picture arrived), the lines are drawn again. */
let arrowSig = '';
const spotsSig = () => [...S.arrows, ...combatLines()].map(x => [x.a, x.b].map(id => { const s = arrowSpot(id); return s ? `${Math.round(s.x)},${Math.round(s.y)}` : '-'; }).join('>')).join('|');
function watchArrows() {
  watchLines();
  const ro = new ResizeObserver(moveArrows);
  ro.observe($('#board')); ro.observe(document.body);
  setInterval(() => { if ((S.arrows.length || combatLines().length) && !drag && !arrowFrame && spotsSig() !== arrowSig) drawArrows(); }, 400);
}
let arrowFrame = 0;
const moveArrows = () => { if ((S.arrows.length || combatLines().length) && !arrowFrame) arrowFrame = requestAnimationFrame(() => { arrowFrame = 0; drawArrows(); }); };

/* ---------- card text and rulings ---------- */
let textOpen = false, rulingsOf = null;   // remembered, because the window is drawn again when a picture arrives
function textPanel(o, faceIndex) {
  const info = CardDB.info(o);
  if (!info) return null;
  const text = CardDB.textOf(o, faceIndex), f = info.f[faceIndex] || info.f[0];
  const box = el('div', { class: 'rulings' });
  const load = async () => {
    rulingsOf = o;
    box.replaceChildren(el('p', { class: 'where' }, 'Looking up rulings…'));
    let list = null, why = 'Could not load the rulings. They need an internet connection.';
    try { list = await CardDB.rulings(o); } catch (e) { if (e.wait) why = waitText(e); }
    box.replaceChildren(...(list === null ? [el('p', { class: 'where' }, why), btn('Try again', load)]
      : list.length ? list.map(r => el('p', {}, el('small', {}, r.d), ' ', r.t)) : [el('p', { class: 'where' }, 'No rulings for this card.')]));
  };
  if (rulingsOf === o) load(); else box.append(btn('Rulings', load));
  const more = el('details', { class: 'more cardtext', ...(textOpen ? { open: '' } : {}) }, el('summary', {}, 'Card text'),
    el('p', { class: 'where' }, [f.mc, f.t].filter(Boolean).join(' · ')),
    ...(text === null ? [btn('Update card data to see the text', dataDialog)] : (text || 'No rules text.').split('\n').filter(Boolean).map(t => el('p', {}, t))), box);
  more.addEventListener('toggle', () => { textOpen = more.open; });
  return more;
}

/* ---------- choosing a printing ----------
   One choice per card name, for every copy, remembered for later games. Kept outside the board, so Undo does not touch it. */
const PICKED_STORE = 'battlefield-art-picked-v1';
let PICKED = {};
const artOf = o => PICKED[o] || ART[o];
function printingDialog(o, back) {
  const name = CardDB.info(o)?.n || 'Card';
  const grid = el('div', { class: 'pilegrid prints' }), status = el('p', { class: 'where', role: 'status' }, 'Looking up printings…');
  const more = btn('Show more', () => load(), { hidden: '' });
  let next = null, shown = 0;
  const use = f => {
    if (f) PICKED[o] = f; else delete PICKED[o];
    writeStore(PICKED_STORE, PICKED);
    render(); back();
    toast(f ? `${name}: printing chosen` : `${name}: normal picture`);
  };
  async function load() {
    more.hidden = true;
    try {
      const page = await CardDB.printings(o, next);
      next = page.next; shown += page.list.length;
      grid.append(...page.list.map(p => {
        const node = el('button', { type: 'button', class: 'print' + (PICKED[o]?.[0].img === p.f[0].img ? ' chosen' : ''), onclick: () => use(p.f) },
          el('img', { src: p.f[0].img, alt: '', loading: 'lazy' }), el('small', {}, `${p.set} · ${p.code} ${p.no} · ${p.year}`));
        node.peek = p.f[0];
        return node;
      }));
      status.textContent = shown ? `${shown}${next ? '+' : ''} printing${shown === 1 ? '' : 's'}, newest first. The choice counts for every copy of this card.` : 'Scryfall lists no printings for this card.';
      more.hidden = !next;
    } catch (e) { status.textContent = e.wait ? waitText(e) : 'Could not load the printings. They need an internet connection.'; more.textContent = 'Try again'; more.hidden = false; }
  }
  openId = null;
  overlay('center', el('div', { class: 'pileview', role: 'dialog', 'aria-label': 'Choose a printing' },
    el('div', { class: 'pilehead' }, el('h2', {}, `Printing: ${name}`), btn('Back', back)), status,
    PICKED[o] ? btn('Use the normal picture', () => use(null)) : null,
    el('div', { class: 'pilebody' }, grid, more)), back);
  load();
}

/* ---------- Scryfall log ----------
   Every time Scryfall told the app to slow down, and how many lookups were made. Kept on the device by cards.js, outside the board. */
const waitText = e => `Lookups are paused: Scryfall asked the app to slow down, or did not answer. Try again in ${e.wait} seconds.`;
function scryfallDialog() {
  const { n, since, log } = CardDB.traffic(), day = t => new Date(t).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
  layerDialog(featuresDialog, 'Scryfall log',
    el('p', { class: 'status' }, n ? `${n} lookup${n === 1 ? '' : 's'} since ${day(since)}. Slow-downs: ${log.length || 'none so far'}.` : 'No lookups yet.'),
    log.length ? el('div', { class: 'copylist tall slowlog' }, ...log.map(x => el('p', {}, el('time', {}, new Date(x.t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })),
      el('b', {}, x.what), x.name ? el('span', {}, x.name) : null, x.sure ? null : el('small', {}, 'Possible slow-down: the lookup failed without a reason. It can also be a bad connection.')))) : null,
    el('small', { class: 'hint' }, 'After a slow-down the app waits 30 seconds. Card pictures are not counted; Scryfall sets no limit for them.'),
    n || log.length ? btn('Clear', () => { CardDB.clearTraffic(); scryfallDialog(); }, { class: 'danger' }) : null);
}

/* ---------- match history ----------
   A finished game is written down when the game is reset. */
const MATCH_STORE = 'battlefield-matches-v1', MAX_MATCHES = 200;
const spanText = ms => { const m = Math.round(ms / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const wonBy = (g, i) => g.win != null && (g.teams ? Math.floor(g.win / g.teams) === Math.floor(i / g.teams) : g.win === i);
function matchesDialog() {
  const list = readStore(MATCH_STORE, []);
  const rows = list.map((g, at) => el('div', { class: 'match' },
    el('div', { class: 'matchhead' }, el('b', {}, new Date(g.t).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })),
      el('small', {}, `${g.turns} round${g.turns === 1 ? '' : 's'}${g.start ? ` · ${spanText(g.t - g.start)}` : ''}`),
      btn('✕', () => layerDialog(matchesDialog, 'Delete this game?', btn('Delete', () => { writeStore(MATCH_STORE, readStore(MATCH_STORE, []).filter((_, k) => k !== at)); matchesDialog(); }, { class: 'danger' })), { 'aria-label': 'Delete this game' })),
    ...g.players.map((p, i) => el('p', { class: wonBy(g, i) ? 'won' : '' }, wonBy(g, i) ? '🏆 ' : '', p.n, p.c.length ? el('small', {}, ` ${p.c.join(' + ')}`) : null)),
    g.win == null ? el('small', { class: 'hint' }, 'No winner written down') : null));
  layerDialog(featuresDialog, 'Match history', el('div', { class: 'copylist tall' }, ...(rows.length ? rows : [el('p', { class: 'where' }, 'No games yet. When you reset a game you can save it here.')])));
  $('#overlay .dialog').classList.add('wide');
}
/* The extra rows in the Reset window, and what they do before and after the board is cleared. */
function resetExtras() {
  const result = el('select', { 'aria-label': 'Match history' }, el('option', { value: 'no' }, 'Don’t save'), el('option', { value: '' }, 'Save, no winner'),
    ...Array.from({ length: S.players }, (_, i) => el('option', { value: i }, `${teamName(i)} won`)));
  const inside = [...Array(S.players).keys()].filter(i => S.out[i] !== 'dead');
  result.value = S.players > 1 && inside.length && inside.every(i => allies(i, inside[0])) ? String(inside[0]) : S.turn > 1 ? '' : 'no';   // v45: the last one left won
  const decks = readStore(DECK_STORE, {}), have = [...Array(8).keys()].filter(i => decks[i]?.list?.length && (S.zones.lib[i].length || S.zones.hand[i].length));
  const again = el('input', { type: 'checkbox', id: 'keepdecks' });
  const mull = mullSelect();   // takes effect with Confirm
  again.checked = true;
  return {
    nodes: [uses('library') && have.length ? el('label', { class: 'check' }, again, 'Keep decks and shuffle them') : null,
      uses('library') ? el('label', { class: 'span' }, 'Mulligans', mull) : null,
      el('label', { class: 'span' }, 'Match history', result)].filter(Boolean),
    before() {
      if (result.value === 'no') return;
      const game = { t: Date.now(), start: S.started, turns: S.turn, win: result.value === '' ? null : Number(result.value), ...(S.teams ? { teams: S.teams } : {}),
        players: Array.from({ length: S.players }, (_, i) => ({ n: S.fields[i].name, c: commandersOf(i).map(c => (c.orig || c.hid || c).n) })) };
      writeStore(MATCH_STORE, [game, ...readStore(MATCH_STORE, [])].slice(0, MAX_MATCHES));
    },
    after() {
      if (uses('library')) S.opts.mull = mull.value;
      const keep = uses('library') && again.checked;
      S.zones = { lib: perPlayer((_, i) => keep && have.includes(i) ? shuffled(decks[i].list) : []), hand: perPlayer(() => []) };
      S.fields.forEach((f, i) => { if (keep && have.includes(i) && decks[i].pa) f.pa = decks[i].pa; else delete f.pa; });
      S.mull = perPlayer(() => null); S.stack = []; delete S.opts.topUp; S.arrows = []; S.phase = { seq: 0, i: 0, v: 2 }; S.started = null;
      for (const f of S.fields) Object.assign(f, { life: startLife(), pc: {}, cd: {}, mana: {}, lost: [], did: [] });
    }
  };
}

/* ---------- keyboard ---------- */
const SHORTCUTS = [
  ['Turn and view', [['Space', 'End turn'], ['Q', 'Next phase', 'phases'], ['U', 'Untap all, active player'], ['1 – 8', 'Show one player full size'], ['9', 'Show the active player full size'], ['Y', 'Full screen follows the active player (on / off)'], ['0', 'Show all players'], ['[  ]', 'Smaller / bigger cards'], ['M', 'Open / fold the active player’s mana tracker', 'mana'],
    ['Shift+G', 'View graveyard *'], ['Shift+E', 'View exile *'], ['N', 'Create a token *'], ['O', 'Flip a coin'], ['I', 'This list'], ['Esc', 'Close, or clear the selection']]],
  ['Cards under the mouse, or selected', [['T', 'Tap / untap'], ['F', 'Flip a double-faced card'], ['Z', 'Turn face down / up'], ['X', 'Make a token copy'], ['W', 'Draw lines, then click a card or a player’s field'], ['K', 'To the stack (also from the hand)', 'stack'],
    ['G', 'To graveyard'], ['E', 'To exile'], ['C', 'Blink: exile, then return'], ['R', 'Remove'], ['H', 'To hand', 'library'], ['L', 'To library top', 'library'], ['B', 'To library bottom', 'library'], ['Ctrl+A', 'Select all *']]],
  ['Counters, power and toughness', [['J', 'Counters window'], ['+  −', '+1/+1 or -1/-1 counter'], ['Ctrl+1 / 3', 'All counters up / down'], ['Ctrl+2', 'Double all counters'], ['Alt+1 / 3', 'Power up / down'], ['Alt+2 / 4', 'Toughness up / down']]],
  ['Library', [['D', 'Draw *', 'library'], ['S', 'Shuffle *', 'library'], ['V', 'View library *', 'library'], ['P', 'Look at the top cards *', 'library']]],
  ['Undo', [['Ctrl+Z', 'Undo'], ['Ctrl+Y', 'Redo']]]
];
function shortcutsDialog() {
  layerDialog(featuresDialog, 'Keyboard shortcuts', el('div', { class: 'copylist tall keys' }, ...SHORTCUTS.flatMap(([title, list]) => {
    const rows = list.filter(([, , need]) => !need || uses(need));
    return rows.length ? [el('h4', {}, title), ...rows.map(([k, what]) => el('p', {}, el('kbd', {}, k), el('span', {}, what)))] : [];
  })), el('small', { class: 'hint' }, '* The field under the mouse, otherwise the active player’s. Keys for a feature that is off are not listed. Off while typing or while a window is open.'));
  $('#overlay .dialog').classList.add('wide');
}
/* The field under the mouse; otherwise the one shown full size, or the active player's. */
function keyField() {
  const node = mouseAt && document.elementsFromPoint(mouseAt.x, mouseAt.y).map(n => n.closest('#board .field')).find(Boolean);
  return node ? Number(node.dataset.field) : focus ?? turnField();
}
const keyAllowed = (name, list) => ['h', 'l', 'b'].includes(name) ? uses('library') : name === 'k' ? uses('stack') && !list[0].fd : true;
/* Keys that need no card. True when the key was one of them. */
function globalKey(e, key, ctrl) {
  if (e.altKey) return false;
  if (ctrl) {
    if (key !== 'a' || e.shiftKey) return false;
    const node = mouseAt && document.elementsFromPoint(mouseAt.x, mouseAt.y).map(n => n.closest('#board .field')).find(Boolean);
    const only = node ? Number(node.dataset.field) : focus;
    setSel(Object.values(S.cards).filter(c => c.field < S.players && (only === null || c.field === only) && !waiting(c) && !isEmblem(c)).map(c => c.id));
    return true;
  }
  const i = keyField();
  if (e.shiftKey && (key === 'g' || key === 'e')) { if (!e.repeat) pileView(key === 'g' ? 'grave' : 'exile', i); return true; }
  if (e.shiftKey && /^[a-z]$/.test(key)) return false;
  if (key === '[' || key === ']') { sizeStep(key === ']' ? 1 : -1); return true; }
  if (/^[0-9]$/.test(key)) {
    const p = key === '9' ? turnField() : Number(key) - 1;   // v35: 9 = whoever's turn it is
    if (p < S.players) { focus = p < 0 || focus === p ? null : p; render(); }
    return true;
  }
  const run = { u: () => untapField(turnField()), o: coinDialog, i: shortcutsDialog, n: () => openSearch(i, true), y: toggleFollow,
    ...(uses('mana') ? { m: () => { const f = manaKeyField(); if (f !== null) toggleManaTray(f); } } : {}),
    ...(uses('phases') ? { q: nextStep } : {}),
    ...(uses('library') ? { d: () => { drawCards(i, 1); }, s: () => shuffleLibrary(i), v: () => S.zones.lib[i].length ? searchLibrary(i) : libraryView(i), p: () => topDialog(i) } : {}) };
  if (!Object.hasOwn(run, key)) return false;
  if (!e.repeat) run[key]();
  return true;
}
function topDialog(i) {
  const n = S.zones.lib[i].length;
  if (!n) return nope(`${S.fields[i].name}'s library is empty.`);
  const many = howMany(n, 1);
  dialog(`Look at the top: ${S.fields[i].name}`, many.node, btn('Look', () => peekView(i, 'top', many.value()), { class: 'add' }));
}

/* ---------- v36: one field full screen ----------
   Everything here only works while one field is shown full screen (focus); the view of all fields is as it was.
   One bar: the top bar is hidden and its most used buttons move into the field's header (the same buttons, with their
   listeners); render() puts them back before it draws again. The rest is in ☰, which presses the hidden buttons. */
let follow = false, followed = null;   // follow the active player; the player it last moved to. Not saved.
let autoSize = 1;                      // the size Auto came to last (index in SIZES)
const FULL_SIZE = 'battlefield-fullsize-v1';   // {n}: a fixed card size for full screen on this device; none = Auto
const BAR_UNDO = ['undo', 'redo'], BAR_LEFT = ['selectmode'], BAR_WIDE = ['triggers', 'find', 'log'], BAR_MID = ['steppill', 'phases', 'turn', 'stackbtn', 'cleararrows'];
const BAR_SPARE = [['selectmode', 'cleararrows'], ['redo']];   // go into ☰, in this order, when the bar is too full
const WIDE_BAR = 1600;
const barAway = new Map();             // button → the mark that keeps its place in the top bar
function toBar(id, box) {
  const n = $('#' + id);
  if (!n || !box) return;
  if (!barAway.has(n)) { const mark = document.createComment(id); n.replaceWith(mark); barAway.set(n, mark); }
  box.append(n);
}
function fromBar(id) { const n = $('#' + id), mark = barAway.get(n); if (mark) { mark.replaceWith(n); barAway.delete(n); } }
function barHome() { for (const [n, mark] of barAway) mark.replaceWith(n); barAway.clear(); }
function fillBar() {
  document.body.classList.toggle('onefield', focus !== null);
  const head = document.querySelector('#board .onebar');
  if (!head) return;
  for (const id of [...BAR_LEFT, ...(innerWidth >= WIDE_BAR ? BAR_WIDE : [])]) toBar(id, head.querySelector('.barleft'));
  for (const id of BAR_UNDO) toBar(id, head.querySelector('.barundo'));
  for (const id of BAR_MID) toBar(id, head.querySelector('.barmid'));
}
/* After the step, stack and lines buttons are drawn: what does not fit on one row goes into ☰, then the card size. */
function fitFull() {
  const field = document.querySelector('#board .onebar')?.closest('.field');
  if (!field) return;
  setQuick(0);
  fillBar();
  if (innerWidth < WIDE_BAR) BAR_WIDE.forEach(fromBar);
  const head = field.querySelector('header'), bar = field.querySelector('.pbar');
  head.classList.remove('tight', 'shortchips');
  if (bar) head.append(bar);
  // Measured on one row, then as it is drawn: a fraction of a pixel too much wraps as well (v43).
  const fits = () => { field.classList.add('fitting'); const ok = head.scrollWidth <= head.clientWidth, row = head.offsetHeight; field.classList.remove('fitting'); return ok && head.offsetHeight <= row + 4; };
  let ok = fits();
  for (const ids of [BAR_WIDE, ...BAR_SPARE]) { if (ok) break; ids.forEach(fromBar); ok = fits(); }
  if (!ok) { head.classList.add('shortchips'); ok = fits(); }   // v43: the number under the name on UP, DRAW, M1 …
  if (!ok && bar) { head.classList.add('tight'); if (!(ok = fits())) head.classList.remove('tight', 'shortchips'); }   // a shorter name and buttons
  if (ok && isPC()) for (const n of [2, 1, 0]) { setQuick(n); if (!n || fits()) break; }
  if (!ok && bar) head.after(bar);   // a phone: life on its own row, the bar wraps
  setCardSize(shownSize());
  if (fullFixed() === null) { autoSize = pickSize(field.querySelector('.body')); setCardSize(autoSize); }
  fitManaTrays();
}
function barMenu(node) {
  const r = node.getBoundingClientRect(), top = $('#top'), seen = n => n && getComputedStyle(n).display !== 'none';
  const names = { dir: `Turn order: ${S.dir < 0 ? 'reversed' : 'clockwise'}`, full: 'Browser full screen', redo: '↷ Redo' };
  const item = n => {
    const b = btn(names[n.id] || n.textContent, inMenu(() => n.click()), { class: n.className, data: { press: n.id } });
    b.disabled = n.disabled;
    return b;
  };
  const list = [...top.children].filter(n => n.matches('button') && seen(n) && !['smaller', 'bigger'].includes(n.id));
  const last = list.filter(n => ['destroyAll', 'exileAll'].includes(n.id));
  const auto = btn('Auto', () => { writeStore(FULL_SIZE, {}); render(); mark(); }, { class: 'autosize', title: 'The biggest cards that all fit' });
  const mark = () => auto.setAttribute('aria-pressed', String(fullFixed() === null));
  mark();
  let players = null;
  if (seen($('#players').closest('label'))) {
    players = $('#players').cloneNode(true);
    players.id = 'barplayers'; players.value = S.players;
    players.addEventListener('change', () => { closeCtx(); $('#players').value = players.value; $('#players').dispatchEvent(new Event('change')); });
  }
  menuAt(r.right, r.bottom + 4, 'Menu',
    el('div', { class: 'barrow' }, el('span', {}, 'Card size'), btn('A−', () => { sizeStep(-1); mark(); }, { 'aria-label': 'Smaller cards' }), btn('A+', () => { sizeStep(1); mark(); }, { 'aria-label': 'Bigger cards' }), auto),
    players ? el('label', { class: 'barrow' }, el('span', {}, 'Players'), players) : null,
    ...list.filter(n => !last.includes(n)).map(item), last.length ? el('hr', { class: 'menusep' }) : null, ...last.map(item));
  ctx.classList.add('barmenu');
  // Two columns are wider than the menu was when it was placed.
  const w = ctx.getBoundingClientRect(); ctx.style.left = Math.max(4, Math.min(r.right, innerWidth - 4) - w.width) + 'px'; ctx.style.top = Math.max(4, Math.min(r.bottom + 4, innerHeight - w.height - 4)) + 'px';
}
/* Card size: all fields use S.size as always; full screen has its own, Auto unless A− / A+ was used there. */
function fullFixed() { const n = readStore(FULL_SIZE, {}).n; return Number.isInteger(n) && SIZES[n] ? n : null; }
function shownSize() { return focus === null ? S.size : fullFixed() ?? autoSize; }
/* Field cards only (v39): the hand, piles and mana circles (--sw in style.css) go by the field's width. */
function setCardSize(n) { document.documentElement.style.setProperty('--cw', SIZES[n] + 'px'); }
function sizeStep(d) {
  const n = Math.max(0, Math.min(SIZES.length - 1, shownSize() + d));
  if (focus === null) { S.size = n; persist(); } else writeStore(FULL_SIZE, { n });
  render();
}
/* The biggest size at which the whole field shows without scrolling; the smallest when none does. Leaves that size set. */
function pickSize(body) {
  const fits = n => { setCardSize(n); return body.scrollHeight <= body.clientHeight + 1; };
  let n = shownSize();
  if (fits(n)) { while (n < SIZES.length - 1 && fits(n + 1)) n++; } else while (n > 0 && !fits(--n));
  return n;
}
/* Follow: full screen moves when the turn does (End turn, Undo, another device). Not during a drag or while picking cards. */
function toggleFollow() {
  if (follow && focus !== null) follow = false;
  else { follow = true; focus = turnField(); followed = S.active; }
  render();
}
function followTurn() {
  if (focus === null) { follow = false; return; }   // closing full screen, in whatever way, switches it off
  if (!follow || drag || picking || followed === S.active) return;
  followed = S.active;
  focus = turnField();
}
/* The field whose mana tracker key M opens or folds. PlayCommander: your own. */
function manaKeyField() { return S.active; }

/* Flash an outline round cards in a player's colour: three flashes in 0.75 s, then a 0.75 s fade. Nothing in this app calls it;
   PlayCommander's ping does. Kept by card id, so a redraw in between carries on where the flash was. */
const PING_MS = 1500;
const pings = new Map();   // card id → { colour, at }
function pingFlash(ids, colour) {
  const at = performance.now();
  for (const id of ids) pings.set(id, { colour, at });
  paintPings();
  setTimeout(paintPings, PING_MS + 50);
}
function paintPings() {
  document.querySelectorAll('#board .pingring').forEach(n => n.remove());
  const now = performance.now();
  for (const [id, x] of pings) if (now - x.at >= PING_MS) pings.delete(id);
  if (!pings.size) return;
  for (const n of document.querySelectorAll('#board .card')) {
    const x = (tileIds(n) || [n.dataset.id]).map(id => pings.get(id)).filter(Boolean).sort((a, b) => b.at - a.at)[0];
    if (x) (n.querySelector(':scope > .turn') || n).append(el('i', { class: 'pingring', 'aria-hidden': 'true', style: `--ping:${x.colour};animation-delay:-${Math.round(now - x.at)}ms` }));
  }
}

/* ---------- Scryfall slow-downs, reported (v40) ----------
   Each time Scryfall told this device to slow down, the line (when, what kind of lookup, which card) goes to PlayCommander's log, where the
   maker of both apps can read it. No names, no board, no decks. Only from the live address: a copy elsewhere, and PlayCommander itself
   (which has its own reports, account.js), send nothing here. */
const SLOWSENT = 'battlefield-slowsent-v1';   // { dev: a random number for this device, upto: newest line sent, nt: lookups counted then }
let slowTo = location.hostname === 'battlefieldtracker.magicapps.workers.dev' ? 'https://playcommander.magicapps.workers.dev/api/log' : null;
let slowSending = false;
async function sendSlowdowns() {
  if (!slowTo || slowSending || !navigator.onLine) return;
  const st = readStore(SLOWSENT, {}), { n, log } = CardDB.traffic();
  const lines = log.filter(x => x.t > (st.upto || 0)).sort((a, b) => a.t - b.t).slice(0, 20);
  if (!lines.length) return;
  slowSending = true;
  st.dev ||= 's' + Math.random().toString(36).slice(2, 12);
  try {
    const r = await fetch(slowTo, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'omit',
      body: JSON.stringify({ dev: st.dev, n: n >= (st.nt || 0) ? n - (st.nt || 0) : n, entries: lines.map(x => ({ t: x.t, what: x.what, name: x.name, sure: !!x.sure })) }) });
    if (r.ok) try { localStorage.setItem(SLOWSENT, JSON.stringify({ ...st, upto: lines.at(-1).t, nt: n })); } catch {}
  } catch { /* offline or refused: sent another time */ }
  slowSending = false;
}

/* ---------- start ---------- */
function renderExtras() { lossPaint.forEach(f => f()); drawSteps(); drawStack(); fitTop(); drawArrows(); fitFull(); paintDue(); paintPings(); paintSlashes(); drawTray(); }
function initExtras() {
  PICKED = readStore(PICKED_STORE, {});
  $('#features').addEventListener('click', featuresDialog);
  $('#cleararrows').addEventListener('click', clearArrows);
  $('#topmenu').addEventListener('click', topMenu);
  document.addEventListener('scroll', moveArrows, true);
  document.addEventListener('scroll', e => { if (!e.target.closest?.('.field, #alerts, #overlay')) placeAlerts(); }, true);
  new ResizeObserver(() => { fitManaTrays(); placeAlerts(); }).observe($('#board'));
  window.addEventListener('resize', () => { fitHeaders(); fitTop(); fitManaTrays(); fitFull(); placeStack(); moveArrows(); drawTray(); placeAlerts(); });
  watchArrows();
  // A turn that changed during a drag: full screen follows once the card is let go.
  document.addEventListener('pointerup', () => setTimeout(() => { if (follow && focus !== null && followed !== S.active && !drag && !picking) render(); }, 0));
  document.addEventListener('scryfall-slow', () => nope('Scryfall asked the app to slow down. Lookups go on in 30 seconds.', 4000));
  document.addEventListener('scryfall-slow', () => setTimeout(sendSlowdowns, 1500));
  window.addEventListener('online', () => setTimeout(sendSlowdowns, 3000));
  setTimeout(sendSlowdowns, 10000);
  $('#stackbtn').addEventListener('click', () => stackOpen ? closeStack() : openStack());
  $('#stackpop').addEventListener('pointerdown', moveStack);
}
