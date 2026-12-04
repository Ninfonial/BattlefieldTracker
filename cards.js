/* Card database: download, store on device, fuzzy search, preferred printing. */
'use strict';
const CardDB = (() => {
  const API = 'https://api.scryfall.com';
  const TOKEN_LAYOUTS = ['token', 'double_faced_token', 'emblem'];
  const SKIP_LAYOUTS = ['art_series', 'vanguard', 'scheme', 'planar'];
  let cards = [], tokens = [], updated = null;

  /* ---------- storage ---------- */
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('battlefield', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function kv(mode, fn) {
    const db = await idb();
    return new Promise((res, rej) => {
      const t = db.transaction('kv', mode);
      const req = fn(t.objectStore('kv'));
      t.oncomplete = () => { db.close(); res(req.result); };
      t.onerror = t.onabort = () => { db.close(); rej(t.error); };
    });
  }

  /* ---------- slimming a Scryfall card ---------- */
  const isSpecial = c => !!(c.full_art || c.textless || c.promo || c.flavor_name ||
    c.border_color === 'borderless' || c.border_color === 'gold' ||
    (c.frame_effects || []).some(e => ['showcase', 'extendedart', 'inverted'].includes(e)) ||
    (c.lang && c.lang !== 'en'));

  function faces(c) {
    const src = c.card_faces || [];
    if (c.image_uris || !src.length || !src[0].image_uris) {
      const f = src[0] || {};
      const img = c.image_uris || {};
      return [{ n: c.name, t: c.type_line || f.type_line || '', img: img.normal || '', big: img.large || img.normal || '',
        p: c.power ?? f.power ?? null, h: c.toughness ?? f.toughness ?? null }];
    }
    return src.map(f => ({ n: f.name, t: f.type_line || '', img: f.image_uris?.normal || '', big: f.image_uris?.large || f.image_uris?.normal || '',
      p: f.power ?? null, h: f.toughness ?? null }));
  }

  function slim(c) {
    if (SKIP_LAYOUTS.includes(c.layout)) return null;
    const token = TOKEN_LAYOUTS.includes(c.layout);
    if (!token && c.set_type === 'memorabilia') return null;
    if (!token && (c.set_type === 'alchemy' || (c.digital && c.name.startsWith('A-')))) return null;
    const fs = faces(c);
    return {
      id: c.id, o: c.oracle_id || c.card_faces?.[0]?.oracle_id || c.id, n: c.name, k: token ? 1 : 0,
      f: fs,
      x: token ? (c.oracle_text || c.card_faces?.[0]?.oracle_text || '').slice(0, 90) : '',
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

  async function save(list) {
    const stamp = new Date().toISOString();
    await kv('readwrite', s => s.put({ list, stamp }, 'cards'));
    use(list, stamp);
    navigator.storage?.persist?.();
  }

  async function download(onProgress) {
    onProgress('Contacting Scryfall…');
    const meta = await fetch(`${API}/bulk-data`, { headers: { Accept: 'application/json' } });
    if (!meta.ok) throw new Error(`Scryfall answered ${meta.status}.`);
    const entry = (await meta.json()).data.find(d => d.type === 'oracle_cards');
    const url = entry && (entry.jsonl_download_uri || entry.download_uri);
    if (!url) throw new Error('Scryfall did not list the Oracle Cards file.');
    onProgress('Downloading the card list. Keep this screen open…');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Download failed (${res.status}).`);
    await save(await parseStream(res.body, onProgress));
  }

  async function importFile(file, onProgress) {
    await save(await parseStream(file.stream(), onProgress));
  }

  async function load() {
    const rec = await kv('readonly', s => s.get('cards')).catch(() => null);
    if (rec) use(rec.list, rec.stamp);
    return !!rec;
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
  let cardIdx = [], tokenIdx = [], cardVocab = [], tokenVocab = [];
  function use(list, stamp) {
    updated = stamp;
    cards = list.filter(c => !c.k);
    tokens = list.filter(c => c.k);
    cardIdx = index(cards); tokenIdx = index(tokens);
    cardVocab = [...new Set(cardIdx.flatMap(e => e.words))];
    tokenVocab = [...new Set(tokenIdx.flatMap(e => e.words))];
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

  /* filters: { type, subtype, mv: '' | '0'..'6' | '7+', colors: ['W','C',…], multi } */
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
    if (f.colors?.length && !f.colors.some(k => k === 'C' ? !card.c : card.c.includes(k))) return false;
    return true;
  }

  function search(query, wantTokens, limit = 25, filters = null) {
    const q = norm(query);
    let idx = wantTokens ? tokenIdx : cardIdx;
    const on = filtering(filters);
    if (!q && !on) return [];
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
      const vocab = wantTokens ? tokenVocab : cardVocab;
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

  return { load, download, importFile, search, plainPrinting, filtering,
    get hasValues() { return cards.length > 0 && cards[0].m !== undefined; },
    get ready() { return cards.length > 0; }, get updated() { return updated; },
    get counts() { return { cards: cards.length, tokens: tokens.length }; } };
})();
