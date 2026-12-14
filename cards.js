/* Card database: download, store on device, fuzzy search, preferred printing. */
'use strict';
const CardDB = (() => {
  const API = 'https://api.scryfall.com';
  const TOKEN_LAYOUTS = ['token', 'double_faced_token', 'emblem'];
  const SKIP_LAYOUTS = ['art_series', 'vanguard', 'scheme', 'planar'];
  // 3 = mana costs and automatic effects are stored. 4 adds loyalty, defense and legend-rule exemptions.
  // 5 adds "create a token that's a copy of ..." cards. 6 adds upkeep and end step triggers.
  // 7 adds granted ward, Station (Spacecraft) and "choose a creature type" cards.
  // 8 reads Station levels ("STATION N+") so each ability only counts at its own charge threshold.
  // 9 reads "this artifact" / "this creature" (current Oracle wording) as the card itself.
  // Older saved lists still work, without the newer parts.
  // 12 stores printed keywords and reads base power/toughness setters and dies / enters triggers.
  const SCHEMA = 12;
  const MIN_RULES = 3;
  let cards = [], tokens = [], updated = null, schema = 1, byOracle = new Map(), tokenById = new Map(), ruleBy = new Map(), infoBy = new Map();

  /* ---------- storage ---------- */
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('battlefield', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  /* Runs one transaction. It never waits forever: after `limit` ms it is cancelled. */
  async function kv(mode, fn, limit = timing.storage) {
    const db = await idb();
    return new Promise((res, rej) => {
      let timer;
      const end = (ok, value) => { clearTimeout(timer); db.close(); ok ? res(value) : rej(value); };
      try {
        const t = db.transaction('kv', mode);
        const req = fn(t.objectStore('kv'));
        let late = false;
        timer = setTimeout(() => { late = true; try { t.abort(); } catch {} }, limit);
        t.oncomplete = () => end(true, req?.result);
        t.onabort = () => end(false, late ? new Error('The tablet took too long to store the list.')
          : t.error || new Error('The tablet refused to store the list.'));
      } catch (e) { end(false, e); }
    });
  }
  // How long to wait before giving up, in milliseconds.
  const timing = { network: 30000, storage: 120000 };
  const CHUNK = 4000;
  const pause = () => new Promise(r => setTimeout(r, 30)); // lets the screen show the latest message

  /* ---------- slimming a Scryfall card ---------- */
  const isSpecial = c => !!(c.full_art || c.textless || c.promo || c.flavor_name ||
    c.border_color === 'borderless' || c.border_color === 'gold' ||
    (c.frame_effects || []).some(e => ['showcase', 'extendedart', 'inverted'].includes(e)) ||
    (c.lang && c.lang !== 'en'));

  // Starting loyalty (ly) of a planeswalker and defense (df) of a battle, only when the face has them.
  const extras = (...from) => {
    const ly = from.find(x => x?.loyalty != null)?.loyalty, df = from.find(x => x?.defense != null)?.defense;
    return { ...(ly != null ? { ly: String(ly) } : {}), ...(df != null ? { df: String(df) } : {}) };
  };
  function faces(c) {
    const src = c.card_faces || [];
    if (c.image_uris || !src.length || !src[0].image_uris) {
      const f = src[0] || {};
      const img = c.image_uris || {};
      return [{ n: c.name, t: c.type_line || f.type_line || '', img: img.normal || '', big: img.large || img.normal || '',
        p: c.power ?? f.power ?? null, h: c.toughness ?? f.toughness ?? null, mc: c.mana_cost ?? f.mana_cost ?? '', ...extras(c, f) }];
    }
    return src.map(f => ({ n: f.name, t: f.type_line || '', img: f.image_uris?.normal || '', big: f.image_uris?.large || f.image_uris?.normal || '',
      p: f.power ?? null, h: f.toughness ?? null, mc: f.mana_cost ?? '', ...extras(f) }));
  }


  /* ---------- reading rules text: effects that give other cards abilities or power and toughness ----------
     Only plain, predictable wording is understood. Anything else (targets, "until end of turn",
     conditions, quoted abilities, "for each …") is ignored on purpose, so nothing is ever applied by guesswork. */
  const KEYWORDS = ['flying', 'first strike', 'double strike', 'deathtouch', 'haste', 'hexproof', 'indestructible', 'lifelink', 'menace',
    'reach', 'trample', 'vigilance', 'defender', 'flash', 'shroud', 'fear', 'intimidate', 'skulk', 'shadow', 'horsemanship', 'infect',
    'wither', 'persist', 'undying', 'prowess', 'changeling'];
  const COLOR_WORDS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
  const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
  const TYPE_NOUNS = { creature: 'Creature', artifact: 'Artifact', enchantment: 'Enchantment', land: 'Land', planeswalker: 'Planeswalker' };
  const REJECT = /\b(until|as long as|if|unless|whenever|when|at the beginning|may|can't|cannot|for each|for every|where|during|target|choose|chosen|named|with|that|which|attacking|blocking|your turn|instead|rather|additional|number of|equal to)\b/i;

  function keywordList(text) {
    const names = text.toLowerCase().split(/\s*,\s*and\s+|\s*,\s*|\s+and\s+/).map(x => x.trim()).filter(Boolean);
    if (!names.length) return null;
    for (const n of names) {
      if (KEYWORDS.includes(n) || /^protection from (white|blue|black|red|green|artifacts|creatures|everything)$/.test(n) ||
        /^[a-z]+walk$/.test(n) || /^ward \{\d+\}$/.test(n)) continue;
      return null;
    }
    return names;
  }

  /* "other white Elf creatures you control" → who it reaches. Null when any word is not understood. */
  function subjectOf(text) {
    let t = text.trim();
    const w = { s: 'a' };
    let m = t.match(/\s+(you control|your opponents control|an opponent controls|you don't control)$/i);
    if (m) { w.s = /^you control$/i.test(m[1]) ? 'y' : 'o'; t = t.slice(0, m.index); }
    t = t.replace(/^(all|each|every)\s+/i, '');
    if (/^other\s+/i.test(t)) { w.x = 1; t = t.replace(/^other\s+/i, ''); }
    const types = [], tribes = [], colors = [], not = [];
    for (const word of t.split(/\s+/)) {
      const lw = word.toLowerCase();
      if (!lw) continue;
      const noun = lw.replace(/s$/, '');
      if (TYPE_NOUNS[noun]) types.push(TYPE_NOUNS[noun]);
      else if (noun === 'permanent') continue;
      else if (COLOR_WORDS[lw]) colors.push(COLOR_WORDS[lw]);
      else if (lw === 'colorless') colors.push('C');
      else if (noun === 'token') w.k = 1;
      else if (lw === 'legendary') w.l = 1;
      else if (lw === 'tapped' || lw === 'untapped') w.p = lw;
      else if (/^non(token|land|creature|artifact|legendary|enchantment)$/.test(lw)) not.push(lw.slice(3));
      else if (/^[A-Z][A-Za-z'-]+$/.test(word)) tribes.push(word);
      else return null;
    }
    if (colors.length > 1) return null;
    if (!types.length && !tribes.length && !/permanent/i.test(t)) return null;
    if (types.length) w.t = [...new Set(types)];
    if (tribes.length) w.b = tribes;
    if (colors.length) w.c = colors[0];
    if (not.length) w.n = not;
    return w;
  }

  /* What the sentence hands out: { kw, p, h } or null. */
  function effectOf(verb, rest) {
    rest = rest.replace(/\.$/, '').trim();
    const out = {};
    if (/^gets?$/.test(verb)) {
      const m = rest.match(/^([+-]\d+)\/([+-]\d+)(?:\s+and\s+(?:have|has)\s+(.+))?$/);
      if (!m) return null;
      out.p = Number(m[1]); out.h = Number(m[2]);
      if (m[3]) { const kw = keywordList(m[3]); if (!kw) return null; out.kw = kw; }
    } else {
      const kw = keywordList(rest);
      if (!kw) return null;
      out.kw = kw;
    }
    return out;
  }

  /* Station (Spacecraft). Scryfall prints the card as
       Station (Tap another creature you control: ... It's an artifact creature at 8+.)
       STATION 1+            <- the circled threshold on the card
       <abilities of that level>
       STATION 8+
       Flying ...
     and keeps the power/toughness in separate fields, not in the text.
     LEVEL matches a threshold line, with the ability on the same line or on the following lines.
     stationOf returns the threshold at which the card is a creature (from the reminder text, else the level whose text ends in a P/T,
     else the highest level), 0 when the card has Station but no threshold could be read, or null when it has no Station. */
  const LEVEL = /^(?:station\s+)?(\d+)\s*\+\s*(?:[|\u2014\u2013:-]\s*)?(.*)$/i;
  const hasStation = text => (text || '').split('\n').some(l => /^station\b/i.test(l.trim()) && !LEVEL.test(l.trim()));
  function stationOf(text) {
    text = (text || '').replace(/\u2019/g, "'");
    if (!hasStation(text)) return null;
    const rem = text.match(/\bit'?s an? (?:\w+ )?creature at (\d+)\s*\+/i);
    if (rem) return Number(rem[1]);
    const lines = text.split('\n').map(l => l.replace(/\([^)]*\)/g, '').trim()).filter(Boolean);
    let level = null, found = 0, top = 0;
    for (const raw of lines) {
      const m = raw.match(LEVEL);
      let rest = raw;
      if (m) { level = Number(m[1]); rest = m[2]; top = Math.max(top, level); }
      if (level && /(?:^|[\s|])\d+\/\d+\s*$/.test(rest) && !found) found = level;
    }
    return found || top;
  }
  const up = w => w ? w[0].toUpperCase() + w.slice(1) : w;

  const SELF_WORDS = /\b(?:this) (?:artifact|creature|permanent|enchantment|equipment|land|planeswalker|battle|aura|saga|vehicle|spacecraft|siege|class|case|room|background|attraction|fortification|contraption|mount)\b/gi;
  /* An ongoing ability that produced no rule is kept (k:'x') for the "Check by hand" list. Only full sentences count
     (keyword lines have no full stop), and not one-off "When …" / "As ~ enters" abilities or activated abilities. */
  function byHand(line) {
    const bare = line.replace(/\{[^}]*\}/g, '').replace(/"[^"]*"/g, '"q"');
    if (!/[."]$/.test(line) || bare.includes(':') || /^[•+−-]/.test(line) || /^[IVX]+(, [IVX]+)* —/.test(line)) return false;
    const s = line.replace(/^[A-Z][^—."]{0,30} — /, '');   // ability words: "Landfall — Whenever …"
    return !/^(When |As ~ enters|As an additional|~ enters|A deck can have|You may choose not to untap|Choose )/.test(s);
  }
  /* "When/Whenever … enters" and "… dies", for the on-screen alerts. self: the card's own ability; ws: whose arrival or death
     it watches. A clause with any part not understood gives nothing. full: the line has no other event (so nothing is left to check by hand). */
  const GY = /(?:is|are) put into (?:a|your|an opponent's) graveyard from the battlefield/;
  function watched(part) {
    let t = part.trim();
    if (t === '~') return { self: 1 };
    if (/^(equipped|enchanted) (creature|permanent)$/i.test(t)) return { w: { s: 'h' } };
    let q = 0, other = false;
    const extra = t.match(/\s+with\s+.+?(?=\s+(?:you control|your opponents control|an opponent controls|you don't control)$|$)/i);
    if (extra) { q = 1; t = t.replace(extra[0], ''); }
    if (/^(another|one or more other)\b/i.test(t)) other = true;
    t = t.replace(/^(?:one or more other|one or more|another|an|a)\s+/i, '');
    const w = subjectOf(t);
    if (!w) return null;
    if (other) w.x = 1;
    return { w, q };
  }
  function eventsOf(line) {
    const s = line.replace(/^[A-Z][^—."]{0,30} — /, '');
    const m = s.match(/^(?:When|Whenever) ([^,]+),/i);
    if (!m) return null;
    let clause = m[1], side = null;
    const under = clause.match(/\s+under (your|an opponent's) control\b/i);
    if (under) { side = under[1].toLowerCase() === 'your' ? 'y' : 'o'; clause = clause.replace(under[0], ''); }
    const verb = clause.match(new RegExp(`\\s(?:enters?(?: the battlefield)?|dies?|${GY.source})(?=\\s|$)`, 'i'));
    if (!verb) return null;
    const subject = clause.slice(0, verb.index), rest = clause.slice(verb.index).trim();
    const events = [];
    if (/\benters?\b/i.test(rest)) events.push('e');
    if (/\bdies?\b/i.test(rest) || GY.test(rest)) events.push('d');
    const full = !rest.replace(new RegExp(GY.source, 'gi'), '').replace(/\b(?:enters?(?: the battlefield)?|dies?|or)\b/gi, '').trim();
    const parts = subject.split(/\s+or\s+/i).map(watched);
    if (parts.some(p => !p)) return null;
    // "a creature or artifact you control": the controller named last goes for all of them.
    const last = parts.at(-1).w;
    const ws = parts.filter(p => p.w).map(p => {
      const w = { ...p.w };
      if (w.s === 'a') w.s = side || (last && last.s !== 'h' ? last.s : 'a');
      return w;
    });
    const rule = { ...(parts.some(p => p.self) ? { self: 1 } : {}), ...(ws.length ? { ws } : {}), ...(parts.some(p => p.q) ? { q: 1 } : {}) };
    return { full, rules: events.map(e => ({ k: 'ev', e, ...rule })) };
  }
  function parseStatics(text, name, fi) {
    if (!text) return [];
    const rules = [];
    const short = name.includes(',') ? name.split(',')[0] : null;
    text = text.replace(/’/g, "'").replace(/[“”]/g, '"').split(name).join('~');
    // Current Oracle wording says "this artifact" / "this creature" instead of the card's name. Quoted text keeps it (it may mean another permanent).
    text = text.split('"').map((seg, i) => i % 2 ? seg : seg.replace(SELF_WORDS, '~')).join('"');
    if (short) text = text.replace(new RegExp(`\\b${short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), '~');
    const st = stationOf(text);
    if (st !== null) rules.push({ fi, k: 'st', n: st });
    let pickedType = false, level = 0;
    const add = r => rules.push(level ? { ...r, th: level } : r);
    let open = null;   // the line being read, until we know whether it was understood
    const settle = () => {
      // A line with a reminder is already covered by Triggers.
      const got = open ? rules.slice(open.had) : [];
      if (open && !open.covered && (!got.length || open.missed && !got.some(r => r.k === 'tr')) && byHand(open.line)) add({ fi, k: 'x', t: open.line.split('~').join(name) });
      open = null;
    };
    for (let line of text.split('\n')) {
      settle();
      line = line.replace(/\([^)]*\)/g, '').trim();
      if (!line) continue;
      // Station: a "STATION N+" line starts a level; everything under it only counts once the card has N charge counters.
      if (st !== null) {
        const lv = line.match(LEVEL);
        if (lv) { level = Number(lv[1]); line = lv[2].trim(); if (!line) continue; }
        else if (/^station\b/i.test(line)) continue;
        else if (/^\d+\/\d+$/.test(line)) continue;
      }
      open = { line, had: rules.length, missed: false, covered: false };
      const ev = eventsOf(line);
      if (ev) {
        ev.rules.forEach(r => add({ fi, ...r }));
        open.covered = ev.full; open.missed = !ev.full;
      }
      if (/^([^."]*,\s*)?indestructible(\s*,[^."]*)?$/i.test(line) || /^~ (has|is) indestructible\.$/i.test(line)) {
        add({ fi, k: 'ind' });
        continue;
      }
      // Upkeep and end step triggers, for reminders. "The next end step" is a one-off delayed trigger, so it is skipped.
      const when = new Set([...line.matchAll(/\bat the beginning of (?!the next\b)[^,.]*?\b(upkeep|end step|combat)s?\b/gi)]
        .map(m => ({ upkeep: 'upkeep', combat: 'combat' })[m[1].toLowerCase()] || 'end'));
      if (/^(cumulative upkeep|echo|vanishing|fading)\b/i.test(line)) when.add('upkeep');
      if (when.size) add({ fi, k: 'tr', t: [...when] });
      // "Create a token that's a copy of equipped creature" (Helm of the Host), of "this creature" granted by an Aura (Splinter Twin),
      // or of a chosen creature (Kiki-Jiki). t: 'host' copies the attached creature; 'pick' lets the player choose.
      const cp = line.match(/\bcreate (?:a|one) (?:\w+ )?token that's a copy of ([^,.;"]+)/i);
      if (cp && !/^(~|this creature\b)/i.test(cp[1].trim()) || cp && /^(Equipped|Enchanted) creature has/i.test(line)) {
        const what = cp[1].trim();
        const t = /^(equipped|enchanted) creature/i.test(what) || /^this creature/i.test(what) ? 'host' : 'pick';
        add({ fi, k: 'cp', t, ...(/isn't legendary/i.test(line) ? { nl: 1 } : {}), ...(/haste/i.test(line) ? { hs: 1 } : {}) });
        continue;
      }
      // The legend rule switched off: 'a' = for everyone, 'y' = permanents you control, 'o' = your opponents'; nm = only that name.
      // "The "legend rule" doesn't apply." / "…doesn't apply to permanents you control." / "…to permanents named X."
      const lr = line.match(/(?:^|\.\s+)The ["']?legend rule["']? (?:doesn't|does not) apply(?: to ([^."]+))?\.?/i);
      if (lr) {
        line = line.replace(lr[0], lr[0].startsWith('.') ? '.' : '').trim();
        let scope = (lr[1] || '').trim().toLowerCase().replace(/\bpermanents?\b/, 'permanents');
        const rule = { fi, k: 'nl', s: 'a' };
        let known = true;
        if (scope) {
          const you = scope.match(/^(?:permanents )?(?:you control|that you control)(?: named (.+))?$/) || scope.match(/^permanents you control named (.+)$/);
          const opp = scope.match(/^permanents (?:your opponents control|an opponent controls)$/);
          const named = scope.match(/^permanents named (.+)$/);
          const self = scope.match(/^(~|this permanent|it)$/);
          if (you) { rule.s = 'y'; if (you[1]) rule.nm = you[1]; }
          else if (opp) rule.s = 'o';
          else if (named) rule.nm = named[1];
          else if (self) { rule.s = 'y'; rule.nm = '~'; }
          else known = false;
        }
        if (known) {
          if (rule.nm) rule.nm = rule.nm === '~' ? name.toLowerCase() : rule.nm.replace(/^~$/, name).toLowerCase();
          add(rule);
        }
        if (!line || line === '.') continue;
      }
      // "As long as your devotion to green is less than five, ~ isn't a creature."
      let d = line.match(/^As long as your devotion to ([a-z ,]+?) is less than (\w+), ~ isn't a creature\.?$/i)
        || line.match(/^~ isn't a creature unless your devotion to ([a-z ,]+?) is (\w+) or more\.?$/i);
      if (d) {
        const cols = d[1].toLowerCase().split(/\s*,\s*and\s+|\s*,\s*|\s+and\s+/).map(x => COLOR_WORDS[x.trim()]);
        const n = NUMBER_WORDS[d[2].toLowerCase()] ?? Number(d[2]);
        if (cols.length && cols.every(Boolean) && n > 0) add({ fi, k: 'dev', c: cols.join(''), n });
        continue;
      }
      // "As ~ enters, choose a creature type." plus what follows: a +N/+N bonus for the chosen type (possibly per counter on the card),
      // and a counter snapshot ("enters with a fellowship counter on it for each creature you control of the chosen type").
      if (/\bchoose an? (creature|card|basic land|land) type\b/i.test(line) || /\bof the chosen type\b/i.test(line)) {
        const ch = line.match(/(?:^|\.\s+)(?:As|When|Whenever) ~ enters[^.,]*,\s*choose an? (creature|card|basic land|land) type/i);
        if (ch && !pickedType) {
          pickedType = true;
          const rule = { fi, k: 'ct', ty: /^creature/i.test(ch[1]) ? 'cr' : 'cd' };
          const sn = line.match(/~ enters (?:the battlefield )?with (?:a|an|one) ([a-z]+) counter on it for each creature you control of the chosen type/i);
          if (sn && rule.ty === 'cr') rule.sn = up(sn[1].toLowerCase());
          add(rule);
        }
        // The counter snapshot may sit on its own line after the "choose a type" line.
        const sn2 = line.match(/^~ enters (?:the battlefield )?with (?:a|an|one) ([a-z]+) counter on it for each creature you control of the chosen type/i);
        const ctr = rules.find(r => r.k === 'ct' && r.fi === fi);
        if (sn2 && ctr && ctr.ty === 'cr' && !ctr.sn) ctr.sn = up(sn2[1].toLowerCase());
        for (let s of line.split(/\.\s+/)) {
          s = s.replace(/\.$/, '').trim();
          const fl = s.match(/^(?:(?:Each|All) )?(other )?creatures?(?: (you control|your opponents control|an opponent controls|you don't control))? of the chosen type(?: (you control|your opponents control|an opponent controls|you don't control))? (get|gets|have|has) (.+)$/i);
          if (!fl) continue;
          const sc = (fl[2] || fl[3] || '').toLowerCase();
          const w = { s: !sc ? 'a' : sc === 'you control' ? 'y' : 'o' };
          if (fl[1]) w.x = 1;
          const per = fl[5].match(/^([+-]\d+)\/([+-]\d+) for each ([a-z]+) counter on ~$/i);
          if (per) { add({ fi, k: 'cg', w, p: Number(per[1]), h: Number(per[2]), cn: up(per[3].toLowerCase()) }); continue; }
          if (REJECT.test(fl[5])) continue;
          const e = effectOf(/^gets?$/i.test(fl[4]) ? 'gets' : 'has', fl[5]);
          if (e) add({ fi, k: 'cg', w, ...e });
        }
        continue;
      }
      // Ward handed to other permanents, quoted or not: Other creatures you control have "Ward—Pay 2 life."
      // Any ward cost; may come with +N/+N in the same sentence. Other quoted abilities are still ignored.
      const wd = line.match(/^(.+?)\s+(?:gets?\s+([+-]\d+)\/([+-]\d+)\s+and\s+)?(?:has|have)\s+["']?(Ward(?:\s*\{[^}]+\}(?:\s*\{[^}]+\})*|\s*[—-]\s*[^."']+?))\.?["']?\.?$/i);
      if (wd) {
        const who = wd[1].trim();
        if (!REJECT.test(who) && !/^(When|Whenever|At|If|As|You|Each player|Target)\b/.test(who)) {
          const w = /^(Equipped|Enchanted) creature$/i.test(who) ? { s: 'h' } : subjectOf(who);
          const cost = wd[4].replace(/^ward\s*[—-]?\s*/i, '').trim();
          if (w && cost) add({ fi, k: 'g', w, ...(wd[2] ? { p: Number(wd[2]), h: Number(wd[3]) } : {}),
            kw: [cost.startsWith('{') ? `Ward ${cost}` : `Ward—${up(cost)}`] });
        }
        continue;
      }
      if (/["“”:]/.test(line.replace(/\{[^}]*\}/g, ''))) continue; // quoted or activated abilities are not understood
      for (let sentence of line.split(/\.\s+/)) {
        sentence = sentence.replace(/\.$/, '').trim();
        if (!sentence) continue;
        // A sentence that leaves no rule behind, on a line where others did.
        const before = rules.length;
        read: {
        // "Equipped creature has base power and toughness 7/7 and can't be blocked …" — the blocking part is ignored.
        const sb = sentence.match(/^(.+?) (?:has|have) base power and toughness (\d+)\/(\d+)(.*)$/i);
        if (sb) {
          const who = sb[1].replace(/\s+loses all abilities and$/i, '').trim(), tail = sb[4];
          if (/\b(as long as|if|until|unless)\b/i.test(tail) || REJECT.test(who) || /^(When|Whenever|At|If|As|You|Each player|Target)\b/.test(who)) break read;
          const w = /^(Equipped|Enchanted) creature$/i.test(who) ? { s: 'h' } : subjectOf(who);
          const more = tail.match(/^,? and (?:has |have )?([a-z ,]+)$/i);
          const kw = more && keywordList(more[1]);
          if (w) add({ fi, k: 'g', w, sb: [Number(sb[2]), Number(sb[3])], ...(kw ? { kw } : {}) });
          break read;
        }
        const att = sentence.match(/^(Equipped|Enchanted) creature (gets?|has|have) (.+)$/);
        if (att) {
          if (REJECT.test(att[3])) break read;
          const e = effectOf(att[2], att[3]);
          if (e) add({ fi, k: 'g', w: { s: 'h' }, ...e });
          break read;
        }
        // A card's own bonus sized by a count: Rat Colony, Relentless Rats, Pack Rat.
        const each = sentence.match(/^~ gets ([+-]\d+)\/([+-]\d+) for each (other )?([a-z][a-z-]*) (you control|on the battlefield)$/i);
        if (each) {
          add({ fi, k: 'n', p: Number(each[1]), h: Number(each[2]), t: each[4].toLowerCase(),
            s: each[5].toLowerCase() === 'you control' ? 'y' : 'a', ...(each[3] ? { x: 1 } : {}) });
          break read;
        }
        const named = sentence.match(/^~ gets ([+-]\d+)\/([+-]\d+) for each other creature (on the battlefield|you control) named ~$/i);
        if (named) { add({ fi, k: 'n', p: Number(named[1]), h: Number(named[2]), nm: 1, x: 1, s: /you control/i.test(named[3]) ? 'y' : 'a' }); break read; }
        const equal = sentence.match(/^~'s power and toughness are each equal to the number of ([a-z][a-z-]*) you control$/i);
        if (equal) { add({ fi, k: 'n', set: 1, t: equal[1].toLowerCase(), s: 'y' }); break read; }
        const m = sentence.match(/^(.+?) (gets?|has|have) (.+)$/);
        if (!m || REJECT.test(m[1]) || REJECT.test(m[3]) || /^(When|Whenever|At|If|As|You|Each player|Target)\b/.test(m[1])) break read;
        const e = effectOf(m[2], m[3]);
        const w = e && subjectOf(m[1]);
        if (e && w) add({ fi, k: 'g', w, ...e });
        }
        if (rules.length === before) open.missed = true;
      }
    }
    settle();
    return rules;
  }

  function slim(c) {
    if (SKIP_LAYOUTS.includes(c.layout)) return null;
    const token = TOKEN_LAYOUTS.includes(c.layout);
    if (!token && c.set_type === 'memorabilia') return null;
    if (!token && (c.set_type === 'alchemy' || (c.digital && c.name.startsWith('A-')))) return null;
    const fs = faces(c);
    // Texts to read, one per printed face that has its own picture.
    const sources = (c.image_uris || !c.card_faces?.[0]?.image_uris)
      ? [[c.oracle_text ?? c.card_faces?.[0]?.oracle_text, c.card_faces?.[0]?.name ?? c.name]]
      : c.card_faces.map(f => [f.oracle_text, f.name]);
    const r = sources.flatMap(([text, name], i) => parseStatics(text, name, i));
    const alltext = (c.oracle_text || '') + (c.card_faces || []).map(f => f.oracle_text || '').join(' ');
    return {
      id: c.id, o: c.oracle_id || c.card_faces?.[0]?.oracle_id || c.id, n: c.name, k: token ? 1 : 0,
      f: fs,
      // Tokens and emblems this card can make, as [id, name].
      tk: token ? [] : (c.all_parts || []).filter(p => p.id !== c.id && (p.component === 'token' || /^(Token|Emblem)\b/.test(p.type_line || '')))
        .map(p => [p.id, p.name]),
      x: token ? (c.oracle_text || c.card_faces?.[0]?.oracle_text || '').slice(0, c.layout === 'emblem' ? 200 : 90) : '',
      ...(r.length ? { r } : {}),
      ...(c.keywords?.length ? { kw: c.keywords.map(k => k.toLowerCase()) } : {}),
      ...((c.keywords || []).includes('Changeling') || /is every creature type/i.test(alltext) ? { cl: 1 } : {}),
      s: isSpecial(c) ? 1 : 0,
      m: c.cmc ?? c.card_faces?.[0]?.cmc ?? 0,
      c: [...new Set(c.colors || (c.card_faces || []).flatMap(f => f.colors || []))].join('')
    };
  }

  /* ---------- import (works with .jsonl, .jsonl.gz and the older JSON array) ---------- */
  async function parseStream(stream, onProgress) {
    const reader0 = stream.getReader();
    const first = await reader0.read();
    if (first.done) throw new Error('The card file was empty.');
    let head = first.value;
    let raw = new ReadableStream({
      start(ctl) { ctl.enqueue(head); },
      async pull(ctl) { const r = await reader0.read(); r.done ? ctl.close() : ctl.enqueue(r.value); }
    });
    if (head[0] === 0x1f && (head.length < 2 || head[1] === 0x8b)) raw = raw.pipeThrough(new DecompressionStream('gzip'));
    const reader = raw.pipeThrough(new TextDecoderStream()).getReader();
    const out = [];
    let buf = '', count = 0;
    const take = line => {
      line = line.trim().replace(/,$/, '');
      if (!line || line === '[' || line === ']') return;
      const s = slim(JSON.parse(line));
      if (s) out.push(s);
      if (++count % 2000 === 0) onProgress(`Reading cards… ${count.toLocaleString()}`);
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      const lines = buf.split('\n');
      buf = lines.pop();
      lines.forEach(take);
    }
    take(buf);
    if (!out.length) throw new Error('No cards were found in that file.');
    return out;
  }

  /* The list is stored in pieces, all in one transaction, so a failure keeps the old list intact. */
  async function save(list, onProgress) {
    const stamp = new Date().toISOString();
    const parts = Math.ceil(list.length / CHUNK);
    onProgress(`Saving to this tablet… 0 of ${parts}`);
    await pause();
    await kv('readwrite', s => {
      for (let i = 0; i < parts; i++) {
        s.put(list.slice(i * CHUNK, (i + 1) * CHUNK), `part${i}`).onsuccess = () => onProgress(`Saving to this tablet… ${i + 1} of ${parts}`);
      }
      s.delete('cards'); // the single-record format used by earlier versions
      return s.put({ stamp, parts, schema: SCHEMA }, 'meta');
    });
    onProgress('Preparing search…');
    await pause();
    use(list, stamp, SCHEMA);
    navigator.storage?.persist?.()?.catch?.(() => {});
  }

  /* Fetch that gives up if nothing arrives for a while. */
  async function fetchWhole(url, options, onBytes) {
    const stop = new AbortController();
    let timer;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), timing.network); };
    try {
      alive();
      const res = await fetch(url, { ...options, signal: stop.signal });
      if (!res.ok) throw new Error(`Scryfall answered ${res.status}.`);
      const reader = res.body.getReader();
      const chunks = [];
      let bytes = 0;
      for (;;) {
        alive();
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value);
        bytes += value.length;
        onBytes?.(bytes);
      }
      return new Blob(chunks);
    } catch (e) {
      if (stop.signal.aborted) throw new Error(`No data arrived for ${Math.round(timing.network / 1000)} seconds.`);
      throw e;
    } finally { clearTimeout(timer); }
  }

  /* Each step is named so a failure says where it happened. */
  async function step(name, job) {
    try { return await job(); }
    catch (e) { throw new Error(`Stopped while ${name}. ${e?.message || 'No reason was given.'}`); }
  }

  async function download(onProgress) {
    const url = await step('contacting Scryfall', async () => {
      onProgress('Contacting Scryfall…');
      const meta = JSON.parse(await (await fetchWhole(`${API}/bulk-data`, { headers: { Accept: 'application/json' } })).text());
      const entry = meta.data.find(d => d.type === 'oracle_cards');
      const found = entry && (entry.jsonl_download_uri || entry.download_uri);
      if (!found) throw new Error('Scryfall did not list the Oracle Cards file.');
      return found;
    });
    // The whole file is received before it is read, so a slow tablet never holds the connection open.
    const file = await step('downloading', () => {
      onProgress('Downloading…');
      return fetchWhole(url, {}, n => onProgress(`Downloading… ${(n / 1048576).toFixed(1)} MB received`));
    });
    const list = await step('reading the cards', () => parseStream(file.stream(), onProgress));
    await step('saving to this tablet', () => save(list, onProgress));
  }

  async function importFile(file, onProgress) {
    const list = await step('reading the cards', () => parseStream(file.stream(), onProgress));
    await step('saving to this tablet', () => save(list, onProgress));
  }

  async function load() {
    try {
      const meta = await kv('readonly', s => s.get('meta'));
      if (meta) {
        const list = [];
        for (let i = 0; i < meta.parts; i++) for (const c of await kv('readonly', s => s.get(`part${i}`))) list.push(c);
        use(list, meta.stamp, meta.schema || 1);
        return true;
      }
      const old = await kv('readonly', s => s.get('cards'));
      if (old) use(old.list, old.stamp, 1);
      return !!old;
    } catch { return false; }
  }

  /* ---------- fuzzy search ---------- */
  const norm = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

  function index(list) {
    return list.map(card => {
      const key = norm(card.n);
      return { card, key, squash: key.replace(/ /g, ''), words: key.split(' ') };
    });
  }
  let typeCache = null;
  let cardIdx = [], tokenIdx = [], emblemIdx = [], cardVocab = [], tokenVocab = [], emblemVocab = [];
  const isEmblem = c => /^Emblem\b/.test(c.f?.[0]?.t || '');
  function use(list, stamp, version = 1) {
    updated = stamp; schema = version; typeCache = null;
    cards = list.filter(c => !c.k);
    tokens = list.filter(c => c.k);
    byOracle = new Map(cards.map(c => [c.o, c]));
    tokenById = new Map(tokens.map(c => [c.id, c]));
    infoBy = new Map([...tokens, ...cards].map(c => [c.o, c]));
    ruleBy = new Map(list.filter(c => c.r).map(c => [c.o, c.r]));
    const emblems = tokens.filter(isEmblem);
    cardIdx = index(cards); tokenIdx = index(tokens.filter(c => !isEmblem(c))); emblemIdx = index(emblems);
    cardVocab = [...new Set(cardIdx.flatMap(e => e.words))];
    tokenVocab = [...new Set(tokenIdx.flatMap(e => e.words))];
    emblemVocab = [...new Set(emblemIdx.flatMap(e => e.words))];
  }

  /* Edit distance between q and the closest prefix of w (swapped letters count once). */
  function prefixDistance(q, w, max) {
    if (w.length < q.length - max) return max + 1;
    const n = Math.min(w.length, q.length + max);
    let prev2 = [], prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= q.length; i++) {
      const cur = [i];
      let low = i;
      for (let j = 1; j <= n; j++) {
        let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (q[i - 1] === w[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && q[i - 1] === w[j - 2] && q[i - 2] === w[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
        cur[j] = v; if (v < low) low = v;
      }
      if (low > max) return max + 1;
      prev2 = prev; prev = cur;
    }
    return Math.min(...prev);
  }

  /* filters: { type, subtype, mv: '' | '0'..'6' | '7+', colors: ['W','C',…], multi, exact }
     Colors: any of those picked. Multi: all of those picked, others allowed. Exact: no color that was not picked.
     Multi with Exact is therefore exactly the picked colors. */
  const filtering = f => !!(f && (f.type || norm(f.subtype || '') || f.mv || f.colors?.length || f.multi));
  function passes(card, f) {
    const lines = card.f.map(x => x.t.split('—'));
    if (f.type) {
      const re = new RegExp(`\\b${f.type}\\b`);
      // "Equipment" is a subtype; the others are card types.
      if (!lines.some(l => re.test(f.type === 'Equipment' ? l[1] || '' : l[0]))) return false;
    }
    const sub = norm(f.subtype || '');
    if (sub) {
      const have = lines.flatMap(l => norm(l[1] || '').split(' '));
      if (!sub.split(' ').every(t => have.some(w => w.startsWith(t)))) return false;
    }
    if (f.mv && card.m !== undefined && (f.mv === '7+' ? card.m < 7 : card.m !== Number(f.mv))) return false;
    if (f.multi && card.c.length < 2) return false;
    if (f.colors?.length) {
      const picked = f.colors.filter(k => k !== 'C');
      if (!f.colors.some(k => k === 'C' ? !card.c : card.c.includes(k))) return false;
      if (f.multi && !picked.every(k => card.c.includes(k))) return false;
      if (f.exact && ![...card.c].every(k => picked.includes(k))) return false;
    }
    return true;
  }

  function search(query, wantTokens, limit = 25, filters = null) {
    const q = norm(query);
    const emblem = wantTokens === 'emblem';
    let idx = emblem ? emblemIdx : wantTokens ? tokenIdx : cardIdx;
    const on = filtering(filters);
    if (!q && !on) return emblem ? [...idx].sort((a, b) => a.key.localeCompare(b.key)).slice(0, limit).map(e => e.card) : [];
    if (on) idx = idx.filter(e => passes(e.card, filters));
    if (!q) return [...idx].sort((a, b) => a.key.localeCompare(b.key)).slice(0, limit).map(e => e.card);
    const squash = q.replace(/ /g, ''), qw = q.split(' ');
    const found = new Map();
    for (const e of idx) {
      let score = null;
      if (e.key === q) score = 0;
      else if (e.key.startsWith(q)) score = 1;
      else if (qw.every(t => e.words.some(w => w.startsWith(t)))) score = 2;
      else if (squash.length >= 3 && e.squash.includes(squash)) score = 3;
      if (score !== null) found.set(e, score);
    }
    if (found.size < limit && squash.length >= 3) {
      const vocab = emblem ? emblemVocab : wantTokens ? tokenVocab : cardVocab;
      const maps = qw.map(t => {
        const max = t.length < 3 ? 0 : t.length < 6 ? 1 : 2;
        const m = new Map();
        for (const w of vocab) {
          const d = max ? prefixDistance(t, w, max) : (w.startsWith(t) ? 0 : 1);
          if (d <= max) m.set(w, d + Math.min(Math.abs(w.length - t.length), 20) / 100);
        }
        return m;
      });
      for (const e of idx) {
        if (found.has(e)) continue;
        let total = 0;
        for (const m of maps) {
          let best = Infinity;
          for (const w of e.words) { const d = m.get(w); if (d !== undefined && d < best) best = d; }
          total += best;
          if (total === Infinity) break;
        }
        if (total !== Infinity) found.set(e, 4 + total);
      }
    }
    return [...found].sort((a, b) => a[1] - b[1] || a[0].key.length - b[0].key.length || a[0].key.localeCompare(b[0].key))
      .slice(0, limit).map(([e]) => e.card);
  }

  /* ---------- plain printing lookup, only for cards whose listed printing is special art ---------- */
  const printCache = new Map();
  let queue = Promise.resolve();
  function plainPrinting(card) {
    if (!card.s) return Promise.resolve(null);
    if (printCache.has(card.o)) return printCache.get(card.o);
    const job = queue.then(async () => {
      const url = `${API}/cards/search?order=released&dir=desc&unique=prints&include_extras=true&q=` +
        encodeURIComponent(`oracleid:${card.o} lang:en`);
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      await new Promise(r => setTimeout(r, 550)); // Scryfall allows 2 searches a second
      if (!res.ok) throw new Error(res.status);
      const list = (await res.json()).data || [];
      const good = list.filter(c => !isSpecial(c) && c.set_type !== 'memorabilia' && (c.image_uris || c.card_faces?.[0]?.image_uris));
      const best = good.find(c => !c.digital && c.highres_image !== false) || good.find(c => !c.digital) || good[0];
      return best ? faces(best) : null;
    });
    const safe = job.catch(() => { printCache.delete(card.o); return null; });
    queue = safe;
    printCache.set(card.o, safe);
    return safe;
  }

  /* ---------- tokens made by a card ---------- */
  const makesTokens = oracle => !!byOracle.get(oracle)?.tk?.length;
  async function tokensFor(oracle) {
    const links = byOracle.get(oracle)?.tk || [];
    const missing = links.filter(([id]) => !tokenById.has(id));
    let approximate = false;
    // The saved list holds one printing of each token, so others are looked up once on Scryfall.
    if (missing.length) {
      try {
        const res = await fetch(`${API}/cards/collection`, { method: 'POST', signal: AbortSignal.timeout(8000),
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifiers: missing.slice(0, 75).map(([id]) => ({ id })) }) });
        if (!res.ok) throw new Error(res.status);
        for (const raw of (await res.json()).data) {
          const found = slim(raw);
          if (found) tokenById.set(raw.id, { ...found, k: 1 });
        }
      } catch { approximate = true; }
    }
    const result = new Map();
    for (const [id, name] of links) {
      const exact = tokenById.get(id);
      // Offline: offer every saved token of that name and let the person choose.
      for (const t of exact ? [exact] : tokens.filter(x => x.n === name)) result.set(t.o, t);
    }
    return { list: [...result.values()], approximate };
  }

  /* Every creature type found on the saved cards and tokens, for the chosen-type picker. */
  function creatureTypes() {
    if (typeCache) return typeCache;
    const set = new Set();
    for (const c of [...cards, ...tokens]) for (const f of c.f) for (const half of (f.t || '').split('//')) {
      const [main, sub] = half.split('—');
      if (!sub || !/\b(Creature|Kindred|Tribal)\b/.test(main)) continue;
      sub.replace(/\bTime Lord\b/g, 'Time_Lord').trim().split(/\s+/).forEach(w => w && set.add(w.replace('_', ' ')));
    }
    return (typeCache = [...set].sort((a, b) => a.localeCompare(b)));
  }

  /* What the saved list knows about a card by its oracle id, for rules and mana costs. */
  const info = oracle => infoBy.get(oracle);
  const rulesFor = (oracle, faceIndex = 0) => schema < MIN_RULES ? [] : (ruleBy.get(oracle) || []).filter(r => r.fi === faceIndex);

  return { load, download, importFile, search, creatureTypes, plainPrinting, filtering, timing, makesTokens, tokensFor, info, rulesFor, parseStatics,
    get hasRules() { return cards.length > 0 && schema >= MIN_RULES; },
    get hasLoyalty() { return cards.length > 0 && schema >= 4; },
    get schemaNow() { return schema; },
    get current() { return cards.length > 0 && schema >= SCHEMA; },
    get hasLinks() { return cards.length > 0 && cards[0].tk !== undefined; },
    get hasValues() { return cards.length > 0 && cards[0].m !== undefined; },
    get ready() { return cards.length > 0; }, get updated() { return updated; },
    get counts() { return { cards: cards.length, tokens: tokens.length }; } };
})();
