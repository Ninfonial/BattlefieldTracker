/* Battlefield tracker: combat with lines (v29).
   With the phase tracker on, a line drawn in the Attack step from the active player's creature to a player or a planeswalker
   declares an attacker; one drawn in the Block step from another player's creature to an attacker declares a blocker.
   It all lives on the cards, so Undo covers it:
     c.atk  true (attacking, no target: Pick attackers) or the target: 'p1' (a player) or a planeswalker's card id
     c.atap the attack tapped it (taking the attack back untaps it)
     c.blk  the attacker it blocks; c.bo its place among that attacker's blockers (damage goes in that order)
     c.as   an attacker's damage split by hand: { recipient id: amount }
     c.dmg  damage marked this turn; c.dtd some of it came from deathtouch
   S.dealt: [{ s, sf, t, tn, n }] who dealt how much to whom this turn (source name, its controller, target id, target name, amount); v32 `hand` = added by hand (life or commander damage).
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
  S.dealt ??= [];
  for (const c of Object.values(S.cards)) {
    c.blk ??= null; c.dmg ??= 0;
    const t = attackTarget(c);
    if (t && (playerOf(t) === null ? !S.cards[t] || !inPlay(S.cards[t]) : false)) c.atk = true;
    if (c.blk && !attackTarget(S.cards[c.blk])) { c.blk = null; delete c.bo; }
    if (!attackTarget(c)) delete c.as;
    if (!c.atk) delete c.atap;
  }
}
/* A turn ends: damage, blocks and the damage record go. */
function endTurnCombat() {
  for (const c of Object.values(S.cards)) { c.dmg = 0; delete c.dtd; c.blk = null; delete c.bo; delete c.as; delete c.atap; }
  S.dealt = [];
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
  const list = from.map(id => S.cards[id]).filter(c => c && mayAttack(c));
  if (!list.length) return false;
  const def = walker ? sideOf(walker) : playerOf(b);
  if (def === S.active) { toast(`${S.fields[S.active].name} can't attack ${walker ? 'their own planeswalker' : 'themselves'}. Drawn as a plain line.`); return false; }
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
  }, `${list.length > 1 ? `${list.length} creatures attack` : `${face(list[0]).n} attacks`} ${targetName(b)}`);
  if (warn.length) toast(`Check: ${warn.join(', ')}.`, 4000);
  return true;
}
function declareBlock(from, b) {
  const att = S.cards[b];
  if (!attackTarget(att)) return false;
  const list = from.map(id => S.cards[id]).filter(c => c && c.id !== b && inPlay(c) && !isEmblem(c) && isCreature(c) && sideOf(c) !== S.active);
  if (!list.length) return false;
  const warn = [];
  if (hasKw(att, 'flying')) list.filter(c => !hasKw(c, 'flying') && !hasKw(c, 'reach')).forEach(c => warn.push(`${face(att).n} has flying, ${face(c).n} has no flying or reach`));
  list.filter(c => c.tapped).forEach(c => warn.push(`${face(c).n} is tapped`));
  change(() => {
    let k = blockersOf(b).length;
    for (const x of list) { const c = S.cards[x.id]; c.blk = b; c.bo = ++k; }
    delete S.cards[b].as;
  }, `${list.map(c => face(c).n).join(', ')} ${list.length > 1 ? 'block' : 'blocks'} ${face(att).n}`);
  if (hasKw(att, 'menace') && blockersOf(b).length < 2) warn.push(`${face(att).n} has menace: it needs two or more blockers`);
  if (warn.length) toast(`Check: ${warn.join('. ')}.`, 5000);
  return true;
}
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
function combatPlan() {
  const hits = [];   // { from, to, n, pass }
  const marked = new Map(), dt = new Set(), dead = new Set();
  const dmgOf = id => (S.cards[id]?.dmg || 0) + (marked.get(id) || 0);
  const lethalLeft = (t, src) => {
    if (dt.has(t.id) || t.dtd) return 0;
    if (hasKw(src, 'deathtouch')) return dmgOf(t.id) > 0 ? 0 : 1;
    const h = toughOf(t);
    return h === null ? Infinity : Math.max(0, h - dmgOf(t.id));
  };
  const hit = (src, to, n, pass) => {
    if (n <= 0) return;
    hits.push({ from: src.id, to, n, pass });
    if (S.cards[to]) { marked.set(to, (marked.get(to) || 0) + n); if (hasKw(src, 'deathtouch')) dt.add(to); }
  };
  const strikes = (c, pass) => pass === 1 ? hasKw(c, 'first strike') || hasKw(c, 'double strike') : !hasKw(c, 'first strike') || hasKw(c, 'double strike');
  const list = attackers();
  for (const pass of [1, 2]) {
    for (const a of list) {
      if (dead.has(a.id) || !strikes(a, pass)) continue;
      const blocked = blockersOf(a.id), alive = blocked.filter(b => !dead.has(b.id)), target = attackTarget(a);
      let left = powerOf(a);
      if (!blocked.length) { hit(a, target, left, pass); continue; }
      const trample = hasKw(a, 'trample');
      if (!alive.length) { if (trample) hit(a, target, left, pass); continue; }
      // By hand, when it still fits the recipients and the power.
      const by = a.as, ok = by && Object.values(by).reduce((n, v) => n + v, 0) === left
        && Object.keys(by).every(k => alive.some(b => b.id === k) || trample && k === target);
      if (ok) { for (const [k, v] of Object.entries(by)) hit(a, k, v, pass); continue; }
      alive.forEach((b, i) => {
        const last = i === alive.length - 1;
        const give = last && !trample ? left : Math.min(left, lethalLeft(b, a));
        hit(a, b.id, give, pass); left -= give;
      });
      if (trample) hit(a, target, left, pass);
    }
    for (const a of list) for (const b of blockersOf(a.id)) {
      if (dead.has(b.id) || dead.has(a.id) || !strikes(b, pass)) continue;
      hit(b, a.id, powerOf(b), pass);
    }
    // Who dies after this pass.
    for (const [id] of marked) {
      const t = S.cards[id];
      if (!t || dead.has(id) || indestructible(t)) continue;
      if (isWalker(t)) { if ((loyaltyOf(t) ?? 0) - (marked.get(id) || 0) <= 0) dead.add(id); continue; }
      const h = toughOf(t);
      if (dt.has(id) || h !== null && dmgOf(id) >= h) dead.add(id);
    }
  }
  return { hits, dead };
}
/* What a line shows in the Damage step: the total from one card to one thing. */
const planTotals = plan => { const m = new Map(); for (const h of plan.hits) m.set(`${h.from}>${h.to}`, (m.get(`${h.from}>${h.to}`) || 0) + h.n); return m; };
const combatPending = () => attackers().length > 0;

/* ---------- the lines ---------- */
function combatLines() {
  if (!uses('phases')) return [];
  const list = attackers();
  if (!list.length) return [];
  const showDmg = stepNow() === DAMAGE_STEP;
  const totals = showDmg ? planTotals(combatPlan()) : null;
  const val = (a, b) => showDmg ? totals.get(`${a}>${b}`) || 0 : null;
  const out = [];
  for (const a of list) {
    const blocked = blockersOf(a.id), target = attackTarget(a), side = sideOf(a);
    const recipients = blocked.length + (hasKw(a, 'trample') ? 1 : 0);
    const split = showDmg && blocked.length && recipients > 1 && powerOf(a) > 0 ? () => splitDialog(a.id) : null;
    if (!blocked.length || hasKw(a, 'trample')) {
      out.push({ a: a.id, b: target, side, kind: 'combat attackline', label: val(a.id, target), split: blocked.length ? split : null,
        title: `${face(a).n} attacks ${targetName(target)}. Click to take the attack back`, remove: () => cancelAttack(a.id) });
    }
    for (const b of blocked) {
      out.push({ a: a.id, b: b.id, side, kind: 'combat attackline', label: val(a.id, b.id), split,
        title: `${face(a).n} is blocked by ${face(b).n}. Click to take the block back`, remove: () => cancelBlock(b.id) });
      out.push({ a: b.id, b: a.id, side: sideOf(b), kind: 'combat blockline', label: val(b.id, a.id),
        title: `${face(b).n} blocks ${face(a).n}. Click to take the block back`, remove: () => cancelBlock(b.id) });
    }
  }
  return out;
}

/* ---------- splitting an attacker's damage by hand ---------- */
function splitDialog(id) {
  const a = S.cards[id];
  if (!a) return;
  const target = attackTarget(a), power = powerOf(a);
  const rec = [...blockersOf(id).map(b => b.id), ...(hasKw(a, 'trample') ? [target] : [])];
  const auto = planTotals(combatPlan());
  const vals = Object.fromEntries(rec.map(k => [k, a.as?.[k] ?? auto.get(`${id}>${k}`) ?? 0]));
  const sum = () => Object.values(vals).reduce((n, v) => n + v, 0);
  const info = el('p', { class: 'where' });
  const rows = rec.map(k => {
    const n = el('b', {}, String(vals[k]));
    const set = d => { vals[k] = Math.max(0, vals[k] + d); n.textContent = String(vals[k]); paint(); };
    return el('div', { class: 'splitrow' }, el('span', {}, targetName(k)), btn('−', () => set(-1), { 'aria-label': `Less to ${targetName(k)}` }), n, btn('+', () => set(1), { 'aria-label': `More to ${targetName(k)}` }));
  });
  const save = btn('Save', () => { closeOverlay(); change(() => { S.cards[id].as = { ...vals }; }, `${face(a).n}: damage split by hand`); }, { class: 'add' });
  const paint = () => { const s = sum(); info.textContent = `${s} of ${power} assigned${s !== power ? ` (must be ${power})` : ''}`; save.disabled = s !== power; };
  paint();
  dialog(`${face(a).n}: split ${power} damage`, el('p', { class: 'where' }, 'Each pass (first strike, regular) uses this split.'), ...rows, info, save,
    a.as ? btn('Automatic again', () => { closeOverlay(); change(() => { delete S.cards[id].as; }, `${face(a).n}: damage split automatically`); }) : null);
}

/* ---------- resolving ---------- */
function resolveCombat(then = null) {
  const plan = combatPlan();
  if (!plan.hits.length && !combatPending()) return false;
  const lines = plan.hits.filter(h => S.cards[h.from]).map(h => `${face(S.cards[h.from]).n} → ${targetName(h.to)} ${h.n}`);
  change(() => {
    for (const h of plan.hits) {
      const src = S.cards[h.from];
      if (!src) continue;
      const p = playerOf(h.to), t = S.cards[h.to];
      if (p !== null) {
        const f = S.fields[p];
        if (uses('life')) f.life -= h.n;
        if (src.commander && uses('cmdr')) {
          const real = src.orig || src.hid || src, key = `${src.owner}|${real.o}`;
          f.cd[key] = { n: (f.cd[key]?.n || 0) + h.n, name: real.n, owner: src.owner };
        }
      } else if (t && loyKind(t)) t.loy = (loyaltyOf(t) ?? 0) - h.n;
      else if (t) { t.dmg = (t.dmg || 0) + h.n; if (hasKw(src, 'deathtouch')) t.dtd = true; }
      if (hasKw(src, 'lifelink') && uses('life')) S.fields[sideOf(src)].life += h.n;
      S.dealt.push({ s: face(src).n, sf: sideOf(src), t: h.to, tn: targetName(h.to), n: h.n });
    }
    // The fight is over: the lines go. Attackers stay "attacking" until the turn ends (for cards that care).
    for (const c of Object.values(S.cards)) {
      if (attackTarget(c)) { c.atk = true; delete c.as; }
      if (c.blk) { c.blk = null; delete c.bo; }
    }
  }, `Combat damage${lines.length ? `: ${lines.slice(0, 6).join(', ')}${lines.length > 6 ? ` +${lines.length - 6} more` : ''}` : ' (none)'}`);
  then?.();   // e.g. on to Main 2, before the notice below (a new step clears notices)
  // Lethal damage: listed to destroy, not moved by itself. Indestructible ones stay.
  const dying = [...plan.dead].filter(id => S.cards[id] && !indestructible(S.cards[id]));
  if (dying.length) addNotice(`Lethal damage: ${dying.map(id => face(S.cards[id]).n).join(', ')}`, { label: 'Destroy', run: () => sendOff(dying.filter(id => S.cards[id]), 'grave') });
  return true;
}

/* ---------- this turn's damage record ---------- */
function dealtDialog() {
  const byT = new Map();
  for (const d of S.dealt || []) { const k = d.t; if (!byT.has(k)) byT.set(k, []); byT.get(k).push(d); }
  const rows = [...byT].map(([t, list]) => el('div', { class: 'phaserow' },
    el('div', { class: 'phasehead' }, playerOf(t) !== null ? dot(playerOf(t)) : null, el('b', {}, `${list[0].tn}: ${list.reduce((n, d) => n + d.n, 0)}`)),
    el('p', { class: 'where' }, list.map(d => d.hand === 'life' ? `${d.s} ${d.n}` : `${d.s} (${S.fields[d.sf]?.name ?? '?'}${d.hand ? ', by hand' : ''}) ${d.n}`).join(', '))));
  const players = [...byT.keys()].filter(t => playerOf(t) !== null).map(t => S.fields[playerOf(t)].name);
  dialog('Damage this turn', el('p', { class: 'where' }, players.length ? `Players dealt damage: ${players.join(', ')}` : 'No player was dealt damage.'), ...rows);
}
