// OPEN-TRADEVIEW indicator library (Phase 1)
// Each indicator: (bars, params) -> series points aligned to bar time.

export interface Bar { time: number; open: number; high: number; low: number; close: number; volume: number }
export interface Point { time: number; value: number }

export function sma(bars: Bar[], period = 20): Point[] {
  const out: Point[] = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].close;
    if (i >= period) sum -= bars[i - period].close;
    if (i >= period - 1) out.push({ time: bars[i].time, value: sum / period });
  }
  return out;
}

export function ema(bars: Bar[], period = 20): Point[] {
  const out: Point[] = [];
  const k = 2 / (period + 1);
  let prev = 0;
  for (let i = 0; i < bars.length; i++) {
    const c = bars[i].close;
    prev = i === 0 ? c : c * k + prev * (1 - k);
    if (i >= period - 1) out.push({ time: bars[i].time, value: prev });
  }
  return out;
}

export function rsi(bars: Bar[], period = 14): Point[] {
  const out: Point[] = [];
  let avgGain = 0, avgLoss = 0;
  for (let i = 1; i < bars.length; i++) {
    const ch = bars[i].close - bars[i - 1].close;
    const gain = Math.max(ch, 0), loss = Math.max(-ch, 0);
    if (i <= period) {
      avgGain += gain / period; avgLoss += loss / period;
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
    }
    if (i >= period) {
      const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
      out.push({ time: bars[i].time, value: 100 - 100 / (1 + rs) });
    }
  }
  return out;
}

// Heikin Ashi — transformed candle series (returns Bar[] for candlestick display)
export function heikinAshi(bars: Bar[]): Bar[] {
  const out: Bar[] = [];
  let prevOpen = bars[0]?.open ?? 0, prevClose = bars[0]?.close ?? 0;
  for (const b of bars) {
    const close = (b.open + b.high + b.low + b.close) / 4;
    const open = (prevOpen + prevClose) / 2;
    const high = Math.max(b.high, open, close);
    const low = Math.min(b.low, open, close);
    out.push({ ...b, open, high, low, close });
    prevOpen = open; prevClose = close;
  }
  return out;
}

// Synthetic-bar types (Renko / Range / Line-break) produce non-uniform times.
// lightweight-charts needs strictly increasing times, so bump duplicates by 1s.
function fixTimes(out: Bar[]) {
  let t = 0;
  for (const b of out) {
    if (b.time <= t) b.time = t + 1;
    t = b.time;
  }
}

// Renko: fixed-size bricks (default 0.5% of peak close). Ignores time entirely.
export function renko(bars: Bar[], pct = 0.005): Bar[] {
  if (!bars.length) return [];
  const brick = Math.max(...bars.map(b => b.close)) * pct;
  const out: Bar[] = [];
  let base = bars[0].close;
  for (const b of bars) {
    while (b.close >= base + brick) {
      out.push({ ...b, open: base, high: base + brick, low: base, close: base + brick });
      base += brick;
    }
    while (b.close <= base - brick) {
      out.push({ ...b, open: base, high: base, low: base - brick, close: base - brick });
      base -= brick;
    }
  }
  fixTimes(out);
  return out;
}

// Range bars: new bar every time close moves `pct` away from the bar's open.
export function rangeBars(bars: Bar[], pct = 0.005): Bar[] {
  const out: Bar[] = [];
  if (!bars.length) return out;
  const range = bars[0].close * pct;
  let cur: Bar | null = null;
  for (const b of bars) {
    if (!cur) { cur = { ...b }; continue; }
    cur.high = Math.max(cur.high, b.high);
    cur.low = Math.min(cur.low, b.low);
    cur.close = b.close;
    cur.volume += b.volume;
    cur.time = b.time;
    if (Math.abs(cur.close - cur.open) >= range) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  fixTimes(out);
  return out;
}

// Kagi: line that extends with price and reverses only after a fixed reversal
// (default 1%). Returns line points with per-segment color (green up / red down).
export interface KagiPoint { time: number; value: number; color: string }
export function kagi(bars: Bar[], pct = 0.01): KagiPoint[] {
  if (bars.length < 2) return [];
  const up = '#26a69a', down = '#ef5350';
  const reversal = bars[0].close * pct;
  const pts: KagiPoint[] = [{ time: bars[0].time, value: bars[0].close, color: up }];
  let dir = 1, extreme = bars[0].close;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], c = b.close;
    const last = pts[pts.length - 1];
    if (dir === 1) {
      if (c > extreme) { extreme = c; last.value = c; last.time = b.time; }
      else if (extreme - c >= reversal) {
        last.time = b.time;               // top of the yang line (segment into it: up)
        dir = -1; extreme = c;
        pts.push({ time: b.time + 1, value: c, color: down });
      }
    } else {
      if (c < extreme) { extreme = c; last.value = c; last.time = b.time; }
      else if (c - extreme >= reversal) {
        last.time = b.time;               // bottom of the yin line (segment into it: down)
        dir = 1; extreme = c;
        pts.push({ time: b.time + 1, value: c, color: up });
      }
    }
  }
  return pts;
}

// Point & Figure: X/O columns, box size 1% of price, 3-box reversal.
// Each column becomes one "candle": X columns render green, O columns red.
export function pointAndFigure(bars: Bar[], pct = 0.01, reversalBoxes = 3): Bar[] {
  if (!bars.length) return [];
  const box = Math.max(...bars.map(b => b.close)) * pct;
  const out: Bar[] = [];
  let dir = 1, top = bars[0].close, bottom = bars[0].close, vol = 0, t = bars[0].time;
  const push = () => {
    out.push({ time: t, open: dir === 1 ? bottom : top, close: dir === 1 ? top : bottom, high: top, low: bottom, volume: vol });
  };
  for (const b of bars) {
    vol += b.volume; t = b.time;
    const c = b.close;
    if (dir === 1) {
      if (c > top) top = c;
      else if (top - c >= reversalBoxes * box) { push(); dir = -1; bottom = c; top = bottom + box; }
    } else {
      if (c < bottom) bottom = c;
      else if (c - bottom >= reversalBoxes * box) { push(); dir = 1; top = c; bottom = top - box; }
    }
  }
  push();
  fixTimes(out);
  return out;
}
// n-Line break (simplified): new line only when close breaks the extreme of the last n lines.
export function lineBreak(bars: Bar[], n = 3): Bar[] {
  const out: Bar[] = [];
  for (const b of bars) {
    if (!out.length) { out.push({ ...b }); continue; }
    const last = out[out.length - 1];
    const ref = out.slice(-n);
    const hi = Math.max(...ref.map(x => x.high));
    const lo = Math.min(...ref.map(x => x.low));
    if (b.close > hi || b.close < lo) {
      out.push({ ...b, open: last.close, high: Math.max(b.high, b.close), low: Math.min(b.low, b.close) });
    }
  }
  fixTimes(out);
  return out;
}

// ---------- indicator pack (phase 2) ----------

// EMA over arbitrary points (used by MACD)
function emaPts(src: Point[], period: number): Point[] {
  const out: Point[] = [];
  const k = 2 / (period + 1);
  let prev = 0;
  for (let i = 0; i < src.length; i++) {
    prev = i === 0 ? src[i].value : src[i].value * k + prev * (1 - k);
    if (i >= period - 1) out.push({ time: src[i].time, value: prev });
  }
  return out;
}

export interface MacdResult { macd: Point[]; signal: Point[]; hist: Point[] }
export function macd(bars: Bar[], fast = 12, slow = 26, sig = 9): MacdResult {
  const closes: Point[] = bars.map(b => ({ time: b.time, value: b.close }));
  const f = emaPts(closes, fast), s = emaPts(closes, slow);
  const line: Point[] = [];
  const off = s.length - f.length; // s starts later; align tails
  for (let i = 0; i < f.length; i++) {
    const sf = s[i + off];
    if (sf) line.push({ time: f[i].time, value: f[i].value - sf.value });
  }
  const signal = emaPts(line, sig);
  const soff = signal.length - line.length;
  const hist: Point[] = [];
  for (let i = 0; i < line.length; i++) {
    const sg = signal[i + soff];
    if (sg) hist.push({ time: line[i].time, value: line[i].value - sg.value });
  }
  return { macd: line, signal, hist };
}

export interface BbResult { upper: Point[]; mid: Point[]; lower: Point[] }
export function bollinger(bars: Bar[], period = 20, mult = 2): BbResult {
  const mid = sma(bars, period);
  const upper: Point[] = [], lower: Point[] = [];
  for (let i = period - 1; i < bars.length; i++) {
    let variance = 0;
    const mean = mid[i - (period - 1)].value;
    for (let j = i - period + 1; j <= i; j++) variance += (bars[j].close - mean) ** 2;
    const sd = Math.sqrt(variance / period);
    const m = mid[i - (period - 1)];
    upper.push({ time: m.time, value: mean + mult * sd });
    lower.push({ time: m.time, value: mean - mult * sd });
  }
  return { upper, mid, lower };
}

export function atr(bars: Bar[], period = 14): Point[] {
  const out: Point[] = [];
  let prevAtr = 0;
  for (let i = 1; i < bars.length; i++) {
    const tr = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - bars[i - 1].close),
      Math.abs(bars[i].low - bars[i - 1].close),
    );
    prevAtr = i <= period ? (prevAtr * (i - 1) + tr) / i : (prevAtr * (period - 1) + tr) / period;
    if (i >= period) out.push({ time: bars[i].time, value: prevAtr });
  }
  return out;
}

export interface StochResult { k: Point[]; d: Point[] }
export function stochastic(bars: Bar[], n = 14, dPeriod = 3): StochResult {
  const k: Point[] = [];
  for (let i = n - 1; i < bars.length; i++) {
    let hi = -Infinity, lo = Infinity;
    for (let j = i - n + 1; j <= i; j++) { hi = Math.max(hi, bars[j].high); lo = Math.min(lo, bars[j].low); }
    k.push({ time: bars[i].time, value: hi === lo ? 50 : ((bars[i].close - lo) / (hi - lo)) * 100 });
  }
  // %D = SMA of %K
  const d: Point[] = [];
  for (let i = dPeriod - 1; i < k.length; i++) {
    let sum = 0;
    for (let j = i - dPeriod + 1; j <= i; j++) sum += k[j].value;
    d.push({ time: k[i].time, value: sum / dPeriod });
  }
  return { k, d };
}

export function obv(bars: Bar[]): Point[] {
  const out: Point[] = [];
  let v = 0;
  for (let i = 0; i < bars.length; i++) {
    if (i > 0) v += bars[i].close > bars[i - 1].close ? bars[i].volume : bars[i].close < bars[i - 1].close ? -bars[i].volume : 0;
    out.push({ time: bars[i].time, value: v });
  }
  return out;
}

// VWAP, reset at each UTC day boundary
export function vwap(bars: Bar[]): Point[] {
  const out: Point[] = [];
  let cumPV = 0, cumV = 0, day = -1;
  for (const b of bars) {
    const d = Math.floor(b.time / 86400);
    if (d !== day) { day = d; cumPV = 0; cumV = 0; }
    const typical = (b.high + b.low + b.close) / 3;
    cumPV += typical * b.volume; cumV += b.volume;
    out.push({ time: b.time, value: cumV > 0 ? cumPV / cumV : b.close });
  }
  return out;
}

// Supertrend: ATR-based trailing stop line, colored by direction
export interface StPoint { time: number; value: number; color: string }
export function supertrend(bars: Bar[], period = 10, mult = 3): StPoint[] {
  if (bars.length < period + 1) return [];
  const up = '#26a69a', dn = '#ef5350';
  const atrs = atr(bars, period);
  const aOff = bars.length - atrs.length; // atrs[i] corresponds to bars[i + aOff]
  const out: StPoint[] = [];
  let dir = 1, prevFU = Infinity, prevFL = -Infinity;
  for (let i = aOff; i < bars.length; i++) {
    const b = bars[i];
    const a = atrs[i - aOff].value;
    const hl2 = (b.high + b.low) / 2;
    const upper = hl2 + mult * a, lower = hl2 - mult * a;
    const prevClose = bars[i - 1].close;
    const fU = (upper < prevFU || prevClose > prevFU) ? upper : prevFU;
    const fL = (lower > prevFL || prevClose < prevFL) ? lower : prevFL;
    if (dir === 1 && b.close < fL) dir = -1;
    else if (dir === -1 && b.close > fU) dir = 1;
    out.push({ time: b.time, value: dir === 1 ? fL : fU, color: dir === 1 ? up : dn });
    prevFU = fU; prevFL = fL;
  }
  return out;
}

export interface DonchianResult { upper: Point[]; mid: Point[]; lower: Point[] }
export function donchian(bars: Bar[], period = 20): DonchianResult {
  const upper: Point[] = [], lower: Point[] = [], mid: Point[] = [];
  for (let i = period - 1; i < bars.length; i++) {
    let hi = -Infinity, lo = Infinity;
    for (let j = i - period + 1; j <= i; j++) { hi = Math.max(hi, bars[j].high); lo = Math.min(lo, bars[j].low); }
    const t = bars[i].time;
    upper.push({ time: t, value: hi });
    lower.push({ time: t, value: lo });
    mid.push({ time: t, value: (hi + lo) / 2 });
  }
  return { upper, mid, lower };
}

// ---------- Ichimoku Cloud ----------
// tenkan/kijun/chikou on their bar time; senkou A/B shifted forward by `fwdSec`.
export interface IchimokuResult { tenkan: Point[]; kijun: Point[]; senkouA: Point[]; senkouB: Point[]; chikou: Point[] }
function midHL(bars: Bar[], n: number, i: number): number {
  let hi = -Infinity, lo = Infinity;
  for (let j = i - n + 1; j <= i; j++) { hi = Math.max(hi, bars[j].high); lo = Math.min(lo, bars[j].low); }
  return (hi + lo) / 2;
}
export function ichimoku(bars: Bar[], intervalSec: number, t = 9, k = 26, s = 52): IchimokuResult {
  const N = bars.length;
  const tenkan: Point[] = [], kijun: Point[] = [], senkouA: Point[] = [], senkouB: Point[] = [], chikou: Point[] = [];
  const fwd = k * intervalSec;
  for (let i = 0; i < N; i++) {
    const time = bars[i].time;
    if (i >= t - 1) tenkan.push({ time, value: midHL(bars, t, i) });
    if (i >= k - 1) kijun.push({ time, value: midHL(bars, k, i) });
    if (i >= s - 1) {
      const b = midHL(bars, s, i);
      if (i >= k - 1) senkouA.push({ time: time + fwd, value: (midHL(bars, t, i) + midHL(bars, k, i)) / 2 });
      senkouB.push({ time: time + fwd, value: b });
    }
    chikou.push({ time: time - fwd, value: bars[i].close });
  }
  return { tenkan, kijun, senkouA, senkouB, chikou };
}

// ---------- Pivot Points (classic) ----------
// Levels from the last COMPLETED period: previous UTC day for intraday, previous month for 1d/1w.
export interface PivotLevel { label: string; value: number; color: string }
export function pivotPoints(bars: Bar[], interval: string): PivotLevel[] {
  if (bars.length < 2) return [];
  const monthly = interval === '1d' || interval === '1w';
  const periodOf = (t: number) => monthly ? Math.floor(t / 2592000) : Math.floor(t / 86400);
  const lastPeriod = periodOf(bars[bars.length - 1].time);
  let hi = -Infinity, lo = Infinity, close = 0, found = false;
  for (let i = bars.length - 1; i >= 0; i--) {
    const p = periodOf(bars[i].time);
    if (p === lastPeriod) continue;          // skip current (incomplete) period
    if (p < lastPeriod - 1) break;           // older than previous period
    hi = Math.max(hi, bars[i].high); lo = Math.min(lo, bars[i].low); close = bars[i].close;
    found = true;
  }
  if (!found) return [];
  const pp = (hi + lo + close) / 3;
  const rng = hi - lo;
  const c = '#787b86', r = '#ef5350', s = '#26a69a';
  return [
    { label: 'R3', value: hi + 2 * (pp - lo), color: r },
    { label: 'R2', value: pp + rng, color: r },
    { label: 'R1', value: 2 * pp - lo, color: r },
    { label: 'PP', value: pp, color: c },
    { label: 'S1', value: 2 * pp - hi, color: s },
    { label: 'S2', value: pp - rng, color: s },
    { label: 'S3', value: lo - 2 * (hi - pp), color: s },
  ];
}
