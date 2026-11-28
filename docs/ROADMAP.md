# OPEN-VIEW — Feature Roadmap

Researched from tradingview.com/features + /pricing (Nov 2025). Goal: match or beat every
tier-gated TV feature, free.

## 1. Charting core (Phase 1 — now)
- [x] Candlestick chart, volume pane (lightweight-charts v5)
- [x] Symbol search + interval switcher (1m → 1M)
- [x] Live data (Binance public API), SMA/EMA/RSI overlays
- [x] Chart types: candles, bars, line, area, Heikin Ashi, Renko, Range bars, Line-break (3-line), Kagi, Point & Figure, Volume candles
- [ ] Kagi thick/thin line-weight at reversals (cosmetic)
- [x] Multi-chart layouts (up to 16 panes, symbol/interval/crosshair sync)
- [ ] Log/auto scale, percent mode, compare symbol overlay
- [x] Bar replay (scrub historical bars forward — TV paywalls this)
- [ ] Custom intervals incl. seconds & tick bars

## 2. Indicators & studies
- [ ] Unlimited indicators per chart (TV: 2–25 by tier)
- [x] Built-in set: MA family (SMA/EMA), BB, ATR, MACD, Stoch, RSI, OBV, VWAP,
      Supertrend, Donchian — with add/remove indicator menu, own panes per pane-indicator
- [x] Unlimited indicators per chart (TV: 2–25 by tier)
- [x] Ichimoku Cloud (tenkan/kijun/senkou A+B into the future/chikou) + Pivot Points (classic, previous day/month via price lines)
- [ ] Indicator params UI (period/multiplier editing)
- [x] Indicators on indicators (partial: any overlay/pane combo can be stacked; study-on-study chaining later)
- [ ] Indicator templates (save/load sets)
- [ ] Volume profile (session + visible-range), TPO, volume footprint (orderflow pack)

## 3. Drawing tools (Phase 2)
- [x] Trend lines, horizontal/vertical lines, rectangles
- [x] Fib retracement (7 levels with price labels), drawings saved per symbol+interval (localStorage),
      re-anchored through pan/zoom/reload, work on every panel in multi-chart layouts
- [ ] Fib extension, Elliott waves, measure tool, long/short position tools with R:R
- [ ] Magnet/snap modes, drawings synced across layouts, color picker
- [ ] Auto candlestick pattern detection, auto chart patterns (head&shoulders, triangles)

## 4. Scripting — OTScript (Phase 2)
- [x] OTScript v1 engine: Pine-compatible subset, vectorized interpreter
      (assignments, plot/hline/indicator(overlay=), ta.sma/ema/rma/wma/highest/lowest/
      change/mom/tr/atr/rsi/crossover/crossunder/cum, math.*, nz, history x[n],
      ternary, and/or/not, comparisons, color.* constants)
- [x] Script editor modal with live error reporting, script persisted in localStorage
- [x] Custom script renders as overlay or own pane, works with replay + multi-chart
- [x] Strategy scripts: strategy() header + strategy.entry/close/close_all(when=),
      broker emulator (close fills, reversals, commission), trade log, equity curve
- [x] Strategy tester: net %, win rate, profit factor, max drawdown, avg trade,
      equity sparkline, trades table; long/short/exit markers on chart
- [x] Report export: trades.csv + self-contained HTML report (stats, equity curve, trade list)
- [ ] Script publishing/sharing in-app (open community scripts, no invite-only paywall)

## 5. Alerts (Phase 3)
- [x] Unlimited alerts (TV: 20–1000 by tier) — self-hosted alert server (Fastify, :8787)
- [x] Price cross above/below with true crossing semantics (fires on state change, not latching;
      re-arms on level edit; unit-tested for all 6 cross cases)
- [x] Webhook delivery (POST JSON — works with Discord/Telegram gateways), 15s polling engine,
      alerts persisted to server/alerts.json
- [x] Alerts UI: create from active panel (level prefilled with last close), live list with
      distance-to-level, fired count/timestamp, delete
- [ ] Indicator/script-condition alerts (OTScript expressions)
- [ ] Drawing triggers, multi-condition AND/OR

## 6. Screeners (Phase 3)
- [x] Crypto screener: 250 USDT pairs by volume, server endpoint with 30s cache
- [x] Filters: symbol search, min 24h volume, gainers-only; sort by volume/change/A-Z
- [x] Click row → loads symbol into the active chart panel
- [ ] Stock / ETF / FX screeners (needs extra data providers)
- [ ] Multi-timeframe columns, custom filter expressions
- [x] OTScript screener: run your script across the whole market (⚡ scan tab —
      strategy scripts get per-symbol backtest stats ranked best-to-worst;
      indicator scripts get last plot value; click row → chart)
- [x] Heatmap — squarified treemap of top 60 pairs (size=volume, color=24h change), click to chart

## 7. Data & watchlists
- [x] Watchlists, synced across devices (self-hosted account system) — watchlist sidebar (local, per session)
- [x] Data providers pluggable: **Binance** (crypto, 7 intervals) + **Yahoo Finance** (stocks/ETFs/
      forex/indices via /api/yahoo proxy, 1m→1w incl. UTC-aligned 4h aggregation),
      auto-routed by symbol suffix
- [ ] More providers: Alpha Vantage, Polygon, broker feeds
- [x] Editable watchlist — add/remove symbols, persisted locally (no accounts by design:
      open-source, data stays on your machine)
- [ ] Optional watchlist sync across devices (file export/import or self-hosted, if wanted)
- [x] Export chart data CSV (TV paywalls this) — ⬇ CSV button exports the active
      panel's bars (ISO time, OHLCV) named symbol_interval.csv
- [x] Economic calendar — ForexFactory weekly feed via /api/calendar (1h cache),
      day-grouped modal with impact badges (High/Med/Low), forecast/previous values
- [x] News feed per symbol — 📰 modal: Yahoo Finance RSS for stocks, Google News RSS
      for crypto (base-asset mapping), 5min server cache, time-ago + source links

## 8. Social / AI (Phase 4)
- [ ] Trade ideas publishing (text + chart snapshots)
- [ ] AI assistant: chart Q&A, auto indicator suggestions (TV charges "AI Copilot")
- [ ] MCP server so coding agents can query charts/screeners

## 9. Platform
- [ ] Web app (Vite), desktop wrapper (Tauri), PWA mobile
- [ ] Dark/light themes, full keyboard shortcuts, command palette (Ctrl+K)
- [ ] Layout save/load/share
