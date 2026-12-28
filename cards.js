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
  // 13 reads conditions, counting, filters, graveyard bonuses, lost and quoted abilities, whose upkeep it is, and combat triggers.
  // 14 keeps the rules text itself.
  // 15 reads Scryfall's Default Cards file (every printing): one record per card on its best plain paper printing, plus the
  // names printed on other printings (flavor names such as "Shadowbringers" for Dovin's Veto) and every printing of each token.
  // 16 keeps each printed name's own picture, so a card imported by that name shows as it is printed.
  // 17 reads "blocking" and "not", and checks "as long as it's …" on each card that gets the bonus when "it" means them
  // (The Muckslinger Gang, Tahngarth's Rage, Spectral Cloak).
  // 18 reads damage doublers and "loses life equal to the life they lost this turn" (Wound Reflection).
  // 19 reads the "if …" of reminders (`needOf`), draw step and main phase triggers, and whose turn a step is more exactly (`turnOf`, `quotedTurn`).
  // 20 reads what changes how a card enters (tapped, with counters), becoming the monarch, "exile it instead", and token and counter doublers (`arrivalOf`).
  // 21 reads what keeps a player in the game (`stayOf`) and simple effects the app can carry out (`actOf`).
  // 22 reads what changes the cost of spells (`costOf`), life gain doublers, prevented damage (`shieldOf`), and tokens made by "enters" / "dies" abilities.
  // 23 reads "~ becomes a copy of …, except it has this ability" and "until your next turn" (`becomesOf`: Artisan of Forms, Taskmaster).
  // 24 reads "card your opponents own in exile" / "cards you own in exile" in what a card counts (`countOf`: Umbris, Cosmogoyf).
  // 25 reads what gives a card other types or takes them away (`typedSentence`, tc: Toph, Arcane Adaptation, Blood Moon, March of the Machines, Kudo).
  const SCHEMA = 26;
  const MIN_RULES = 3;
  let cards = [], tokens = [], updated = null, schema = 1, byOracle = new Map(), tokenById = new Map(), ruleBy = new Map(), infoBy = new Map();
  let aliases = { names: [], tid: [] };   // from the card file: [printed name, oracle id, faces of that printing], [token printing id, oracle id]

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
     Only plain, predictable wording is understood. Anything else (targets, life totals, "until end of turn" …) is ignored
     on purpose and listed under Check by hand, so nothing is ever applied by guesswork.
     A grant (k:'g') is { w: who it reaches, p, h, kw, … } with these optional parts:
       if: conditions that must all hold, ift: their text   per: p and h are multiplied by this count
       tc: card types given or replaced (v52, see typedSentence)   mv: base P/T equal to its mana value
       sb: base P/T   la: loses all abilities   lk: keywords lost   q: quoted abilities   gy: works from the graveyard */
  const KEYWORDS = ['flying', 'first strike', 'double strike', 'deathtouch', 'haste', 'hexproof', 'indestructible', 'lifelink', 'menace',
    'reach', 'trample', 'vigilance', 'defender', 'flash', 'shroud', 'fear', 'intimidate', 'skulk', 'shadow', 'horsemanship', 'infect',
    'wither', 'persist', 'undying', 'prowess', 'changeling', 'exalted', 'flanking', 'myriad', 'melee', 'battle cry', 'mentor', 'training',
    'evolve', 'extort', 'dethrone', 'decayed', 'banding', 'riot', 'provoke', 'double team', 'daybound', 'nightbound', 'unblockable'];
  /* v53: "can't be blocked" is read as the keyword unblockable. With "by", "except", "unless" or "this turn" after it, it is not that. */
  const blockless = s => !/can't be blocked/i.test(s) ? s : s.replace(/^this token (?=can't be blocked)/i, '~ ').replace(/^~ can't block and can't be blocked$/i, "~ has unblockable and can't block")
    .replace(/\bcan't be blocked if (?=[^,]+$)/i, 'has unblockable as long as ').replace(/\bcan't be blocked(?=$|,| and | as long as )/i, 'has unblockable');
  const COLOR_WORDS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
  const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, twenty: 20 };
  const TYPE_NOUNS = { creature: 'Creature', artifact: 'Artifact', enchantment: 'Enchantment', land: 'Land', planeswalker: 'Planeswalker', battle: 'Battle' };
  const CARD_NOUNS = { ...TYPE_NOUNS, instant: 'Instant', sorcery: 'Sorcery', kindred: 'Kindred' };
  const REJECT = /\b(until|as long as|if|unless|whenever|when|at the beginning|may|can't|cannot|for each|for every|where|during|target|choose|chosen|named|with|that|which|attacking|blocking|your turn|instead|rather|additional|number of|equal to)\b/i;
  // A part of a sentence that cannot be read may be skipped (and listed under Check by hand), unless it changes when the rest applies.
  const HEDGE = /\b(until|as long as|if|unless|when|whenever|where|during|instead|rather|target|chosen|except|for each)\b/i;
  const TRIGGER = /^(When|Whenever|At|If|As|You|Each player|Target|Until|Then)\b/;

  /* Subtypes seen on the cards being read. While it is empty (single cards), every capitalised word is taken as a type. */
  let KNOWN = null;
  const ODD = { mice: 'mouse', oxen: 'ox', geese: 'goose', children: 'child' };
  const singulars = w => { w = w.toLowerCase(); return [w, ODD[w] || w, w.replace(/s$/, ''), w.replace(/es$/, ''), w.replace(/ves$/, 'f'), w.replace(/ves$/, 'fe'), w.replace(/ies$/, 'y'), w.replace(/men$/, 'man')]; };
  const isSubtype = word => !KNOWN || singulars(word).some(x => KNOWN.has(x));
  const numberOf = x => NUMBER_WORDS[x.toLowerCase()] ?? (/^\d+$/.test(x) ? Number(x) : null);

  function keywordList(text) {
    const names = text.toLowerCase().split(/\s*,\s*and\s+|\s*,\s*|\s+and\s+/).map(x => x.trim()).filter(Boolean);
    if (!names.length) return null;
    let from = null;   // "protection from red and from blue" is two abilities
    for (let i = 0; i < names.length; i++) {
      if (from && /^from /.test(names[i])) names[i] = `${from} ${names[i]}`;
      const n = names[i];
      from = /^(protection|hexproof) from /.exec(n)?.[1] || null;
      if (KEYWORDS.includes(n) || from && /^\w+ from [a-z' -]{3,30}$/.test(n) && !/\b(chosen|that|this|its|the|your)\b/.test(n) ||
        /^[a-z]+walk$/.test(n) || /^ward \{\d+\}$/.test(n) || /^(toxic|annihilator|afflict|bushido|rampage|afterlife|renown|frenzy|absorb) \d+$/.test(n)) continue;
      return null;
    }
    return names;
  }

  /* "with power 4 or greater", "with flying", "with a +1/+1 counter on it", "with no abilities", "of the chosen color".
     Puts what it understands on w and returns the text without it; null when a "with …" is not understood. */
  const SIDE = "you control|your opponents control|an opponent controls|you don't control|on the battlefield";
  function takeFilter(t, w) {
    const of = t.match(/\s+of the chosen color\b/i);
    if (of) { w.cc = 1; t = t.replace(of[0], ''); }
    const m = t.match(new RegExp(`\\s+with\\s+(.+?)(?=\\s+(?:${SIDE})$|$)`, 'i'));
    if (!m) return t;
    const what = m[1].trim();
    let x;
    if ((x = what.match(/^mana value (\d+)(?: or (greater|less))?$/i))) w.mv = [!x[2] ? 'eq' : x[2].toLowerCase() === 'greater' ? 'ge' : 'le', Number(x[1])];
    else if ((x = what.match(/^(power|toughness) (\d+)(?: or (greater|less))?$/i)))
      w.pt = [x[1].toLowerCase() === 'power' ? 'p' : 'h', !x[3] ? 'eq' : x[3].toLowerCase() === 'greater' ? 'ge' : 'le', Number(x[2])];
    else if (/^no abilities$/i.test(what)) w.na = 1;
    else if ((x = what.match(/^(?:(a|an|one|two|three|four|five) (?:or more )?)?(?:([+-]\d\/[+-]\d|[a-z]+) )?counters? on (?:it|them)$/i)) && (x[1] || x[2]))
      w.ctr = [x[2] && !/^(a|an)$/i.test(x[2]) ? x[2].toLowerCase() : '', x[1] && !/^an?$/i.test(x[1]) ? numberOf(x[1]) : 1];
    else { const kw = keywordList(what); if (!kw || kw.length > 1) return null; w.kf = kw[0]; }
    return t.replace(m[0], '');
  }
  const ADJECTIVES = { tapped: ['p', 'tapped'], untapped: ['p', 'untapped'], legendary: ['l', 1], attacking: ['atk', 1], blocking: ['blk', 1], equipped: ['eq', 1], enchanted: ['en', 1],
    modified: ['mod', 1], multicolored: ['mc', 2], monocolored: ['mc', 1], historic: ['hi', 1], snow: ['sn', 1], commander: ['cmd', 1], 'face-down': ['fd', 1], basic: ['bs', 1], nonbasic: ['bs', 0] };
  /* "other white Elf creatures you control" → who it reaches. Null when any word is not understood. */
  function subjectOf(text) {
    let t = text.trim();
    const w = { s: 'a' };
    const side = () => {
      const m = t.match(new RegExp(`\\s+(${SIDE})$`, 'i'));
      if (m) { w.s = /^you control$/i.test(m[1]) ? 'y' : /battlefield$/i.test(m[1]) ? 'a' : 'o'; t = t.slice(0, m.index); }
      return !!m;
    };
    t = takeFilter(t, w);
    if (t === null) return null;
    side();
    t = t.replace(/^(all|each|every)\s+/i, '').replace(/^(non[a-z]+), (?=non)/i, '$1 ');
    if (/^(other|another)\s+/i.test(t)) { w.x = 1; t = t.replace(/^(other|another)\s+/i, ''); }
    // "that's a Wolf or a Werewolf", "that's attacking"
    const thats = t.match(/\s+(?:you control )?that(?:'s| is| are) (.+)$/i);
    if (thats) {
      if (/\s+you control that/i.test(t)) w.s = 'y';
      t = t.slice(0, thats.index);
      const is = thats[1].replace(/\b(?:an?|either) /gi, '');
      const adj = ADJECTIVES[is.toLowerCase()];
      if (adj) w[adj[0]] = adj[1];
      else { const any = listOf(is); if (!any) return null; w.any = any; }
    }
    if (/\s(?:and|or|and\/or)\s|,\s/i.test(t)) {
      const any = listOf(t);
      if (!any || w.any) return null;
      w.any = any;
      return w;
    }
    const types = [], tribes = [], colors = [], not = [];
    const words = t.split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      const word = words[i], lw = word.toLowerCase();
      if (!lw) continue;
      const noun = lw.replace(/ies$/, 'y').replace(/s$/, '');
      // "Commanders you control" is a noun, "commander creatures" an adjective.
      if (TYPE_NOUNS[noun]) types.push(TYPE_NOUNS[noun]);
      else if (noun === 'permanent') continue;
      else if (ADJECTIVES[lw]) w[ADJECTIVES[lw][0]] = ADJECTIVES[lw][1];
      else if (noun === 'commander') w.cmd = 1;
      else if (COLOR_WORDS[lw]) colors.push(COLOR_WORDS[lw]);
      else if (lw === 'colorless') colors.push('C');
      else if (noun === 'token') w.k = 1;
      else if (/^non(token|land|creature|artifact|legendary|enchantment)$/.test(lw)) not.push(lw.slice(3));
      else if (COLOR_WORDS[lw.replace(/^non/, '')]) w.nc = COLOR_WORDS[lw.slice(3)];
      else if (/^non-/.test(lw) && isSubtype(word.slice(4))) w.nb = word.slice(4);
      else if (/^[A-Z][A-Za-z'-]+$/.test(word) && isSubtype(word)) tribes.push(word);
      else return null;
    }
    if (colors.length > 1) return null;
    if (!types.length && !tribes.length && !w.any && !w.cmd && !/permanent|token/i.test(t)) return null;
    if (types.length) w.t = [...new Set(types)];
    if (tribes.length) w.b = tribes;
    if (colors.length) w.c = colors[0];
    if (not.length) w.n = not;
    return w;
  }
  /* "Wolf or Werewolf", "artifact and/or enchantment": any of plain types or subtypes. */
  function listOf(text) {
    const items = text.split(/\s*,\s*(?:and\/or|and|or)\s+|\s*,\s*|\s+(?:and\/or|and|or)\s+/i).map(x => x.replace(/^(?:an?|other)\s+/i, '').trim()).filter(Boolean);
    const out = [];
    for (const item of items) {
      const words = item.split(/\s+/), one = {};
      for (const word of words) {
        const noun = word.toLowerCase().replace(/s$/, '');
        if (TYPE_NOUNS[noun]) (one.t ??= []).push(TYPE_NOUNS[noun]);
        else if (/^non-/.test(word) && isSubtype(word.slice(4))) one.nb = word.slice(4);
        else if (/^[A-Z][A-Za-z'-]+$/.test(word) && isSubtype(word)) (one.b ??= []).push(word);
        else return null;
      }
      out.push(one);
    }
    return out.length ? out : null;
  }

  /* What "for each …" / "the number of …" counts. Null when it is not something the board shows. */
  function countOf(text) {
    const t = text.trim();
    let m;
    if (/^of its colors$/i.test(t)) return { col: 1 };
    if (/^basic land types? among lands you control$/i.test(t)) return { dom: 1 };
    const GRAVES = "(your graveyard|all graveyards|your opponents' graveyards)";
    if ((m = t.match(new RegExp(`^card types? among cards in ${GRAVES}$`, 'i')))) return { gy: /^your g/i.test(m[1]) ? 'y' : /^all/i.test(m[1]) ? 'a' : 'o', types: 1 };
    if ((m = t.match(new RegExp(`^(?:(.+) )?cards? in ${GRAVES}$`, 'i')))) {
      const ty = m[1] ? m[1].split(/\s*,\s*(?:and\/or|and|or)\s+|\s*,\s*|\s+(?:and\/or|and|or)\s+/i).map(x => CARD_NOUNS[x.toLowerCase()]) : [];
      if (ty.some(x => !x)) return null;
      return { gy: /^your g/i.test(m[2]) ? 'y' : /^all/i.test(m[2]) ? 'a' : 'o', ...(ty.length ? { ty } : {}) };
    }
    // ex: the exile piles instead of the graveyards, by who owns the cards.
    if ((m = t.match(/^cards? (you|your opponents) own in exile$/i))) return { gy: /^you$/i.test(m[1]) ? 'y' : 'o', ex: 1 };
    if ((m = t.match(/^([+-]\d\/[+-]\d|[a-z]+) counters? on (~|it)$/i))) return { ctr: m[1].toLowerCase(), of: m[2] === '~' ? 's' : 't' };
    if ((m = t.match(/^(Auras?|Equipment)(?: (?:and|and\/or) (Auras?|Equipment))? attached to (~|it)$/i)))
      return { at: [m[1], m[2]].filter(Boolean).map(x => x.replace(/^Auras$/i, 'Aura')), of: m[3] === '~' ? 's' : 't' };
    if (!new RegExp(`\\s(?:${SIDE})(?:\\s+with .+)?$`, 'i').test(t) || HEDGE.test(t)) return null;
    const w = subjectOf(t);
    return w && { w };
  }

  /* "As long as …": conditions the board can check. Each is { k, … }; null when any part is not understood. */
  function condsOf(text) {
    const t = text.trim();
    const one = condOf(t);
    if (one) return [one];
    const parts = t.split(/\s+and\s+/);
    if (parts.length < 2) return null;
    const out = parts.map(condOf);
    return out.every(Boolean) ? out : null;
  }
  function condOf(t) {
    let m;
    if (/^(?:~|this card) is in your graveyard$/i.test(t)) return { k: 'gy' };
    if (/^it's your turn$/i.test(t)) return { k: 'turn' };
    if (/^it's not your turn$/i.test(t)) return { k: 'turn', no: 1 };
    if (/^you're the monarch$/i.test(t)) return { k: 'mon' };
    // "attacking or blocking" is ['cb', 1]; no: "isn't" / "is not".
    if ((m = t.match(/^(~|it|equipped creature|enchanted creature)(?:'s| is)(n't| not)? (tapped|untapped|attacking or blocking|attacking|blocking|equipped|enchanted|modified)$/i)))
      return { k: 'is', of: /creature$/i.test(m[1]) ? 'h' : 's', a: /or blocking/i.test(m[3]) ? ['cb', 1] : ADJECTIVES[m[3].toLowerCase()], ...(m[2] ? { no: 1 } : {}) };
    if ((m = t.match(/^(equipped|enchanted) (?:creature|permanent|artifact) is(n't)? (?:an? )?(.+)$/i))) {
      const w = subjectOf(/creature|artifact|permanent/i.test(m[3]) || !/^[a-z]/.test(m[3]) ? m[3] : `${m[3]} creature`);
      return w && { k: 'host', w, ...(m[2] ? { no: 1 } : {}) };
    }
    if (/^you control (?:your|a) commander$/i.test(t)) return { k: 'num', c: { w: { s: 'y', cmd: 1 } }, n: 1 };
    if ((m = t.match(/^(?:~|it) has (?:an?|(\w+) or more)(?: ([+-]\d\/[+-]\d|[a-z]+))? counters? on (?:it|him|her|them)$/i))
      || (m = t.match(/^there (?:are|is) (?:an?|(\w+) or more) ([+-]\d\/[+-]\d|[a-z]+) counters? on ~$/i))) {
      const n = m[1] ? numberOf(m[1]) : 1;
      return n ? { k: 'ctr', c: (m[2] || '').toLowerCase(), n } : null;
    }
    if ((m = t.match(/^there are (\w+) or more (.+)$/i))) {
      const n = numberOf(m[1]), c = countOf(m[2]);
      return n && c?.gy ? { k: 'num', c, n } : null;
    }
    if ((m = t.match(/^(you control|an opponent controls) (no |exactly one |an? |another |(?:(\w+) or more )(?:other )?)(.+)$/i))) {
      const other = /another|other\s*$/i.test(m[2]) || /^other /i.test(m[4]);
      const n = /^no /i.test(m[2]) ? 0 : m[3] ? numberOf(m[3]) : 1;
      if (n === null || /^exactly/i.test(m[2]) || HEDGE.test(m[4])) return null;
      const w = subjectOf(`${m[4].replace(/^other /i, '')} ${m[1].toLowerCase() === 'you control' ? 'you control' : 'an opponent controls'}`);
      if (!w) return null;
      if (other) w.x = 1;
      return { k: 'num', c: { w }, n, ...(n === 0 ? { max: 0 } : {}) };
    }
    return null;
  }

  /* ---------- v43: the "if …" of a reminder ----------
     "At the beginning of each end step, if you gained life this turn, …" (Crested Sunmare). needOf reads it into parts that must all hold (nd);
     app.js `meets` tests them. A part that is not understood is { k: '?' }: the app cannot tell, so the reminder stays. The parts are those of
     condOf, and (p, whose: 'y' you, 'o' one of your opponents, 'O' your opponents together, 'p' the player whose turn it is, 'a' a player,
     'e' each player; n at least, max at most):
       v      an amount. v: 'life', 'hand', 'lib', 'poison' now, 'gain', 'lost', 'drew', 'disc' this turn. up: that much above the starting life total
       more   a has more of v (or of the cards w on the battlefield) than b ('E' each other player)
       num    cards w that p controls ('b' the whole battlefield), or c: cards in a graveyard
       did    cards this turn. v: 'died', 'left', 'home' (back to its owner's hand), 'sac', 'came', 'atk', 'grave' (put into a graveyard; nb: not from the
              battlefield), 'dug' (left a graveyard). w: which; q: w can only be tested in part
       now    attacking creatures of yours, now: pw their total power
       me     this card. v: 'came' or 'atk' this turn, 'cr' a creature, 'tk' a token, 'kw' has the keyword w, 'in' on the battlefield (no: it would have to be elsewhere)
       size   v 'p' power or 'h' toughness of this card, or of the one it is on (of 'h')
       sum, pows, party, top   creatures you control: total power, different powers, a full party, the greatest power (all: every one of them)
       or     l: lists of parts; one list must hold */
  const MORE_NUMBERS = { thirteen: 13, fourteen: 14, fifteen: 15, thirty: 30, forty: 40, fifty: 50 };
  const countWord = x => MORE_NUMBERS[x.toLowerCase()] ?? numberOf(x);
  const WHOSE = { 'a player other than you': 'o', you: 'y', 'your team': 'y', 'your opponents': 'O', 'an opponent': 'o', 'a player': 'a', 'each player': 'e', 'that player': 'p' };
  const WHO = Object.keys(WHOSE).join('|');
  const HOW = '(?:no|an?|another|one or more|(?:exactly|fewer than|more than|at least) \\w+|\\w+ or (?:more|fewer|less|greater))';
  function howMany(text) {
    const t = text.toLowerCase();
    if (t === 'no') return { max: 0 };
    if (/^(?:an?|another|one or more)$/.test(t)) return { n: 1 };
    const m = t.match(/^(exactly|fewer than|more than|at least) (\w+)$/) || t.match(/^(\w+) or (\w+)$/), word = m && (/^(?:exactly|fewer|more|at)/.test(m[1]) ? 1 : 2);
    const n = m && countWord(m[word === 1 ? 2 : 1]);
    if (n == null) return null;
    const how = m[word];
    return how === 'exactly' ? { n, max: n } : how === 'fewer than' ? { max: n - 1 } : how === 'more than' ? { n: n + 1 } : /^(?:fewer|less)$/.test(how) ? { max: n } : { n };
  }
  const rx = (parts, flags = 'i') => new RegExp(parts, flags);
  const not_ = q => q.n === 1 && q.max === undefined ? { max: 0 } : null;
  /* Which cards, for the record of the turn: what it cannot answer later (counters, "modified") is left out and marked q. */
  function pickOf(text) {
    if (!text || /^(?:cards?|permanents?|cards? or tokens?)$/i.test(text.trim())) return {};
    const w = subjectOf(text.trim());
    if (!w) return null;
    const { s, x, mod, ctr, eq, en, p, atk, blk, cb, cmd, cc, ...rest } = w;
    const lost = [mod, ctr, eq, en, p, atk, blk, cb, cmd, cc].some(v => v !== undefined);
    return { ...(Object.keys(rest).length ? { w: { s: 'a', ...rest } } : {}), ...(lost ? { q: 1 } : {}) };
  }
  const PERMANENT_CARD = { s: 'a', any: Object.values(TYPE_NOUNS).map(t => ({ t: [t] })) };
  function needPart(text, ctx) {
    // Inside quotes the card is still "this creature": for "Enchanted creature has "…"" that is the creature this is on.
    let t = text.trim().replace(/\bthis (?:creature|permanent|artifact|land)\b/gi, ctx.it === 'h' ? 'enchanted creature' : ctx.it ? '~' : 'that one'), m, q;
    if (/^(?:it|its|he|his|she|her|they|that creature|that permanent)\b/i.test(t) && !/^it's (?:not )?(?:your|an opponent's) turn$/i.test(t)) {
      if (!ctx.it) return null;
      const it = ctx.it === 'h' ? 'enchanted creature' : '~';
      t = t.replace(/^(?:its|his|her)\b/i, `${it}'s`).replace(/^(?:it|he|she|that creature|that permanent)\b/i, it);
      if (/^they\b/i.test(t)) return null;
    }
    const by = x => { const p = WHOSE[x.toLowerCase()]; return p === 'p' && !ctx.turn ? null : p; };
    const amount = (who, how, part) => { const p = by(who), n = how ? howMany(how) : { n: 1 }; return p && n && { ...part, p, ...n }; };
    // ----- life
    if ((m = t.match(rx(`^(${WHO})(?:'ve| have| has)? (gained|lost|gained or lost|gained and lost)(?: (\\w+ or more))? life this turn$`)))) {
      const of = v => amount(m[1], m[3], { k: 'v', v });
      if (/ or /.test(m[2])) return of('gain') && { k: 'or', l: [[of('gain')], [of('lost')]] };
      return / and /.test(m[2]) ? of('gain') && [of('gain'), of('lost')] : of(/^g/i.test(m[2]) ? 'gain' : 'lost');
    }
    if ((m = t.match(rx(`^(${WHO}) (?:didn't|haven't|hasn't) (?:lose|lost) life this turn$`)))) return amount(m[1], 'no', { k: 'v', v: 'lost' });
    if ((m = t.match(rx(`^(${WHO}) (?:was|were) dealt (\\w+ or more )?damage this turn$`)))) return amount(m[1], m[2]?.trim(), { k: 'v', v: 'lost' });
    if ((m = t.match(rx(`^(${WHO}) ha(?:s|ve) (${HOW}) life$`)))) return amount(m[1], m[2], { k: 'v', v: 'life' });
    if ((m = t.match(/^you have at least (\w+) life more than your starting life total$/i))) return countWord(m[1]) && { k: 'v', v: 'life', p: 'y', up: countWord(m[1]) };
    // ----- hand, library, poison
    if ((m = t.match(rx(`^(?:(${WHO}) )?ha(?:s|ve) (${HOW}) cards? in (?:your |their )?(hand|library)$`)))) return amount(m[1] || 'you', m[2], { k: 'v', v: m[3].toLowerCase() === 'hand' ? 'hand' : 'lib' });
    if ((m = t.match(rx(`^(${WHO}) ha(?:s|ve) more (cards in hand|life) than (you|an opponent|each other player|each opponent)$`)))) {
      const a = by(m[1]);
      return a && { k: 'more', v: /life/i.test(m[2]) ? 'life' : 'hand', a, b: { you: 'y', 'an opponent': 'o' }[m[3].toLowerCase()] || 'E' };
    }
    if ((m = t.match(rx(`^(${WHO}) (?:ha(?:s|ve) (${HOW}) poison counters?|is poisoned)$`)))) return amount(m[1], m[2], { k: 'v', v: 'poison' });
    if ((m = t.match(rx(`^(${WHO})(?:'ve| have| has)? (?:drawn|drew) (${HOW}) cards? this turn$`)))) return amount(m[1], m[2], { k: 'v', v: 'drew' });
    if ((m = t.match(rx(`^(${WHO})(?:'ve| have| has)? discarded (${HOW}) cards? this turn$`)))) return amount(m[1], m[2], { k: 'v', v: 'disc' });
    // ----- cards this turn
    const did = (v, how, what, p, more = {}) => { const n = howMany(how), w = pickOf(what); return n && w && { k: 'did', v, p, ...n, ...w, ...(/^another$/i.test(how) ? { x: 1 } : {}), ...more }; };
    const side = x => !x ? 'a' : /your/i.test(x) || /you controlled/i.test(x) ? 'y' : 'O';
    if ((m = t.match(rx(`^(${HOW}) (.+?) died(?: under (your|an opponent's) control)? this turn$`)))) return did('died', m[1], m[2], side(m[3]));
    if ((m = t.match(rx(`^(${HOW}) (.+?)( you controlled)? (?:was|were) put into an? graveyard from the battlefield this turn$`)))) return did('died', m[1], m[2], side(m[3]));
    if ((m = t.match(rx(`^(${HOW}) (.+?) (?:was|were) put into your graveyard from the battlefield this turn$`)))) return did('died', m[1], m[2], 'y', { own: 1 });
    if ((m = t.match(rx(`^(${HOW}) (.+?)( you controlled)? left the battlefield( under your control)? this turn$`)))) return did('left', m[1], m[2], side(m[3] || m[4]));
    if ((m = t.match(rx(`^(${HOW}) (.+?) (?:was|were) (?:put into|returned to) your hand from the battlefield this turn$`)))) return did('home', m[1], m[2], 'y', { own: 1 });
    if ((m = t.match(rx(`^(${HOW}) (.+?) entered(?: the battlefield)? under your control this turn$`)) || t.match(rx(`^you had (${HOW}) (.+?) enter(?: the battlefield)? under your control this turn$`)))) return did('came', m[1], m[2], 'y');
    if ((m = t.match(rx(`^you(?:'ve)? created (${HOW}) tokens? this turn$`)))) return did('came', m[1], 'token', 'y');
    if ((m = t.match(rx(`^you(?:'ve)? sacrificed (${HOW}) (.+?) this turn$`)))) return did('sac', m[1], m[2], 'y');
    if (/^you(?:'ve)? descended this turn$/i.test(t)) return { k: 'did', v: 'grave', p: 'y', n: 1, w: PERMANENT_CARD };
    if ((m = t.match(rx(`^(${HOW}) (?:(.+?) )?cards? (?:was|were) put into your graveyard from anywhere( other than the battlefield)? this turn$`)))) return did('grave', m[1], m[2], 'y', m[3] ? { nb: 1 } : {});
    if ((m = t.match(rx(`^(${HOW}) (?:(.+?) )?cards? left your graveyard this turn$`)))) return did('dug', m[1], m[2], 'y');
    // ----- attacks
    if (/^you(?:'ve)? attacked this turn$/i.test(t)) return { k: 'did', v: 'atk', p: 'y', n: 1 };
    if (/^you didn't attack(?: with a creature)? this turn$/i.test(t)) return { k: 'did', v: 'atk', p: 'y', max: 0 };
    if ((m = t.match(rx(`^(${HOW}) (.+?) attacked this turn$`)))) return did('atk', m[1], m[2], 'a');
    if ((m = t.match(rx(`^you(?:'ve)? attacked with (${HOW}) (.+?) this turn$`)))) return did('atk', m[1], m[2], 'y');
    if ((m = t.match(/^you attacked with creatures with total power (\w+) or greater this combat$/i))) return countWord(m[1]) && { k: 'now', pw: countWord(m[1]) };
    if ((m = t.match(/^(~|enchanted creature) (attacked|didn't attack)(?: this combat| this turn)$/i))) return { k: 'me', v: 'atk', ...(m[1] === '~' ? {} : { of: 'h' }), ...(/^didn't/i.test(m[2]) ? { no: 1 } : {}) };
    // ----- this card
    if ((m = t.match(/^~ (entered|didn't enter)(?: the battlefield)? this turn$/i))) return { k: 'me', v: 'came', ...(/^didn't/i.test(m[1]) ? { no: 1 } : {}) };
    if ((m = t.match(/^~ (is|isn't) a (creature|token)$/i))) return { k: 'me', v: m[2].toLowerCase() === 'token' ? 'tk' : 'cr', ...(/^isn't$/i.test(m[1]) ? { no: 1 } : {}) };
    if ((m = t.match(/^~ is (?:exiled|(?:in|on) (?:your graveyard|the command zone|the battlefield|exile)(?: or (?:in|on) (?:your graveyard|the command zone|the battlefield|exile))?)(?: with .+)?$/i)))
      return { k: 'me', v: 'in', ...(/on the battlefield/i.test(t) ? {} : { no: 1 }) };
    if ((m = t.match(/^~ (has|doesn't have) ([a-z ]+)$/i)) && KEYWORDS.includes(m[2].toLowerCase())) return { k: 'me', v: 'kw', w: m[2].toLowerCase(), ...(/^has$/i.test(m[1]) ? {} : { no: 1 }) };
    if ((m = t.match(rx(`^~ (has|doesn't have) (?:(${HOW}) )?(?:([+-]\\d\\/[+-]\\d|[a-z]+) )?counters? on it$`)) || (q = t.match(rx(`^there (?:are|is) (?:(${HOW}) )(?:([+-]\\d\\/[+-]\\d|[a-z]+) )?counters? on (?:~|it)$`))))) {
      const [how, name] = q ? [q[1], q[2]] : [m[2], m[3]], n = how ? howMany(how) : { n: 1 }, c = (name || '').toLowerCase();
      if (!n) return null;
      const r = !q && /^doesn't/i.test(m[1]) ? not_(n) : n;
      return r && { k: 'ctr', c, ...r };
    }
    if ((m = t.match(/^(~|enchanted creature|equipped creature)'s (power|toughness) is (\w+ or (?:greater|more|less))$/i))) {
      const n = howMany(m[3]);
      return n && { k: 'size', v: m[2].toLowerCase() === 'power' ? 'p' : 'h', ...(m[1] === '~' ? {} : { of: 'h' }), ...n };
    }
    // ----- monarch, turn, graveyard
    if (/^there is no monarch$/i.test(t)) return { k: 'mon', p: 'n' };
    if ((m = t.match(/^(an opponent|that player) is the monarch$/i))) return by(m[1]) && { k: 'mon', p: by(m[1]) };
    if (/^it's an opponent's turn$/i.test(t)) return { k: 'turn', no: 1 };
    if ((m = t.match(rx(`^(?:there (?:are|is)|you have) (${HOW}) (.+) in your graveyard$`)) || t.match(rx(`^(${HOW}) (.+) (?:are|is) in your graveyard$`)))) {
      const n = howMany(m[1]), all = m[2].match(/^permanent cards?$/i), c = all ? { gy: 'y', ty: Object.values(TYPE_NOUNS) } : countOf(`${m[2]} in your graveyard`);
      return n && c && { k: 'num', c, ...n };
    }
    // ----- the battlefield
    if ((m = t.match(/^you have (\w+) or more opponents$/i))) return countWord(m[1]) && { k: 'foes', n: countWord(m[1]) };
    if ((m = t.match(/^creatures you control have total (power|toughness) (\w+) or greater$/i))) return countWord(m[2]) && { k: 'sum', v: m[1].toLowerCase() === 'power' ? 'p' : 'h', n: countWord(m[2]) };
    if ((m = t.match(/^you control (\w+) or more creatures with different powers$/i))) return countWord(m[1]) && { k: 'pows', n: countWord(m[1]) };
    if (/^you have a full party$/i.test(t)) return { k: 'party' };
    if ((m = t.match(/^you control (each|the|an?) creature (?:on the battlefield )?with the greatest (power|toughness)(?: among creatures on the battlefield| or tied for the greatest \w+)?$/i)))
      return { k: 'top', v: m[2].toLowerCase() === 'power' ? 'p' : 'h', ...(/^each$/i.test(m[1]) ? { all: 1 } : {}) };
    const cards = what => { const w = subjectOf(what.trim()); if (w) w.s = 'a'; return w; };
    if ((m = t.match(rx(`^(${HOW}) (.+) (?:are|is) on the battlefield$`)) || t.match(rx(`^there (?:are|is) (${HOW}) (.+) on the battlefield$`)))) {
      const n = howMany(m[1]), w = cards(m[2]);
      return n && w && { k: 'num', p: 'b', w, ...n };
    }
    if ((m = t.match(rx(`^(${WHO}) controls? more (.+) than (you|an opponent|each other player|each opponent)$`)))) {
      const a = by(m[1]), w = cards(m[2]);
      return a && w && { k: 'more', w, a, b: { you: 'y', 'an opponent': 'o' }[m[3].toLowerCase()] || 'E' };
    }
    if ((m = t.match(rx(`^(${WHO}) (controls?|(?:don't|doesn't) control) (?:(${HOW}) )(other )?(.+)$`)))) {
      const p = by(m[1]), no = /n't/i.test(m[2]);
      let n = howMany(m[3]), what = m[5], x = !!m[4] || /^another$/i.test(m[3]);
      if (/ other than ~$/i.test(what)) { what = what.replace(/ other than ~$/i, ''); x = true; }
      if (no) n = n && not_(n);
      if (!p || !n || HEDGE.test(what.replace(/\s+with\s.*$/i, ''))) return null;
      // "an artifact and an enchantment" is two things, "a black or red permanent" either of two.
      const both = what.match(/^([^,]+?) and (an? [^,]+)$/i), two = what.match(/^(white|blue|black|red|green) or (white|blue|black|red|green) (.+)$/i);
      if (both && !no) { const l = [needPart(`${m[1]} controls ${m[3]} ${both[1]}`, ctx), needPart(`${m[1]} controls ${both[2]}`, ctx)]; return l.every(Boolean) ? l.flat() : null; }
      const one = w => w && { k: 'num', p, w: x ? { ...w, x: 1 } : w, ...n };
      if (two) { const l = [1, 2].map(i => one(cards(`${two[i]} ${two[3]}`))); return l.every(Boolean) ? no ? l : { k: 'or', l: l.map(y => [y]) } : null; }
      return one(cards(what));
    }
    const c = condOf(t);
    return !c ? null : c.k === 'gy' ? { k: 'me', v: 'in', no: 1 } : c.k === 'num' && c.c.w ? { k: 'num', p: c.c.w.s, w: { ...c.c.w, s: 'a' }, n: c.n, ...(c.max != null ? { max: c.max } : {}) } : c;
  }
  /* The whole "if …": parts joined by "and", or a choice of two joined by "or". Null when none of it can be told. */
  function needOf(text, ctx) {
    const one = needPart(text, ctx);
    if (one) return [one].flat();
    const split = word => { for (const m of text.matchAll(rx(` ${word} `, 'gi'))) { const l = [text.slice(0, m.index), text.slice(m.index + m[0].length)].map(x => needPart(x, ctx)); if (l.some(Boolean) && !/^(?:less|fewer|more|greater)\b/i.test(text.slice(m.index + m[0].length))) return l; } return null; };
    const and = split('and');
    if (and) return and.flatMap(x => x || { k: '?' });
    const or = split('or');
    return or && [{ k: 'or', l: or.map(x => [x || { k: '?' }].flat()) }];
  }
  /* The requirement that belongs to the trigger ending at `at` of the line: right after it, at the end of the only sentence ("draw a card if you've
     gained 3 or more life this turn"), or the "As long as …" before a quoted ability (lead). */
  function needAfter(line, at, ctx, lead = '') {
    const after = line.slice(at).match(/^,? if (.+)$/i);
    let text = null;
    if (after) {
      // "you control an Employee, a Performer, or a Robot, …": the list belongs to the requirement.
      const parts = after[1].split(', '), end = parts.findIndex((x, i) => i > 0 && /^(?:and|or) /i.test(x));
      text = (end > 0 && parts.slice(1, end).every(x => /^an? [\w'-]+$/i.test(x)) ? parts.slice(0, end + 1) : parts.slice(0, 1)).join(', ').replace(/[."]+$/, '');
    } else {
      const last = unword(line).match(/^(?:At the beginning|When|Whenever)\b[^."]*? if ([^.,"]+)\.$/i);
      if (last && !/ if /i.test(last[1]) && !/^(?:able|you do|they do|possible)$/i.test(last[1])) text = last[1];
      const held = !text && unword(lead).match(/^As long as ([^,"]+), (?:~|it)(?!\w)/i);
      if (held) text = held[1];
    }
    const nd = text && needOf(text, ctx);
    return nd && nd.some(x => x.k !== '?') ? nd : null;
  }

  /* Who a sentence is about. `it` is what "it" stands for in "As long as …, it has …". */
  function whoOf(text, it = null) {
    const t = text.trim();
    if (t === '~') return { s: 's' };
    if (/^it$/i.test(t)) return it;
    const m = t.match(/^(?:equipped|enchanted) (creature|permanent|artifact|land|planeswalker)$/i);
    if (m) return m[1].toLowerCase() === 'creature' ? { s: 'h' } : { s: 'h', y: 1 };
    return subjectOf(t);
  }
  /* What the sentence hands out, from its verb on: "gets +1/+1 for each Forest you control and has trample".
     Quoted abilities arrive as §0, §1 … (see `quotes`). { …parts, missed } or null; missed: some part was not understood. */
  const VERB = "gets?|has|have|gains?|loses?|can't|can|is|are|attacks?|blocks?|doesn't|don't|must|becomes?|assigns?|enters?|untaps?|deals?|costs?";
  function effectOf(text, quotes = []) {
    let t = text.replace(/\.$/, '').trim().replace(/^also\s+/i, '');
    const out = {};
    let per = null, missed = false;
    // "+X/+X, where X is the number of …"
    const x = t.match(/^(.*),? where X is the number of (.+)$/i);
    if (x) { per = countOf(x[2]); if (!per) return null; t = x[1].replace(/,$/, ''); if (!/[+-]X/.test(t)) return null; }
    for (const part of t.split(new RegExp(`\\s*,\\s*and\\s+(?=(?:it\\s+)?(?:${VERB})\\b)|\\s*,\\s*(?=(?:it\\s+)?(?:${VERB})\\b)|\\s+and\\s+(?=(?:it\\s+)?(?:${VERB})\\b)`, 'i'))) {
      const c = part.trim().replace(/^it\s+/i, '').replace(/^also\s+/i, '');
      let m;
      if ((m = c.match(/^gets? ([+-])(\d+|X)\/([+-])(\d+|X)(?: for each (.+))?$/i))) {
        if ('p' in out) return null;
        const val = (sign, v) => (v === 'X' ? 1 : Number(v)) * (sign === '-' ? -1 : 1) || 0;
        if ((m[2] === 'X' || m[4] === 'X') !== !!x) return null;
        if (x && [m[2], m[4]].some(v => v !== 'X' && v !== '0')) return null;
        if (m[5]) { if (per) return null; per = countOf(m[5]); if (!per) return null; }
        out.p = val(m[1], m[2]); out.h = val(m[3], m[4]);
      } else if ((m = c.match(/^(?:has|have) base power and toughness (\d+)\/(\d+)$/i))) out.sb = [Number(m[1]), Number(m[2])];
      else if (/^loses? all (?:other )?abilities$/i.test(c)) out.la = 1;
      else if ((m = c.match(/^loses? (.+)$/i)) && keywordList(m[1])) out.lk = [...(out.lk || []), ...keywordList(m[1])];
      else if ((m = c.match(/^can't have or gain (.+)$/i)) && out.lk && keywordList(m[1])) continue;
      else if ((m = c.match(/^(?:has|have|gains?) (.+)$/i))) {
        const said = m[1].replace(/,?\s*(?:and )?§(\d+)/g, (_, i) => { (out.q ??= []).push(quotes[i]); return ''; }).trim();
        if (said) { const kw = keywordList(said); if (!kw) { if (HEDGE.test(said)) return null; missed = true; } else out.kw = [...(out.kw || []), ...kw]; }
      } else if (HEDGE.test(c) || /§/.test(c)) return null;
      else missed = true;
    }
    if (per) { if (!('p' in out)) return null; out.per = per; }
    return Object.keys(out).length ? { ...out, ...(missed ? { missed: 1 } : {}) } : null;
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

  const SELF_WORDS = /\b(?:this) (?:card|artifact|creature|permanent|enchantment|equipment|land|planeswalker|battle|aura|saga|vehicle|spacecraft|siege|class|case|room|background|attraction|fortification|contraption|mount)\b/gi;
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
    const strip = x => x.replace(/^(?:one or more other|one or more|another|an|a)\s+/i, '');
    if (/^(another|one or more other)\b/i.test(t)) other = true;
    let w = subjectOf(strip(t));
    if (!w) {
      // A "with …" that cannot be checked: say so in the alert.
      const extra = t.match(/\s+with\s+.+?(?=\s+(?:you control|your opponents control|an opponent controls|you don't control)$|$)/i);
      if (extra) { q = 1; t = t.replace(extra[0], ''); w = subjectOf(strip(t)); }
    }
    if (!w) return null;
    if (other) w.x = 1;
    return { w, q };
  }
  const unword = line => line.replace(/^[A-Z][^—."]{0,30} — /, '');   // ability words: "Landfall — Whenever …"
  function eventsOf(line) {
    const s = unword(line);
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
    // "power 4 or greater" is not a second subject.
    const parts = subject.split(/\s+or\s+(?!greater\b|less\b|more\b)/i).map(watched);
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
  /* Whose turn a reminder is for (o): 'y' the card's controller, 'f' whoever's field it is on, 'o' the opponents of its controller, 'm' the
     monarch, 'a' every turn. 'e' the enchanted player and 'q' an enchanted or chosen opponent: the app does not know who that is, unless the
     card lies on that player's field (app.js onTurn). */
  function turnOf(text) {
    if (/\b(?:enchanted|equipped) [\w-]+'s controller\b/i.test(text)) return 'f';
    if (/\benchanted opponent's|\bthe chosen player's/i.test(text)) return 'q';
    if (/\benchanted player's/i.test(text)) return 'e';
    if (/\bthe monarch's/i.test(text)) return 'm';
    if (/\bopponents?'|\beach other player's/i.test(text)) return 'o';
    if (/\byour\b|^that combat\b/i.test(text)) return 'y';
    return 'a';
  }
  /* A step named inside quotes. lead: the line before the quote. An emblem or a token has its own reminder, so null here. A copy, or the card
     itself once it changed, does not carry the words: its controller's turn. "All creatures have …" is everybody's upkeep. */
  function quotedTurn(lead, text) {
    const s = lead.replace(/"[^"]*"/g, '""').replace(/"$/, '');
    if (/\bemblems? with\b/i.test(s) || /\btokens?\b[^.]* with\b[^.]*$/i.test(s) || /\btokens?\b[^.]* named\b[^.]*\. It has\b[^.]*$/i.test(s)) return null;
    if (/\bthat player's/i.test(text)) return null;
    const o = turnOf(text);
    if (/\b(?:except [^.]*\bhas|gains?)\b[^.]*$/i.test(s)) return 'y';
    if (o !== 'y') return o;
    if (/\bfor each opponent\b/i.test(s)) return 'o';
    if (/^(?:all|other|each) [^.]*\bha(?:s|ve)\b[^.]*$/i.test(s) && !/\byou (?:control|own)\b/i.test(s)) return 'a';
    return 'f';
  }
  // Said once, for a turn that is already fixed: no reminder every turn. "Your next upkeep" stays (Necropotence).
  const ONCE = /^(?:that player's next|their next|that turn's|the first|your first upkeep|your first main phase of the game|your next main phase)\b/i;
  /* "At the beginning of …": the steps a line names. [{ t: steps, o, nd }]; none: the line only names a step that is not reminded of. */
  function stepsOf(line) {
    const list = [];
    let none = false;
    for (const m of line.matchAll(/\bat the beginning of (?!the next\b)([^,.]*?\b(upkeep|end step|combat|draw step|main phase)s?\b[^,.]*)/gi)) {
      const what = m[1], lead = line.slice(0, m.index), quoted = lead.split('"').length % 2 === 0;
      const o = ONCE.test(what) ? null : quoted ? quotedTurn(lead, what) : turnOf(what);
      const step = m[2].toLowerCase();
      if (!o) { none ||= !/draw|main/.test(step); continue; }
      const t = step === 'main phase' ? (/\b(?:first|precombat)\b/i.test(what) ? ['main1'] : /\b(?:second|postcombat)\b/i.test(what) ? ['main2'] : ['main1', 'main2'])
        : [{ 'end step': 'end', 'draw step': 'draw' }[step] || step];
      const nd = needAfter(line, m.index + m[0].length, { it: !quoted ? 's' : /^(?:enchanted|equipped)\b/i.test(unword(lead)) ? 'h' : o === 'a' || o === 'o' ? null : 's', turn: 1 }, quoted ? lead : '');
      // "Enchanted creature has "At the beginning of your upkeep, if you …"": you is that creature's controller.
      const x = { o, ...(nd ? { nd } : {}), ...(nd && quoted && o === 'f' ? { nf: 1 } : {}) };
      const same = list.find(y => y.o === x.o && JSON.stringify(y.nd) === JSON.stringify(x.nd));
      if (same) same.t = [...new Set([...same.t, ...t])]; else list.push({ t, ...x });
    }
    if (/^(cumulative upkeep|echo|vanishing|fading)\b/i.test(line)) list.push({ t: ['upkeep'], o: 'y' });
    return { list, none };
  }
  /* "Whenever … attacks" and "… deals combat damage". g: 'a' attacking, 'd' combat damage. */
  function combatOf(line) {
    const s = unword(line), m = s.match(/^(?:When|Whenever) ([^,]+),/i);
    if (!m) return [];
    const c = m[1], out = [];
    const read = (g, re) => {
      const hit = c.match(re);
      if (!hit) return;
      const who = hit[1].trim(), tail = hit[2] || '';
      let o = 'a', h = 0;
      if (/^~/.test(who)) o = 'f';
      else if (/^(equipped|enchanted) creature/i.test(who)) { o = 'f'; h = 1; }
      else if (/^you$/i.test(who) || /\byou control\b|\byour (?!opponents?\b)/i.test(who)) o = 'y';
      else if (/\bopponents?\b|you don't control/i.test(who)) o = 'o';
      if (/^\s*(?:to )?(?:you\b|a planeswalker you control)/i.test(tail)) o = 'o';
      // "it" is the attacker: this card, the creature it is on, or one the app does not know.
      const nd = needAfter(s, m[0].length - 1, { it: /^~$/.test(who) ? 's' : h ? 'h' : null });
      out.push({ k: 'at', g, o, ...(h ? { h } : {}), ...(/^~/.test(who) ? { self: 1 } : {}), ...(nd ? { nd } : {}) });
    };
    read('a', /^(.+?) (?:enters(?: the battlefield)? or |blocks or |dies or |deals combat damage (?:to a player )?or )?(?:attacks?|becomes blocked)\b(.*)$/i);
    read('d', /^(.+?) (?:attacks or |enters or )?deals? combat damage\b(.*)$/i);
    return out;
  }
  /* A combat trigger the app can carry out itself: a plain "until end of turn" boost for a fixed group, nothing to choose. */
  function applyOf(line) {
    const s = unword(line).replace(/\.$/, '');
    if (/\.\s/.test(s) || /["§]/.test(s)) return null;
    const m = s.match(/^(?:At the beginning of (?:each )?combat(?: on your turn)?|Whenever [^,]+), (.+)$/i);
    if (!m || TRIGGER.test(up(m[1])) && !/^until end of turn, /i.test(m[1])) return null;
    const b = m[1].match(/^until end of turn, (.+?) ((?:gets?|gains?|loses?) .+)$/i) || m[1].match(/^(.+?) ((?:gets?|gains?|loses?) .+) until end of turn$/i);
    if (!b) return null;
    const self = /^(?:When|Whenever) ~ /.test(s) || /^At /.test(s) ? { s: 's' } : null;
    const w = whoOf(b[1], self), e = w && effectOf(b[2]);
    if (!e || e.missed || e.per || e.sb || e.la || e.q) return null;
    return { w, ...e };
  }
  /* v42: damage doublers and triplers. "If a source you control would deal damage to an opponent …, it deals double that damage … instead."
     (Furnace of Rath, Gratuitous Violence, Fiery Emancipation) and "Double all damage equipped creature would deal." (Mjölnir).
     k 'dd': x how many times; w which creature deals it (odd: odd mana value, nw: entered this turn, ac: any counter on it, ct: the chosen
     type, xh: not the one this is on); to: 'a' anything, 'o' opponents and their permanents, 'op' opponents, 'p' players, 'y' this card's
     controller, 's' this card, 'h' the creature it is on. Only for combat damage (combat.js), so "noncombat" and one-turn effects are left out. */
  const DAMAGE_TO = [[/^(?:a )?permanent or player$|^a player or permanent$/i, 'a'], [/^an opponent or a permanent an opponent controls$/i, 'o'], [/^(?:an opponent|one of your opponents)$/i, 'op'],
    [/^a player$/i, 'p'], [/^you$/i, 'y'], [/^~$/, 's'], [/^(?:equipped|enchanted) creature$/i, 'h']];
  function damageOf(line) {
    const s = unword(line).replace(/\.$/, '');
    let from, to = 'a', x = 2;
    let m = s.match(/^Double all damage (?:that )?(.+?) would deal$/i);
    if (m) from = m[1];
    else {
      m = s.match(/^If (.+?) would deal (?:combat )?damage(?: to ([^,]+))?, (?:it|that source) deals (double|twice|triple) that (?:much )?damage(?: to [^,]+)? instead$/i);
      if (!m) return null;
      from = m[1];
      if (/^triple$/i.test(m[3])) x = 3;
      if (m[2]) { to = DAMAGE_TO.find(([re]) => re.test(m[2].trim()))?.[1]; if (!to) return null; }
    }
    if (/this turn$/i.test(from) && !/ that entered this turn$/i.test(from)) return null;
    const more = {};
    let who = from.trim();
    if (!/^(?:~|(?:equipped|enchanted) creature)$/i.test(who)) {
      const cut = (re, key, v = 1) => { if (re.test(who)) { who = who.replace(re, ''); more[key] = v; } };
      cut(/ with an odd mana value$/i, 'odd'); cut(/ that entered this turn$/i, 'nw'); cut(/ of the chosen type$/i, 'ct'); cut(/ with counters on them$/i, 'ac');
      if (/^another creature$/i.test(who) && to === 'h') { who = 'creature'; more.xh = 1; }
      who = who.replace(/^(?:an?|any) /i, '').replace(/\bcreature sources?\b/i, 'creatures').replace(/\bsources?\b/i, 'creatures');
    }
    const w = whoOf(who);
    return w ? { k: 'dd', x, w, to, ...more } : null;
  }
  /* v42: "At the beginning of each end step, each opponent loses life equal to the life they lost this turn." (Wound Reflection). t: one target
     opponent; g: its controller gains as much. */
  function reflectOf(line) {
    const m = unword(line).match(/^At the beginning of (?:each|your) end step, (each|target) opponent loses life equal to the (?:amount of )?life (?:that player|they) lost this turn(?:\.|$)(.*)$/i);
    return m && { k: 'll', ...(/^target$/i.test(m[1]) ? { t: 1 } : {}), ...(/you gain life equal to the life lost this way/i.test(m[2]) ? { g: 1 } : {}) };
  }
  /* ---------- v44: how a card enters, and what happens instead ----------
     Carried out by app.js, not only reminded of:
       et   this card enters tapped. nd: requirement parts (needOf); un: "unless", so it is tapped only when the parts surely do not hold
       ea   other cards (ws) enter tapped; un: untapped
       ew   this card enters with n counters named c
       em   you become the monarch when it enters
       xi   exile it instead of the graveyard. own: this card itself; on 'die' (a creature w that dies), 'perm' (any permanent), 'gy' (a card put into the
            graveyard of p: 'a' anybody, 'y' its controller, 'o' an opponent). tk: tokens too; ty: card types; col: colors; ow: w is about the owner; nb: not from
            the battlefield; nc: not controlled by you; ct: exiled with cn counters of that name
       tt   tokens. x: times that many; nm: plus one token of that name (many: as many as the others; as: those instead). w: only for creature, artifact or named tokens; s: 'y' yours, 'a' everybody's
       cx   counters. x times, then a more, or half; c: only that kind; w: on what; by: 'y' you put them, 'o' an opponent does; ef: only counters an effect puts
       ai   all damage to its controller at 0 or less life is dealt as though its source had infect (Phyrexian Unlife) */
  const COUNT = '(?:an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\\d+)';
  const KIND = '(?:[+-]\\d\\/[+-]\\d|[a-z]+(?: [a-z]+)?)';
  const howFew = x => /^an?$/i.test(x) ? 1 : numberOf(x);
  const TIMES = { twice: 2, 'three times': 3 };
  const noArticle = t => t.trim().replace(/^(?:an?|any) /i, '');
  const tokenName = t => t.match(/((?:[A-Z][\w'-]*)(?: [A-Z][\w'-]*)*) (?:(?:artifact|enchantment|legendary) )*(?:creature )?tokens?\b/)?.[1] || null;
  function entersWith(text) {
    const out = [];
    for (const part of text.split(new RegExp(`(?:,\\s*(?:and\\s+)?|\\s+and\\s+)(?=${COUNT}\\s)`, 'i'))) {
      const m = part.trim().match(new RegExp(`^(${COUNT}) (?:additional )?(${KIND}) counters?$`, 'i')), n = m && howFew(m[1]);
      if (!n || /^loyalty$/i.test(m[2])) return null;
      out.push({ k: 'ew', c: m[2].toLowerCase(), n });
    }
    return out;
  }
  function arrivalOf(line) {
    const s = unword(line);
    let m;
    if ((m = s.match(/^(vanishing|fading|modular) (\d+)$/i))) return [{ k: 'ew', c: { v: 'time', f: 'fade', m: '+1/+1' }[m[1][0].toLowerCase()], n: Number(m[2]) }];
    if (/^As long as you have 0 or less life, all damage is dealt to you as though its source had infect\.$/i.test(s)) return [{ k: 'ai' }];
    if (/^When ~ enters(?: the battlefield)?, you become the monarch\.$/i.test(s)) return [{ k: 'em' }];
    // ----- this card
    if ((m = s.match(/^If (.+), ~ enters(?: the battlefield)? tapped\.$/i))) { const nd = needOf(m[1], { it: 's' }); return nd ? [{ k: 'et', nd }] : []; }
    if (/^~ enters\b/i.test(s)) {
      const out = [];
      if ((m = s.match(/^~ enters(?: the battlefield)? tapped unless ([^.]+)\./i))) { const nd = needOf(m[1], { it: 's' }); if (nd) out.push({ k: 'et', un: 1, nd }); }
      else if (/^~ enters(?: the battlefield)? tapped(?:\.| with\b| and\b)/i.test(s)) out.push({ k: 'et' });
      if ((m = s.match(/^~ enters(?: the battlefield)?(?: tapped)? with ([^.]+?) on (?:it|him|her|them)\./i))) out.push(...(entersWith(m[1]) || []));
      return out;
    }
    // ----- other cards: "Artifacts and creatures your opponents control enter tapped."
    if ((m = s.match(/^(?:As long as ([^,]+), )?([^.]+?) enter(?: the battlefield)? (tapped|untapped)\.$/i)) && !/^(?:When|Whenever|If|At|Until)\b/i.test(s)) {
      const cond = m[1] ? condsOf(m[1]) : [], who = m[2].replace(/ played by your opponents$/i, ' your opponents control');
      const side = who.match(new RegExp(`\\s+(?:${SIDE})$`, 'i'))?.[0] || '';
      const ws = who.slice(0, who.length - side.length).split(/\s*,\s*(?:and\s+)?|\s+and\s+/i).map(x => subjectOf(x + side));
      return cond && ws.every(Boolean) ? [{ k: 'ea', ws, ...(cond.length ? { if: cond } : {}), ...(/^un/i.test(m[3]) ? { un: 1 } : {}) }] : [];
    }
    // ----- "exile it instead"
    const first = s.split(/\.(?:\s|$)/)[0];
    if (/^If .+ would (?:die|be put into)\b.*\bexile\b/i.test(first) && /\binstead\b/i.test(first) && !/\b(?:this turn|this way|cycl\w+|cast)\b/i.test(first)) {
      const with_ = first.match(new RegExp(`(?:with|put) (${COUNT}) (${KIND}) counters? on it`, 'i')), more = with_ ? { ct: with_[2].toLowerCase(), cn: howFew(with_[1]) } : {};
      const whose = x => /^your/i.test(x) ? 'y' : /opponent/i.test(x) ? 'o' : 'a';
      const dies = who => {
        if (who === '~') return { k: 'xi', own: 1, on: 'die', ...more };
        const x = noArticle(who), ow = / an opponent owns$/i.test(x), w = subjectOf(ow ? x.replace(/ owns$/i, ' controls') : x);
        return w && { k: 'xi', on: 'die', w, ...(ow ? { ow: 1 } : {}), ...more };
      };
      if ((m = first.match(/^If (.+?) would die or an? (.+?) card not on the battlefield would be put into (a|your|an opponent's) graveyard,/i))) {
        const a = dies(m[1]), ty = CARD_NOUNS[m[2].toLowerCase()];
        return a && ty ? [a, { k: 'xi', on: 'gy', p: whose(m[3]), ty: [ty], nb: 1, ...more }] : [];
      }
      if ((m = first.match(/^If (.+?) would die,/i))) return [dies(m[1])].filter(Boolean);
      if ((m = first.match(/^If (.+?) would be put into (a|your|an opponent's|its owner's) graveyard(?: from (?:anywhere|the battlefield))?,/i))) {
        const p = whose(m[2]), what = m[1];
        if (what === '~') return [{ k: 'xi', own: 1, on: 'gy', ...more }];
        if (/^a permanent$/i.test(what)) return [{ k: 'xi', on: 'perm', ...more }];
        let x;
        if (/^a card(?: or token)?$/i.test(what)) return [{ k: 'xi', on: 'gy', p, ...(/token/i.test(what) ? { tk: 1 } : {}), ...more }];
        if (/^a card you didn't control$/i.test(what)) return [{ k: 'xi', on: 'gy', p, nc: 1, ...more }];
        if ((x = what.match(/^an? (\w+) or (\w+) permanent, spell, or card not on the battlefield$/i)) && COLOR_WORDS[x[1].toLowerCase()] && COLOR_WORDS[x[2].toLowerCase()])
          return [{ k: 'xi', on: 'gy', p, tk: 1, col: COLOR_WORDS[x[1].toLowerCase()] + COLOR_WORDS[x[2].toLowerCase()], ...more }];
        const ty = what.match(/^an? (.+) card$/i)?.[1].split(/\s+or\s+/i).map(y => CARD_NOUNS[y.toLowerCase()]);
        if (ty?.every(Boolean)) return [{ k: 'xi', on: 'gy', p, ty, ...more }];
      }
      return [];
    }
    // ----- tokens
    if (/^If\b.*\btokens?\b.*\binstead\b/i.test(first) && !/\bmay\b|this turn/i.test(first)) {
      if (/^If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead$/i.test(first)) return [{ k: 'tt', s: 'y', x: 2 }];
      m = first.match(/^If (?:one or more (?:([A-Za-z]+) )?tokens would be created( under your control)?|you would create one or more (?:([A-Za-z]+) )?tokens), (.+)$/i);
      if (!m) return [];
      const kind = m[1] || m[3], base = { k: 'tt', s: m[2] || /^If you/i.test(first) ? 'y' : 'a', ...(kind ? { w: kind } : {}) }, then = m[4];
      let x;
      if ((x = then.match(/^(twice|three times) that many of those tokens are created instead$/i))) return [{ ...base, x: TIMES[x[1].toLowerCase()] }];
      if ((x = then.match(/^(?:instead create )?those tokens plus (an additional|an?|that many) (.+?)(?: are created instead)?$/i))) { const nm = tokenName(x[2]); return nm ? [{ ...base, nm, ...(/^that/i.test(x[1]) ? { many: 1 } : {}) }] : []; }
      if ((x = then.match(/^that many (.+) are created instead$/i))) { const nm = tokenName(x[1]); return nm ? [{ ...base, nm, as: 1 }] : []; }
      return [];
    }
    // ----- counters
    if (/^If\b.*\bcounters?\b.*\binstead\b/i.test(first)) {
      m = first.match(new RegExp(`^If (an effect|you|an opponent) would put one or more (?:(${KIND}) )?counters on (.+?), (?:it puts|they put|put) (.+)$`, 'i'));
      const p = !m && first.match(new RegExp(`^If one or more (?:(${KIND}) )?counters would be put on (.+?), (.+) (?:are|is) put on (?:it|that .+) instead$`, 'i'));
      if (!m && !p) return [];
      const [by, kind, on, then] = m ? [m[1].toLowerCase(), m[2], m[3], m[4]] : [null, p[1], p[2], p[3]];
      const how = /^twice that many/i.test(then) ? { x: 2 } : /^three times that many/i.test(then) ? { x: 3 } : /^that many\b.*?\bplus one\b/i.test(then) ? { a: 1 } : /^half that many/i.test(then) ? { half: 1 } : null;
      const what = noArticle(on.replace(/ or (?:on yourself|player)$/i, '').replace(/\byour team controls\b/i, 'you control')), w = what === '~' ? { s: 's' } : subjectOf(what);
      if (!how || !w) return [];
      return [{ k: 'cx', ...how, w, ...(kind ? { c: kind.toLowerCase() } : {}), ...(by === 'an effect' ? { ef: 1 } : by ? { by: by === 'you' ? 'y' : 'o' } : {}) }];
    }
    return [];
  }
  /* ---------- v47: what spells cost ----------
     "White spells you cast cost {1} less to cast." (Pearl Medallion, The Wind Crystal), and taxes (Thalia, Sphere of Resistance).
       co   d: -1 less, 1 more; g: that much generic mana; col: colored symbols ("WB"; only: never more than the cost has of them); by: whose spells, 'y' its
            controller's, 'o' opponents', 'a' everybody's; fs: which spells, any of these: { t types, b subtypes, c color ('C' colorless), n not that type,
            mc, l, hi, pm }; pt / tp / mv / kw / adv: power, toughness above power, mana value, keyword, has an Adventure; ct: of the chosen type; sh: shares
            a creature type with this card; per: times that amount (countOf, or { v, p } life or cards this turn, { pc } player counters, { sz, of } power, { cw }
            permanents of the one who casts it, { nm } cards with its name in the graveyard); if: conditions; off: not in the caster's own turn; em: also from the command zone
     Not read: only the first or second spell, spells cast from elsewhere, face-down spells, "that target …", a chosen name, one turn. */
  const SPELL_ADJ = { legendary: ['l', 1], historic: ['hi', 1], permanent: ['pm', 1], multicolored: ['mc', 1], colorless: ['c', 'C'] };
  function spellsOf(text) {
    const out = [];
    for (const item of text.replace(/\bspells?\b/gi, ' ').split(/\s*,\s*(?:and|or)\s+|\s*,\s*|\s+(?:and\/or|and|or)\s+/i)) {
      const one = {};
      for (const word of item.trim().split(/\s+/).filter(Boolean)) {
        const lw = word.toLowerCase(), non = lw.replace(/^non-?/, '');
        if (/^(?:an?|each|other|that's)$/.test(lw)) continue;
        if (CARD_NOUNS[lw]) (one.t ??= []).push(CARD_NOUNS[lw]);
        else if (COLOR_WORDS[lw]) one.c = COLOR_WORDS[lw];
        else if (SPELL_ADJ[lw]) one[SPELL_ADJ[lw][0]] = SPELL_ADJ[lw][1];
        else if (non !== lw && CARD_NOUNS[non]) (one.n ??= []).push(CARD_NOUNS[non]);
        else if (/^[A-Z][A-Za-z'-]+$/.test(word) && isSubtype(word)) (one.b ??= []).push(word);
        else return null;
      }
      if (Object.keys(one).length) out.push(one);
    }
    return out;
  }
  function costOf(line) {
    let s = unword(line).replace(/\.$/, '');
    const r = { k: 'co' };
    const cut = (re, fn = () => true) => { const m = s.match(re); if (!m) return null; const ok = fn(m); if (ok) s = (s.slice(0, m.index) + s.slice(m.index + m[0].length)).trim(); return ok ? m : null; };
    if (/["§]/.test(s) || /^Max speed\b/i.test(line)) return null;
    if (cut(/\. This effect reduces only the amount of colored mana you pay$/i)) r.only = 1;
    if (cut(/^As long as ~ is in the command zone or on the battlefield, /i)) r.em = 1;
    cut(/ and can't be countered$/i);
    cut(/ and abilities your opponents activate cost .+$/i);
    const conds = [];
    if (cut(/^During your turn, /i)) conds.push({ k: 'turn' });
    if (cut(/^During turns other than yours, /i)) conds.push({ k: 'turn', no: 1 });
    if (cut(/ during your turn(?= costs? )/i)) conds.push({ k: 'turn' });
    if (cut(/ except during its controller's turn$/i)) r.off = 1;
    const cond = s.match(/^As long as ([^,]+), (.+)$/i) || s.match(/^(.+) as long as ([^,]+)$/i);
    if (cond) {
      const [text, rest] = /^As long as/i.test(s) ? [cond[1], cond[2]] : [cond[2], cond[1]];
      const gy = text.match(/^there are (\w+) or more ([A-Z]\w+) cards in your graveyard$/), list = gy && numberOf(gy[1]) ? [{ k: 'num', c: { gy: 'y', tb: gy[2] }, n: numberOf(gy[1]) }] : condsOf(text);
      if (!list) return null;
      conds.push(...list); s = rest;
    }
    if (conds.length) r.if = conds;
    const m = s.match(/^(.+?) costs? ((?:\{[^}]+\})+) (less|more) to cast(?: for each (.+)|, where X is (.+)| if it has (\w+))?$/i);
    if (!m) return null;
    const syms = [...m[2].matchAll(/\{([^}]+)\}/g)].map(x => x[1]);
    r.d = /^less$/i.test(m[3]) ? -1 : 1;
    if (syms.length === 1 && (/^\d+$/.test(syms[0]) || syms[0] === 'X' && m[5])) r.g = syms[0] === 'X' ? 1 : Number(syms[0]);
    else if (syms.every(x => /^[WUBRG]$/.test(x))) r.col = syms.join('');
    else return null;
    if (m[6]) r.kw = m[6].toLowerCase();
    // How many times over.
    const per = m[4] || m[5];
    if (per) {
      const t = per.trim();
      let p;
      if ((p = t.match(/^(~|equipped creature|enchanted creature)'s power$/i))) r.per = { sz: 'p', of: p[1] === '~' ? 's' : 'h' };
      else if (/^(?:the amount of|1) life you(?:'ve)? gained this turn$/i.test(t)) r.per = { v: 'gain', p: 'y' };
      else if (/^(?:the amount of|1) life your opponents have lost this turn$/i.test(t)) r.per = { v: 'lost', p: 'O' };
      else if (/^card your opponents have drawn this turn$/i.test(t)) r.per = { v: 'drew', p: 'O' };
      else if ((p = t.match(/^(\w+) counter you have$/i))) r.per = { pc: p[1].toLowerCase() };
      else if ((p = t.match(/^(\w+) its controller controls$/i)) && TYPE_NOUNS[p[1].toLowerCase()]) r.per = { cw: { s: 'a', t: [TYPE_NOUNS[p[1].toLowerCase()]] } };
      else if (/^card with the same name as that spell in your graveyard$/i.test(t)) r.per = { nm: 1 };
      else { const c = countOf(t.replace(/^the number of /i, '')); if (!c || c.of === 't' || c.col) return null; r.per = c; }
    }
    // Whose spells, and which.
    let who = m[1].trim();
    if (/\b(?:first|second|next|target|this|face-down|chosen name|from|don't own|exiled|enchanted player)\b/i.test(who)) return null;
    const take = (re, fn) => { const x = who.match(re); if (!x) return; if (fn) fn(x); who = (who.slice(0, x.index) + ' ' + who.slice(x.index + x[0].length)).replace(/\s+/g, ' ').trim(); };
    r.by = 'a';
    take(/ you cast\b/i, () => { r.by = 'y'; }); take(/ your opponents cast\b/i, () => { r.by = 'o'; }); take(/ a player casts\b/i);
    if (/^each other\b/i.test(who)) return null;
    if (/^other /i.test(who)) { r.x = 1; who = who.slice(6); }
    take(/ of the chosen type\b/i, () => { r.ct = 1; });
    take(/ that share a creature type with ~/i, () => { r.sh = 1; });
    take(/ that have an Adventure\b/i, () => { r.adv = 1; });
    take(/ with mana value (\d+) or (greater|less)\b/i, x => { r.mv = [Number(x[1]), /^g/i.test(x[2]) ? 1 : -1]; });
    take(/ with power (\d+) or (greater|less)\b/i, x => { r.pt = [Number(x[1]), /^g/i.test(x[2]) ? 1 : -1]; });
    take(/ with toughness greater than its power\b/i, () => { r.tp = 1; });
    take(/ with (flying|flash)\b/i, x => { r.kw = x[1].toLowerCase(); });
    who = who.replace(/^each spell that's /i, '').replace(/^(?:each|all) /i, '');
    if (/\bspells?\b/i.test(who) === false && !/^each spell/i.test(m[1])) return null;
    if (/\b(?:with|that|of|for)\b/i.test(who)) return null;
    const fs = spellsOf(who);
    if (!fs) return null;
    if (fs.length) r.fs = fs;
    return r;
  }
  /* v47: "If you would gain life, you gain twice that much life instead." x: times, a: that much more; low: only at that much life or less. */
  function gainOf(line) {
    const m = unword(line).match(/^If you would gain life(?: while you have (\w+) or less life)?, you gain (?:(twice) that much life|that much life plus (\w+)) instead\.$/i);
    if (!m) return null;
    const low = m[1] ? numberOf(m[1]) : null, a = m[3] ? numberOf(m[3]) : null;
    return m[1] && !low || m[3] && !a ? null : { k: 'lg', ...(m[2] ? { x: 2 } : { a }), ...(low ? { low } : {}) };
  }
  /* ---------- v47: combat damage that is prevented ----------
       pv   to: what it is dealt to, any of 'y' (this card's controller), 'p' (any player) and groups w; by: only from those creatures (bk: the ones it blocks, bb: the ones
            that block it); n: only that much of it, 'half' (rounded up), but: all but that much, max: only when it is that much or less; per: n times that amount;
            if: conditions, pty: with a full party. Without n, but or max: all of it
       np   damage that can't be prevented: from the creatures w, or all of it
     Not read: cards that do something with the prevented damage (Vigor, Phantom Nantuko), one turn, noncombat damage only, a chosen color or name. */
  function dealersOf(text) {
    const t = text.trim();
    if (/^creatures blocking it$/i.test(t)) return { bb: 1 };
    if (/^creatures it's blocking$/i.test(t)) return { bk: 1 };
    if (/^(?:~|enchanted creature|equipped creature)$/i.test(t)) return { by: whoOf(t) };
    const w = subjectOf(noArticle(t).replace(/^an? /i, '').replace(/\bartifact sources?\b/i, 'artifact creatures').replace(/^artifact$/i, 'artifact creatures').replace(/\bcreature sources?\b/i, 'creatures').replace(/\bsources?\b/i, 'creatures'));
    return w ? { by: w } : null;
  }
  function takersOf(text) {
    const out = [];
    for (let part of text.split(/\s+(?:or|and)\s+(?=(?:an?|another|creatures?|permanents?|other|~)\b)/i)) {
      part = part.trim();
      if (/^you$/i.test(part)) out.push('y');
      else if (/^a player$/i.test(part)) out.push('p');
      else {
        const w = /^(?:~|equipped creature|enchanted creature)$/i.test(part) ? whoOf(part) : subjectOf(part.replace(/^another /i, 'other ').replace(/^an? /i, ''));
        if (!w) return null;
        out.push(w);
      }
    }
    return out;
  }
  function shieldOf(line) {
    let s = unword(line).replace(/^Immune — /, '').replace(/\.$/, ''), m;
    if (/["§]/.test(s)) return [];
    // The last sentence may be about something else ("Players can't gain life. Damage can't be prevented.").
    for (const part of s.split(/\.\s+/)) {
      if (/^(?:Combat )?damage can't be prevented$/i.test(part)) return [{ k: 'np' }];
      if ((m = part.match(/^(?:Combat )?damage that would be dealt by (.+) can't be prevented$/i))) { const w = m[1] === '~' ? { s: 's' } : subjectOf(m[1]); return w ? [{ k: 'np', w }] : []; }
    }
    if (/\bnoncombat\b|\bthis turn\b|\bchosen\b|\bspells?\b/i.test(s)) return [];
    const r = { k: 'pv' }, conds = [];
    const turn = () => conds.push({ k: 'turn' });
    if (/^During your turn, /i.test(s)) { s = up(s.slice(18)); turn(); }
    if (/ during your turn$/i.test(s)) { s = s.slice(0, -17); turn(); }
    if ((m = s.match(/^As long as ([^,]+), (.+)$/i))) {
      if (/^you have a full party$/i.test(m[1])) r.pty = 1;
      else {
        const each = /^you control a permanent of each color$/i.test(m[1]) ? 'WUBRG'.split('').map(c => ({ k: 'num', c: { w: { s: 'y', c } }, n: 1 })) : null;
        const at = m[1].match(/^an? (.+ you control) is attacking$/i), w = at && subjectOf(at[1]);
        const list = each || (w ? [{ k: 'num', c: { w: { ...w, atk: 1 } }, n: 1 }] : at ? null : condsOf(m[1].replace(/^~ is /i, 'it is ')));
        if (!list) return [];
        conds.push(...list);
      }
      s = up(m[2]);
    }
    if (conds.length) r.if = conds;
    // ----- all of it
    if ((m = s.match(/^prevent all (?:combat )?damage that ~ would deal to (.+)$/i))) { const to = takersOf(m[1]); return to ? [{ ...r, to, by: { s: 's' } }] : []; }
    if ((m = s.match(/^prevent all (?:combat )?damage that would be dealt (.+)$/i))) {
      let x;
      const t = m[1];
      if ((x = t.match(/^to and dealt by (.+)$/i))) { const to = takersOf(x[1]), by = dealersOf(x[1]); return to && by ? [{ ...r, to }, { ...r, to: ['p', { s: 'a', any: [{}] }], ...by }] : []; }
      if ((x = t.match(/^by (.+)$/i))) { const by = dealersOf(x[1]); return by ? [{ ...r, to: ['p', { s: 'a', any: [{}] }], ...by }] : []; }
      if ((x = t.match(/^to (.+?)(?: by (.+))?$/i))) { const to = takersOf(x[1]), by = x[2] ? dealersOf(x[2]) : {}; return to && by ? [{ ...r, to, ...by }] : []; }
      return [];
    }
    // ----- a part of it
    m = s.match(/^If (.+?) would deal (?:combat )?damage to (.+?), prevent (?:(\d+|X|half|all but \d+) (?:of )?)?that damage(?:, rounded up)?(?:, where X is (.+))?$/i);
    const few = !m && s.match(/^If (.+?) would deal (\d+) or less damage to (.+?), prevent that damage$/i);
    if (!m && !few) return [];
    const [src, dst] = few ? [few[1], few[3]] : [m[1], m[2]];
    if (!few && !m[3]) return [];   // "prevent that damage" and nothing else is only read with an amount
    const by = /^a (?:source|creature)$/i.test(src.trim()) ? {} : dealersOf(src), to = takersOf(dst);
    if (!by || !to) return [];
    if (few) return [{ ...r, to, ...by, max: Number(few[2]) }];
    if (/^all but/i.test(m[3])) return [{ ...r, to, ...by, but: Number(m[3].match(/\d+/)[0]) }];
    if (/^half$/i.test(m[3])) return [{ ...r, to, ...by, n: 'half' }];
    if (m[3] === 'X') { const c = m[4] && countOf(m[4].replace(/^the number of /i, '')); return c && c.of !== 't' ? [{ ...r, to, ...by, n: 1, per: c }] : []; }
    return [{ ...r, to, ...by, n: Number(m[3]) }];
  }
  /* ---------- v45: losing the game ----------
       cl   its controller can't lose. lf: only not for having 0 or less life; op: its controller's opponents can't; h: the controller of the creature it is on;
            att: only while it is attached to a creature; if: conditions
       wl   "If you would lose the game, instead …": by hand
       lf   damage does not bring its controller's life below n (min: only from that much life on; cr: with a creature), or takes none at all (none; mon: as monarch) */
  function stayOf(line) {
    const s = unword(line);
    if (/^(?:Equipped|Enchanted) creature [^"]*"You can't lose the game(?: and your opponents can't win the game)?\."$/i.test(s)) return [{ k: 'cl', h: 1 }];
    if (/^If you would lose the game, instead /i.test(s)) return [{ k: 'wl' }];
    let m = s.match(/^(?:As long as you have (\d+) or more life, |(If you control a creature, ))?damage that would reduce your life total to less than (\d+) reduces it to (\d+) instead\.$/i);
    if (m && m[3] === m[4]) return [{ k: 'lf', n: Number(m[3]), ...(m[1] ? { min: Number(m[1]) } : {}), ...(m[2] ? { cr: 1 } : {}) }];
    if (/^As long as you're the monarch, damage doesn't cause you to lose life\.$/i.test(s)) return [{ k: 'lf', none: 1, mon: 1 }];
    m = s.match(/^As long as ([^,]+), (.+)$/i);
    const body = m ? up(m[2]) : s, att = !!m && /^~ is attached to a creature$/i.test(m[1]), cond = m && !att ? condsOf(m[1]) : [];
    if (!cond) return [];
    const more = { ...(att ? { att: 1 } : {}), ...(cond.length ? { if: cond } : {}) };
    if (/^You can't lose the game(?: and your opponents can't win the game)?\.$/i.test(body)) return [{ k: 'cl', ...more }];
    if (/^You (?:have no maximum hand size and )?don't lose the game for having 0 or less life\.$/i.test(body)) return [{ k: 'cl', lf: 1, ...more }];
    if (/^You can't win the game and your opponents can't lose the game\.$/i.test(body)) return [{ k: 'cl', op: 1, ...more }];
    return [];
  }
  /* ---------- v45: an effect with nothing to choose, which the app can carry out ----------
     { g: life you gain, l: life each opponent loses, m: life you lose, a: life each player loses, c: { n, w } +1/+1 counters on (w null: this card),
       t: { n, nm, p, h, tp } tokens (tp: tapped) }, or null when any part is something else. it: "it" is this card. */
  function actOf(text, it = false) {
    const t = text.trim().replace(/\.$/, '');
    if (/[."§]|\b(?:may|target|if|unless|choose|chosen|for each|where|X|up to|copy|instead|then|equal|that)\b/.test(t)) return null;
    const out = {};
    for (const part of t.split(/,? and (?=(?:you|each|create|put)\b)/i)) {
      let m;
      if ((m = part.match(/^(you gain|you lose|each opponent loses|each player loses) (\w+) life$/i))) {
        const n = numberOf(m[2]), key = { 'you gain': 'g', 'you lose': 'm', 'each opponent loses': 'l', 'each player loses': 'a' }[m[1].toLowerCase()];
        if (!n || key in out) return null;
        out[key] = n;
      } else if ((m = part.match(new RegExp(`^put (${COUNT}) \\+1\\/\\+1 counters? on (.+)$`, 'i')))) {
        const n = howFew(m[1]), who = m[2];
        const w = who === '~' || it && /^(?:it|him|her|them)$/i.test(who) ? null : /^(?:equipped|enchanted) creature$/i.test(who) || /^each .+ you control$/i.test(who) ? whoOf(who) : undefined;
        if (!n || out.c || w === undefined || w === null && who !== '~' && !it) return null;
        out.c = { n, w };
      } else if ((m = part.match(new RegExp(`^create (${COUNT}) (tapped )?(.+? tokens?)(?: with [a-z, ]+)?$`, 'i')))) {
        const n = howFew(m[1]), nm = tokenName(m[3]), size = m[3].match(/^(\d+)\/(\d+)/);
        if (!n || !nm || out.t || !/^(?:\d+\/\d+ )?(?:(?:white|blue|black|red|green|colorless|and|,) ?)*(?:[A-Z][\w'-]* )+(?:(?:artifact|enchantment|creature) )*tokens?$/.test(m[3])) return null;
        out.t = { n, nm, ...(size ? { p: size[1], h: size[2] } : {}), ...(m[2] ? { tp: 1 } : {}) };
      } else return null;
    }
    return Object.keys(out).length ? out : null;
  }
  /* v47: an effect that creates tokens and nothing the app cannot do. A token with an ability of its own in quotes (Eldrazi Skyspawner) is read without
     that: the card list has the real token. */
  function madeOf(text) {
    if (!/\bcreates?\b/i.test(text)) return null;
    const t = text.replace(/ and "[^"]*"\.?$/, '.').replace(/ (?:with|and) "[^"]*"\.?$/, '.').replace(/\. (?:It has|They have) "[^"]*"$/i, '.').replace(/(tokens?) with ([a-z, ]+?),? and "[^"]*"\.?$/i, '$1 with $2.');
    const a = actOf(t);
    return a?.t ? a : null;
  }
  /* ---------- v52: card types, given or replaced ----------
     "Nontoken artifacts you control are lands in addition to their other types" (Toph), "Nonbasic lands are Mountains", "Enchanted creature … is a Knight in
     addition to its other types". The grant gets tc (worked out by app.js typesNow):
       t: card types, b: subtypes, lg: legendary, ch: the type chosen for the card (c.ctype), ec: every creature type, bl: every basic land type, ld: every land type,
       no: a card type it does not have
       and how: ad: added; rc: its creature types are replaced; rl: its land types are, and its own abilities are lost; all: all card types and subtypes are.
     Colors are not read: they stay under Check by hand. */
  const SUBTYPES = {
    Land: "Cave Desert Forest Gate Island Lair Locus Mine Mountain Plains Planet Power-Plant Sphere Swamp Tower Town Urza's Cloud Omenpath".split(' '),
    Artifact: 'Attraction Blood Bobblehead Book Clue Communicator Contraption Equipment Food Fortification Gold Heartwood Incubator Infinity Junk Lander Map Mutagen Powerstone Spacecraft Stone Treasure Vehicle Vibranium'.split(' '),
    Enchantment: 'Aura Background Cartouche Case Class Curse Plan Quest Realm Role Room Rune Saga Shard Shrine'.split(' ') };
  const BASIC_LANDS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
  const LAND_TYPES = SUBTYPES.Land.slice(0, 17);
  /* What kind of subtype a word is: 'Land', 'Artifact', 'Enchantment', or a creature type. */
  const subtypeKind = w => Object.keys(SUBTYPES).find(k => SUBTYPES[k].includes(w)) || 'Creature';
  const oneOf = w => /^(Plains|Equipment)$/.test(w) ? w : /(Zomb|Faer|Pix)ies$/.test(w) ? w.slice(0, -1) : /ies$/.test(w) ? w.replace(/ies$/, 'y') : /ves$/.test(w) ? w.replace(/ves$/, 'f')
    : /(?:o|x|ch|sh)es$/.test(w) ? w.slice(0, -2) : /[^s]s$/.test(w) ? w.slice(0, -1) : w;
  /* "an Insect artifact creature with base power and toughness 0/1" → { tc, sb, mv, has: what follows "with", missed }. */
  function typesSaid(text, many) {
    let t = text.trim(), m, missed = false;
    const tc = {}, out = { tc };
    if ((m = t.match(/\s+in addition to (?:its|their|his|her) other (colors and )?(?:(?:creature|land|card) )?types$/i))) { tc.ad = 1; if (m[1]) missed = true; t = t.slice(0, m.index); }
    if ((m = t.match(/\s+that(?:'s| are|'re) still (?:an? )?(?:land|planeswalker|artifact|enchantment)s?$/i))) { tc.ad = 1; t = t.slice(0, m.index); }
    if ((m = t.match(/\s+with (.+)$/i))) {
      t = t.slice(0, m.index);
      let w = m[1], x;
      if ((x = w.match(/^(?:base )?power and (?:base )?toughness (\d+)\/(\d+)(?:,? and (?:with )?|, |$| (?=named ))/i))) { out.sb = [Number(x[1]), Number(x[2])]; w = w.slice(x[0].length); }
      else if ((x = w.match(/^(?:base )?power and (?:base )?toughness each equal to its mana value(?:,? and |$)/i))) { out.mv = 1; w = w.slice(x[0].length); }
      if (/^named /.test(w)) missed = true; else if (w) out.has = w;
    }
    t = t.replace(/^an? /i, '');
    if (/^(?:every|all) creature types?$/i.test(t)) { tc.ec = 1; tc.ad = 1; }
    else if (/^every basic land type$/i.test(t)) { tc.bl = 1; tc.ad = 1; }
    else if (/^every land type$/i.test(t)) { tc.ld = 1; tc.ad = 1; }
    else if (/^every nonbasic land type$/i.test(t)) { tc.b = LAND_TYPES.filter(x => !BASIC_LANDS.includes(x)); tc.ad = 1; }
    else if (/^the chosen (?:creature |land |basic land )?type$/i.test(t)) tc.ch = 1;
    else {
      for (;;) {
        if ((m = t.match(/^(\d+)\/(\d+)\s+/))) out.sb = [Number(m[1]), Number(m[2])];
        else if ((m = t.match(/^legendary\s+/i))) tc.lg = 1;
        else if ((m = t.match(/^(?:colorless|(?:white|blue|black|red|green)(?:(?:, and | and |, )(?:white|blue|black|red|green))*)\s+/i))) missed = true;
        else break;
        t = t.slice(m[0].length);
      }
      for (const word of t.split(/\s*,\s*(?:and\s+)?|\s+and\s+|\s+/).filter(Boolean)) {
        const noun = TYPE_NOUNS[word.toLowerCase().replace(/s$/, '')];
        if (noun) (tc.t ??= []).push(noun);
        else if (/^[A-Z][A-Za-z'-]+$/.test(word) && isSubtype(word)) (tc.b ??= []).push(many ? oneOf(word) : word);
        else return null;
      }
      if (!tc.t && !tc.b) return null;
    }
    return { ...out, missed };
  }
  /* A sentence that says what a card is, with whatever else it says. { rules: [{ w, …, tc }], missed } or null when it does not, or cannot be read. */
  function typedSentence(s, quotes, it) {
    const m = s.match(/^(.+?)(?:('s|'re) (?=an? |every |the chosen )| (?:also )?(?=(?:is|are|isn't|aren't|becomes?|gets?|has|have|loses?)\b))(.+)$/i);
    if (!m || /\buntil\b/i.test(s) || /^(?:The|He|She|That|This|Those|These|Target|Its|His|Her|Their|Both|If|When|Whenever)\b/.test(m[1])) return null;
    const rest = m[2] ? `is ${m[3]}` : m[3];
    let said = null, only = false, no = null, missed = false;
    const others = [], got = {};
    for (const part of rest.split(new RegExp(`\\s*,\\s*and\\s+(?=(?:(?:it|they)\\s+)?(?:isn't|aren't|${VERB})\\b)|\\s*,\\s*(?=(?:(?:it|they)\\s+)?(?:isn't|aren't|${VERB})\\b)|\\s+and\\s+(?=(?:(?:it|they)\\s+)?(?:isn't|aren't|${VERB})\\b)`, 'i'))) {
      const c = part.trim().replace(/^(?:it|they)\s+/i, '').replace(/^also\s+/i, '');
      let x;
      if ((x = c.match(/^(?:isn't|aren't) (?:an? )?(planeswalker|creature)s?$/i))) no = [TYPE_NOUNS[x[1].toLowerCase()]];
      else if ((x = c.match(/^(is|are|becomes?) (.+)$/i))) {
        if (/^(?:colorless|white|blue|black|red|green)(?:,? and (?:white|blue|black|red|green))*$/i.test(x[2])) { missed = true; continue; }
        if (said || !(said = typesSaid(x[2], x[1].toLowerCase() === 'are'))) return null;
      } else if ((x = c.match(/^loses? all (?:other )?(.+)$/i)) && x[1].split(/\s*,\s*(?:and\s+)?|\s+and\s+/).every(y => /^(?:other )?(?:card types|creature types|colors|abilities)$/i.test(y))) {
        if (/card types/i.test(x[1])) only = true;
        if (/abilities/i.test(x[1])) got.la = 1;
      } else if (/^(?:has|have) (?:base )?power and (?:base )?toughness each equal to its mana value$/i.test(c)) got.mv = 1;
      else others.push(c);
    }
    if (!said) return null;
    const { tc, sb, mv, has } = said;
    missed ||= said.missed;
    if (sb) got.sb = sb;
    if (mv) got.mv = 1;
    if (has) others.push(`has ${has}`);
    const e = others.length ? effectOf(others.join(' and '), quotes) : {};
    if (!e || e.missed) missed = true;
    delete e?.missed;
    if (e?.sb && !others.some(x => /base power/i.test(x))) delete e.sb;
    if (no) tc.no = no;
    // Who.
    let subj = m[1].trim().replace(/\s+and (?:[a-z]+ )?cards you own that aren't on the battlefield$/i, '');
    const host = subj.match(/^(?:equipped|enchanted) ([A-Za-z]+)$/i);
    const list = subj === '~' ? [{ s: 's' }] : /^(?:it|they)$/i.test(subj) ? [it] : host ? [host[1].toLowerCase() === 'creature' ? { s: 'h' } : { s: 'h', y: 1 }]
      : (/ you control and .+ you control$/i.test(subj) ? subj.split(/(?<= you control) and /i) : [subj]).map(subjectOf);
    if (list.some(w => !w || w.pt || w.kf || w.na)) return null;
    // Added, or instead of what?
    if (only) { delete tc.ad; tc.all = 1; }
    if (!tc.ad && !tc.all) {
      const kinds = new Set((tc.b || []).map(subtypeKind)), land = host?.[1].toLowerCase() === 'land' || list[0].t?.includes('Land') || (list[0].b || []).some(b => subtypeKind(oneOf(b)) === 'Land');
      if (!tc.t) {
        if (tc.ch ? land : kinds.size === 1 && kinds.has('Land')) tc.rl = 1;
        else if (tc.ch || kinds.size === 1 && kinds.has('Creature')) tc.rc = 1;
        else return null;
      } else if (tc.t.includes('Artifact') && tc.t.includes('Creature')) { if (kinds.has('Creature')) tc.rc = 1; else tc.ad = 1; }   // "becomes an artifact creature" keeps the other card types
      else tc.all = 1;
    }
    return { rules: list.map(w => ({ w, ...(e || {}), ...got, tc })), missed };
  }
  /* One sentence of an ongoing ability. True when all of it was understood. */
  function readSentence(sentence, quotes, add, who_ = null, once = false) {   // who_: what "it" is; once: something that happens, not something that goes on
    let s = sentence, conds = null, ift = null, it = who_;
    const m0 = s.match(/^As long as ([^,]+), (.+)$/i), m1 = s.match(/^(.+?) as long as ([^,]+)$/i), m2 = s.match(/^During (your turn|turns other than yours), (.+)$/i);
    if (m0 || m1 || m2) {
      ift = m0 ? m0[1] : m1 ? m1[2] : /^your/i.test(m2[1]) ? "it's your turn" : "it's not your turn";
      s = m0 ? m0[2] : m1 ? m1[1] : m2[2];
      conds = condsOf(ift);
      if (!conds) return false;
      it = /^(equipped|enchanted) (creature|permanent|artifact)/i.test(ift) ? { s: 'h', y: 1 } : { s: 's' };
      // "Each other creature you control gets +3/+3 as long as it's not attacking": "it" is each card that gets it (of: 't').
      const who = m1 && s.match(/^(.+?) (?:also )?(?:gets?|has|have|loses?) /i)?.[1].trim();
      if (who && who !== '~' && !/^it$/i.test(who) && /^it(?:'s| is)\b/i.test(ift)) {
        if (!conds.every(c => c.k === 'is' && c.of === 's')) return false;
        conds = conds.map(c => ({ ...c, of: 't' }));
      }
    }
    if (!conds && TRIGGER.test(s)) return false;
    const gy = !!conds?.some(c => c.k === 'gy');
    conds = conds?.filter(c => c.k !== 'gy') || [];
    const extra = { ...(conds.length ? { if: conds } : {}), ...(conds.length ? { ift } : {}), ...(gy ? { gy: 1 } : {}) };
    const typed = once ? null : typedSentence(s, quotes, it);
    if (typed) { typed.rules.forEach(r => add({ k: 'g', ...r, ...extra })); return !typed.missed; }
    if (who_) return false;
    // A card's own size, counted: Tarmogoyf, Lord of Extinction, Pack Rat.
    let m = s.match(/^~'s power and toughness are each equal to the number of ([a-z][a-z-]*) you control$/i);
    if (m && !conds.length) { add({ k: 'n', set: 1, t: m[1].toLowerCase(), s: 'y' }); return true; }
    m = s.match(/^~'s (power and toughness are each|power is|toughness is) equal to the number of (.+?)(?: plus (\w+))?(?: and its toughness is equal to that number(?: plus (\w+))?)?$/i);
    if (m && !conds.length) {
      const c = countOf(m[2]), plus = m[3] ? numberOf(m[3]) : 0, more = m[4] ? numberOf(m[4]) : 0;
      if (!c || plus === null || more === null) return false;
      const both = /^power and/i.test(m[1]), tough = / and its toughness is equal/i.test(s);
      add({ k: 'n', set: 1, c, ...(/^power/i.test(m[1]) ? { sp: plus } : {}), ...(both || /^tough/i.test(m[1]) ? { sh: plus } : tough ? { sh: more } : {}) });
      return true;
    }
    // A card's own bonus sized by a count: Rat Colony, Relentless Rats.
    m = s.match(/^~ gets ([+-]\d+)\/([+-]\d+) for each (other )?([a-z][a-z-]*) (you control|on the battlefield)$/i);
    if (m && !conds.length && (TYPE_NOUNS[m[4].toLowerCase()] || /^[A-Z]/.test(m[4]) || /^(permanent|token|creature)$/i.test(m[4]))) {
      add({ k: 'n', p: Number(m[1]), h: Number(m[2]), t: m[4].toLowerCase(), s: m[5].toLowerCase() === 'you control' ? 'y' : 'a', ...(m[3] ? { x: 1 } : {}) });
      return true;
    }
    m = s.match(/^~ gets ([+-]\d+)\/([+-]\d+) for each other creature (on the battlefield|you control) named ~$/i);
    if (m && !conds.length) { add({ k: 'n', p: Number(m[1]), h: Number(m[2]), nm: 1, x: 1, s: /you control/i.test(m[3]) ? 'y' : 'a' }); return true; }
    // "Enchanted creature is a blue Frog with base power and toughness 1/1 and loses all abilities": the size and the loss count, the rest is by hand.
    m = s.match(/^(equipped|enchanted) (?:creature|permanent) (?:(loses all (?:other )?abilities) and )?(?:is|becomes) (?:an? )?(.+?) with base power and toughness (\d+)\/(\d+)(.*)$/i);
    if (m && !HEDGE.test(m[3] + m[6])) {
      const has = m[6].match(/\bhas ([a-z ]+?)(?=,|$| and it)/i), kw = has && keywordList(has[1]);
      add({ k: 'g', w: { s: 'h' }, sb: [Number(m[4]), Number(m[5])], ...(m[2] || /loses all (?:other )?(?:card types, creature types, and )?abilities/i.test(m[6]) ? { la: 1 } : {}), ...(kw ? { kw } : {}), ...extra });
      return false;
    }
    m = s.match(/^(.+?) (?:also )?((?:gets?|has|have|loses?) .+)$/i);
    if (!m || !conds.length && TRIGGER.test(m[1])) return false;
    const e = effectOf(m[2], quotes);
    const w = e && whoOf(m[1], it);
    if (!w) return false;
    const { missed, ...parts } = e;
    add({ k: 'g', w, ...parts, ...extra });
    return !missed;
  }
  /* v48: a card that becomes a copy of something and keeps part of itself (Artisan of Forms, Cryptoplasm, Taskmaster). k 'bc':
     what can be picked: b on the battlefield (s: 'a' anybody's, 'y' yours, 'o' opponents'), gy in a graveyard ('a', 'y', 'o'), x in exile;
     ty: card types, any of them (none: every permanent), na: no Auras, tb: a creature type, ct: only with a counter on it.
     un: how long ('n' until your next turn, 'e' until end of turn; none: until the next copy).
     What it keeps: ab this ability (the rules of the same line get ka, see parseStatics), nm its name, lg legendary, su creature types,
     cr "a … creature" (ad: in addition to its other types, else instead of them), p / h its size, kw keywords.
     Only for these two kinds of cards; other copies are made by hand (app.js becomeDialog). */
  function becomesOf(line) {
    const s = line.replace(SELF_WORDS, '~');
    const m = s.match(/(?:\b(until your next turn|until end of turn), )?(?:~|\bit) becomes? a copy of ((?:(?! until (?:your next turn|end of turn)\b|, except |\.).)+)(?: (until your next turn|until end of turn))?(?:, except (.+))?/i);
    if (!m) return null;
    const till = m[1] || m[3], but = (m[4] || '').split(/\.(?:\s|"|$)/)[0], said = but.replace(/"[^"]*"?/g, '');
    const r = { k: 'bc' };
    if (till) r.un = /next turn/i.test(till) ? 'n' : 'e';
    if (/\bthis ability\b/i.test(said)) r.ab = 1;
    if (/\bname is ~/.test(said)) r.nm = 1;
    if (!r.ab && !(r.un === 'n' && r.nm)) return null;
    // What it can be a copy of.
    const what = m[2].replace(/^up to one /i, ''), low = what.toLowerCase(), all = s.toLowerCase();
    if (low.includes('graveyard')) { r.gy = low.includes('your graveyard') ? 'y' : 'a'; if (low.includes('on the battlefield')) r.b = 1; }
    else if (/\bcards?\b/.test(low)) {
      if (/\bexiled with\b/.test(all)) r.x = 1;
      else if (all.includes("opponent's graveyard")) r.gy = 'o';
      else { r.gy = 'a'; r.x = 1; }
    } else if (low.includes('sacrificed') || /^that creature\b/.test(low) && /\bdies\b/.test(all)) r.gy = 'a';
    else r.b = 1;
    const from = /^(?:it|that creature)$/.test(low) ? all.slice(0, m.index) : low;
    if (r.b) r.s = /\byou control\b/.test(low) ? 'y' : /\ban opponent controls\b/.test(from) ? 'o' : 'a';
    const types = ['Creature', 'Artifact', 'Enchantment', 'Land', 'Planeswalker'].filter(x => new RegExp(`\\b${x}\\b`, 'i').test(from));
    const tribe = what.match(/\btarget ([A-Z][a-z]+)\b/);
    if (tribe) { r.ty = ['Creature']; r.tb = tribe[1]; }
    else if (types.length) r.ty = types;
    else if (!/\bpermanent\b/.test(from)) r.ty = ['Creature'];
    if (/\bnon-aura\b/.test(from)) r.na = 1;
    if (/\bwith a counter on it\b/.test(low)) r.ct = 1;
    // What it keeps.
    const pt = said.match(/(?:'s|\bis) (?:an? )?(?:legendary )?(\d+)\/(\d+)\b/i), kw = KEYWORDS.filter(x => new RegExp(`\\b(?:has|and|,) ${x}\\b`, 'i').test(said));
    if (pt) { r.p = pt[1]; r.h = pt[2]; }
    if (kw.length) r.kw = kw;
    if (/\blegendary\b/i.test(said)) r.lg = 1;
    const cr = said.match(/(?:'s|\bis) an? (?:legendary )?(?:\d+\/\d+ )?((?:[A-Z][a-z]+ )+)creature\b/);
    if (cr) { r.cr = 1; r.su = cr[1].trim().split(' '); }
    if (/\bin addition to\b/i.test(said)) r.ad = 1;
    return r;
  }
  function parseStatics(text, name, fi) {
    if (!text) return [];
    const rules = [];
    const short = name.includes(',') ? name.split(',')[0] : null;
    text = text.replace(/’/g, "'").replace(/[“”]/g, '"').split(name).join('~');
    // Current Oracle wording says "this artifact" / "this creature" instead of the card's name. Quoted text keeps it (it may mean another permanent).
    text = text.split('"').map((seg, i) => i % 2 ? seg : seg.replace(SELF_WORDS, '~')).join('"');
    if (short) text = text.replace(new RegExp(`\\b${short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), '~');
    // Legends are often called by the first part of their name: "When Sharuum enters", "Whenever Rosie attacks".
    const words = name.split(/[ ,]+/);
    for (let n = words.length - 1; n > 0; n--) {
      const first = words.slice(0, n).join(' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (/^(The|A|An|Of)$/.test(first) || first.length < 3) continue;
      text = text.replace(new RegExp(`(^|\\n|— |\\. |, |\\b(?:When|Whenever|[Aa]s long as|and|or|[Ii]f) )${first}(?='s power|'s toughness| (?:enters?|entered|attacks?|dies|deals|gets|has|is|and|or|becomes|leaves|blocks|would)\\b)`, 'g'), '$1~');
    }
    const st = stationOf(text);
    if (st !== null) rules.push({ fi, k: 'st', n: st });
    let pickedType = false, level = 0, later = false;   // later: under "Level 2" of a Class; the app does not know which level it has
    const add = r => rules.push(level ? { ...r, th: level } : r);
    let open = null;   // the line being read, until we know whether it was understood
    const settle = () => {
      // A line with a reminder is already covered by Triggers.
      const got = open ? rules.slice(open.had) : [];
      if (got.some(r => r.k === 'bc' && r.ab)) got.forEach(r => { r.ka = 1; });   // "except it has this ability": this line stays with the copy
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
      const becomes = becomesOf(line);
      if (becomes) { add({ fi, ...becomes }); open.covered = true; }
      if (/^\{.*: Level \d+$/.test(line)) later = true;
      const entry = later || /^Solved — /.test(line) ? [] : arrivalOf(line);
      entry.forEach(r => add({ fi, ...r }));
      const ev = eventsOf(line);
      if (ev) {
        // Becoming the monarch is carried out (v44): no "enters" alert for it.
        // v45: life for fixed amounts, or +1/+1 counters on this card: it can be done by itself.
        // v47: named tokens too, always by itself, and with a requirement ("if you attacked this turn", nd). One that cannot be read is checked by hand (q).
        const said_ = unword(line).replace(/^(?:When|Whenever) [^,]+, /i, ''), self = ev.rules.length && ev.rules.every(r => r.self && !r.ws);
        const need = said_.match(/^if (.+?), (?=(?:create|you|each|put)\b)(.+)$/i), makes = need && madeOf(need[2]), nd = makes && needOf(need[1], { it: self ? 's' : null });
        const does = !need && (ev.full ? actOf(said_) : null) || !need && madeOf(said_), act = makes ? nd ? { act: makes, nd } : { q: 1 } : does && !does.c?.w ? { act: does } : {};
        // "enters or attacks" (Grave Titan): only the entering half. "enters untapped" stays an alert. ob: "one or more": once for all that come together.
        const part = !ev.full && /^[^,]+? enters?(?: the battlefield)? (?:or|and) /i.test(unword(line)), ob = act.act && /^(?:When|Whenever) one or more\b/i.test(unword(line)) ? { ob: 1 } : {};
        if (!entry.some(r => r.k === 'em')) ev.rules.forEach(r => add({ fi, ...r, ...(ev.full || part && r.e === 'e' ? { ...act, ...ob } : {}) }));
        open.covered = ev.full; open.missed = !ev.full;
      }
      const said = line.split('~').join(name), apply = applyOf(line);
      const combat = combatOf(line);
      if (combat.length) {
        combat.forEach(r => add({ fi, ...r, t: said, ...(apply ? { ap: apply } : {}) }));
        open.covered = true;
      }
      // Counters it enters with that could not be read are added by hand afterwards, so its power is not known when it enters.
      if (!entry.some(r => r.k === 'ew') && /^~ enters (?:the battlefield )?(?:tapped )?with .*\bcounters?\b/i.test(line)) add({ fi, k: 'ec' });
      if (/^([^."]*,\s*)?indestructible(\s*,[^."]*)?$/i.test(line) || /^~ (has|is) indestructible\.$/i.test(line)) {
        add({ fi, k: 'ind' });
        continue;
      }
      // Upkeep, draw step, main phase, combat and end step triggers, for reminders. "The next end step" is a one-off delayed trigger, so it is skipped.
      const steps = stepsOf(line), then_ = unword(line).match(/^At the beginning of [^,]+, (?:if [^,]+(?:, [^,]+)*?, (?=you\b|each\b|create\b|put\b))?(.+)$/i), act = then_ && actOf(then_[1], true);
      for (const x of steps.list) add({ fi, k: 'tr', t: x.t, o: x.t.map(() => x.o), tx: said, ...(x.nd ? { nd: x.nd } : {}), ...(x.nf ? { nf: 1 } : {}), ...(apply && x.t.includes('combat') ? { ap: apply } : {}), ...(act ? { act } : {}) });
      if (steps.none) open.covered = true;
      const stays = later ? [] : stayOf(line);
      if (stays.length) { stays.forEach(r => add({ fi, ...r })); open.covered = true; if (!/^(?:Equipped|Enchanted)\b/i.test(line)) continue; }
      const back = reflectOf(line), dd = damageOf(line);
      if (back) add({ fi, ...back, tx: said });
      if (dd) { add({ fi, ...dd }); continue; }
      // v47
      const cost = later ? null : costOf(line), gain = later ? null : gainOf(line), shield = later ? [] : shieldOf(line);
      if (cost) { add({ fi, ...cost }); continue; }
      if (gain) { add({ fi, ...gain }); continue; }
      if (shield.length) { shield.forEach(r => add({ fi, ...r })); continue; }
      if (entry.length) open.covered = true;
      if (entry.some(r => ['ea', 'xi', 'tt', 'cx', 'ai'].includes(r.k))) continue;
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
      // "As ~ enters, choose artifact, creature, enchantment, instant, or sorcery." (Cloud Key)
      const five = line.match(/^As ~ enters, choose ([a-z, ]+)\.$/i);
      if (five && !pickedType && five[1].split(/,\s*(?:or\s+)?|\s+or\s+/).every(x => CARD_NOUNS[x.trim()])) { pickedType = true; add({ fi, k: 'ct', ty: 'cd' }); continue; }
      // "As ~ enters, choose a creature type." plus what follows: a +N/+N bonus for the chosen type (possibly per counter on the card),
      // and a counter snapshot ("enters with a fellowship counter on it for each creature you control of the chosen type").
      if (/\bchoose an? (creature|card|basic land|land) type\b/i.test(line) || /\bof the chosen type\b/i.test(line)) {
        const ch = line.match(/(?:^|\.\s+)(?:As|When|Whenever) ~ enters[^.,]*,\s*choose an? (creature|card|basic land|land) type/i);
        if (ch && !pickedType) {
          pickedType = true;
          const rule = { fi, k: 'ct', ty: /^creature/i.test(ch[1]) ? 'cr' : /land/i.test(ch[1]) ? 'bl' : 'cd' };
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
          const e = effectOf(`${fl[4]} ${fl[5]}`);
          if (e && !e.missed && !e.per) add({ fi, k: 'cg', w, ...e });
        }
        continue;
      }
      // Ward handed to other permanents, quoted or not: Other creatures you control have "Ward—Pay 2 life."
      // Any ward cost; may come with +N/+N in the same sentence. Other quoted abilities are still ignored.
      const wd = line.match(/^(.+?)\s+(?:gets?\s+([+-]\d+)\/([+-]\d+)\s+and\s+)?(?:has|have)\s+["']?(Ward(?:\s*\{[^}]+\}(?:\s*\{[^}]+\})*|\s*[—-]\s*[^."']+?))\.?["']?\.?$/i);
      if (wd) {
        const who = wd[1].trim();
        if (!REJECT.test(who) && !/^(When|Whenever|At|If|As|You|Each player|Target)\b/.test(who)) {
          const w = whoOf(who);
          const cost = wd[4].replace(/^ward\s*[—-]?\s*/i, '').trim();
          if (w && cost) add({ fi, k: 'g', w, ...(wd[2] ? { p: Number(wd[2]), h: Number(wd[3]) } : {}),
            kw: [cost.startsWith('{') ? `Ward ${cost}` : `Ward—${up(cost)}`] });
        }
        continue;
      }
      // "As ~ enters, choose a color.": only kept when another line uses the chosen color (see the end).
      if (/^As ~ enters(?: the battlefield)?, choose a color\.?$/i.test(line)) { add({ fi, k: 'ct', ty: 'co' }); continue; }
      // Quoted abilities are set aside first, so their full stops and colons do not get in the way.
      const quotes = [];
      const plain = unword(line.replace(/\s*"([^"]*)"/g, (_, q) => ` §${quotes.push(q.trim().split('~').join(name)) - 1}`));
      const once = !!ev || !!steps.list.length || !!combat.length || /^[IVX]+(?:, ?[IVX]+)* — /.test(line);   // a trigger or a chapter
      if (/:/.test(plain.replace(/\{[^}]*\}/g, ''))) continue; // activated abilities are not understood
      for (let sentence of plain.split(/\.\s+/)) {
        sentence = sentence.replace(/\.$/, '').trim();
        if (!sentence) continue;
        if (!once) sentence = blockless(sentence);
        const free = sentence.match(/^~ has unblockable( and can't block)?$/i);
        if (free) { if (/^LEVEL \d/m.test(text)) open.missed = true; else add({ fi, k: 'ub' }); if (free[1]) open.missed = true; continue; }   // the card's own, always: like a printed keyword
        // A sentence that leaves no rule behind, or only part of one, on a line where others did.
        const before = rules.length, last = before > open.had ? rules[before - 1] : null;
        // "Enchanted land is a 4/4 Elemental creature with haste. It's still a land."
        if (last?.tc && /^(?:It's|They're) still (?:an? )?(?:land|artifact|enchantment|planeswalker)s?$/i.test(sentence)) { for (const r of rules.slice(open.had)) if (r.tc?.all) { delete r.tc.all; r.tc.ad = 1; } continue; }
        // "It's a Dragon in addition to its other types": the card the sentence before was about.
        const same = last?.k === 'g' && last.w.s === 'h' && /^(?:It's|They're) /i.test(sentence) ? last.w : null;
        if (!readSentence(sentence, quotes, r => add({ fi, ...r }), same, once) || rules.length === before) open.missed = true;
      }
    }
    settle();
    if (rules.some(r => r.k === 'ct' && r.ty === 'bl')) for (const r of rules) if (r.tc?.ch && r.tc.rc) { delete r.tc.rc; r.tc.rl = 1; }   // "This land is the chosen type"
    const usesColor = rules.some(r => r.w?.cc);
    return usesColor ? rules : rules.filter(r => r.ty !== 'co');
  }

  /* A sentence can start with a word that only looks like a creature type ("Multicolored creatures …"). The subtypes are known
     once every card has been read, so cards whose rules name something else are read again then. */
  let SEEN = null;
  const tribesIn = x => !x || typeof x !== 'object' ? [] : Object.entries(x).flatMap(([k, v]) => k === 'b' && Array.isArray(v) ? v : tribesIn(v));
  /* Printings the app never uses: art cards, Planechase and the like, memorabilia (gold border, oversized), Alchemy. */
  function skipped(c) {
    if (SKIP_LAYOUTS.includes(c.layout)) return true;
    const token = TOKEN_LAYOUTS.includes(c.layout);
    return !token && (c.set_type === 'memorabilia' || c.set_type === 'alchemy' || (c.digital && c.name.startsWith('A-')));
  }
  const oracleOf = c => c.oracle_id || c.card_faces?.[0]?.oracle_id || c.id;
  /* The faces of a printing with its printed names (pn) beside the real ones: what a card imported by that name shows. */
  const printedFaces = c => faces(c).map((f, i) => {
    const cf = c.card_faces?.[i], pn = cf?.flavor_name || cf?.printed_name || (faces(c).length === 1 || !c.card_faces ? c.flavor_name || c.printed_name : null);
    return pn && pn !== f.n ? { ...f, pn } : f;
  });
  const tokenLinks = c => (c.all_parts || []).filter(p => p.id !== c.id && (p.component === 'token' || /^(Token|Emblem)\b/.test(p.type_line || ''))).map(p => [p.id, p.name]);
  /* Which printing of a card the app shows: a normal paper one first, plain art, high resolution, the newest. Bigger is better. */
  const rank = c => [c.layout === 'reversible_card' ? 0 : 1, c.digital ? 0 : 1, c.oversized ? 0 : 1, isSpecial(c) ? 0 : 1,
    c.image_uris || c.card_faces?.[0]?.image_uris ? 1 : 0, c.highres_image ? 1 : 0, c.released_at || ''];
  const better = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i]; return false; };
  function slim(c) {
    if (skipped(c)) return null;
    const token = TOKEN_LAYOUTS.includes(c.layout);
    const fs = faces(c);
    // Texts to read, one per printed face that has its own picture.
    const one = !!(c.image_uris || !c.card_faces?.[0]?.image_uris);   // one picture, so one block of text
    const sources = one
      ? [[c.oracle_text ?? c.card_faces?.[0]?.oracle_text, c.card_faces?.[0]?.name ?? c.name]]
      : c.card_faces.map(f => [f.oracle_text, f.name]);
    const r = sources.flatMap(([text, name], i) => parseStatics(text, name, i));
    SEEN?.(c.type_line || '', r, () => sources.flatMap(([text, name], i) => parseStatics(text, name, i)));
    const alltext = (c.oracle_text || '') + (c.card_faces || []).map(f => f.oracle_text || '').join(' ');
    return {
      id: c.id, o: oracleOf(c), n: c.name, k: token ? 1 : 0,
      f: fs,
      // Tokens and emblems this card can make, as [id, name].
      tk: token ? [] : tokenLinks(c),
      x: token ? (c.oracle_text || c.card_faces?.[0]?.oracle_text || '').slice(0, c.layout === 'emblem' ? 200 : 90) : '',
      ...(r.length ? { r } : {}),
      ...(sources.every(([text]) => !(text || '').replace(/\([^)]*\)/g, '').trim()) ? { na: 1 } : {}),   // no abilities
      ...(c.keywords?.length ? { kw: c.keywords.map(k => k.toLowerCase()) } : {}),
      ...((c.keywords || []).includes('Changeling') || /(?:^|\n|\()(?:this card|this creature|~) is every creature type/i.test(alltext.split(c.name).join('~')) ? { cl: 1 } : {}),
      ot: one ? [c.oracle_text ?? (c.card_faces || []).map(f => `${f.name}\n${f.oracle_text || ''}`.trim()).join('\n\n')] : c.card_faces.map(f => f.oracle_text || ''),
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
    const out = [], found = new Set(), later = [];
    // A file with every printing (Default Cards) gives one record per card; the other printings add their printed names
    // and, for tokens, their ids. A file with one printing per card (Oracle Cards) gives the same records.
    const seen = new Map(), names = new Map(), tid = new Map();
    let buf = '', count = 0, again = null;
    KNOWN = null;
    SEEN = (types, rules, reread) => {
      for (const half of types.split('//')) (half.split('—')[1] || '').toLowerCase().trim().split(/\s+/).forEach(w => w && found.add(w));
      again = tribesIn(rules).length ? reread : null;
    };
    const take = line => {
      line = line.trim().replace(/,$/, '');
      if (!line || line === '[' || line === ']') return;
      again = null;
      const c = JSON.parse(line);
      if (++count % 2000 === 0) onProgress(`Reading cards… ${count.toLocaleString()}`);
      if (skipped(c)) return;
      const o = oracleOf(c), have = seen.get(o);
      for (const x of [c, ...(c.card_faces || [])]) for (const nm of [x.flavor_name, x.printed_name])
        if (nm && nm !== x.name && !names.has(nm)) names.set(nm, [o, printedFaces(c)]);
      if (TOKEN_LAYOUTS.includes(c.layout)) tid.set(c.id, o);
      if (!have) {
        const s = slim(c);
        if (!s) return;
        out.push(s); seen.set(o, { s, r: rank(c) });
        if (again) later.push([s, again]);
        return;
      }
      // Another printing of a card already read: the rules are the same, only the picture may be better.
      const r = rank(c);
      // A two-sided "reversible" printing was read first: read the card again from a normal one, since its faces differ.
      if (!have.r[0] && r[0]) {
        const s = slim(c);
        if (!s) return;
        for (const k of Object.keys(have.s)) delete have.s[k];
        Object.assign(have.s, s); have.r = r;
        const at = later.findIndex(x => x[0] === have.s);
        if (at >= 0) later.splice(at, 1);
        if (again) later.push([have.s, again]);
        return;
      }
      const f = r[0] && better(r, have.r) ? faces(c) : null;
      if (!f || f.length !== have.s.f.length) return;
      Object.assign(have.s, { id: c.id, f, s: isSpecial(c) ? 1 : 0, ...(have.s.k ? {} : { tk: tokenLinks(c) }) });
      have.r = r;
    };
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        const lines = buf.split('\n');
        buf = lines.pop();
        lines.forEach(take);
      }
      take(buf);
      // Only for a full list: a file with a few cards does not name every subtype.
      if (out.length > 5000) {
        KNOWN = found;
        for (const [s, reread] of later) {
          if (tribesIn(s.r).every(isSubtype)) continue;
          const r = reread();
          if (r.length) s.r = r; else delete s.r;
        }
      }
    } finally { SEEN = null; KNOWN = null; }
    if (!out.length) throw new Error('No cards were found in that file.');
    // Token printings other than the one kept, so a card's token links find them without asking Scryfall.
    const kept = new Set(out.map(x => x.id));
    out.alias = { names: [...names].map(([n, [o, f]]) => [n, o, f]), tid: [...tid].filter(([id]) => !kept.has(id)) };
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
      s.put(list.alias || { names: [], tid: [] }, 'alias');
      return s.put({ stamp, parts, schema: SCHEMA }, 'meta');
    });
    onProgress('Preparing search…');
    await pause();
    use(list, stamp, SCHEMA, list.alias);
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
      const meta = await ask({ url: `${API}/bulk-data`, what: 'Card data', urgent: true, limit: timing.network });
      // Default Cards has every printing, so names printed on other printings are known too. Oracle Cards if it is missing.
      const entry = meta.data.find(d => d.type === 'default_cards') || meta.data.find(d => d.type === 'oracle_cards');
      const found = entry && (entry.jsonl_download_uri || entry.download_uri);
      if (!found) throw new Error('Scryfall did not list the Default Cards file.');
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
        use(list, meta.stamp, meta.schema || 1, await kv('readonly', s => s.get('alias')));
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
  let typeCache = null, nameMap = null, aliasIdx = null;
  let cardIdx = [], entryOf = new Map(), tokenIdx = [], emblemIdx = [], cardVocab = [], tokenVocab = [], emblemVocab = [];
  const isEmblem = c => /^Emblem\b/.test(c.f?.[0]?.t || '');
  function use(list, stamp, version = 1, alias = null) {
    updated = stamp; schema = version; typeCache = null; nameMap = null; aliasIdx = null;
    aliases = alias || { names: [], tid: [] };
    cards = list.filter(c => !c.k);
    tokens = list.filter(c => c.k);
    byOracle = new Map(cards.map(c => [c.o, c]));
    tokenById = new Map(tokens.map(c => [c.id, c]));
    infoBy = new Map([...tokens, ...cards].map(c => [c.o, c]));
    for (const [id, o] of aliases.tid) { const t = infoBy.get(o); if (t?.k && !tokenById.has(id)) tokenById.set(id, t); }
    ruleBy = new Map(list.filter(c => c.r).map(c => [c.o, c.r]));
    const emblems = tokens.filter(isEmblem);
    cardIdx = index(cards); entryOf = new Map(cardIdx.map(e => [e.card, e])); tokenIdx = index(tokens.filter(c => !isEmblem(c))); emblemIdx = index(emblems);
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

  const via = new Map();   // card → the printed name the last search found it by
  function search(query, wantTokens, limit = 25, filters = null) {
    const q = norm(query);
    const emblem = wantTokens === 'emblem';
    let idx = emblem ? emblemIdx : wantTokens ? tokenIdx : cardIdx;
    const on = filtering(filters);
    via.clear();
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
    // A name printed on another printing: "Shadowbringers" finds Dovin's Veto, just after the cards whose own name matches.
    via.clear();
    if (!wantTokens) {
      const byCard = new Map([...found].map(([e, sc]) => [e.card, e]));
      for (const a of aliasIndex().values()) {
        let score = null;
        if (a.key === q) score = 0.5;
        else if (a.key.startsWith(q)) score = 1.5;
        else if (qw.every(t => a.words.some(w => w.startsWith(t)))) score = 2.5;
        if (score === null || on && !passes(a.card, filters)) continue;
        const e = byCard.get(a.card) || entryOf.get(a.card);
        if (!e || found.has(e) && found.get(e) <= score) continue;
        found.set(e, score); byCard.set(a.card, e); via.set(a.card, a.via);
      }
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

  /* ---------- asking Scryfall ----------
     Every call to api.scryfall.com waits in one line, about one a second (Scryfall allows two searches a second). What the person
     tapped for (`urgent`) goes ahead of art the app looks up on its own. Pictures come from another server without a limit. */
  const GAP = 1000, HOLD = 30000, TRAFFIC = 'battlefield-scryfall-v1', MAX_SLOW = 200;
  timing.gap = GAP; timing.hold = HOLD;
  const line = [];
  let asking = false, holdUntil = 0;
  const readTraffic = () => { try { const t = JSON.parse(localStorage.getItem(TRAFFIC)); if (Array.isArray(t?.log)) return t; } catch {} return { n: 0, since: Date.now(), log: [] }; };
  const writeTraffic = t => { try { localStorage.setItem(TRAFFIC, JSON.stringify(t)); } catch {} };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const waiting = () => Math.ceil((holdUntil - Date.now()) / 1000);
  const waitError = () => Object.assign(new Error(`Scryfall asked the app to slow down. Try again in ${waiting()} seconds.`), { wait: waiting() });
  function slowDown(job, sure, seconds = 0) {
    holdUntil = Date.now() + Math.max(timing.hold, Math.min(seconds, 300) * 1000);
    const t = readTraffic();
    t.log = [{ t: Date.now(), what: job.what, name: job.name || '', sure }, ...t.log].slice(0, MAX_SLOW);
    writeTraffic(t);
    if (sure) document.dispatchEvent(new CustomEvent('scryfall-slow'));
    // Nobody should sit and wait for these: they are told when to try again.
    for (let i = line.length - 1; i >= 0; i--) if (line[i].urgent) line.splice(i, 1)[0].reject(waitError());
  }
  /* job: { url, what, name, urgent, options, limit (ms) }. Gives the answer as data; a card Scryfall does not know gives { data: [], missing: true }. */
  function ask(job) {
    if (job.urgent && waiting() > 0) return Promise.reject(waitError());
    return new Promise((resolve, reject) => {
      const item = { ...job, resolve, reject, tries: 0 }, at = job.urgent ? line.findIndex(x => !x.urgent) : -1;
      line.splice(at < 0 ? line.length : at, 0, item);
      if (!asking) work();
    });
  }
  async function work() {
    asking = true;
    while (line.length) {
      if (waiting() > 0) { await sleep(Math.min(1000, holdUntil - Date.now())); continue; }
      const job = line.shift(), began = Date.now();
      const t = readTraffic(); t.n++; writeTraffic(t);
      try {
        const limit = job.limit || 12000;
        const res = await fetch(job.url, { ...job.options, headers: { Accept: 'application/json', ...job.options?.headers }, signal: AbortSignal.timeout(limit) });
        if (res.status === 429) {
          slowDown(job, true, Number(res.headers.get('Retry-After')) || 0);
          if (job.urgent || ++job.tries > 2) job.reject(waitError()); else line.unshift(job);
        } else if (res.status === 404) job.resolve({ data: [], missing: true });
        else if (!res.ok) job.reject(new Error(`Scryfall answered ${res.status}.`));
        else job.resolve(await res.json());
      } catch (e) {
        // A refusal the browser may not show to the app looks like this too. Offline there is nothing to wait for.
        if (e.name === 'TypeError' && navigator.onLine) slowDown(job, false);
        job.reject(e.name === 'TimeoutError' ? new Error(`No data arrived for ${Math.round((job.limit || 12000) / 1000)} seconds.`) : e);
      }
      if (navigator.onLine) await sleep(Math.max(0, timing.gap - (Date.now() - began)));
    }
    asking = false;
  }

  /* ---------- lookups kept on the device ----------
     Rulings, printings, tokens and "this card has no normal picture". In a database of their own: a card data update leaves them alone. */
  const DAY = 86400000, KEEP = { rulings: 30 * DAY, printings: 7 * DAY, plain: 30 * DAY, tokens: Infinity };
  async function saved(mode, fn) {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('battlefield-lookups', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    try {
      return await new Promise((res, rej) => {
        const t = db.transaction('kv', mode), out = fn(t.objectStore('kv'));
        t.oncomplete = () => res(out?.result); t.onabort = t.onerror = () => rej(t.error);
      });
    } finally { db.close(); }
  }
  const recall = key => saved('readonly', s => s.get(key)).catch(() => undefined);
  const keep = (key, v, more = {}) => saved('readwrite', s => s.put({ t: Date.now(), v, ...more }, key)).catch(() => {});
  /* The saved answer while it is fresh; otherwise a new one; if that fails, the saved one however old. */
  async function remember(kind, key, look) {
    const id = `${kind}:${key}`, old = await recall(id);
    if (old && Date.now() - old.t < KEEP[kind]) return old.v;
    try {
      const { v, store = true } = await look();
      if (store) keep(id, v);
      return v;
    } catch (e) { if (old) return old.v; throw e; }
  }
  const nameOf = oracle => infoBy.get(oracle)?.n || '';
  const printsUrl = oracle => `${API}/cards/search?order=released&dir=desc&unique=prints&include_extras=true&q=${encodeURIComponent(`oracleid:${oracle} lang:en`)}`;

  /* ---------- plain printing lookup, only for cards whose listed printing is special art ---------- */
  const printCache = new Map();
  function plainPrinting(card) {
    if (!card.s) return Promise.resolve(null);
    if (printCache.has(card.o)) return printCache.get(card.o);
    const job = remember('plain', card.o, async () => {
      const answer = await ask({ url: printsUrl(card.o), what: 'Art', name: card.n });
      const good = (answer.data || []).filter(c => !isSpecial(c) && c.set_type !== 'memorabilia' && (c.image_uris || c.card_faces?.[0]?.image_uris));
      const best = good.find(c => !c.digital && c.highres_image !== false) || good.find(c => !c.digital) || good[0];
      return { v: best ? faces(best) : null, store: !answer.missing };
    }).catch(() => { printCache.delete(card.o); return null; });
    printCache.set(card.o, job);
    return job;
  }

  /* ---------- names, text, rulings and printings ---------- */
  /* A card by its exact name, capitals and accents aside. Either half of a two-part name will do. */
  function byName(name) {
    if (!nameMap) {
      nameMap = new Map();
      const add = (key, c) => { if (key && !nameMap.has(key)) nameMap.set(key, c); };
      for (const c of cards) add(norm(c.n), c);
      // The first half before the second, so "Fire" is Fire // Ice.
      for (const c of cards) add(norm(c.n.split('//')[0]), c);
      for (const c of cards) { c.n.split('//').forEach(half => add(norm(half), c)); c.f.forEach(f => add(norm(f.n), c)); }
    }
    const key = norm(name);
    return nameMap.get(key) || printedAs(key) || byOracle.get(handNames()[key]?.o) || null;
  }
  /* Names printed on other printings (from the card file), as search entries. Only cards, not tokens. */
  function aliasIndex() {
    if (aliasIdx) return aliasIdx;
    const map = new Map();
    for (const [n, o, f] of aliases.names) {
      const key = norm(n), card = byOracle.get(o);
      if (card && key && !map.has(key)) map.set(key, { card, key, squash: key.replace(/ /g, ''), words: key.split(' '), via: n, f });
    }
    return (aliasIdx = map);
  }
  const printedAs = key => aliasIndex().get(key)?.card || null;
  /* A name printed on another printing (not a card's own name): { o, pn, f } with that printing's faces, or null. */
  function printedOf(name) {
    const key = norm(name);
    if (!nameMap) byName('');
    if (!key || nameMap.has(key)) return null;
    const a = aliasIndex().get(key);
    return a?.f ? { o: a.card.o, pn: a.via, f: a.f } : null;
  }
  /* Names matched by hand in a deck list, kept on this device: { key: { n: name as written, o, t } }. */
  const HAND = 'battlefield-aliases-v1';
  function handNames() { try { const v = JSON.parse(localStorage.getItem(HAND)); return v && typeof v === 'object' ? v : {}; } catch { return {}; } }
  function matchName(name, o) {
    const key = norm(name);
    if (!key) return;
    const all = handNames();
    all[key] = { n: name, o, t: Date.now() };
    try { localStorage.setItem(HAND, JSON.stringify(all)); } catch {}
  }
  function forgetName(key) {
    const all = handNames();
    delete all[key];
    try { localStorage.setItem(HAND, JSON.stringify(all)); } catch {}
  }
  const matchedNames = () => Object.entries(handNames()).map(([key, x]) => ({ key, n: x.n, o: x.o, card: byOracle.get(x.o)?.n || '' }))
    .sort((a, b) => a.n.localeCompare(b.n));
  const textOf = (oracle, faceIndex = 0) => { const t = infoBy.get(oracle)?.ot; return t ? t[faceIndex] ?? t[0] ?? '' : null; };
  const rulingCache = new Map();
  async function rulings(oracle) {
    if (rulingCache.has(oracle)) return rulingCache.get(oracle);
    const id = infoBy.get(oracle)?.id;
    if (!id) return [];
    const list = await remember('rulings', oracle, async () => {
      const answer = await ask({ url: `${API}/cards/${id}/rulings`, what: 'Rulings', name: nameOf(oracle), urgent: true });
      return { v: (answer.data || []).map(r => ({ d: r.published_at, t: r.comment })), store: !answer.missing };
    });
    rulingCache.set(oracle, list);
    return list;
  }
  /* Every English printing, newest first, a page at a time. */
  function printings(oracle, next = null) {
    const url = next || printsUrl(oracle);
    return remember('printings', url, async () => {
      const page = await ask({ url, what: 'Printings', name: nameOf(oracle), urgent: true });
      const list = (page.data || []).filter(c => c.image_uris || c.card_faces?.[0]?.image_uris)
        .map(c => ({ id: c.id, set: c.set_name, code: (c.set || '').toUpperCase(), no: c.collector_number, year: (c.released_at || '').slice(0, 4), f: faces(c) }));
      return { v: { list, next: page.has_more ? page.next_page : null }, store: !page.missing };
    });
  }

  /* ---------- tokens made by a card ---------- */
  const makesTokens = oracle => !!byOracle.get(oracle)?.tk?.length;
  /* The same list at once, when every token was looked up before in this session; else null (v47). */
  function tokensNow(oracle) {
    const links = byOracle.get(oracle)?.tk || [];
    return links.every(([id]) => tokenById.has(id)) ? [...new Map(links.map(([id]) => [tokenById.get(id).o, tokenById.get(id)])).values()] : null;
  }
  async function tokensFor(oracle) {
    const links = byOracle.get(oracle)?.tk || [];
    // Looked up before on this device. A newer rules reader asks again.
    await Promise.all(links.filter(([id]) => !tokenById.has(id)).map(async ([id]) => { const old = await recall(`tokens:${id}`); if (old?.schema === SCHEMA) tokenById.set(id, old.v); }));
    const missing = links.filter(([id]) => !tokenById.has(id));
    let approximate = false;
    // The saved list holds one printing of each token, so others are looked up once on Scryfall.
    if (missing.length) {
      try {
        const answer = await ask({ url: `${API}/cards/collection`, what: 'Tokens', name: nameOf(oracle), urgent: true, limit: 8000,
          options: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifiers: missing.slice(0, 75).map(([id]) => ({ id })) }) } });
        for (const raw of answer.data || []) {
          const found = slim(raw);
          if (!found) continue;
          tokenById.set(raw.id, { ...found, k: 1 });
          keep(`tokens:${raw.id}`, { ...found, k: 1 }, { schema: SCHEMA });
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

  return { subtypeKind, LAND_TYPES, BASIC_LANDS, load, download, importFile, search, viaName: card => via.get(card) || null, matchName, forgetName, matchedNames, printedOf,
    get printedNames() { return aliases.names.length; }, creatureTypes, tokensNow, plainPrinting, filtering, timing, makesTokens, tokensFor, info, rulesFor, parseStatics, byName, textOf, rulings, printings,
    traffic: readTraffic, clearTraffic: () => { try { localStorage.removeItem(TRAFFIC); } catch {} },
    get hasText() { return cards.length > 0 && schema >= 14; },
    get hasRules() { return cards.length > 0 && schema >= MIN_RULES; },
    get hasLoyalty() { return cards.length > 0 && schema >= 4; },
    get schemaNow() { return schema; },
    get current() { return cards.length > 0 && schema >= SCHEMA; },
    get hasLinks() { return cards.length > 0 && cards[0].tk !== undefined; },
    get hasValues() { return cards.length > 0 && cards[0].m !== undefined; },
    get ready() { return cards.length > 0; }, get updated() { return updated; },
    get counts() { return { cards: cards.length, tokens: tokens.length }; } };
})();
