/* Battlefield tracker: combat with lines (v29).
   With the phase tracker on, a line drawn in the Attack step from the active player's creature to a player or a planeswalker
   declares an attacker; one drawn in the Block step from another player's creature to an attacker declares a blocker.
   It all lives on the cards, so Undo covers it:
     c.atk  true (attacking, no target: Pick attackers) or the target: 'p1' (a player) or a planeswalker's card id
     c.atap the attack tapped it (taking the attack back untaps it)
     c.blk  the attacker it blocks; c.bo its place among that attacker's blockers (damage goes in that order)
     c.as   an attacker's damage split by hand: { recipient id: amount }
     c.dmg  damage marked this turn; c.dtd some of it came from deathtouch
   S.fields[i].lost (v42, was S.dealt): [{ s, sf, si, n, k, c, q }] the life that player lost this turn: source name, its controller, its card id,
   amount; ps: poison it gave (v44; n is 0 when it was dealt as poison); k: none = combat damage, 'life' / 'cd' = life / commander damage taken by hand, 'end' = Wound Reflection and the like, 'trig' = a trigger the app carried out; c: a
   commander; q: the turn (S.seq) it belongs to.
   The Damage step shows what each line will deal; Resolve damage (Next in the Damage step) applies it all as one Undo step. */
const ATTACK_STEP = 4, BLOCK_STEP = 5, DAMAGE_STEP = 6, MAIN2_STEP = 7;
const inCombatStep = i => uses('phases') && stepNow() === i;
const attackTarget = c => typeof c?.atk === 'string' ? c.atk : null;
const isWalker = c => !!c && loyKind(c) === 'Loyalty';
const targetName = t => playerOf(t) !== null ? S.fields[playerOf(t)].name : S.cards[t] ? face(S.cards[t]).n : '?';
/* Blockers of an attacker in the order they were declared. */
const blockersOf = id => Object.values(S.cards).filter(b => b.blk === id && inPlay(b)).sort((x, y) => (x.bo || 0) - (y.bo || 0));
const attackers = () => Object.values(S.cards).filter(c => attackTarget(c) && inPlay(c));

/* Forget combat links that point at nothing: a target that left, an attacker that stopped attacking. Runs in normalize(). */
function normalizeCombat() {
  delete S.dealt;   // before v42: one list for the whole board
  for (const f of S.fields) { f.lost ??= []; f.did ??= []; }
  for (const c of Object.values(S.cards)) {
    c.blk ??= null; c.dmg ??= 0;
    // v45: a player who is out neither attacks, blocks nor is attacked.
    if (c.atk && (isOut(c) || playerOf(attackTarget(c) || '') !== null && !isIn(playerOf(c.atk)) || S.cards[attackTarget(c)] && isOut(S.cards[c.atk]))) c.atk = false;
    if (c.blk && isOut(c)) { c.blk = null; delete c.bo; }
    const t = attackTarget(c);
    if (t && (playerOf(t) === null ? !S.cards[t] || !inPlay(S.cards[t]) : false)) c.atk = true;
    if (c.blk && !attackTarget(S.cards[c.blk])) { c.blk = null; delete c.bo; }
    if (!attackTarget(c)) delete c.as;
    if (!c.atk) delete c.atap;
    if (c.ctl !== undefined && !(c.host && S.cards[c.host])) delete c.ctl;   // v43, see sideOf: only while it is attached
  }
}
/* A turn ends: damage, blocks and the damage record go. */
function endTurnCombat() {
  for (const c of Object.values(S.cards)) { c.dmg = 0; delete c.dtd; c.blk = null; delete c.bo; delete c.as; delete c.atap; }
  for (const f of S.fields) { f.lost = []; f.did = []; }
}

/* ---------- declaring ---------- */
function combatLine(from, b) {
  if (inCombatStep(ATTACK_STEP)) return declareAttack(from, b);
  if (inCombatStep(BLOCK_STEP)) return declareBlock(from, b);
  return false;
}
function declareAttack(from, b) {
  const walker = S.cards[b] && isWalker(S.cards[b]) && inPlay(S.cards[b]) ? S.cards[b] : null;
  if (playerOf(b) === null && !walker) return false;
  if (playerOf(b) !== null && !isIn(playerOf(b))) { nope(`${S.fields[playerOf(b)].name} is ${S.out[playerOf(b)] === 'dead' ? 'out of the game' : 'away'}.`); return true; }
  const list = from.map(id => S.cards[id]).filter(c => c && mayAttack(c));
  if (!list.length) return false;
  const def = walker ? sideOf(walker) : playerOf(b);
  if (hasTurn(def)) { nope(`${teamName(S.active)} can't attack ${walker ? 'their own planeswalker' : 'themselves'}. Drawn as a plain line.`); return false; }
  const warn = [];
  change(() => {
    for (const x of list) {
      const c = S.cards[x.id];
      if (!c.atk) {
        if (c.tapped) warn.push(`${face(c).n} is tapped`);
        else if (!hasKw(c, 'vigilance')) { c.tapped = true; c.atap = true; }
        if (c.arr && !hasKw(c, 'haste')) warn.push(`${face(c).n} came in this turn`);
      }
      c.atk = b; delete c.as;
    }
    dropExalted();
  }, `${list.length > 1 ? `${list.length} creatures attack` : `${face(list[0]).n} attacks`} ${targetName(b)}`);
  if (warn.length) {
    const ids = list.map(x => x.id);
    caution(`Check: ${warn.join(', ')}.`, ids, () => ids.some(id => S.cards[id]?.atk === b), () => takeOff(ids, cancelAttack));
  }
  return true;
}
function declareBlock(from, b) {
  const att = S.cards[b];
  if (!attackTarget(att)) return false;
  const list = from.map(id => S.cards[id]).filter(c => c && c.id !== b && inPlay(c) && !isEmblem(c) && isCreature(c) && !hasTurn(sideOf(c)));
  if (!list.length) return false;
  const warn = [];
  if (hasKw(att, 'flying')) list.filter(c => !hasKw(c, 'flying') && !hasKw(c, 'reach')).forEach(c => warn.push(`${face(att).n} has flying, ${face(c).n} has no flying or reach`));
  if (hasKw(att, 'unblockable')) warn.push(`${face(att).n} can’t be blocked`);
  list.filter(c => c.tapped).forEach(c => warn.push(`${face(c).n} is tapped`));
  // Teams: a player also blocks for their teammate, but not for another team.
  const goal = attackTarget(att), def = playerOf(goal) ?? (S.cards[goal] ? sideOf(S.cards[goal]) : null);
  if (S.teams && def !== null) list.filter(c => !allies(sideOf(c), def)).forEach(c => warn.push(`${face(att).n} attacks another team than ${face(c).n}’s`));
  change(() => {
    let k = blockersOf(b).length;
    for (const x of list) { const c = S.cards[x.id]; c.blk = b; c.bo = ++k; }
    delete S.cards[b].as;
  }, `${list.map(c => face(c).n).join(', ')} ${list.length > 1 ? 'block' : 'blocks'} ${face(att).n}`);
  if (hasKw(att, 'menace') && blockersOf(b).length < 2) warn.push(`${face(att).n} has menace: it needs two or more blockers`);
  if (warn.length) {
    const ids = list.map(x => x.id);
    caution(`Check: ${warn.join('. ')}.`, [b, ...ids], () => ids.some(id => S.cards[id]?.blk === b), () => takeOff(ids, cancelBlock));
  }
  return true;
}
/* Take back on the warning, when something else happened after the attack or block. */
function takeOff(ids, cancel) { for (const id of ids) if (S.cards[id]?.atk || S.cards[id]?.blk) cancel(id); }
function cancelAttack(id) {
  const c = S.cards[id];
  if (!c) return;
  change(() => {
    const x = S.cards[id];
    if (x.atap) x.tapped = false;
    x.atk = false; delete x.atap; delete x.as;
    blockersOf(id).forEach(b => { b.blk = null; delete b.bo; });
  }, `${face(c).n} not attacking`);
}
function cancelBlock(id) {
  const c = S.cards[id];
  if (!c) return;
  change(() => { const x = S.cards[id]; delete S.cards[x.blk]?.as; x.blk = null; delete x.bo; }, `${face(c).n} not blocking`);
}

/* ---------- working out the damage ----------
   Two passes: first strike and double strike creatures deal damage first; a creature that died in the first pass deals none
   in the second. An attacker's damage goes to its blockers in order, lethal damage to each before the next (1 with deathtouch);
   the last one gets the rest, or with trample the player or planeswalker it attacked does. */
const powerOf = c => Math.max(0, sizeOf(c, 'p') ?? 0);
const toughOf = c => sizeOf(c, 'h');
/* v42: how many times over a creature's combat damage to something is dealt (Mjölnir ×2, with Furnace of Rath ×4). It is assigned first and
   multiplied after, so lethal damage and the Assign damage window count what is assigned. */
function damageTimes(src, to) {
  const p = playerOf(to), t = p === null ? S.cards[to] : null, side = p ?? (t ? sideOf(t) : null);
  let x = 1;
  for (const c of Object.values(S.cards)) {
    if (c.field >= S.players || !inPlay(c) || c.fd) continue;
    for (const r of rulesOf(c)) {
      if (r.k !== 'dd' || !reaches(r.w, c, src)) continue;
      if (r.odd && (CardDB.info(src.o)?.m ?? 0) % 2 !== 1 || r.nw && !(src.arr && hasTurn(src.field)) || r.xh && c.host === src.id) continue;
      if (r.ct && !(c.ctype && hasTribe(src, c.ctype)) || r.ac && !(src.counters || src.generic || customList(src).length)) continue;
      const mine = side === sideOf(c), foe = !allies(side, sideOf(c));
      if (r.to === 'a' || r.to === 'o' && foe || r.to === 'op' && p !== null && foe || r.to === 'p' && p !== null || r.to === 'y' && p !== null && mine
        || r.to === 's' && to === c.id || r.to === 'h' && to === c.host) x *= r.x;
    }
  }
  return x;
}
/* ---------- v47: damage that is prevented ----------
   Iroas, Dolmen Gate, Fog Bank, Urza's Armor (cards.js shieldOf) and protection. Worked out for each hit after it is assigned: lethal damage in the Assign damage
   window does not look at it (rule 702.19b), so a trampler still assigns lethal to a protected blocker. The player who is hit chooses the order: a fixed part comes
   off before doubling, "all but 1" after. */
const protections = c => {
  const out = [];
  if (lostKw(c).has('protection')) return out;
  const add = t => t.toLowerCase().split(/\s*,\s*(?:and\s+)?from\s+|\s+and\s+from\s+/).forEach(x => out.push(x.trim()));
  for (const k of fxOf(c).kw.keys()) { const m = k.match(/^protection from (.+)$/i); if (m) add(m[1]); }
  if (!c.fd && !noAbilities().has(c.id)) for (const line of (CardDB.textOf(c.o, c.face) || '').replace(/\([^)]*\)/g, '').split('\n')) {
    const m = line.trim().match(/^(?:[a-z ]+[,;] ?)*protection from ([^.;"]+?)(?:[;].*)?$/i);
    if (m) add(m[1]);
  }
  return out;
};
const PLAIN_TYPES = { creatures: 'Creature', artifacts: 'Artifact', enchantments: 'Enchantment', lands: 'Land', planeswalkers: 'Planeswalker' };
/* Is this creature one of those? Only what the app can tell; anything else counts as no. */
function isAmong(src, what) {
  const col = colorsOf(src), mv = CardDB.info(src.o)?.m ?? 0;
  let m;
  if (what === 'everything') return true;
  if (/^(?:each|any|all) colors?$/.test(what)) return col !== '';
  const color = COLOR_KEYS[cap(what)];
  if (color) return col.includes(color);
  if (what === 'multicolored') return col.length > 1;
  if (what === 'monocolored') return col.length === 1;
  if (what === 'colorless') return col === '';
  if (PLAIN_TYPES[what]) return is(src, PLAIN_TYPES[what]);
  if (what === 'legendary creatures') return legendary(src);
  if (what === 'snow') return /\bSnow\b/.test(frontTypes(src));
  if ((m = what.match(/^mana value (\d+) or (less|greater)$/))) return m[2] === 'less' ? mv <= Number(m[1]) : mv >= Number(m[1]);
  if ((m = what.match(/^(even|odd) mana values$/))) return (mv % 2 === 0) === (m[1] === 'even');
  if ((m = what.match(/^non-([a-z]+) creatures$/))) return !hasTribe(src, m[1]);
  m = what.match(/^([a-z'-]+)(?: creatures)?$/);
  return !!m && !/^(?:instants|sorceries|players|spells)$/.test(m[1]) && hasTribe(src, m[1]);
}
/* What becomes of n assigned damage from src to `to`: what is dealt, doublers included. */
function damageDealt(src, to, n) {
  const times = damageTimes(src, to);
  if (n <= 0) return 0;
  if (liveRules('np').some(([r, c]) => !r.w || reaches(r.w, c, src))) return n * times;
  const p = playerOf(to), t = p === null ? S.cards[to] : null, side = p ?? (t ? sideOf(t) : null);
  if (t && protections(t).some(x => isAmong(src, x))) return 0;
  let less = 0, half = false, but = null;
  for (const [r, c] of liveRules('pv')) {
    if (!holds(r, c) || r.pty && !fullParty(Object.values(S.cards).filter(x => inPlay(x) && isCreature(x) && sideOf(x) === sideOf(c)))) continue;
    if (!r.to.some(w => w === 'p' ? p !== null : w === 'y' ? p !== null && p === sideOf(c) : !!t && reaches(w, c, t))) continue;
    if (r.by && !reaches(r.by, c, src) || r.bb && !(src.blk && src.blk === to) || r.bk && !(t && t.blk === src.id)) continue;
    if (r.max !== undefined) { if (n * times <= r.max) return 0; continue; }
    if (r.but !== undefined) { but = Math.min(but ?? Infinity, r.but); continue; }
    if (r.n === 'half') { half = true; continue; }
    if (r.n === undefined) return 0;
    less += r.n * (r.per ? amountOf(r.per, c, c) : 1);
  }
  n = Math.max(0, n - less);
  if (half) n = Math.floor(n / 2);
  n *= times;
  return but === null ? n : Math.min(n, but);
}
/* v44: infect, wither and toxic. inf, wit: the damage is dealt as poison to players (inf) and as -1/-1 counters to creatures (both); tox: that much poison
   besides the damage, each time it deals combat damage to a player. Toxic adds up, and damage doublers do not touch it. */
function toxicOf(c) {
  if (lostKw(c).has('toxic') || fxOf(c).lk.has('toxic')) return 0;
  let n = 0;
  for (const [k, from] of fxOf(c).kw) { const m = k.match(/^toxic (\d+)$/i); if (m) n += Number(m[1]) * from.length; }
  if (!c.fd && !noAbilities().has(c.id)) for (const line of (CardDB.textOf(c.o, c.face) || '').split('\n')) { const m = line.match(/^(?:[a-z ]+, )*toxic (\d+)\b/i); if (m) n += Number(m[1]); }
  return n;
}
/* Phyrexian Unlife: at 0 or less life its controller is dealt all damage as poison. */
const unlife = p => liveRules('ai').some(([, c]) => sideOf(c) === p);
function combatPlan() {
  const hits = [];   // { from, to, n, pass, inf, wit, tox }
  const weak = new Map(), kinds = new Map();   // weak: power lost to -1/-1 counters in the first pass
  const kindOf = c => { if (!kinds.has(c.id)) kinds.set(c.id, { ...(hasKw(c, 'infect') ? { inf: 1 } : hasKw(c, 'wither') ? { wit: 1 } : {}), tox: toxicOf(c) }); return kinds.get(c.id); };
  const powerNow = c => Math.max(0, powerOf(c) - (weak.get(c.id) || 0));
  const marked = new Map(), dt = new Set(), dead = new Set();
  // What was assigned, for the next attacker's lethal damage: earlier passes count what was dealt (before), this one what was assigned (given), prevented or not.
  let before = new Map(), given = new Map(), touched = new Set();
  // For assigning by hand, from the pass an attacker first deals damage in: lethal damage of each blocker, the automatic split, the one used.
  const need = new Map(), auto = new Map(), used = new Map();
  const dmgOf = id => (S.cards[id]?.dmg || 0) + (marked.get(id) || 0);
  const lethalLeft = (t, src) => {
    if (dt.has(t.id) || touched.has(t.id) || t.dtd) return 0;
    const has = (t.dmg || 0) + (before.get(t.id) || 0) + (given.get(t.id) || 0);
    if (hasKw(src, 'deathtouch')) return has > 0 ? 0 : 1;
    const h = toughOf(t);
    return h === null ? Infinity : Math.max(0, h - has);
  };
  const hit = (src, to, n, pass) => {
    if (n <= 0) return;
    if (S.cards[to]) { given.set(to, (given.get(to) || 0) + n); if (hasKw(src, 'deathtouch')) touched.add(to); }
    n = damageDealt(src, to, n);
    if (n <= 0) return;   // all of it prevented: nothing else happens either
    const { tox, ...how } = kindOf(src);
    hits.push({ from: src.id, to, n, pass, ...how, ...(tox && playerOf(to) !== null ? { tox } : {}) });
    if (S.cards[to]) { marked.set(to, (marked.get(to) || 0) + n); if (hasKw(src, 'deathtouch')) dt.add(to); }
  };
  const strikes = (c, pass) => pass === 1 ? hasKw(c, 'first strike') || hasKw(c, 'double strike') : !hasKw(c, 'first strike') || hasKw(c, 'double strike');
  const list = attackers();
  for (const pass of [1, 2]) {
    before = new Map(marked); given = new Map(); touched = new Set();
    for (const a of list) {
      if (dead.has(a.id) || !strikes(a, pass)) continue;
      const blocked = blockersOf(a.id), alive = blocked.filter(b => !dead.has(b.id)), target = attackTarget(a);
      let left = powerNow(a);
      if (!blocked.length) { hit(a, target, left, pass); continue; }
      const trample = hasKw(a, 'trample');
      if (!alive.length) { if (trample) hit(a, target, left, pass); continue; }
      const all = left, own = {};
      if (!need.has(a.id)) need.set(a.id, Object.fromEntries(alive.map(b => [b.id, lethalLeft(b, a)])));
      alive.forEach((b, i) => { const n = i === alive.length - 1 && !trample ? left : Math.min(left, lethalLeft(b, a)); own[b.id] = n; left -= n; });
      if (trample) own[target] = left;
      if (!auto.has(a.id)) auto.set(a.id, own);
      // By hand, when it still fits the recipients and the power.
      const by = a.as, ok = by && Object.values(by).reduce((n, v) => n + v, 0) === all
        && Object.keys(by).every(k => alive.some(b => b.id === k) || trample && k === target);
      const split = ok ? by : own;
      if (!used.has(a.id)) used.set(a.id, split);
      for (const [k, v] of Object.entries(split)) hit(a, k, v, pass);
    }
    for (const a of list) for (const b of blockersOf(a.id)) {
      if (dead.has(b.id) || dead.has(a.id) || !strikes(b, pass)) continue;
      hit(b, a.id, powerNow(b), pass);
    }
    if (pass === 1) for (const h of hits) if ((h.inf || h.wit) && S.cards[h.to] && !loyKind(S.cards[h.to])) weak.set(h.to, (weak.get(h.to) || 0) + h.n);
    // Who dies after this pass.
    for (const [id] of marked) {
      const t = S.cards[id];
      if (!t || dead.has(id) || indestructible(t)) continue;
      if (isWalker(t)) { if ((loyaltyOf(t) ?? 0) - (marked.get(id) || 0) <= 0) dead.add(id); continue; }
      const h = toughOf(t);
      if (dt.has(id) || h !== null && dmgOf(id) >= h) dead.add(id);
    }
  }
  return { hits, dead, need, auto, used };
}
/* What a line shows in the Damage step: the total from one card to one thing. */
const planParts = plan => {   // the same with poison apart: { n: damage, ps: poison }
  const m = new Map(), life = S.fields.map((f, i) => i < S.players && uses('life') && teamLife(i) <= 0 && unlife(i));
  for (const h of plan.hits) {
    const k = `${h.from}>${h.to}`, x = m.get(k) || { n: 0, ps: 0 }, p = playerOf(h.to), inf = p !== null && (h.inf || life[p]);
    m.set(k, { n: x.n + (inf ? 0 : h.n), ps: x.ps + (inf ? h.n : 0) + (h.tox || 0) });
  }
  return m;
};
const partText = list => {   // one or more of them added up, as written on a line: "3", "☠ 3" (poison) or "3 ☠1" (toxic)
  const n = list.reduce((z, x) => z + x.n, 0), ps = list.reduce((z, x) => z + x.ps, 0);
  return !ps ? String(n) : n ? `${n} ☠${ps}` : `☠ ${ps}`;
};
const planTotals = plan => { const m = new Map(); for (const h of plan.hits) m.set(`${h.from}>${h.to}`, (m.get(`${h.from}>${h.to}`) || 0) + h.n); return m; };
const combatPending = () => attackers().length > 0;

/* ---------- the lines ---------- */
/* v58: one entry per attack that gets through (to a player or planeswalker) and one per block. drawArrows (extras.js) joins the attacks on
   one target into one arrow. The color is the defending player's: whoever attacks is known, whom they attack is not.
   `part` is the damage dealt along the line, `back` what the attacker takes from that blocker. */
function combatLines() {
  if (!uses('phases')) return [];
  const list = attackers();
  if (!list.length) return [];
  const showDmg = stepNow() === DAMAGE_STEP;
  const parts = showDmg ? planParts(combatPlan()) : null;
  const part = (a, b) => showDmg ? parts.get(`${a}>${b}`) || { n: 0, ps: 0 } : null;
  const out = [];
  for (const a of list) {
    const blocked = blockersOf(a.id), target = attackTarget(a);
    const recipients = blocked.length + (hasKw(a, 'trample') ? 1 : 0);
    const split = showDmg && blocked.length && recipients > 1 && powerOf(a) > 0 && mayAssign(a) ? a.id : null;
    if (!blocked.length || hasKw(a, 'trample')) {
      out.push({ a: a.id, b: target, side: playerOf(target) ?? sideOf(S.cards[target]), kind: 'attackline', group: `${a.field}>${target}`, part: part(a.id, target), split,
        title: `${face(a).n} attacks ${targetName(target)}. Click to select, click again to take the attack back`, remove: () => cancelAttack(a.id) });
    }
    for (const b of blocked) {
      out.push({ a: b.id, b: a.id, side: sideOf(b), kind: 'blockline', part: part(a.id, b.id), back: part(b.id, a.id), split,
        title: `${face(b).n} blocks ${face(a).n}. Click to select, click again to take the block back`, remove: () => cancelBlock(b.id) });
    }
  }
  return out;
}

/* ---------- assigning an attacker's damage by hand (v29, one window since v40) ----------
   Opened by the damage number on a line, by the Assign damage button in the Damage step (every attacker with a choice) and by Resolve
   damage, which asks first when a blocked trampler has a choice. It starts from the split saved by hand, or else the automatic one. */
/* Whose device assigns: PlayCommander allows only the attacking player's. */
function mayAssign() { return true; }
/* Attackers whose damage can go more than one way. A lone blocker that needs all of a trampler's power leaves no choice. */
function damageChoices(plan = combatPlan()) {
  return attackers().filter(a => {
    const need = plan.need.get(a.id);
    if (!need || powerOf(a) < 1) return false;
    const left = Object.values(need);
    return left.length > 1 || hasKw(a, 'trample') && (left[0] === Infinity || powerOf(a) > left[0]);
  }).map(a => a.id);
}
const isTrampler = id => hasKw(S.cards[id], 'trample');
/* The button in the Damage step: only for attackers Resolve damage does not ask about. */
const wantsAssign = () => stepNow() === DAMAGE_STEP && combatPending() && mayAssign() && damageChoices().some(id => !!S.teams || !isTrampler(id));   // teams: Resolve damage asks only about the tramplers of whoever presses it
function assignButton() { return wantsAssign() ? btn('Assign damage', () => assignDialog(damageChoices()), { class: 'assignbtn' }) : null; }
/* Resolve damage, as every button does it. */
function resolveAsking(then = null) {
  const ids = mayAssign() ? damageChoices().filter(isTrampler) : [];
  if (!ids.length) return resolveCombat(then);
  assignDialog(ids, () => resolveCombat(then));
  return true;
}
const splitDialog = id => assignDialog([id]);
function assignDialog(ids, resolve = null) {
  if (!mayAssign()) return;
  const plan = combatPlan(), parts = [];
  for (const id of ids) {
    const a = S.cards[id], need = a && plan.need.get(id);
    if (!need) continue;
    const power = powerOf(a), target = attackTarget(a), trample = isTrampler(id);
    const rec = [...Object.keys(need), ...(trample ? [target] : [])], auto = plan.auto.get(id), used = plan.used.get(id);
    const vals = Object.fromEntries(rec.map(k => [k, used[k] || 0])), nums = {};
    const sum = () => Object.values(vals).reduce((n, v) => n + v, 0);
    const info = el('p', { class: 'where' }), warn = el('p', { class: 'assignwarn', role: 'status' });
    const put = next => { for (const k of rec) vals[k] = next[k] || 0; paint(); };
    const rows = rec.map(k => {
      nums[k] = el('b', {}, '');
      const name = targetName(k), add = d => { vals[k] = Math.max(0, vals[k] + d); paint(); };
      return el('div', { class: 'splitrow', data: { to: k } },
        el('span', {}, name, el('small', {}, k === target ? playerOf(k) !== null ? 'the player attacked' : 'the planeswalker attacked' : need[k] === Infinity ? 'lethal: unknown' : need[k] ? `lethal: ${need[k]}` : 'has lethal damage'),
          !damageDealt(a, k, power) ? el('small', { class: 'times2 none' }, 'damage prevented') : damageTimes(a, k) > 1 ? el('small', { class: 'times2' }, `deals ×${damageTimes(a, k)}`) : null),
        btn('−', () => add(-1), { 'aria-label': `Less to ${name}` }), nums[k], btn('+', () => add(1), { 'aria-label': `More to ${name}` }),
        k === target ? null : btn('All here', () => put({ [k]: power }), { class: 'allhere', 'aria-label': `All ${power} to ${name}` }));
    });
    const extra = trample ? btn(`Extra to ${targetName(target)}`, () => put(auto), { class: 'extrabtn' }) : null;
    const again = btn('Automatic again', () => put(auto), { class: 'autosplit' });
    const isAuto = () => rec.every(k => vals[k] === (auto[k] || 0));
    const paint = () => {
      const s = sum(), short = trample && vals[target] > 0 ? Object.keys(need).filter(k => need[k] !== Infinity && vals[k] < need[k]) : [];
      for (const k of rec) nums[k].textContent = String(vals[k]);
      info.textContent = `${s} of ${power} assigned${s !== power ? ` (must be ${power})` : ''}`;
      warn.textContent = short.length ? `Check: ${short.map(k => targetName(k)).join(', ')} ${short.length > 1 ? 'have' : 'has'} less than lethal damage. Every blocker needs lethal before damage tramples over.` : '';
      warn.hidden = !short.length;
      if (extra) extra.disabled = isAuto(); else again.disabled = isAuto();
      check();
    };
    parts.push({ id, a, vals, power, sum, isAuto, paint, before: used,
      node: el('section', { class: 'assign', data: { id } }, el('h3', {}, dot(a.field), `${face(a).n}: ${power} damage`), ...rows, el('div', { class: 'assignend' }, info, extra || again), warn) });
  }
  if (!parts.length) { resolve?.(); return; }
  const save = btn(resolve ? 'Resolve damage' : 'Save', () => {
    closeOverlay();
    const moved = parts.filter(p => S.cards[p.id] && Object.keys(p.vals).some(k => p.vals[k] !== (p.before[k] || 0)));
    if (moved.length) change(() => moved.forEach(p => { if (p.isAuto()) delete S.cards[p.id].as; else S.cards[p.id].as = { ...p.vals }; }),
      `${moved.map(p => face(p.a).n).join(', ')}: ${moved.every(p => p.isAuto()) ? 'damage split automatically' : 'damage split by hand'}`);
    resolve?.();
  }, { class: 'add', id: 'assigngo' });
  function check() { save.disabled = parts.some(p => p.sum() !== p.power); }
  openId = null;
  overlay('center', el('div', { class: 'dialog assigndlg', role: 'dialog', 'aria-label': 'Assign damage' }, el('h2', {}, 'Assign damage'),
    ...parts.map(p => p.node), save, btn(resolve ? 'Not yet' : 'Cancel', closeOverlay, { class: 'cancel' })));
  parts.forEach(p => p.paint());
  save.focus();
}

/* ---------- resolving ---------- */
/* v41: a creature stops attacking or blocking when combat ends, not when the turn does (The Muckslinger Gang's +3/+3 comes back). */
function endFight(c) {
  if (c.atk) { didAttack(c); c.atk = false; delete c.as; delete c.atap; }
  if (c.blk) { c.blk = null; delete c.bo; }
}
/* The tracker went past Damage with nothing left to resolve: creatures marked with Pick attackers (no line) stop attacking too. */
function combatOver() {
  if (!mayAssign() || combatPending() || !Object.values(S.cards).some(c => c.atk)) return;
  const ids = Object.values(S.cards).filter(c => c.atk && ownBoard(c.field)).map(c => c.id);
  if (!ids.length) return;
  change(() => { EV.fought = true; ids.forEach(id => endFight(S.cards[id])); restack(ids); }, 'Combat is over');
}
/* What the hits do. { from, to, n, pass, s: name, sf: controller, inf, wit, tox }. own(field): whether this device keeps that field (PlayCommander).
   Damage of one pass is dealt at the same time, so life totals count as they were when it began. Gives the new monarch, or null. */
function landHits(hits, own = () => true) {
  let pass = null, life = [], crown = null, poison = false;
  const drained = new Map();   // lifelink: one creature's damage in one pass is one gain, however many it hit (v47)
  for (const h of hits) {
    const src = S.cards[h.from], p = playerOf(h.to), t = S.cards[h.to];
    if (h.pass !== pass) { pass = h.pass; life = S.fields.map((f, i) => i < S.players ? teamLife(i) : f.life); }
    if (p !== null) {
      if (S.monarch === p && h.n > 0) crown = h.sf;
      if (own(p)) {
        const f = S.fields[p], inf = h.inf || uses('life') && life[p] <= 0 && unlife(p), ps = (inf ? h.n : 0) + (h.tox || 0);
        const took = inf ? 0 : uses('life') ? teamLife(p) - lifeAfter(p, teamLife(p), h.n, life[p]) : h.n;   // v45: Worship and the like keep some of it away
        if (!inf && uses('life')) f.life -= took;
        if (src?.commander && uses('cmdr')) {
          const real = src.orig || src.hid || src, key = `${src.owner}|${real.o}`;
          f.cd[key] = { n: (f.cd[key]?.n || 0) + h.n, name: real.n, owner: src.owner };
        }
        if (ps) { f.pc.poison = (f.pc.poison || 0) + ps; poison = true; }
        if (took || ps) addLost(p, { s: h.s, sf: h.sf, si: h.from, n: took, ...(ps ? { ps } : {}), ...(src?.commander ? { c: 1 } : {}) });
      }
    } else if (t && own(t.field)) {
      if (loyKind(t)) t.loy = (loyaltyOf(t) ?? 0) - h.n;
      else { if (h.inf || h.wit) t.counters -= h.n; else t.dmg = (t.dmg || 0) + h.n; if (src && hasKw(src, 'deathtouch')) t.dtd = true; }
    }
    if (src && own(src.field) && hasKw(src, 'lifelink') && uses('life')) {
      const side = sideOf(src), k = `${h.pass}|${h.from}`, was = drained.get(k) || { all: 0, n: 0 }, all = was.all + h.n, { n, why } = lifeGain(side, all);
      S.fields[side].life += n - was.n; addDid(side, { v: 'gain' }, n - was.n);
      drained.set(k, { all, n });
      if (why.length && !was.all) note(`${why.join(', ')}: more life`, face(src).n);
    }
  }
  // Poison has to be somewhere to be seen.
  if (poison && !uses('pcount')) { S.opts.pcount = true; setTimeout(() => toast('Player counters switched on: poison was dealt.', 3500), 0); }
  return crown;
}
function resolveCombat(then = null) {
  const plan = combatPlan();
  if (!plan.hits.length && !combatPending()) return false;
  const lines = plan.hits.filter(h => S.cards[h.from]).map(h => `${face(S.cards[h.from]).n} → ${targetName(h.to)} ${h.n}`);
  change(() => {
    const crown = landHits(plan.hits.filter(h => S.cards[h.from]).map(h => ({ ...h, s: face(S.cards[h.from]).n, sf: sideOf(S.cards[h.from]) })));
    if (crown !== null) S.monarch = crown;
    // The fight is over: the lines go, and nothing is attacking or blocking any more (v41).
    EV.fought = true;
    const fought = Object.values(S.cards).filter(c => c.atk || c.blk).map(c => c.id);
    fought.forEach(id => endFight(S.cards[id]));
    restack(fought);
  }, `Combat damage${lines.length ? `: ${lines.slice(0, 6).join(', ')}${lines.length > 6 ? ` +${lines.length - 6} more` : ''}` : ' (none)'}`);
  slashHits(plan.hits);   // v57
  then?.();   // e.g. on to Main 2, before the notice below (a new step clears notices)
  // Lethal damage: listed to destroy, not moved by itself. Indestructible ones stay.
  const dying = [...plan.dead].filter(id => S.cards[id] && !indestructible(S.cards[id]));
  if (dying.length) addNotice(`Lethal damage: ${dying.map(id => face(S.cards[id]).n).join(', ')}`, { label: 'Destroy', run: () => sendOff(dying.filter(id => S.cards[id]), 'grave') }, noticeAt(dying));
  return true;
}

/* ---------- life lost this turn, per player (v42; before that one record for the whole board) ----------
   A 💥 button beside each player's life total; its window lists which creatures did it. Damage to creatures and planeswalkers is not in it:
   they show their own 💥 mark and loyalty. */
const lostList = i => (S.fields[i]?.lost || []).filter(d => d.q === S.seq);
const lostSum = i => lostList(i).reduce((n, d) => n + d.n, 0);
function addLost(i, d) { (S.fields[i].lost = lostList(i)).push({ ...d, q: S.seq }); }
function lostChip(i) {
  const n = lostSum(i);
  return n ? btn(`💥 ${n}`, () => dealtDialog(i), { class: 'dealtchip', title: 'Damage this turn', 'aria-label': `${S.fields[i].name}: ${n} damage this turn. Tap for which creatures` }) : null;
}
/* One row per creature; alike ones share a row, and so do two hits by one creature. Highest first. */
function lostRows(i) {
  const by = new Map();
  for (const d of lostList(i)) {
    const k = `${d.k || ''}|${d.s}|${d.sf}`;
    if (!by.has(k)) by.set(k, { ...d, n: 0, ps: 0, ids: new Set() });
    const x = by.get(k);
    x.n += d.n; x.ps += d.ps || 0; if (d.si) x.ids.add(d.si);
  }
  return [...by.values()].sort((a, b) => b.n - a.n || b.ps - a.ps);
}
function dealtDialog(first = null) {
  const order = [...Array(S.players).keys()].filter(i => lostList(i).some(d => d.n || d.ps)).sort((a, b) => (b === first) - (a === first));
  dialog('Damage this turn', ...(order.length ? order.map(i => el('section', { class: 'lostby', data: { player: i } },
    el('h3', {}, dot(i), el('span', {}, S.fields[i].name), el('b', {}, String(lostSum(i)))),
    ...lostRows(i).map(d => el('div', { class: 'lostrow' },
      el('span', {}, d.k === 'life' ? 'Lost by hand' : `${d.s}${!d.k && d.ids.size > 1 ? ` ×${d.ids.size}` : ''}`,
        d.k === 'life' ? null : el('small', {}, [S.fields[d.sf]?.name, d.c || d.k === 'cd' ? 'commander' : null, d.k === 'cd' ? 'by hand' : d.k === 'end' ? 'end step' : d.k === 'trig' ? 'trigger' : null].filter(Boolean).join(' · '))),
      el('b', {}, [d.n || !d.ps ? String(d.n) : null, d.ps ? `☠ ${d.ps}` : null].filter(Boolean).join(' · '))))))  : [el('p', { class: 'where' }, 'No player has lost life this turn.')]));
}

/* ---------- what else happened this turn, per player (v43) ----------
   For reminders that ask for it: "At the beginning of each end step, if you gained life this turn, …" (cards.js needOf, app.js meets).
   S.fields[i].did = [{ v, c, q, … }], kept like `lost`: it is in Undo, and a room sends it along with the field. c: how many (alike entries are one),
   q: the turn (S.seq) it belongs to. v:
     'gain' life gained, 'drew' / 'disc' cards drawn / discarded
     'left' a permanent this player controlled left the battlefield (d: where to, s: sacrificed, w: its owner, when that is somebody else)
     'came' one entered under this player's control, 'atk' one attacked
     'grave' a card was put into this player's graveyard (b: from the battlefield), 'dug' one left it
   o, f, n, t, k: which card (oracle id, face, name, type line, token). c.came and c.went on a card: the turn it entered, the turn it attacked. */
const didList = i => (S.fields[i]?.did || []).filter(d => d.q === S.seq);
/* PlayCommander: only your own field's record. Every device keeps its own player's. */
function mayRecord() { return true; }
function addDid(i, d, n = 1) {
  if (n <= 0 || !S.fields[i] || !mayRecord(i)) return;
  const list = S.fields[i].did = didList(i), key = JSON.stringify(d), same = list.find(({ c, q, ...x }) => JSON.stringify(x) === key);
  if (same) same.c += n; else list.push({ ...d, c: n, q: S.seq });
}
const cardMark = c => ({ o: c.o, ...(c.face ? { f: c.face } : {}), n: face(c).n, t: face(c).t || '', ...(c.token ? { k: 1 } : {}) });
function didAttack(c) { c.went = S.seq; addDid(c.field, { v: 'atk', ...cardMark(c) }); }
/* Cards that went to a graveyard or left one during a change, found by comparing the piles. EV.fell: how many of them came from the battlefield. */
function recordPiles(prev) {
  for (let i = 0; i < S.players; i++) {
    const n = new Map(), seen = new Map();
    for (const [list, by] of [[prev.piles?.grave?.[i] || [], -1], [S.piles.grave[i], 1]]) for (const r of list) { n.set(r.o, (n.get(r.o) || 0) + by * r.count); seen.set(r.o, r); }
    for (const [o, d] of n) {
      if (!d) continue;
      const r = seen.get(o), card = { o, n: r.n, t: r.faces?.[0]?.t || '' }, fell = Math.min(d, EV.fell.get(`${i}|${o}`) || 0);
      if (d > 0) { addDid(i, { v: 'grave', b: 1, ...card }, fell); addDid(i, { v: 'grave', ...card }, d - fell); }
      else if (o !== UNKNOWN.o) addDid(i, { v: 'dug', ...card }, -d);   // an unknown card that was identified has not left
    }
  }
}

/* ---------- Wound Reflection, Archfiend of Despair: opponents lose as much life again at the end step (v42) ----------
   The End step window has Apply on each such card. One card after the other, so a second one counts what the first one did: 10, 20, 40. */
const lossPaint = [];              // rows to work out again after every redraw
const lossBusy = new Map();        // PlayCommander: sent to the room, not back yet
const lossRule = (c, tx) => rulesOf(c).find(r => r.k === 'll' && (tx === undefined || r.tx === tx));
const lossDone = id => S.fields.some((_, i) => lostList(i).some(d => d.k === 'end' && d.si === id));
/* PlayCommander: only the active player and the card's controller. */
function mayLoss() { return true; }
const lossHits = (c, to = null) => playersIn().filter(j => !allies(j, sideOf(c)) && (to === null || j === to)).map(j => [j, lostSum(j)]).filter(([, n]) => n);
const lossText = hits => hits.map(([j, n]) => `${S.fields[j].name} loses ${n}`).join(', ');
function applyLoss(id, to = null) {
  const c = S.cards[id], r = c && lossRule(c), hits = r ? lossHits(c, to) : [];
  if (!hits.length || lossDone(id)) return false;
  const side = sideOf(c), s = face(c).n;
  change(() => {
    for (const [j, n] of hits) { if (uses('life')) S.fields[j].life -= n; addLost(j, { s, sf: side, si: id, n, k: 'end' }); }
    if (r.g && uses('life')) { const { n } = lifeGain(side, hits.reduce((k, h) => k + h[1], 0)); S.fields[side].life += n; addDid(side, { v: 'gain' }, n); }
  }, `${s}: ${lossText(hits)}`);
  return true;
}
function lossRow(x) {
  if (!lossRule(x.c, x.text)) return null;
  const node = el('div', { class: 'lossrow' });
  const paint = () => {
    const c = S.cards[x.c.id];
    if (!c || !lossRule(c, x.text)) return node.replaceChildren();
    const all = x.ids.filter(id => S.cards[id]), todo = all.filter(id => !lossDone(id)), hits = lossHits(c), one = !!lossRule(c, x.text).t;
    if (!todo.length) return node.replaceChildren(el('span', { class: 'done' }, 'Applied ✓'));
    if (!hits.length) return node.replaceChildren(el('span', {}, 'No opponent has lost life this turn.'));
    const wait = todo.some(id => Date.now() - (lossBusy.get(id) || 0) < 3000), left = all.length > 1 ? ` (${all.length - todo.length + 1} of ${all.length})` : '';
    const go = (label, to) => { const b = btn(label, () => { applyLoss(todo[0], to); paint(); }, { class: 'boostbtn', 'aria-label': `Apply ${face(c).n}: ${lossText(to === null ? hits : hits.filter(h => h[0] === to))}` }); b.disabled = wait; return b; };
    node.replaceChildren(...(!mayLoss(c) ? [el('span', {}, lossText(hits))]
      : one ? hits.map(h => go(`${lossText([h])}${left}`, h[0])) : [el('span', {}, lossText(hits)), go(`Apply${left}`, null)]));
  };
  paint(); lossPaint.push(paint);
  return node;
}
