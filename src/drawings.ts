import type { IChartApi } from 'lightweight-charts';

/* eslint-disable @typescript-eslint/no-explicit-any */

export type DrawType = 'trend' | 'hline' | 'vline' | 'rect' | 'fib';
export interface Anchor { time: number; price: number }
export interface Drawing { type: DrawType; pts: Anchor[]; color: string }

const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const COLORS = ['#2962ff', '#26a69a', '#ef5350', '#ff9800', '#ab47bc'];

export class DrawLayer {
  svg: SVGSVGElement;
  drawings: Drawing[] = [];
  private dragging = false;
  private draft: Drawing | null = null;
  private getTool: () => DrawType | null;
  private onChange: () => void;

  constructor(private chart: IChartApi, private mainGetter: () => any, host: HTMLElement, getTool: () => DrawType | null, onChange: () => void) {
    this.getTool = getTool;
    this.onChange = onChange;
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:10;';;
    host.appendChild(this.svg);
    this.svg.addEventListener('pointerdown', e => this.down(e));
    this.svg.addEventListener('pointermove', e => this.move(e));
    this.svg.addEventListener('pointerup', e => this.up(e));
  }

  setInteractive(on: boolean) { this.svg.style.pointerEvents = on ? 'auto' : 'none'; }

  // client coords -> chart coords
  private get main(): any { return this.mainGetter(); }

  private toAnchor(e: PointerEvent): Anchor | null {
    const r = this.svg.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const t = this.chart.timeScale().coordinateToTime(x);
    const price = this.main.coordinateToPrice(y);
    if (t == null || price == null) return null;
    return { time: Number(t), price: Number(price) };
  }

  private down(e: PointerEvent) {
    const tool = this.getTool();
    if (!tool) return;
    e.preventDefault();
    const a = this.toAnchor(e);
    if (!a) return;
    if (tool === 'hline' || tool === 'vline') {
      this.drawings.push({ type: tool, pts: [a], color: COLORS[0] });
      this.redraw(); this.onChange();
      return;
    }
    this.dragging = true;
    this.draft = { type: tool, pts: [a, a], color: COLORS[0] };
    this.svg.setPointerCapture(e.pointerId);
  }

  private move(e: PointerEvent) {
    if (!this.dragging || !this.draft) return;
    const a = this.toAnchor(e);
    if (a) { this.draft.pts[1] = a; this.redraw(); }
  }

  private up(e: PointerEvent) {
    if (!this.dragging || !this.draft) return;
    this.dragging = false;
    const a = this.toAnchor(e);
    if (a) this.draft.pts[1] = a;
    // ignore degenerate clicks on two-anchor tools
    const [p1, p2] = this.draft.pts;
    const degenerate = p1.time === p2.time && Math.abs(p1.price - p2.price) < 1e-9;
    if (!degenerate) this.drawings.push(this.draft);
    this.draft = null;
    this.redraw(); this.onChange();
  }

  private xy(a: Anchor): [number, number] | null {
    const x = this.chart.timeScale().timeToCoordinate(a.time as any);
    const y = this.main.priceToCoordinate(a.price);
    if (x == null || y == null) return null;
    return [x, y];
  }

  private el(tag: string, attrs: Record<string, string | number>, text?: string) {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    if (text !== undefined) e.textContent = text;
    this.svg.appendChild(e);
    return e;
  }

  redraw() {
    const w = this.svg.clientWidth || this.svg.parentElement?.clientWidth || 0;
    const h = this.svg.clientHeight || this.svg.parentElement?.clientHeight || 0;
    this.svg.innerHTML = '';
    const all = this.draft ? [...this.drawings, this.draft] : this.drawings;
    for (const d of all) {
      if (d.type === 'hline') {
        const y = this.xy(d.pts[0]); if (!y) continue;
        this.el('line', { x1: 0, y1: y[1], x2: w, y2: y[1], stroke: d.color, 'stroke-width': 1.5 });
        this.el('text', { x: 6, y: y[1] - 4, fill: d.color, 'font-size': 10 }, d.pts[0].price.toFixed(2));
      } else if (d.type === 'vline') {
        const x = this.xy(d.pts[0]); if (!x) continue;
        this.el('line', { x1: x[0], y1: 0, x2: x[0], y2: h, stroke: d.color, 'stroke-width': 1.5 });
      } else {
        const a = this.xy(d.pts[0]), b = this.xy(d.pts[1]);
        if (!a || !b) continue;
        const [x1, y1] = a, [x2, y2] = b;
        if (d.type === 'trend') {
          this.el('line', { x1, y1, x2, y2, stroke: d.color, 'stroke-width': 1.5 });
        } else if (d.type === 'rect') {
          this.el('rect', { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1), fill: `${d.color}22`, stroke: d.color, 'stroke-width': 1 });
        } else if (d.type === 'fib') {
          const p1 = d.pts[0].price, p2 = d.pts[1].price;
          const left = Math.min(x1, x2), right = Math.max(x1, x2);
          for (const lvl of FIB_LEVELS) {
            const price = p1 + (p2 - p1) * lvl;
            const y = this.main.priceToCoordinate(price);
            if (y == null) continue;
            this.el('line', { x1: left, y1: y, x2: right, y2: y, stroke: d.color, 'stroke-width': 1, 'stroke-dasharray': '4 3' });
            this.el('text', { x: right + 4, y: y - 3, fill: d.color, 'font-size': 10 }, `${lvl.toFixed(3)} · ${price.toFixed(2)}`);
          }
          this.el('line', { x1, y1, x2, y2, stroke: `${d.color}88`, 'stroke-width': 1 });
        }
      }
    }
  }
}

export function loadDrawings(symbol: string, interval: string): Drawing[] {
  try { return JSON.parse(localStorage.getItem(`otv-d:${symbol}:${interval}`) || '[]'); } catch { return []; }
}
export function saveDrawings(symbol: string, interval: string, ds: Drawing[]) {
  localStorage.setItem(`otv-d:${symbol}:${interval}`, JSON.stringify(ds));
}
export { COLORS as DRAW_COLORS };
