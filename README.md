# OPEN-VIEW

![screenshot](docs/screenshot.png)

An open-source TradingView alternative. Free forever, self-hostable, no paywalls on indicators, alerts or scripting.

**What's inside (all free, all unlimited):**

- 📈 **11 chart types** — candles, bars, line, area, Heikin Ashi, Renko, Range, Line-break, Kagi, Point & Figure, Volume candles
- ⏪ **Bar replay** — scrub history bar by bar, indicators recompute without lookahead
- 🖥 **Multi-chart layouts** — up to 16 charts, crosshair + time-axis sync
- ✏️ **Drawing tools** — trend/horizontal/vertical lines, rectangles, Fibonacci retracement; persisted per symbol+interval
- 🧮 **11 built-in indicators** — SMA, EMA, Bollinger, VWAP, Supertrend, Donchian, RSI, MACD, Stochastic, ATR, OBV (TV allows 2–25 by tier; we allow unlimited)
- 📜 **OTScript** — Pine-compatible scripting subset with in-browser editor and live errors
- 🧪 **Strategy backtester** — broker emulator, equity curve, win rate / profit factor / max drawdown, trade markers on chart
- 🔔 **Unlimited alerts** — self-hosted server, webhook delivery (Discord/Telegram gateways work as-is)
- 📊 **Market screener** — 250 crypto pairs with filters, plus **⚡ OTScript scan**: run your strategy across the whole market and rank symbols by backtest results
- 💹 **Data** — Binance (crypto) + Yahoo Finance (stocks, ETFs, forex, indices), auto-routed
- 📅 **Economic calendar** + **CSV export** (TV paywalls both)

## Mission

TradingView locks its best features behind $12–60/mo tiers (indicator limits, alert limits,
bar replay, volume profile, AI screener). OPEN-VIEW gives all of it away:
unlimited indicators, unlimited alerts, open scripting, your own data sources.

## Concepts borrowed (with credit)

| Source repo | What we take from it |
|---|---|
| `vendor/lightweight-charts` | Core charting engine (official TradingView lib, Apache-2.0) — candles, series, panes |
| `vendor/trading-vue-js` | Hackable overlay/drawing system, "anything on top of charts" philosophy |
| `vendor/OpenPineScript` | Local Pine Script v1–v6 execution engine → basis of our `OTScript` |
| `vendor/degenview` | Pine Script support in an open charting app |
| `vendor/Vela` (LuxAlgo) | Fast web chart rendering, extension model |
| `vendor/OpenCharts` | Simple self-hosted charting UX |
| `vendor/TradingView-Screener`, `vendor/tvscreener` | Screener API concepts & filter model |
| `vendor/lightweight-charts-python` | Python bridge for backtesting/data |
| `vendor/awesome-pinescript` | Indicator library reference (100+ community scripts to port) |

## Quick start

```bash
npm install
npm run server &   # alerts / screener / calendar / scan API on :8787
npm run dev        # http://localhost:5173
```

Production: `npm run build`, serve `dist/`, proxy `/api` to `:8787`.

## Desktop app (Tauri)

```bash
npm run build
npx tauri build        # needs Rust 1.92+ + webkit2gtk-4.1-dev
```

Artifacts land in `src-tauri/target/release/bundle/` — `.deb` and `.AppImage` on Linux
(3 MB / 79 MB). The desktop app talks to the local API server at `http://127.0.0.1:8787`,
so start `npm run server` alongside it (alerts, screener, calendar, news, scan).
Charting, indicators, scripting and backtesting work fully offline.

## Stack

- **Frontend:** TypeScript + Vite + lightweight-charts v5 (charting core)
- **Scripting:** OTScript (Pine-compatible subset → JS transpile) — phase 2
- **Backend:** Node (Fastify) or Python (FastAPI) — data proxy, screener, alerts — phase 2
- **Data:** free sources first (Binance public API, Yahoo Finance), pluggable providers

## Quick start

```bash
npm install
npm run dev      # http://localhost:5173
```

## Status

Phase 1 (this repo now): charting core — candles, volume, SMA/EMA/RSI, symbol + interval
switching, live crypto data, watchlist. See `docs/ROADMAP.md` for the full plan.
