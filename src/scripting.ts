// OTScript — Pine-compatible subset, vectorized interpreter.
// Every variable is a full series (number[] aligned to bars, NaN = na).
// Supported: assignments, plot(), hline(), indicator(overlay=), ta.* / math.* subset,
// history operator x[n], ternary, comparisons, and/or/not, arithmetic.

import type { Bar } from './indicators';

export interface ScriptPlot { title: string; color: string; pts: { time: number; value: number }[] }
export interface ScriptResult { name: string; overlay: boolean; plots: ScriptPlot[]; error?: string; strategy?: StrategyResult }

export interface Trade { dir: 1 | -1; entryTime: number; entryPrice: number; exitTime: number; exitPrice: number; pnlPct: number }
export interface StrategyStats { netPct: number; winRate: number; profitFactor: number; maxDDPct: number; trades: number; avgPct: number }
export interface StrategyResult { trades: Trade[]; equity: { time: number; value: number }[]; stats: StrategyStats; long: { time: number; value: number }[]; short: { time: number; value: number }[] }

// ---------- tokenizer ----------
type Tok = { t: 'num' | 'str' | 'id' | 'op'; v: string };
const OPS2 = ['==', '!=', '<=', '>=', '=>'];

function tokenize(line: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && line[i + 1] === '/') break; // comment
    if (/[0-9.]/.test(c) && !/[a-zA-Z_]/.test(line[i - 1] || '')) {
      let j = i; while (j < line.length && /[0-9._eE]/.test(line[j])) j++;
      toks.push({ t: 'num', v: line.slice(i, j).replace(/_/g, '') }); i = j; continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1; while (j < line.length && line[j] !== c) j++;
      toks.push({ t: 'str', v: line.slice(i + 1, j) }); i = j + 1; continue;
    }
    if (/[a-zA-Z_]/.test(c)) {
      let j = i; while (j < line.length && /[a-zA-Z0-9_.]/.test(line[j])) j++;
      toks.push({ t: 'id', v: line.slice(i, j) }); i = j; continue;
    }
    const two = line.slice(i, i + 2);
    if (OPS2.includes(two)) { toks.push({ t: 'op', v: two }); i += 2; continue; }
    toks.push({ t: 'op', v: c }); i++;
  }
  return toks;
}

// ---------- parser (Pratt) ----------
type Node =
  | { k: 'num'; v: number } | { k: 'str'; v: string } | { k: 'id'; v: string }
  | { k: 'bin'; op: string; l: Node; r: Node } | { k: 'un'; op: string; e: Node }
  | { k: 'hist'; e: Node; n: Node } | { k: 'call'; name: string; args: Node[]; named: Record<string, Node> }
  | { k: 'tern'; c: Node; a: Node; b: Node };

class Parser {
  pos = 0;
  toks: Tok[];
  constructor(toks: Tok[]) { this.toks = toks; }
  peek() { return this.toks[this.pos]; }
  next() { return this.toks[this.pos++]; }
  expect(v: string) { const t = this.next(); if (!t || t.v !== v) throw new Error(`expected '${v}'`); }

  parseExpr(minPrec = 0): Node {
    let left = this.parseUnary();
    for (;;) {
      const t = this.peek();
      if (!t || t.t !== 'op') break;
      if (t.v === '[') { this.next(); const n = this.parseExpr(); this.expect(']'); left = { k: 'hist', e: left, n }; continue; }
      if (t.v === '?' ) { this.next(); const a = this.parseExpr(); this.expect(':'); const b = this.parseExpr(); left = { k: 'tern', c: left, a, b }; continue; }
      const prec = BIN_PREC[t.v];
      if (prec === undefined || prec < minPrec) break;
      this.next();
      const right = this.parseExpr(prec + 1);
      left = { k: 'bin', op: t.v, l: left, r: right };
    }
    return left;
  }

  parseUnary(): Node {
    const t = this.peek();
    if (t && t.t === 'op' && (t.v === '-' || t.v === '+' || t.v === 'not')) {
      this.next();
      return { k: 'un', op: t.v, e: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  parsePrimary(): Node {
    const t = this.next();
    if (!t) throw new Error('unexpected end');
    if (t.t === 'num') return { k: 'num', v: Number(t.v) };
    if (t.t === 'str') return { k: 'str', v: t.v };
    if (t.v === '(') { const e = this.parseExpr(); this.expect(')'); return e; }
    if (t.t === 'id') {
      if (this.peek()?.v === '(') {
        this.next();
        const args: Node[] = []; const named: Record<string, Node> = {};
        if (this.peek()?.v !== ')') {
          for (;;) {
            // named arg?  id '=' (but not '==')
            if (this.peek()?.t === 'id' && this.toks[this.pos + 1]?.v === '=') {
              const name = this.next().v; this.next();
              named[name] = this.parseExpr();
            } else args.push(this.parseExpr());
            if (this.peek()?.v === ',') { this.next(); continue; }
            break;
          }
        }
        this.expect(')');
        return { k: 'call', name: t.v, args, named };
      }
      return { k: 'id', v: t.v };
    }
    throw new Error(`unexpected token '${t.v}'`);
  }
}

const BIN_PREC: Record<string, number> = { or: 1, and: 2, '==': 3, '!=': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6, '^': 7 };

// ---------- vectorized runtime ----------
type Val = number | number[] | string | boolean;

const isSer = (x: Val): x is number[] => Array.isArray(x);

function binOp(a: Val, b: Val, f: (x: number, y: number) => number): Val {
  if (typeof a === 'string' || typeof b === 'string') throw new Error('arithmetic on string');
  if (!isSer(a) && !isSer(b)) return f(a as number, b as number);
  if (isSer(a) && isSer(b)) return a.map((x, i) => f(x, b[i]));
  if (isSer(a)) return a.map(x => f(x, b as number));
  return (b as number[]).map(y => f(a as number, y));
}

const NAN = NaN;
function full(n: number, fill: number): number[] { return new Array(n).fill(fill); }

// ---------- interpreter ----------
export function runScript(src: string, bars: Bar[]): ScriptResult {
  try {
    const N = bars.length;
    const env = new Map<string, Val>();
    const plots: { title: string; color: string; val: number[] }[] = [];
    const hlines: number[] = [];
    let name = 'OTScript';
    let overlay = false;
    let isStrategy = false;
    let commission = 0.04; // % per side
    const ops: { kind: 'entry' | 'close' | 'close_all'; dir?: 1 | -1; when?: Node }[] = [];

    // built-in series
    env.set('open', bars.map(b => b.open));
    env.set('high', bars.map(b => b.high));
    env.set('low', bars.map(b => b.low));
    env.set('close', bars.map(b => b.close));
    env.set('volume', bars.map(b => b.volume));
    env.set('hl2', bars.map(b => (b.high + b.low) / 2));
    env.set('hlc3', bars.map(b => (b.high + b.low + b.close) / 3));
    env.set('ohlc4', bars.map(b => (b.open + b.high + b.low + b.close) / 4));
    env.set('na', NAN);
    env.set('true', 1); env.set('false', 0);

    const COLORS: Record<string, string | number> = {
      'color.red': '#ef5350', 'color.green': '#26a69a', 'color.blue': '#2962ff',
      'color.orange': '#ff9800', 'color.purple': '#ab47bc', 'color.yellow': '#fdd835', 'color.white': '#ffffff',
      'strategy.long': 1, 'strategy.short': -1,
    };

    const evalNode = (n: Node): Val => {
      switch (n.k) {
        case 'num': return n.v;
        case 'str': return n.v;
        case 'id': {
          const v = env.get(n.v) ?? COLORS[n.v];
          if (v === undefined) throw new Error(`unknown identifier '${n.v}'`);
          return v;
        }
        case 'un': {
          const e = evalNode(n.e);
          if (n.op === 'not') return isSer(e) ? e.map(x => (x ? 0 : 1)) : (e ? 0 : 1);
          return isSer(e) ? e.map(x => -x) : -(e as number);
        }
        case 'bin': {
          const l = evalNode(n.l), r = evalNode(n.r);
          switch (n.op) {
            case '+': return binOp(l, r, (x, y) => x + y);
            case '-': return binOp(l, r, (x, y) => x - y);
            case '*': return binOp(l, r, (x, y) => x * y);
            case '/': return binOp(l, r, (x, y) => x / y);
            case '%': return binOp(l, r, (x, y) => x % y);
            case '^': return binOp(l, r, (x, y) => x ** y);
            case '==': return binOp(l, r, (x, y) => (x === y ? 1 : 0));
            case '!=': return binOp(l, r, (x, y) => (x !== y ? 1 : 0));
            case '<': return binOp(l, r, (x, y) => (x < y ? 1 : 0));
            case '>': return binOp(l, r, (x, y) => (x > y ? 1 : 0));
            case '<=': return binOp(l, r, (x, y) => (x <= y ? 1 : 0));
            case '>=': return binOp(l, r, (x, y) => (x >= y ? 1 : 0));
            case 'and': return binOp(l, r, (x, y) => (x && y ? 1 : 0));
            case 'or': return binOp(l, r, (x, y) => (x || y ? 1 : 0));
          }
          throw new Error(`bad op ${n.op}`);
        }
        case 'hist': {
          const e = evalNode(n.e);
          const nn = evalNode(n.n) as number;
          if (!isSer(e)) return e;
          const out = full(N, NAN);
          for (let i = nn; i < N; i++) out[i] = e[i - nn];
          return out;
        }
        case 'tern': {
          const c = evalNode(n.c), a = evalNode(n.a), b = evalNode(n.b);
          if (!isSer(c)) return (c as number) ? a : b;
          return c.map((x, i) => {
            const pick = x ? a : b;
            return isSer(pick) ? pick[i] : (pick as number);
          });
        }
        case 'call': return callFn(n, evalNode, env, bars, N);
      }
    };

    for (const raw of src.split('\n')) {
      const line = raw.trim();
      if (!line || line.startsWith('//')) continue;
      const toks = tokenize(line);
      if (!toks.length) continue;
      const p = new Parser(toks);
      // statement forms
      const first = p.peek();
      if (first.t === 'id' && (first.v === 'indicator' || first.v === 'strategy')) {
        p.next(); p.expect('(');
        const args: Node[] = []; const named: Record<string, Node> = {};
        while (p.peek()?.v !== ')') {
          if (p.peek()?.t === 'id' && p.toks[p.pos + 1]?.v === '=') { const k = p.next().v; p.next(); named[k] = p.parseExpr(); }
          else args.push(p.parseExpr());
          if (p.peek()?.v === ',') p.next();
        }
        if (args[0]?.k === 'str') name = args[0].v;
        if (named.overlay?.k === 'id' && named.overlay.v === 'true') overlay = true;
        if (first.v === 'strategy') {
          isStrategy = true;
          if (named.commission) { const c = evalNode(named.commission); if (typeof c === 'number') commission = c; }
        }
        continue;
      }
      // strategy.entry / strategy.close / strategy.close_all
      if (first.t === 'id' && first.v.startsWith('strategy.')) {
        p.next(); p.expect('(');
        const args: Node[] = []; const named: Record<string, Node> = {};
        while (p.peek()?.v !== ')') {
          if (p.peek()?.t === 'id' && p.toks[p.pos + 1]?.v === '=') { const k = p.next().v; p.next(); named[k] = p.parseExpr(); }
          else args.push(p.parseExpr());
          if (p.peek()?.v === ',') p.next();
        }
        p.expect(')');
        if (first.v === 'strategy.entry') {
          if (!named.when) throw new Error('strategy.entry requires when= in OTScript subset');
          const d = args[1] ? evalNode(args[1]) : 1;
          ops.push({ kind: 'entry', dir: (d === -1 ? -1 : 1), when: named.when });
        } else {
          ops.push({ kind: first.v === 'strategy.close_all' ? 'close_all' : 'close', when: named.when });
        }
        continue;
      }
      if (first.t === 'id' && first.v === 'plot' && toks[1]?.v === '(') {
        p.next(); p.expect('(');
        const expr = p.parseExpr();
        let title = '', color = '#2962ff';
        const named: Record<string, Node> = {};
        while (p.peek()?.v === ',') {
          p.next();
          if (p.peek()?.t === 'id' && p.toks[p.pos + 1]?.v === '=') { const k = p.next().v; p.next(); named[k] = p.parseExpr(); }
          else {
            const a = p.parseExpr();
            if (a.k === 'str' && !title) title = a.v;
          }
        }
        p.expect(')');
        if (named.color) { const c = evalNode(named.color); if (typeof c === 'string') color = c; }
        if (named.title?.k === 'str') title = named.title.v;
        const v = evalNode(expr);
        plots.push({ title: title || `plot ${plots.length + 1}`, color, val: isSer(v) ? v : full(N, v as number) });
        continue;
      }
      if (first.t === 'id' && first.v === 'hline' && toks[1]?.v === '(') {
        p.next(); p.expect('(');
        const v = evalNode(p.parseExpr());
        if (typeof v === 'number') hlines.push(v);
        continue;
      }
      // assignment: id = expr
      if (first.t === 'id' && toks[1]?.v === '=') {
        p.next(); p.next();
        env.set(first.v, evalNode(p.parseExpr()));
        continue;
      }
      // bare expression (allow, ignore result)
      p.parseExpr();
    }

    // ---- broker emulator (vectorized ops, chronological per bar) ----
    let strategy: StrategyResult | undefined;
    if (isStrategy) {
      const whens = ops.map(op => {
        if (!op.when) return null;
        const v = evalNode(op.when);
        return isSer(v) ? v : full(N, (v as number) ? 1 : 0);
      });
      const trades: Trade[] = [];
      const equity: { time: number; value: number }[] = [];
      const longPts: { time: number; value: number }[] = [];
      const shortPts: { time: number; value: number }[] = [];
      let pos: 0 | 1 | -1 = 0;
      let entryPrice = 0, entryTime = 0, closedPnl = 0;
      const closeTrade = (i: number) => {
        const px = bars[i].close;
        const pnl = ((px - entryPrice) / entryPrice) * 100 * (pos as number) - 2 * commission;
        closedPnl += pnl;
        trades.push({ dir: pos as 1 | -1, entryTime, entryPrice, exitTime: bars[i].time, exitPrice: px, pnlPct: pnl });
        pos = 0;
      };
      for (let i = 0; i < N; i++) {
        for (let oi = 0; oi < ops.length; oi++) {
          const w = whens[oi];
          if (!w || !w[i] || Number.isNaN(w[i])) continue;
          const op = ops[oi];
          if (op.kind === 'entry') {
            const d = op.dir!;
            if (pos === d) continue;
            if (pos !== 0) closeTrade(i);
            pos = d; entryPrice = bars[i].close; entryTime = bars[i].time;
          } else {
            if (pos !== 0) closeTrade(i);
          }
        }
        const unreal = pos !== 0 ? ((bars[i].close - entryPrice) / entryPrice) * 100 * pos : 0;
        equity.push({ time: bars[i].time, value: 100 + closedPnl + unreal });
        if (pos === 1) longPts.push({ time: bars[i].time, value: bars[i].low });
        if (pos === -1) shortPts.push({ time: bars[i].time, value: bars[i].high });
      }
      const wins = trades.filter(t => t.pnlPct > 0);
      const grossWin = wins.reduce((s, t) => s + t.pnlPct, 0);
      const grossLoss = Math.abs(trades.filter(t => t.pnlPct <= 0).reduce((s, t) => s + t.pnlPct, 0));
      let peak = -Infinity, maxDD = 0;
      for (const e of equity) {
        peak = Math.max(peak, e.value);
        maxDD = Math.max(maxDD, (peak - e.value) / peak * 100);
      }
      strategy = {
        trades,
        equity,
        long: longPts,
        short: shortPts,
        stats: {
          netPct: closedPnl,
          winRate: trades.length ? (wins.length / trades.length) * 100 : 0,
          profitFactor: grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : 0),
          maxDDPct: maxDD,
          trades: trades.length,
          avgPct: trades.length ? closedPnl / trades.length : 0,
        },
      };
    }

    return {
      name, overlay,
      plots: plots.map(pl => ({
        title: pl.title, color: pl.color,
        pts: pl.val.map((v, i) => ({ time: bars[i].time, value: v })).filter(pt => Number.isFinite(pt.value)),
      })),
      strategy,
    };
  } catch (e: any) {
    return { name: 'OTScript', overlay: false, plots: [], error: String(e.message || e) };
  }
}

// ---------- built-in functions ----------
type EvalFn = (n: Node) => Val;
type Env = Map<string, Val>;

function seriesOf(v: Val, N: number): number[] {
  if (isSer(v)) return v;
  return full(N, typeof v === 'number' ? v : NaN);
}

function roll(src: number[], len: number, f: (win: number[]) => number): number[] {
  const out = full(src.length, NAN);
  for (let i = len - 1; i < src.length; i++) out[i] = f(src.slice(i - len + 1, i + 1));
  return out;
}

function smaArr(src: number[], len: number): number[] {
  const out = full(src.length, NAN);
  let sum = 0;
  for (let i = 0; i < src.length; i++) {
    sum += src[i];
    if (i >= len) sum -= src[i - len];
    if (i >= len - 1) out[i] = sum / len;
  }
  return out;
}

function emaArr(src: number[], len: number): number[] {
  const out = full(src.length, NAN);
  const k = 2 / (len + 1);
  let prev = NaN;
  for (let i = 0; i < src.length; i++) {
    prev = Number.isNaN(prev) ? src[i] : src[i] * k + prev * (1 - k);
    if (i >= len - 1) out[i] = prev;
  }
  return out;
}

function rmaArr(src: number[], len: number): number[] {
  const out = full(src.length, NAN);
  let prev = NaN;
  for (let i = 0; i < src.length; i++) {
    prev = Number.isNaN(prev) ? src[i] : (prev * (len - 1) + src[i]) / len;
    if (i >= len - 1) out[i] = prev;
  }
  return out;
}

function callFn(n: { k: 'call'; name: string; args: Node[]; named: Record<string, Node> }, ev: EvalFn, env: Env, bars: Bar[], N: number): Val {
  const a = () => n.args.map(ev);
  const num = (v: Val) => (isSer(v) ? NaN : (v as number));
  const arg1 = () => ev(n.args[0]);
  switch (n.name) {
    case 'ta.sma': { const s = seriesOf(arg1(), N); return smaArr(s, num(ev(n.args[1])) | 0); }
    case 'ta.ema': { const s = seriesOf(arg1(), N); return emaArr(s, num(ev(n.args[1])) | 0); }
    case 'ta.rma': { const s = seriesOf(arg1(), N); return rmaArr(s, num(ev(n.args[1])) | 0); }
    case 'ta.wma': { const s = seriesOf(arg1(), N); const len = num(ev(n.args[1])) | 0; return roll(s, len, w => w.reduce((acc, x, i) => acc + x * (i + 1), 0) / (len * (len + 1) / 2)); }
    case 'ta.highest': { const s = seriesOf(arg1(), N); return roll(s, num(ev(n.args[1])) | 0, w => Math.max(...w)); }
    case 'ta.lowest': { const s = seriesOf(arg1(), N); return roll(s, num(ev(n.args[1])) | 0, w => Math.min(...w)); }
    case 'ta.change': { const s = seriesOf(arg1(), N); const off = n.args[1] ? num(ev(n.args[1])) : 1; const out = full(N, NAN); for (let i = off; i < N; i++) out[i] = s[i] - s[i - off]; return out; }
    case 'ta.mom': { const s = seriesOf(arg1(), N); const off = num(ev(n.args[1])) || 1; const out = full(N, NAN); for (let i = off; i < N; i++) out[i] = s[i] - s[i - off]; return out; }
    case 'ta.tr': {
      const out = full(N, NAN);
      for (let i = 1; i < N; i++) out[i] = Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - bars[i - 1].close), Math.abs(bars[i].low - bars[i - 1].close));
      return out;
    }
    case 'ta.atr': { const len = num(arg1()) | 0; const tr = callFn({ k: 'call', name: 'ta.tr', args: [], named: {} }, ev, env, bars, N) as number[]; return rmaArr(tr, len); }
    case 'ta.rsi': {
      const s = seriesOf(arg1(), N); const len = num(ev(n.args[1])) | 0;
      const gains = full(N, 0), losses = full(N, 0);
      for (let i = 1; i < N; i++) { const ch = s[i] - s[i - 1]; gains[i] = Math.max(ch, 0); losses[i] = Math.max(-ch, 0); }
      const ag = rmaArr(gains, len), al = rmaArr(losses, len);
      return ag.map((g, i) => (Number.isNaN(g) || al[i] === 0 ? (Number.isNaN(g) ? NaN : 100) : 100 - 100 / (1 + g / al[i])));
    }
    case 'ta.crossover': case 'ta.crossunder': {
      const x = seriesOf(arg1(), N); const y = seriesOf(ev(n.args[1]), N);
      const out = full(N, 0);
      for (let i = 1; i < N; i++) {
        const up = x[i] > y[i] && x[i - 1] <= y[i - 1];
        const dn = x[i] < y[i] && x[i - 1] >= y[i - 1];
        out[i] = n.name === 'ta.crossover' ? (up ? 1 : 0) : (dn ? 1 : 0);
      }
      return out;
    }
    case 'ta.cum': { const s = seriesOf(arg1(), N); const out = full(N, 0); let acc = 0; for (let i = 0; i < N; i++) { acc += Number.isNaN(s[i]) ? 0 : s[i]; out[i] = acc; } return out; }
    case 'math.abs': { const v = arg1(); return isSer(v) ? v.map(Math.abs) : Math.abs(v as number); }
    case 'math.max': { const [x, y] = a(); return binOp(x, y, Math.max); }
    case 'math.min': { const [x, y] = a(); return binOp(x, y, Math.min); }
    case 'math.sqrt': { const v = arg1(); return isSer(v) ? v.map(Math.sqrt) : Math.sqrt(v as number); }
    case 'math.pow': { const [x, y] = a(); return binOp(x, y, (p, q) => p ** q); }
    case 'math.log': { const v = arg1(); return isSer(v) ? v.map(Math.log) : Math.log(v as number); }
    case 'math.round': { const v = arg1(); return isSer(v) ? v.map(Math.round) : Math.round(v as number); }
    case 'nz': { const v = arg1(); const rep = n.args[1] ? num(ev(n.args[1])) : 0; return isSer(v) ? v.map(x => (Number.isNaN(x) ? rep : x)) : (Number.isNaN(v as number) ? rep : v); }
    case 'color.new': { const base = ev(n.args[0]); return typeof base === 'string' ? base : '#2962ff'; }
    default: throw new Error(`unknown function '${n.name}'`);
  }
}
