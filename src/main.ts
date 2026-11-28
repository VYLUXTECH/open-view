import {
  createChart, CandlestickSeries, BarSeries, LineSeries, AreaSeries, HistogramSeries, createSeriesMarkers,
  type IChartApi, type ISeriesApi, type HistogramData, type UTCTimestamp,
  type LogicalRange, type MouseEventParams, type Time,
} from 'lightweight-charts';
import { sma, ema, rsi, heikinAshi, renko, rangeBars, lineBreak, kagi, pointAndFigure, macd, bollinger, atr, stochastic, obv, vwap, supertrend, donchian, ichimoku, pivotPoints, type Bar } from './indicators';
import { DrawLayer, loadDrawings, saveDrawings, type DrawType, type Drawing } from './drawings';
import { runScript } from './scripting';

/* eslint-disable @typescript-eslint/no-explicit-any */

// API base: web dev uses the vite proxy; the Tauri desktop build talks to the local server directly.
const API_BASE: string = (window.location as any).protocol === 'tauri:' || window.location.hostname === 'tauri.localhost'
  ? 'http://127.0.0.1:8787'
  : '';

const WATCHLIST = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT'];
const INTERVAL_SEC: Record<string, number> = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400, '1w': 604800 };
const KIND_OF: Record<string, 'candles' | 'bars' | 'line' | 'area' | 'kagi'> = {
  candles: 'candles', heikin: 'candles', renko: 'candles', range: 'candles', linebreak: 'candles',
  pointfigure: 'candles', volumecandles: 'candles',
  bars: 'bars', line: 'line', area: 'area', kagi: 'kagi',
};

interface Panel {
  root: HTMLElement; label: HTMLElement; chart: IChartApi;
  main: any; mainKind: 'candles' | 'bars' | 'line' | 'area' | 'kagi';
  volume: ISeriesApi<'Histogram'>;
  overlaySeries: Record<string, ISeriesApi<'Line'>[]>;
  pivotLines: any[];
  paneIds: string[];
  paneSeries: Record<string, any[]>;
  symbol: string; interval: string; bars: Bar[];
  inds: Record<string, boolean>;
  draw: DrawLayer;
  markers: ReturnType<typeof createSeriesMarkers> | null;
}

// indicator registry: overlays draw on the price pane, panes get their own pane
const INDICATORS: { id: string; name: string; kind: 'overlay' | 'pane' }[] = [
  { id: 'sma', name: 'SMA 20', kind: 'overlay' },
  { id: 'ema', name: 'EMA 50', kind: 'overlay' },
  { id: 'bb', name: 'Bollinger Bands', kind: 'overlay' },
  { id: 'vwap', name: 'VWAP', kind: 'overlay' },
  { id: 'supertrend', name: 'Supertrend', kind: 'overlay' },
  { id: 'donchian', name: 'Donchian Channels', kind: 'overlay' },
  { id: 'ichimoku', name: 'Ichimoku Cloud', kind: 'overlay' },
  { id: 'pivots', name: 'Pivot Points', kind: 'overlay' },
  { id: 'rsi', name: 'RSI 14', kind: 'pane' },
  { id: 'macd', name: 'MACD', kind: 'pane' },
  { id: 'stoch', name: 'Stochastic', kind: 'pane' },
  { id: 'atr', name: 'ATR 14', kind: 'pane' },
  { id: 'obv', name: 'OBV', kind: 'pane' },
];
const PANE_ORDER = INDICATORS.filter(i => i.kind === 'pane').map(i => i.id);
const symbolInput = document.getElementById('symbol-input') as HTMLInputElement;
const intervalSel = document.getElementById('interval') as HTMLSelectElement;
const layoutSel = document.getElementById('layout') as HTMLSelectElement;
const statusEl = document.getElementById('status')!;

let panels: Panel[] = [];
let activeIdx = 0;
let chartType = 'candles';
let replayMode = false, replayIdx = 0, replayTimer: any = null;
let syncing = false;
let currentTool: DrawType | null = null;
let customScript = localStorage.getItem('otv-script') || '';
let scriptEnabled = !!customScript;

const container = document.getElementById('chart-container')!;

// ---------- panel factory ----------
function makePanel(symbol: string, interval: string): Panel {
  const root = document.createElement('div');
  root.className = 'panel';
  const head = document.createElement('div'); head.className = 'panel-head';
  const label = document.createElement('span'); head.appendChild(label);
  const chartDiv = document.createElement('div'); chartDiv.className = 'panel-chart';
  chartDiv.style.position = 'relative';
  root.append(head, chartDiv);
  container.appendChild(root);

  const chart = createChart(chartDiv, {
    layout: { background: { color: '#131722' }, textColor: '#d1d4dc' },
    grid: { vertLines: { color: '#1e222d' }, horzLines: { color: '#1e222d' } },
    timeScale: { timeVisible: true, secondsVisible: false },
    autoSize: true,
  });
  const p: Panel = {
    root, label, chart,
    main: chart.addSeries(CandlestickSeries, { upColor: '#26a69a', downColor: '#ef5350', borderVisible: false, wickUpColor: '#26a69a', wickDownColor: '#ef5350' }),
    mainKind: 'candles',
    volume: chart.addSeries(HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol' }),
    overlaySeries: {}, pivotLines: [], paneIds: [], paneSeries: {},
    symbol, interval, bars: [],
    inds: {},
    draw: undefined as unknown as DrawLayer,   // assigned right below (needs p reference)
    markers: null,
  };
  p.draw = new DrawLayer(chart, () => p.main, chartDiv, () => currentTool, () => saveDrawings(p.symbol, p.interval, p.draw.drawings));
  p.draw.drawings = loadDrawings(symbol, interval);
  chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });

  // crosshair sync across panels
  chart.subscribeCrosshairMove((param: MouseEventParams<Time>) => {
    if (syncing || !param.time) return;
    const d: any = param.seriesData.get(p.main);
    const price = d?.close ?? d?.value;
    if (price === undefined) return;
    syncing = true;
    for (const o of panels) if (o !== p) o.chart.setCrosshairPosition(price, param.time, o.main);
    syncing = false;
  });
  // visible-range (time axis) sync
  chart.timeScale().subscribeVisibleLogicalRangeChange((range: LogicalRange | null) => {
    if (syncing || !range) return;
    syncing = true;
    for (const o of panels) if (o !== p) { o.chart.timeScale().setVisibleLogicalRange(range); o.draw.redraw(); }
    syncing = false;
    p.draw.redraw();
  });
  root.addEventListener('click', () => setActive(panels.indexOf(p)));
  return p;
}

function destroyPanels() {
  for (const p of panels) p.chart.remove();
  panels = [];
  container.innerHTML = '';
}

// ---------- series management ----------
function ensurePanelSeries(p: Panel, kind: Panel['mainKind']) {
  if (kind === p.mainKind) return;
  p.chart.removeSeries(p.main);
  p.mainKind = kind;
  if (kind === 'candles') {
    p.main = p.chart.addSeries(CandlestickSeries, { upColor: '#26a69a', downColor: '#ef5350', borderVisible: false, wickUpColor: '#26a69a', wickDownColor: '#ef5350' });
  } else if (kind === 'bars') {
    p.main = p.chart.addSeries(BarSeries, { upColor: '#26a69a', downColor: '#ef5350', thinBars: false });
  } else if (kind === 'line') {
    p.main = p.chart.addSeries(LineSeries, { color: '#2962ff', lineWidth: 2 });
  } else if (kind === 'kagi') {
    p.main = p.chart.addSeries(LineSeries, { lineWidth: 2 });
  } else {
    p.main = p.chart.addSeries(AreaSeries, { lineColor: '#2962ff', topColor: 'rgba(41,98,255,0.4)', bottomColor: 'rgba(41,98,255,0.05)', lineWidth: 2 });
  }
}

// ---------- indicator rendering ----------
function setOverlayLines(p: Panel, id: string, groups: { pts: { time: number; value: number }[]; color: string }[]) {
  const on = !!p.inds[id];
  let arr = p.overlaySeries[id];
  if (on && !arr) {
    arr = groups.map(g => p.chart.addSeries(LineSeries, { color: g.color, lineWidth: 2 }));
    p.overlaySeries[id] = arr;
  }
  if (!on && arr) {
    arr.forEach(s => p.chart.removeSeries(s));
    delete p.overlaySeries[id];
    return;
  }
  if (on && arr) arr.forEach((s, i) => s.setData(groups[i].pts.map(pt => ({ time: pt.time as UTCTimestamp, value: pt.value }))));
}

function setSupertrend(p: Panel, shown: Bar[]) {
  const on = !!p.inds['supertrend'];
  let arr = p.overlaySeries['supertrend'];
  if (on && !arr) { arr = [p.chart.addSeries(LineSeries, { lineWidth: 2 })]; p.overlaySeries['supertrend'] = arr; }
  if (!on && arr) { arr.forEach(s => p.chart.removeSeries(s)); delete p.overlaySeries['supertrend']; return; }
  if (on && arr) arr[0].setData(supertrend(shown).map(s => ({ time: s.time as UTCTimestamp, value: s.value, color: s.color })));
}

// pane indicators: rebuild all panes whenever the active pane-indicator set changes
function rebuildPanes(p: Panel, scriptPanes: string[] = []) {
  for (const arr of Object.values(p.paneSeries)) arr.forEach((s: any) => p.chart.removeSeries(s));
  p.paneSeries = {};
  while (p.paneIds.length) { p.chart.removePane(p.paneIds.length); p.paneIds.pop(); }
  const active = PANE_ORDER.filter(id => p.inds[id]).concat(scriptPanes);
  for (const id of active) {
    const pane = p.chart.addPane();
    p.paneIds.push(id);
    if (id === 'rsi') p.paneSeries[id] = [pane.addSeries(LineSeries, { color: '#ab47bc' })];
    else if (id === 'macd') p.paneSeries[id] = [
      pane.addSeries(LineSeries, { color: '#2962ff' }),
      pane.addSeries(LineSeries, { color: '#ff9800' }),
      pane.addSeries(HistogramSeries, { priceFormat: { type: 'volume' } }),
    ];
    else if (id === 'stoch') p.paneSeries[id] = [
      pane.addSeries(LineSeries, { color: '#2962ff' }),
      pane.addSeries(LineSeries, { color: '#ef5350' }),
    ];
    else if (id === 'atr') p.paneSeries[id] = [pane.addSeries(LineSeries, { color: '#ab47bc' })];
    else if (id === 'obv') p.paneSeries[id] = [pane.addSeries(LineSeries, { color: '#26a69a' })];
    else if (id === 'custom') p.paneSeries[id] = [pane.addSeries(LineSeries, { color: '#2962ff', lineWidth: 2 })];
  }
}

function setPaneData(p: Panel, shown: Bar[]) {
  const asPts = (r: PointLike[]) => r.map(pt => ({ time: pt.time as UTCTimestamp, value: pt.value }));
  type PointLike = { time: number; value: number };
  for (const id of p.paneIds) {
    const s = p.paneSeries[id];
    if (id === 'rsi') s[0].setData(asPts(rsi(shown, 14)));
    else if (id === 'macd') {
      const m = macd(shown);
      s[0].setData(asPts(m.macd)); s[1].setData(asPts(m.signal));
      s[2].setData(m.hist.map(pt => ({ time: pt.time as UTCTimestamp, value: pt.value, color: pt.value >= 0 ? 'rgba(38,166,154,0.6)' : 'rgba(239,83,80,0.6)' })));
    } else if (id === 'stoch') {
      const st = stochastic(shown);
      s[0].setData(asPts(st.k)); s[1].setData(asPts(st.d));
    } else if (id === 'atr') s[0].setData(asPts(atr(shown, 14)));
    else if (id === 'obv') s[0].setData(asPts(obv(shown)));
    else if (id === 'custom') {
      const res = scriptCache(shown);
      if (!res.error) {
        const pl = res.plots[0];
        if (pl) {
          s[0].applyOptions({ color: pl.color });
          s[0].setData(pl.pts.map(pt => ({ time: pt.time as UTCTimestamp, value: pt.value })));
        }
      }
    }
  }
}

function renderOverlays(p: Panel, shown: Bar[]) {
  setOverlayLines(p, 'sma', [{ pts: sma(shown, 20), color: '#2962ff' }]);
  setOverlayLines(p, 'ema', [{ pts: ema(shown, 50), color: '#ff9800' }]);
  const bb = bollinger(shown);
  setOverlayLines(p, 'bb', [
    { pts: bb.upper, color: 'rgba(41,98,255,0.7)' },
    { pts: bb.mid, color: 'rgba(41,98,255,0.4)' },
    { pts: bb.lower, color: 'rgba(41,98,255,0.7)' },
  ]);
  setOverlayLines(p, 'vwap', [{ pts: vwap(shown), color: '#fdd835' }]);
  const dc = donchian(shown);
  setOverlayLines(p, 'donchian', [
    { pts: dc.upper, color: 'rgba(171,71,188,0.8)' },
    { pts: dc.mid, color: 'rgba(171,71,188,0.35)' },
    { pts: dc.lower, color: 'rgba(171,71,188,0.8)' },
  ]);
  setSupertrend(p, shown);
  setIchimoku(p, shown);
  setPivots(p, shown);
  // custom OTScript overlay plots
  if (customScript && scriptEnabled && scriptCache(p.bars).overlay) {
    const res = scriptCache(p.bars);
    let arr = p.overlaySeries['custom'];
    if (!arr) { arr = res.plots.map(() => p.chart.addSeries(LineSeries, { lineWidth: 2 })); p.overlaySeries['custom'] = arr; }
    while (arr.length < res.plots.length) arr.push(p.chart.addSeries(LineSeries, { lineWidth: 2 }));
    arr.forEach((s, i) => {
      const pl = res.plots[i];
      s.applyOptions({ color: pl.color });
      s.setData(pl.pts.map(pt => ({ time: pt.time as UTCTimestamp, value: pt.value })));
    });
  } else if (p.overlaySeries['custom']) {
    p.overlaySeries['custom'].forEach(s => p.chart.removeSeries(s));
    delete p.overlaySeries['custom'];
  }
}

// ---------- rendering ----------
// Ichimoku: 5 lines; senkou A/B shifted into the future, chikou into the past
function setIchimoku(p: Panel, shown: Bar[]) {
  const on = !!p.inds['ichimoku'];
  let arr = p.overlaySeries['ichimoku'];
  if (on && !arr) {
    arr = [
      p.chart.addSeries(LineSeries, { color: '#2962ff', lineWidth: 1 }),   // tenkan
      p.chart.addSeries(LineSeries, { color: '#ef5350', lineWidth: 1 }),   // kijun
      p.chart.addSeries(LineSeries, { color: '#26a69a', lineWidth: 1 }),   // senkou A
      p.chart.addSeries(LineSeries, { color: '#b71c1c', lineWidth: 1 }),   // senkou B
      p.chart.addSeries(LineSeries, { color: '#26a69a', lineWidth: 1, lineStyle: 2 }), // chikou
    ];
    p.overlaySeries['ichimoku'] = arr;
  }
  if (!on && arr) { arr.forEach(s => p.chart.removeSeries(s)); delete p.overlaySeries['ichimoku']; return; }
  if (on && arr) {
    const sec = INTERVAL_SEC[p.interval] ?? 3600;
    const r = ichimoku(shown, sec);
    const d = (pts: { time: number; value: number }[]) => pts.map(pt => ({ time: pt.time as UTCTimestamp, value: pt.value }));
    arr[0].setData(d(r.tenkan)); arr[1].setData(d(r.kijun));
    arr[2].setData(d(r.senkouA)); arr[3].setData(d(r.senkouB)); arr[4].setData(d(r.chikou));
  }
}

// Pivot Points: classic levels drawn as price lines on the main series
function setPivots(p: Panel, shown: Bar[]) {
  const on = !!p.inds['pivots'];
  if (!on) {
    p.pivotLines.forEach(l => p.main.removePriceLine(l));
    p.pivotLines = [];
    return;
  }
  const levels = pivotPoints(shown, p.interval);
  // rebuild lines each render (levels follow the completed period)
  p.pivotLines.forEach(l => p.main.removePriceLine(l));
  p.pivotLines = levels.map(l => p.main.createPriceLine({
    price: l.value, color: l.color, lineWidth: 1, lineStyle: 2,
    axisLabelVisible: true, title: l.label,
  }));
}

function renderPanel(p: Panel) {
  const full: Bar[] = replayMode ? p.bars.slice(0, Math.min(replayIdx, p.bars.length)) : p.bars;
  let shown: Bar[];
  switch (chartType) {
    case 'heikin': shown = heikinAshi(full); break;
    case 'renko': shown = renko(full); break;
    case 'range': shown = rangeBars(full); break;
    case 'linebreak': shown = lineBreak(full); break;
    case 'pointfigure': shown = pointAndFigure(full); break;
    default: shown = full;
  }
  ensurePanelSeries(p, KIND_OF[chartType]);
  if (p.mainKind === 'candles') {
    if (chartType === 'volumecandles') {
      const maxVol = Math.max(...shown.map(b => b.volume)) || 1;
      p.main.setData(shown.map(b => {
        const a = 0.25 + 0.75 * (b.volume / maxVol);
        const col = b.close >= b.open ? `rgba(38,166,154,${a})` : `rgba(239,83,80,${a})`;
        return { time: b.time as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close, color: col, borderColor: col, wickColor: col };
      }));
    } else {
      p.main.setData(shown.map(b => ({ time: b.time as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close })));
    }
  } else if (p.mainKind === 'bars') {
    p.main.setData(shown.map(b => ({ time: b.time as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close })));
  } else if (p.mainKind === 'kagi') {
    p.main.setData(kagi(full).map(k => ({ time: k.time as UTCTimestamp, value: k.value, color: k.color })));
  } else {
    p.main.setData(shown.map(b => ({ time: b.time as UTCTimestamp, value: b.close })));
  }
  p.volume.setData(shown.map(b => ({ time: b.time as UTCTimestamp, value: b.volume, color: b.close >= b.open ? 'rgba(38,166,154,0.5)' : 'rgba(239,83,80,0.5)' })) as HistogramData[]);
  renderOverlays(p, shown);
  // keep pane set in sync with indicator toggles, then feed data
  const wantPanes = PANE_ORDER.filter(id => p.inds[id]);
  const scriptPanes = customScript && scriptEnabled && !scriptCache(p.bars).overlay ? ['custom'] : [];
  if (wantPanes.concat(scriptPanes).join(',') !== p.paneIds.join(',')) rebuildPanes(p, scriptPanes);
  setPaneData(p, shown);
  p.label.textContent = `${p.symbol} · ${p.interval}`;
  // strategy entry/exit markers
  const res = customScript && scriptEnabled ? scriptCache(p.bars) : null;
  const lastTime = shown.length ? shown[shown.length - 1].time : 0;
  if (res?.strategy) {
    if (!p.markers) p.markers = createSeriesMarkers(p.main, []);
    const marks: any[] = [];
    for (const t of res.strategy.trades) {
      if (t.entryTime <= lastTime) marks.push({ time: t.entryTime as UTCTimestamp, position: t.dir === 1 ? 'belowBar' : 'aboveBar', color: t.dir === 1 ? '#26a69a' : '#ef5350', shape: t.dir === 1 ? 'arrowUp' : 'arrowDown', text: t.dir === 1 ? 'L' : 'S' });
      if (t.exitTime <= lastTime) marks.push({ time: t.exitTime as UTCTimestamp, position: 'aboveBar', color: '#787b86', shape: 'circle', text: 'X' });
    }
    p.markers.setMarkers(marks);
  } else if (p.markers) {
    p.markers.setMarkers([]);
  }
  requestAnimationFrame(() => p.draw.redraw());
}

function renderAll() { panels.forEach(renderPanel); }

async function loadPanel(p: Panel) {
  // route by symbol: crypto quote suffixes -> Binance, everything else -> Yahoo
  const isCrypto = /(USDT|USDC|FDUSD|TUSD|BTC|ETH|BNB)$/.test(p.symbol);
  let bars: Bar[];
  let tag = '';
  if (isCrypto) {
    const url = `https://api.binance.com/api/v3/klines?symbol=${p.symbol}&interval=${p.interval}&limit=1000`;
    const res = await fetch(url);
    if (!res.ok) { statusEl.textContent = `error ${res.status} (${p.symbol})`; return; }
    const raw = (await res.json()) as unknown[][];
    bars = raw.map((k, i) => ({
      time: (Number(k[0]) / 1000 + i * 0) as UTCTimestamp,
      open: Number(k[1]), high: Number(k[2]), low: Number(k[3]), close: Number(k[4]), volume: Number(k[5]),
    }));
    tag = 'binance';
  } else {
    const res = await fetch(`${API_BASE}/api/yahoo?symbol=${encodeURIComponent(p.symbol)}&interval=${p.interval}`);
    const j = await res.json();
    if (!res.ok || j.error) { statusEl.textContent = `error: ${j.error || res.status} (${p.symbol})`; return; }
    bars = j.bars.map((b: any) => ({
      time: b.time as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume,
    }));
    tag = j.currency ? `yahoo ${j.currency}` : 'yahoo';
  }
  p.bars = bars;
  renderPanel(p);
  updateStatus(tag);
}

function loadAll() { Promise.allSettled(panels.map(loadPanel)); }

function updateStatus(tag = '') {
  const a = panels[activeIdx];
  if (a) statusEl.textContent = `${a.symbol} · ${a.interval} · ${a.bars.length} bars${tag ? ' · ' + tag : ''} · panel ${activeIdx + 1}/${panels.length}`;
}

// ---------- active panel & layout ----------
function setActive(i: number) {
  activeIdx = i;
  panels.forEach((p, j) => p.root.classList.toggle('active', j === i));
  const a = panels[i];
  if (a) { symbolInput.value = a.symbol; intervalSel.value = a.interval; }
  updateStatus();
}

const GRIDS: Record<string, string> = {
  '1': '1fr / 1fr', '2': 'repeat(2,1fr) / 1fr', '4': 'repeat(2,1fr) / repeat(2,1fr)',
  '6': 'repeat(3,1fr) / repeat(2,1fr)', '8': 'repeat(4,1fr) / repeat(2,1fr)', '16': 'repeat(4,1fr) / repeat(4,1fr)',
};

function applyLayout(n: number) {
  const first = panels[activeIdx];
  const sym = first?.symbol ?? 'BTCUSDT';
  const itv = first?.interval ?? intervalSel.value;
  destroyPanels();
  const [cols, rows] = GRIDS[String(n)].split(' / ');
  container.style.gridTemplateColumns = cols;
  container.style.gridTemplateRows = rows;
  for (let i = 0; i < n; i++) {
    panels.push(makePanel(i === 0 ? sym : WATCHLIST[i % WATCHLIST.length], itv));
  }
  setActive(0);
  loadAll();
}

// ---------- bar replay (global across panels) ----------
const replayBar = document.getElementById('replay-bar')!;
const rpSlider = document.getElementById('rp-slider') as HTMLInputElement;
const rpLabel = document.getElementById('rp-label')!;
const maxBars = () => Math.max(...panels.map(p => p.bars.length), 1);

function enterReplay() {
  replayMode = true;
  replayIdx = Math.floor(maxBars() * 0.8);
  replayBar.hidden = false;
  (document.getElementById('replay-btn') as HTMLButtonElement).textContent = '⏹ Stop';
  renderAll();
}
function exitReplay() {
  replayMode = false; stopPlay();
  replayBar.hidden = true;
  (document.getElementById('replay-btn') as HTMLButtonElement).textContent = '▶ Replay';
  renderAll();
}
function updateReplayUi() {
  rpSlider.max = String(maxBars());
  rpSlider.value = String(replayIdx);
  const a = panels[activeIdx];
  const last = a?.bars[Math.max(0, Math.min(replayIdx, a.bars.length) - 1)];
  const d = last ? new Date(last.time * 1000).toISOString().slice(0, 16).replace('T', ' ') : '';
  rpLabel.textContent = `${replayIdx}/${maxBars()} · ${d}`;
}
function step(delta: number) {
  replayIdx = Math.min(maxBars(), Math.max(10, replayIdx + delta));
  renderAll();
}
function stopPlay() {
  if (replayTimer) { clearInterval(replayTimer); replayTimer = null; }
  (document.getElementById('rp-play') as HTMLButtonElement).textContent = '▶';
}

document.getElementById('replay-btn')!.addEventListener('click', () => replayMode ? exitReplay() : enterReplay());
document.getElementById('rp-exit')!.addEventListener('click', exitReplay);
document.getElementById('rp-start')!.addEventListener('click', () => { stopPlay(); step(-1e9); });
document.getElementById('rp-end')!.addEventListener('click', () => { stopPlay(); step(1e9); });
document.getElementById('rp-back')!.addEventListener('click', () => { stopPlay(); step(-1); });
document.getElementById('rp-fwd')!.addEventListener('click', () => { stopPlay(); step(1); });
rpSlider.addEventListener('input', () => { stopPlay(); replayIdx = Number(rpSlider.value); renderAll(); });
document.getElementById('rp-play')!.addEventListener('click', function () {
  if (replayTimer) { stopPlay(); return; }
  const ms = Number((document.getElementById('rp-speed') as HTMLSelectElement).value);
  this.textContent = '⏸';
  replayTimer = setInterval(() => {
    if (replayIdx >= maxBars()) { stopPlay(); return; }
    step(1);
  }, ms);
});

// ---------- global controls ----------
// OTScript editor
let scriptCacheKey: Bar[] | null = null;
let scriptCacheVal: ReturnType<typeof runScript> | null = null;
function scriptCache(bars: Bar[]) {
  if (scriptCacheKey !== bars || !scriptCacheVal) {
    scriptCacheVal = runScript(customScript, bars);
    scriptCacheKey = bars;
  }
  return scriptCacheVal;
}

const indMenu = document.getElementById('ind-menu')!;
const scriptRow = document.createElement('label');
scriptRow.className = 'ind-row';
scriptRow.innerHTML = `<input type="checkbox" id="script-toggle" ${scriptEnabled ? 'checked' : ''}/> OTScript (custom)`;
scriptRow.querySelector('input')!.addEventListener('change', ev => {
  scriptEnabled = (ev.target as HTMLInputElement).checked;
  renderAll();
});
indMenu.appendChild(scriptRow);
const editRow = document.createElement('button');
editRow.className = 'ind-row';
editRow.textContent = '✎ Edit OTScript…';
editRow.addEventListener('click', () => {
  indMenu.hidden = true;
  (document.getElementById('script-modal') as HTMLElement).hidden = false;
  (document.getElementById('script-src') as HTMLTextAreaElement).value = customScript;
  (document.getElementById('script-err') as HTMLElement).textContent = '';
});
indMenu.appendChild(editRow);

document.getElementById('script-apply')!.addEventListener('click', () => {
  const src = (document.getElementById('script-src') as HTMLTextAreaElement).value;
  const test = runScript(src, panels[0]?.bars ?? []);
  const errEl = document.getElementById('script-err')!;
  if (test.error) { errEl.textContent = `✗ ${test.error}`; return; }
  customScript = src;
  scriptEnabled = true;
  scriptCacheKey = null;
  localStorage.setItem('otv-script', src);
  (scriptRow.querySelector('input') as HTMLInputElement).checked = true;
  (document.getElementById('script-modal') as HTMLElement).hidden = true;
  renderAll();
});
document.getElementById('script-close')!.addEventListener('click', () => {
  (document.getElementById('script-modal') as HTMLElement).hidden = true;
});

// ---------- heatmap (squarified treemap) ----------
function treemap(areas: { a: number; i: number }[], x: number, y: number, w: number, h: number, out: { x: number; y: number; w: number; h: number }[]) {
  if (!areas.length) return;
  if (areas.length === 1) { out[areas[0].i] = { x, y, w, h }; return; }
  const length = Math.min(w, h);
  const worst = (row: { a: number }[]) => {
    const area = row.reduce((s, r) => s + r.a, 0);
    const thick = area / length;
    let worstR = 0;
    for (const r of row) {
      const other = r.a / thick;
      worstR = Math.max(worstR, thick / other, other / thick);
    }
    return worstR;
  };
  const row = [areas[0]];
  const rest = areas.slice(1);
  while (rest.length) {
    const cand = [...row, rest[0]];
    if (worst(cand) <= worst(row)) row.push(rest.shift()!);
    else break;
  }
  const rowArea = row.reduce((s, r) => s + r.a, 0);
  const thick = rowArea / length;
  if (w >= h) {
    let cy = y;
    for (const it of row) {
      const ih = it.a / thick;
      out[it.i] = { x, y: cy, w: thick, h: ih };
      cy += ih;
    }
    treemap(rest, x + thick, y, w - thick, h, out);
  } else {
    let cx = x;
    for (const it of row) {
      const iw = it.a / thick;
      out[it.i] = { x: cx, y, w: iw, h: thick };
      cx += iw;
    }
    treemap(rest, x, y + thick, w, h - thick, out);
  }
}

function renderHeatmap() {
  const el = document.getElementById('heatmap')!;
  if (!scrRows.length) { el.innerHTML = '<p class="al-muted">Load the Market tab first.</p>'; return; }
  const W = el.clientWidth || 660, H = 420;
  const items = scrRows.slice(0, 60);
  const out: { x: number; y: number; w: number; h: number }[] = [];
  const totalVol = items.reduce((s, r) => s + r.quoteVolume, 0) || 1;
  const areas = items.map((r, i) => ({ a: (r.quoteVolume / totalVol) * W * H, i }));
  treemap(areas, 0, 0, W, H, out);
  el.innerHTML = '';
  el.style.position = 'relative';
  el.style.height = H + 'px';
  items.forEach((r, i) => {
    const t = out[i];
    if (!t) return;
    const c = r.changePct;
    const alpha = 0.25 + 0.75 * Math.min(1, Math.abs(c) / 6);
    const tile = document.createElement('div');
    tile.className = 'hm-tile';
    tile.style.cssText = `left:${t.x}px;top:${t.y}px;width:${t.w - 2}px;height:${t.h - 2}px;background:rgba(${c >= 0 ? '38,166,154' : '239,83,80'},${alpha});`;
    tile.innerHTML = t.w > 58 && t.h > 34 ? `<b>${r.symbol.replace('USDT', '')}</b><span>${c >= 0 ? '+' : ''}${c.toFixed(1)}%</span>` : '';
    tile.title = `${r.symbol} · ${c >= 0 ? '+' : ''}${c.toFixed(2)}% · vol $${(r.quoteVolume / 1e6).toFixed(0)}M`;
    tile.addEventListener('click', () => {
      const p = panels[activeIdx]; if (!p) return;
      p.symbol = r.symbol; symbolInput.value = p.symbol;
      scrModal.hidden = true; loadPanel(p);
    });
    el.appendChild(tile);
  });
}

// ---------- news ----------
const newsModal = document.getElementById('news-modal') as HTMLElement;
document.getElementById('news-btn')!.addEventListener('click', () => {
  newsModal.hidden = !newsModal.hidden;
  if (!newsModal.hidden) refreshNews();
});
document.getElementById('news-close')!.addEventListener('click', () => { newsModal.hidden = true; });

async function refreshNews() {
  const p = panels[activeIdx];
  const body = document.getElementById('news-body')!;
  (document.getElementById('news-sym') as HTMLElement).textContent = p?.symbol ?? '';
  if (!p) { body.innerHTML = '<p class="al-muted">No chart.</p>'; return; }
  body.innerHTML = '<p class="al-muted">Loading…</p>';
  try {
    const items = await fetch(`${API_BASE}/api/news?symbol=${encodeURIComponent(p.symbol)}`).then(r => r.json());
    if (!Array.isArray(items) || !items.length) { body.innerHTML = '<p class="al-muted">No news found.</p>'; return; }
    body.innerHTML = items.map((n: any) => {
      let ago = '';
      const t = Date.parse(n.date);
      if (!Number.isNaN(t)) {
        const m = Math.round((Date.now() - t) / 60000);
        ago = m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
      }
      return `<a class="news-row" href="${n.link}" target="_blank" rel="noopener">
        <span class="news-ago">${ago}</span><span class="news-title">${n.title}</span></a>`;
    }).join('');
  } catch {
    body.innerHTML = '<p class="al-muted">News unavailable (server not running).</p>';
  }
}

// ---------- CSV export & economic calendar ----------
document.getElementById('csv-btn')!.addEventListener('click', () => {
  const p = panels[activeIdx];
  if (!p || !p.bars.length) return;
  const rows = ['time,open,high,low,close,volume'];
  for (const b of p.bars) {
    rows.push(`${new Date(b.time * 1000).toISOString()},${b.open},${b.high},${b.low},${b.close},${b.volume}`);
  }
  const blob = new Blob([rows.join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${p.symbol}_${p.interval}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
});

const calModal = document.getElementById('cal-modal') as HTMLElement;
document.getElementById('cal-btn')!.addEventListener('click', () => {
  calModal.hidden = !calModal.hidden;
  if (!calModal.hidden) refreshCalendar();
});
document.getElementById('cal-close')!.addEventListener('click', () => { calModal.hidden = true; });

async function refreshCalendar() {
  const body = document.getElementById('cal-body')!;
  body.innerHTML = '<p class="al-muted">Loading…</p>';
  try {
    const events = await fetch(`${API_BASE}/api/calendar`).then(r => r.json());
    if (!Array.isArray(events) || !events.length) { body.innerHTML = '<p class="al-muted">Calendar unavailable (server not running).</p>'; return; }
    const IMP: Record<string, string> = { High: 'imp-high', Medium: 'imp-med', Low: 'imp-low', Holiday: 'imp-low' };
    let lastDay = '';
    body.innerHTML = events.map((e: any) => {
      const d = new Date(e.date);
      const day = d.toISOString().slice(0, 10);
      const dayHead = day !== lastDay ? `<div class="cal-day">${d.toDateString()}</div>` : '';
      lastDay = day;
      return `${dayHead}<div class="cal-row">
        <span class="cal-time">${d.toTimeString().slice(0, 5)}</span>
        <span class="cal-flag">${e.country}</span>
        <span class="cal-title">${e.title}</span>
        <span class="cal-impact ${IMP[e.impact] || 'imp-low'}">${e.impact}</span>
        <span class="cal-val">${e.forecast || '—'}</span>
        <span class="cal-val">${e.previous || '—'}</span>
      </div>`;
    }).join('');
  } catch {
    body.innerHTML = '<p class="al-muted">Calendar unavailable (server not running).</p>';
  }
}

// ---------- screener ----------
const DEFAULT_SCAN = `//@version=5
strategy("EMA cross scan", commission=0.04)
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)
strategy.entry("L", strategy.long, when=ta.crossover(fast, slow))
strategy.entry("S", strategy.short, when=ta.crossunder(fast, slow))
`;
const scrModal = document.getElementById('screener-modal') as HTMLElement;
let scrRows: any[] = [];
document.getElementById('screener-btn')!.addEventListener('click', () => {
  scrModal.hidden = !scrModal.hidden;
  if (!scrModal.hidden) refreshScreener();
});
document.getElementById('screener-close')!.addEventListener('click', () => { scrModal.hidden = true; });
for (const id of ['sc-search', 'sc-sort', 'sc-minvol', 'sc-gainers']) {
  document.getElementById(id)!.addEventListener('input', renderScreenerTable);
}
// tabs
document.getElementById('sc-tab-market')!.addEventListener('click', () => setScrTab('market'));
document.getElementById('sc-tab-scan')!.addEventListener('click', () => setScrTab('scan'));
document.getElementById('sc-tab-heat')!.addEventListener('click', () => setScrTab('heat'));
function setScrTab(tab: 'market' | 'scan' | 'heat') {
  (document.getElementById('sc-market-pane') as HTMLElement).hidden = tab !== 'market';
  (document.getElementById('sc-scan-pane') as HTMLElement).hidden = tab !== 'scan';
  (document.getElementById('sc-heat-pane') as HTMLElement).hidden = tab !== 'heat';
  document.getElementById('sc-tab-market')!.classList.toggle('on', tab === 'market');
  document.getElementById('sc-tab-scan')!.classList.toggle('on', tab === 'scan');
  document.getElementById('sc-tab-heat')!.classList.toggle('on', tab === 'heat');
  if (tab === 'heat') renderHeatmap();
}
// scan
const scanSrc = document.getElementById('scan-src') as HTMLTextAreaElement;
scanSrc.value = localStorage.getItem('otv-scan') || DEFAULT_SCAN;
document.getElementById('scan-run')!.addEventListener('click', runScan);

async function runScan() {
  const status = document.getElementById('scan-status')!;
  const out = document.getElementById('scan-results')!;
  localStorage.setItem('otv-scan', scanSrc.value);
  status.textContent = 'scanning…';
  out.innerHTML = '';
  const t0 = Date.now();
  try {
    const r = await fetch(`${API_BASE}/api/scan`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ script: scanSrc.value, interval: (document.getElementById('scan-interval') as HTMLSelectElement).value, limit: Number((document.getElementById('scan-limit') as HTMLSelectElement).value) }),
    }).then(x => x.json());
    if (r.error) { status.textContent = `✗ ${r.error}`; return; }
    status.textContent = `${r.count} pairs in ${((Date.now() - t0) / 1000).toFixed(1)}s`;
    const isStrat = r.isStrategy;
    const rows = r.results.map((x: any) => {
      if (!x.ok) return `<tr><td><b>${x.symbol}</b></td><td colspan="4" class="neg">${x.error}</td></tr>`;
      if (isStrat) return `<tr data-sym="${x.symbol}"><td><b>${x.symbol}</b></td><td class="${x.netPct >= 0 ? 'pos' : 'neg'}">${x.netPct >= 0 ? '+' : ''}${x.netPct.toFixed(1)}%</td><td>${x.winRate.toFixed(0)}%</td><td>${x.trades}</td><td class="neg">-${x.maxDD.toFixed(1)}%</td></tr>`;
      return `<tr data-sym="${x.symbol}"><td><b>${x.symbol}</b></td><td colspan="4">${x.signal ?? '—'}</td></tr>`;
    }).join('');
    out.innerHTML = `<table class="sc-table"><thead><tr><th>Symbol</th>${isStrat ? '<th>Net</th><th>Win%</th><th>Trades</th><th>MaxDD</th>' : '<th>Signal</th>'}</tr></thead><tbody>${rows}</tbody></table>`;
    out.querySelectorAll<HTMLTableRowElement>('tr[data-sym]').forEach(tr =>
      tr.addEventListener('click', () => {
        const p = panels[activeIdx]; if (!p) return;
        p.symbol = tr.dataset.sym!; symbolInput.value = p.symbol;
        scrModal.hidden = true; loadPanel(p);
      }));
  } catch (e: any) {
    status.textContent = `✗ ${e.message}`;
  }
}

async function refreshScreener() {
  const t = document.getElementById('screener-table')!;
  t.innerHTML = '<p class="al-muted">Loading…</p>';
  try {
    scrRows = await fetch(`${API_BASE}/api/screener`).then(r => r.json());
    if (!Array.isArray(scrRows) || !scrRows.length) { t.innerHTML = '<p class="al-muted">Screener unavailable — start the server (npm run server).</p>'; return; }
    renderScreenerTable();
  } catch {
    t.innerHTML = '<p class="al-muted">Screener unavailable — start the server (npm run server).</p>';
  }
}

function renderScreenerTable() {
  const q = (document.getElementById('sc-search') as HTMLInputElement).value.toUpperCase();
  const sort = (document.getElementById('sc-sort') as HTMLSelectElement).value;
  const minVol = Number((document.getElementById('sc-minvol') as HTMLInputElement).value || 0) * 1e6;
  const gainersOnly = (document.getElementById('sc-gainers') as HTMLInputElement).checked;
  let rows = scrRows.filter(r => r.symbol.includes(q) && r.quoteVolume >= minVol && (!gainersOnly || r.changePct > 0));
  rows = rows.slice().sort((a, b) => {
    if (sort === 'symbol') return a.symbol.localeCompare(b.symbol);
    if (sort === 'changePctA') return a.changePct - b.changePct;
    return b[sort] - a[sort];
  });
  (document.getElementById('screener-count') as HTMLElement).textContent = `${rows.length} pairs`;
  const fmt = (n: number) => n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : n.toFixed(2);
  document.getElementById('screener-table')!.innerHTML = `
    <table class="sc-table"><thead><tr><th>Symbol</th><th>Price</th><th>24h %</th><th>24h Vol</th><th>High</th><th>Low</th></tr></thead>
    <tbody>${rows.slice(0, 60).map(r =>
      `<tr data-sym="${r.symbol}"><td><b>${r.symbol}</b></td><td>${r.price < 1 ? r.price.toPrecision(4) : r.price.toFixed(2)}</td>` +
      `<td class="${r.changePct >= 0 ? 'pos' : 'neg'}">${r.changePct >= 0 ? '+' : ''}${r.changePct.toFixed(2)}%</td>` +
      `<td>$${fmt(r.quoteVolume)}</td><td>${fmt(r.high)}</td><td>${fmt(r.low)}</td></tr>`).join('')}
    </tbody></table>`;
  document.querySelectorAll<HTMLTableRowElement>('#screener-table tr[data-sym]').forEach(tr =>
    tr.addEventListener('click', () => {
      const p = panels[activeIdx];
      if (!p) return;
      p.symbol = tr.dataset.sym!;
      symbolInput.value = p.symbol;
      scrModal.hidden = true;
      loadPanel(p);
    }));
}

// ---------- alerts ----------
const alertsModal = document.getElementById('alerts-modal') as HTMLElement;
document.getElementById('alerts-btn')!.addEventListener('click', () => {
  alertsModal.hidden = !alertsModal.hidden;
  if (!alertsModal.hidden) {
    const p = panels[activeIdx];
    if (p) {
      (document.getElementById('al-symbol') as HTMLElement).textContent = p.symbol;
      const last = p.bars.at(-1);
      if (last) (document.getElementById('al-level') as HTMLInputElement).value = String(Math.round(last.close * 100) / 100);
    }
    refreshAlerts();
  }
});
document.getElementById('alerts-close')!.addEventListener('click', () => { alertsModal.hidden = true; });

document.getElementById('al-create')!.addEventListener('click', async () => {
  const errEl = document.getElementById('alerts-err')!;
  errEl.textContent = '';
  const symbol = (document.getElementById('al-symbol') as HTMLElement).textContent || '';
  const dir = (document.getElementById('al-dir') as HTMLSelectElement).value;
  const level = Number((document.getElementById('al-level') as HTMLInputElement).value);
  const webhook = (document.getElementById('al-webhook') as HTMLInputElement).value.trim();
  const r = await fetch(`${API_BASE}/api/alerts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol, dir, level, webhook }) });
  if (!r.ok) { errEl.textContent = (await r.json()).error || 'failed'; return; }
  (document.getElementById('al-webhook') as HTMLInputElement).value = '';
  refreshAlerts();
});

async function refreshAlerts() {
  const list = document.getElementById('alerts-list')!;
  try {
    const [alerts, prices] = await Promise.all([
      fetch(`${API_BASE}/api/alerts`).then(r => r.json()),
      fetch(`${API_BASE}/api/prices`).then(r => r.json()),
    ]);
    if (!Array.isArray(alerts)) { list.innerHTML = '<p class="al-muted">Alert server not running (npm run server).</p>'; return; }
    list.innerHTML = alerts.map((a: any) => {
      const px = prices[a.symbol];
      const dist = px ? `${(((a.level - px) / px) * 100).toFixed(2)}% away` : '';
      const fired = a.lastFired ? new Date(a.lastFired).toLocaleTimeString() : 'armed';
      return `<div class="al-row">
        <b>${a.symbol}</b> <span class="al-muted">${a.dir}</span> <b>${a.level}</b>
        <span class="al-muted">${dist} · ${fired}${a.fires ? ` · ${a.fires} fired` : ''}</span>
        <button class="al-del" data-id="${a.id}">✕</button>
      </div>`;
    }).join('') || '<p class="al-muted">No alerts yet.</p>';
    list.querySelectorAll<HTMLButtonElement>('.al-del').forEach(btn =>
      btn.addEventListener('click', async () => { await fetch(`${API_BASE}/api/alerts/${btn.dataset.id}`, { method: 'DELETE' }); refreshAlerts(); }));
  } catch {
    list.innerHTML = '<p class="al-muted">Alert server not reachable — start it with <code>npm run server</code>.</p>';
  }
}
setInterval(() => { if (!alertsModal.hidden) refreshAlerts(); }, 15000);

// ---------- strategy tester ----------
document.getElementById('tester-btn')!.addEventListener('click', () => {
  const modal = document.getElementById('tester-modal') as HTMLElement;
  modal.hidden = !modal.hidden;
  if (!modal.hidden) renderTester();
});
document.getElementById('tester-close')!.addEventListener('click', () => {
  (document.getElementById('tester-modal') as HTMLElement).hidden = true;
});

function renderTester() {
  const p = panels[activeIdx];
  const out = document.getElementById('tester-body')!;
  const dl = (name: string, content: string, type: string) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type }));
    a.download = name; a.click(); URL.revokeObjectURL(a.href);
  };
  document.getElementById('tester-csv')!.onclick = () => {
    const p = panels[activeIdx]; if (!p) return;
    const res = scriptCache(p.bars);
    if (!res?.strategy) return;
    const rows = ['side,entry_time,entry_price,exit_time,exit_price,pnl_pct'];
    for (const t of res.strategy.trades) {
      rows.push(`${t.dir === 1 ? 'long' : 'short'},${new Date(t.entryTime * 1000).toISOString()},${t.entryPrice},${new Date(t.exitTime * 1000).toISOString()},${t.exitPrice},${t.pnlPct.toFixed(4)}`);
    }
    dl(`${p.symbol}_${p.interval}_trades.csv`, rows.join('\n'), 'text/csv');
  };
  document.getElementById('tester-html')!.onclick = () => {
    const p = panels[activeIdx]; if (!p) return;
    const res = scriptCache(p.bars);
    if (!res?.strategy) return;
    const st = res.strategy.stats;
    const eq = res.strategy.equity;
    const w = 700, h = 140;
    const vals = eq.map(e => e.value);
    const lo = Math.min(...vals), hi = Math.max(...vals);
    const pts = eq.map((e, i) => `${(i / (eq.length - 1)) * w},${h - ((e.value - lo) / (hi - lo || 1)) * (h - 8) - 4}`).join(' ');
    const rows = res.strategy.trades.map(t =>
      `<tr><td>${new Date(t.entryTime * 1000).toISOString().slice(0, 16).replace('T', ' ')}</td><td class="${t.dir === 1 ? 'pos' : 'neg'}">${t.dir === 1 ? 'Long' : 'Short'}</td><td>${t.entryPrice.toFixed(2)}</td><td>${t.exitPrice.toFixed(2)}</td><td class="${t.pnlPct >= 0 ? 'pos' : 'neg'}">${t.pnlPct >= 0 ? '+' : ''}${t.pnlPct.toFixed(2)}%</td></tr>`).join('');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>OPEN-VIEW strategy report — ${p.symbol}</title>
<style>body{font-family:-apple-system,Segoe UI,sans-serif;background:#131722;color:#d1d4dc;max-width:760px;margin:24px auto;padding:0 16px}
h1{font-size:20px}h1 span{color:#787b86;font-weight:400;font-size:14px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:16px 0}
.grid div{background:#1e222d;border-radius:8px;padding:10px 12px}.grid span{display:block;font-size:11px;color:#787b86}
.pos{color:#26a69a}.neg{color:#ef5350}b{font-size:16px}
table{width:100%;border-collapse:collapse;font-size:12px}th{text-align:left;color:#787b86;padding:4px 6px;border-bottom:1px solid #2a2e39}td{padding:4px 6px;border-bottom:1px solid #1e222d}</style>
</head><body>
<h1>${res.name} <span>· ${p.symbol} · ${p.interval} · generated by OPEN-VIEW</span></h1>
<div class="grid">
<div><span>Net profit</span><b class="${st.netPct >= 0 ? 'pos' : 'neg'}">${st.netPct >= 0 ? '+' : ''}${st.netPct.toFixed(2)}%</b></div>
<div><span>Trades</span><b>${st.trades}</b></div>
<div><span>Win rate</span><b>${st.winRate.toFixed(1)}%</b></div>
<div><span>Profit factor</span><b>${st.profitFactor === Infinity ? '∞' : st.profitFactor.toFixed(2)}</b></div>
<div><span>Max drawdown</span><b class="neg">${st.maxDDPct.toFixed(2)}%</b></div>
<div><span>Avg trade</span><b class="${st.avgPct >= 0 ? 'pos' : 'neg'}">${st.avgPct >= 0 ? '+' : ''}${st.avgPct.toFixed(2)}%</b></div>
</div>
<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" style="background:#1e222d;border-radius:8px"><polyline fill="none" stroke="#2962ff" stroke-width="1.5" points="${pts}"/></svg>
<table><thead><tr><th>Entry</th><th>Side</th><th>In</th><th>Out</th><th>P&L</th></tr></thead><tbody>${rows}</tbody></table>
</body></html>`;
    dl(`${p.symbol}_${p.interval}_report.html`, html, 'text/html');
  };
  if (!p) { out.innerHTML = '<p class="muted">No chart.</p>'; return; }
  if (!customScript) { out.innerHTML = '<p class="muted">Write a strategy script first: ƒx Indicators → ✎ Edit OTScript…</p>'; return; }
  const res = scriptCache(p.bars);
  if (res.error) { out.innerHTML = `<p class="serr">✗ ${res.error}</p>`; return; }
  if (!res.strategy) { out.innerHTML = '<p class="muted">This script is an indicator. Add <code>strategy.entry(..., when=...)</code> calls to backtest.</p>'; return; }
  const st = res.strategy.stats;
  const eq = res.strategy.equity;
  // equity sparkline (SVG)
  const w = 560, h = 90;
  const vals = eq.map(e => e.value);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const pts = eq.map((e, i) => `${(i / (eq.length - 1)) * w},${h - ((e.value - lo) / (hi - lo || 1)) * (h - 6) - 3}`).join(' ');
  const rows = res.strategy.trades.slice(-40).reverse().map(t =>
    `<tr><td>${new Date(t.entryTime * 1000).toISOString().slice(0, 16).replace('T', ' ')}</td>` +
    `<td class="${t.dir === 1 ? 'pos' : 'neg'}">${t.dir === 1 ? 'Long' : 'Short'}</td>` +
    `<td>${t.entryPrice.toFixed(2)}</td><td>${t.exitPrice.toFixed(2)}</td>` +
    `<td class="${t.pnlPct >= 0 ? 'pos' : 'neg'}">${t.pnlPct >= 0 ? '+' : ''}${t.pnlPct.toFixed(2)}%</td></tr>`
  ).join('');
  out.innerHTML = `
    <div class="stats-grid">
      <div><span class="muted">Net profit</span><b class="${st.netPct >= 0 ? 'pos' : 'neg'}">${st.netPct >= 0 ? '+' : ''}${st.netPct.toFixed(2)}%</b></div>
      <div><span class="muted">Trades</span><b>${st.trades}</b></div>
      <div><span class="muted">Win rate</span><b>${st.winRate.toFixed(1)}%</b></div>
      <div><span class="muted">Profit factor</span><b>${st.profitFactor === Infinity ? '∞' : st.profitFactor.toFixed(2)}</b></div>
      <div><span class="muted">Max drawdown</span><b class="neg">${st.maxDDPct.toFixed(2)}%</b></div>
      <div><span class="muted">Avg trade</span><b class="${st.avgPct >= 0 ? 'pos' : 'neg'}">${st.avgPct >= 0 ? '+' : ''}${st.avgPct.toFixed(2)}%</b></div>
    </div>
    <svg id="eq-curve" viewBox="0 0 ${w} ${h}" width="100%" height="${h}"><polyline fill="none" stroke="#2962ff" stroke-width="1.5" points="${pts}"/></svg>
    <table class="trades"><thead><tr><th>Entry</th><th>Side</th><th>In</th><th>Out</th><th>P&L</th></tr></thead><tbody>${rows || '<tr><td colspan=5 class="muted">No trades</td></tr>'}</tbody></table>
    <p class="muted">${p.symbol} · ${p.interval} · commission ${'0.04'}%/side</p>`;
}

// indicators dropdown menu
for (const ind of INDICATORS) {
  const row = document.createElement('label');
  row.className = 'ind-row';
  row.innerHTML = `<input type="checkbox" data-ind-id="${ind.id}"/> ${ind.name}`;
  row.querySelector('input')!.addEventListener('change', ev => {
    const on = (ev.target as HTMLInputElement).checked;
    panels.forEach(p => { p.inds[ind.id] = on; });
    renderAll();
  });
  indMenu.appendChild(row);
}
document.getElementById('ind-btn')!.addEventListener('click', () => { indMenu.hidden = !indMenu.hidden; });

document.querySelectorAll<HTMLButtonElement>('#indicator-buttons button').forEach(btn => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.ind as string;
    const on = !panels[0]?.inds[key];
    panels.forEach(p => { p.inds[key] = on; });
    btn.classList.toggle('on', on);
    renderAll();
  });
});
document.getElementById('chart-type')!.addEventListener('change', function () {
  chartType = (this as HTMLSelectElement).value; renderAll();
});

// drawing tools
document.querySelectorAll<HTMLButtonElement>('#draw-tools button').forEach(btn => {
  btn.addEventListener('click', () => {
    const tool = btn.dataset.tool as DrawType | 'none' | 'clear';
    if (tool === 'clear') {
      const p = panels[activeIdx];
      if (p) { p.draw.drawings = []; saveDrawings(p.symbol, p.interval, []); p.draw.redraw(); }
      return;
    }
    const t = tool === 'none' ? null : tool;
    currentTool = currentTool === t ? null : t;
    document.querySelectorAll<HTMLButtonElement>('#draw-tools button').forEach(b => b.classList.toggle('on', b.dataset.tool === (currentTool ?? 'none')));
    panels.forEach(p => p.draw.setInteractive(currentTool !== null));
  });
});
symbolInput.addEventListener('change', () => {
  const p = panels[activeIdx]; if (!p) return;
  p.symbol = symbolInput.value.toUpperCase().trim();
  p.draw.drawings = loadDrawings(p.symbol, p.interval);
  loadPanel(p);
});
intervalSel.addEventListener('change', () => {
  const p = panels[activeIdx]; if (!p) return;
  p.interval = intervalSel.value;
  p.draw.drawings = loadDrawings(p.symbol, p.interval);
  loadPanel(p);
});
layoutSel.addEventListener('change', () => applyLayout(Number(layoutSel.value)));

// ---------- watchlist (editable, persisted in localStorage) ----------
let watchlist: string[];
try { watchlist = JSON.parse(localStorage.getItem('otv-watchlist') || '[]'); } catch { watchlist = []; }
if (!Array.isArray(watchlist) || !watchlist.length) watchlist = [...WATCHLIST];
const saveWatchlist = () => localStorage.setItem('otv-watchlist', JSON.stringify(watchlist));

function renderWatchlist() {
  const wl = document.getElementById('watchlist')!;
  const dl = document.getElementById('symbols')!;
  wl.innerHTML = '';
  dl.innerHTML = '';
  for (const s of watchlist) {
    const opt = document.createElement('option'); opt.value = s; dl.appendChild(opt);
    const row = document.createElement('div');
    row.className = 'wl-row';
    row.innerHTML = `<span>${s}</span><button class="wl-del" title="Remove">✕</button>`;
    row.addEventListener('click', () => {
      const p = panels[activeIdx]; if (!p) return;
      p.symbol = s; symbolInput.value = s; loadPanel(p);
    });
    row.querySelector('.wl-del')!.addEventListener('click', (e) => {
      e.stopPropagation();
      watchlist = watchlist.filter(x => x !== s);
      saveWatchlist(); renderWatchlist();
    });
    wl.appendChild(row);
  }
  const add = document.createElement('div');
  add.className = 'wl-add';
  add.innerHTML = `<input id="wl-input" placeholder="Add symbol…" spellcheck="false"/><button id="wl-add-btn">+</button>`;
  const commit = () => {
    const inp = add.querySelector('input') as HTMLInputElement;
    const sym = inp.value.toUpperCase().trim();
    if (sym && !watchlist.includes(sym)) { watchlist.push(sym); saveWatchlist(); renderWatchlist(); }
  };
  add.querySelector('#wl-add-btn')!.addEventListener('click', commit);
  add.querySelector('input')!.addEventListener('keydown', e => { if ((e as KeyboardEvent).key === 'Enter') commit(); });
  wl.appendChild(add);
}
renderWatchlist();

applyLayout(1);
