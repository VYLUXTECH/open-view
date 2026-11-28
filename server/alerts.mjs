// OPEN-VIEW alert server
// Polls Binance spot prices, evaluates price-cross alerts, fires webhooks.
// Run: npm run server  (port 8787)
import fastify from 'fastify';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { runScript } from '../src/scripting.ts';

const DB = new URL('./alerts.json', import.meta.url).pathname;
const app = fastify({ logger: false });

let alerts = existsSync(DB) ? JSON.parse(readFileSync(DB, 'utf8')) : [];
// alert: { id, symbol, dir: 'above'|'below', level, webhook, created, lastSide, lastFired }

const save = () => writeFileSync(DB, JSON.stringify(alerts, null, 2));

app.get('/api/alerts', async () => alerts);
app.get('/api/prices', async () => {
  const symbols = [...new Set(alerts.map(a => a.symbol))];
  const out = {};
  await Promise.all(symbols.map(async s => {
    try {
      const r = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${s}`);
      if (r.ok) out[s] = Number((await r.json()).price);
    } catch { /* offline */ }
  }));
  return out;
});

// ---- news feed: Yahoo Finance RSS (stocks) / Google News RSS (crypto & fallback) ----
function parseRss(xml, max = 25) {
  const items = [];
  const blocks = xml.split('<item>').slice(1, max + 1);
  for (const b of blocks) {
    const pick = (tag) => {
      const m = b.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
      if (!m) return '';
      return m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '').trim();
    };
    const title = pick('title');
    const link = (b.match(/<link[^>]*>([\s\S]*?)<\/link>/) || [])[1] || '';
    const date = pick('pubDate');
    if (title) items.push({ title, link: link.trim(), date });
  }
  return items;
}

const newsCache = new Map(); // symbol -> {ts, items}
app.get('/api/news', async (req, reply) => {
  const symbol = String((req.query || {}).symbol || "").toUpperCase();
  if (!symbol) return reply.code(400).send({ error: 'symbol required' });
  const c = newsCache.get(symbol);
  if (c && Date.now() - c.ts < 300000) return c.items;
  const isCrypto = /(USDT|USDC|FDUSD|TUSD)$/.test(symbol);
  const base = isCrypto ? symbol.replace(/(USDT|USDC|FDUSD|TUSD)$/, '') : symbol.replace(/=X$/, '');
  const NAMES = { BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana', XRP: 'ripple', BNB: 'binance coin', DOGE: 'dogecoin', ADA: 'cardano' };
  const url = isCrypto
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(NAMES[base] || base)}+crypto&hl=en-US&gl=US&ceid=US:en`
    : `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(symbol)}&region=US&lang=en-US`;
  try {
    const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (OPEN-VIEW)' } });
    if (!r.ok) return reply.code(502).send({ error: `feed ${r.status}` });
    const items = parseRss(await r.text());
    newsCache.set(symbol, { ts: Date.now(), items });
    return items;
  } catch (e) {
    return reply.code(502).send({ error: e.message });
  }
});

// ---- economic calendar: ForexFactory weekly JSON, cached 1h ----
let calCache = null; // {ts, events}
app.get('/api/calendar', async () => {
  if (calCache && Date.now() - calCache.ts < 3600000) return calCache.events;
  const r = await fetch('https://nfs.faireconomy.media/ff_calendar_thisweek.json', { headers: { 'user-agent': 'Mozilla/5.0 (OPEN-VIEW)' } });
  if (!r.ok) return [];
  const events = await r.json();
  events.sort((a, b) => new Date(a.date) - new Date(b.date));
  calCache = { ts: Date.now(), events };
  return events;
});

// ---- OTScript market-wide scan: run one script across top pairs ----
const klineCache = new Map(); // key sym:interval -> {ts, bars}
async function getKlines(symbol, interval, limit = 500) {
  const key = `${symbol}:${interval}`;
  const c = klineCache.get(key);
  if (c && Date.now() - c.ts < 60000) return c.bars;
  const r = await fetch(`https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`);
  if (!r.ok) throw new Error(`binance ${r.status}`);
  const raw = await r.json();
  const bars = raw.map(k => ({ time: Number(k[0]) / 1000, open: Number(k[1]), high: Number(k[2]), low: Number(k[3]), close: Number(k[4]), volume: Number(k[5]) }));
  klineCache.set(key, { ts: Date.now(), bars });
  return bars;
}

app.post('/api/scan', async (req, reply) => {
  const { script, interval = '1h', limit = 60 } = req.body || {};
  if (!script) return reply.code(400).send({ error: 'script required' });
  // reuse screener volume ranking (cached when fresh)
  const scr = await (async () => {
    if (scrCache && Date.now() - scrCache.ts < 30000) return scrCache.rows;
    const r = await fetch('https://api.binance.com/api/v3/ticker/24hr');
    const raw = await r.json();
    const out = raw.filter(t => t.symbol.endsWith('USDT') && !/(UP|DOWN|BULL|BEAR)USDT$/.test(t.symbol))
      .map(t => ({ symbol: t.symbol, quoteVolume: Number(t.quoteVolume) }))
      .sort((a, b) => b.quoteVolume - a.quoteVolume).slice(0, 250);
    return out;
  })();
  const targets = scr.slice(0, Math.min(limit, 100));
  const results = [];
  const workers = Array.from({ length: 8 }, async () => {
    for (;;) {
      const t = targets.shift();
      if (!t) break;
      try {
        const bars = await getKlines(t.symbol, interval);
        const res = runScript(script, bars);
        if (res.error) { results.push({ symbol: t.symbol, ok: false, error: res.error }); continue; }
        if (res.strategy) {
          results.push({ symbol: t.symbol, ok: true, netPct: res.strategy.stats.netPct, winRate: res.strategy.stats.winRate, trades: res.strategy.stats.trades, maxDD: res.strategy.stats.maxDDPct });
        } else {
          const last = res.plots[0]?.pts.at(-1)?.value;
          results.push({ symbol: t.symbol, ok: true, signal: Number.isFinite(last) ? last : null });
        }
      } catch (e) {
        results.push({ symbol: t.symbol, ok: false, error: e.message });
      }
    }
  });
  await Promise.all(workers);
  results.sort((a, b) => {
    if (a.ok !== b.ok) return a.ok ? -1 : 1;
    const ka = a.netPct ?? a.signal ?? -Infinity;
    const kb = b.netPct ?? b.signal ?? -Infinity;
    return kb - ka;
  });
  return { interval, count: results.length, isStrategy: results.some(r => r.netPct !== undefined), results };
});

// ---- Yahoo Finance proxy: stocks/ETFs/forex/indices (no key needed) ----
const YI = {
  '1m': { i: '1m', r: '5d' }, '5m': { i: '5m', r: '1mo' }, '15m': { i: '15m', r: '1mo' },
  '1h': { i: '1h', r: '3mo' }, '4h': { i: '1h', r: '1y' },
  '1d': { i: '1d', r: '2y' }, '1w': { i: '1wk', r: '5y' },
};
app.get('/api/yahoo', async (req, reply) => {
  const { symbol, interval = '1h' } = req.query;
  const m = YI[interval];
  if (!symbol || !m) return reply.code(400).send({ error: 'symbol and valid interval required' });
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${m.r}&interval=${m.i}&includePrePost=false`;
  try {
    const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (OPEN-VIEW)' } });
    if (!r.ok) return reply.code(502).send({ error: `yahoo ${r.status}` });
    const j = await r.json();
    const res = j?.chart?.result?.[0];
    if (!res) return reply.code(404).send({ error: 'symbol not found' });
    const q = res.indicators?.quote?.[0];
    const ts = res.timestamp || [];
    let bars = ts.map((t, i) => ({
      time: t, open: q.open?.[i], high: q.high?.[i], low: q.low?.[i], close: q.close?.[i], volume: q.volume?.[i] || 0,
    })).filter(b => b.open != null && b.close != null);
    // aggregate 4h from 1h (UTC-aligned)
    if (interval === '4h') {
      const out = [];
      for (const b of bars) {
        const bucket = Math.floor(b.time / 14400) * 14400;
        const last = out[out.length - 1];
        if (last && last.time === bucket) {
          last.high = Math.max(last.high, b.high); last.low = Math.min(last.low, b.low);
          last.close = b.close; last.volume += b.volume;
        } else out.push({ time: bucket, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
      }
      bars = out;
    }
    return { name: res.meta?.symbol || symbol, currency: res.meta?.currency || '', bars };
  } catch (e) {
    return reply.code(502).send({ error: e.message });
  }
});

// ---- screener: 24h stats for all USDT spot pairs, cached 30s ----
let scrCache = null;
app.get('/api/screener', async () => {
  if (scrCache && Date.now() - scrCache.ts < 30000) return scrCache.rows;
  const r = await fetch('https://api.binance.com/api/v3/ticker/24hr');
  if (!r.ok) return [];
  const raw = await r.json();
  const rows = raw
    .filter(t => t.symbol.endsWith('USDT') && !/(UP|DOWN|BULL|BEAR)USDT$/.test(t.symbol))
    .map(t => ({
      symbol: t.symbol,
      price: Number(t.lastPrice),
      changePct: Number(t.priceChangePercent),
      quoteVolume: Number(t.quoteVolume),
      high: Number(t.highPrice),
      low: Number(t.lowPrice),
      trades: Number(t.count),
    }))
    .sort((a, b) => b.quoteVolume - a.quoteVolume)
    .slice(0, 250);
  scrCache = { ts: Date.now(), rows };
  return rows;
});

app.post('/api/alerts', async (req, reply) => {
  const { symbol, dir, level, webhook } = req.body || {};
  if (!symbol || !['above', 'below'].includes(dir) || typeof level !== 'number') {
    return reply.code(400).send({ error: 'symbol, dir(above|below), level required' });
  }
  const a = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    symbol: symbol.toUpperCase(), dir, level, webhook: webhook || '',
    created: Date.now(), lastSide: null, lastFired: null, fires: 0,
  };
  alerts.push(a); save();
  return a;
});

app.put('/api/alerts/:id', async (req, reply) => {
  const a = alerts.find(x => x.id === req.params.id);
  if (!a) return reply.code(404).send({ error: 'not found' });
  const { level, dir, webhook } = req.body || {};
  if (typeof level === 'number') { a.level = level; a.lastSide = null; }  // re-arm on level change
  if (['above', 'below'].includes(dir)) a.dir = dir;
  if (webhook !== undefined) a.webhook = webhook;
  save();
  return a;
});

app.delete('/api/alerts/:id', async (req, reply) => {
  const before = alerts.length;
  alerts = alerts.filter(a => a.id !== req.params.id);
  if (alerts.length === before) return reply.code(404).send({ error: 'not found' });
  save();
  return { ok: true };
});

// ---- engine: poll prices, fire on side change (crossing semantics) ----
export function evaluateAlert(a, px) {
  const side = px >= a.level ? 'above' : 'below';
  const prev = a.lastSide;
  const fired = side === a.dir && prev !== null && prev !== undefined && prev !== side;
  return { side, fired };
}

async function tick() {
  if (!alerts.length) return;
  const symbols = [...new Set(alerts.map(a => a.symbol))];
  const prices = {};
  await Promise.all(symbols.map(async s => {
    try {
      const r = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${s}`);
      if (r.ok) prices[s] = Number((await r.json()).price);
    } catch { /* skip */ }
  }));
  for (const a of alerts) {
    const px = prices[a.symbol];
    if (px === undefined) continue;
    const { side, fired } = evaluateAlert(a, px);
    a.lastSide = side;
    if (fired) {
      a.lastFired = Date.now();
      a.fires++;
      console.log(`[alert] ${a.symbol} crossed ${a.dir} ${a.level} @ ${px}`);
      if (a.webhook) {
        try {
          await fetch(a.webhook, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              text: `OPEN-VIEW: ${a.symbol} crossed ${a.dir} ${a.level} (now ${px})`,
              alert: a, symbol: a.symbol, price: px, time: new Date().toISOString(),
            }),
          });
        } catch (e) { console.log('[alert] webhook failed:', e.message); }
      }
    }
  }
  save();
}

setInterval(tick, 15000);
const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop() || '');
if (isMain) app.listen({ port: 8787, host: '127.0.0.1' }).then(() => console.log('alert server on :8787'));
