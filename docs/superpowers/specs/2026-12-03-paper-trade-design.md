# Design Specification — Personal AI-Assisted Options & Equity Paper Trading Platform

**Date:** 2026-12-03  
**Target Directory:** `d:\repo\New folder\new repo`  
**Deployment Target:** Oracle Cloud Always Free Ampere A1 (`linux/arm64`, 2 OCPUs / 12 GB RAM, Docker Compose over private network)  
**Primary Purpose:** Personal single-user options & equity paper trading platform engineered to showcase low-latency request handling, event-driven microservice architecture, Black-Scholes options analytics, and AI-assisted trading workflows.

---

## 1. System Architecture & Service Topology

### 1.1 Workspace Structure
```text
new repo/
├── caddy/
│   └── Caddyfile
├── docs/
│   └── superpowers/specs/2026-12-03-paper-trade-design.md
├── packages/
│   └── shared/                 # Shared TS types, Zod schemas, Redis channel constants, BSM & math utils
├── services/
│   ├── api-gateway/            # Fastify HTTP + WebSocket Hub (internal port 4000)
│   ├── market-ingestor/        # NSE adapter, Global Macro poller, 24/7 Replay Driver (internal port 4001)
│   ├── analytics-service/      # Candles, indicators, BSM Greeks, Breakeven, Pattern Engine (internal port 4002)
│   ├── trading-engine/         # Order/Margin/Risk validator, O(1) trigger matcher, Postgres ACID ledger (internal port 4003)
│   └── ai-copilot/             # Gemini / OpenRouter / Ollama router, range Q&A, pattern scorer, journal (internal port 4004)
├── apps/
│   └── web/                    # React + Vite + TypeScript + Tailwind + TradingView lightweight-charts SPA
├── scripts/
│   ├── benchmark.ts            # Gateway latency & WS fan-out benchmark
│   └── seed-replay.ts          # Seeds recorded NIFTY/BANKNIFTY session for instant out-of-box Replay
├── docker-compose.yml
├── .env.example
├── package.json                # npm workspaces monorepo
└── tsconfig.base.json
```

### 1.2 Network & Communication Topology
- **Public Exposure:** Only **Caddy** (`80/443`) is published on the host network. Caddy serves the compiled `apps/web` static bundle with gzip/zstd compression and reverse-proxies `/api/*` and `/ws` to `api-gateway:4000`.
- **Private Network (`paper_trade_net`):** All 5 Node.js/TypeScript services, `redis:6379`, and `postgres:5432` communicate exclusively over internal Docker DNS.
- **Communication Patterns:**
  - **CQRS-Style Hot Reads (`<5 ms` target):** `api-gateway` reads pre-computed JSON snapshots directly from Redis (`cache:indices`, `cache:quote:<symbol>`, `cache:chain:<symbol>:<expiry>`, `cache:candles:<symbol>:<tf>`, `cache:patterns:<symbol>:<tf>`, `cache:macro`, `cache:replay:status`) without hitting upstream NSE or running heavy computations on the request path.
  - **Event Backbone (Redis Streams & Pub/Sub):**
    - `stream:ticks` (Redis Stream, capped `MAXLEN ~ 5000`) carries normalized index, equity, option-chain, and macro snapshots from `market-ingestor` to `analytics-service` and `trading-engine`.
    - `pubsub:candles`, `pubsub:patterns`, `pubsub:orders`, `pubsub:ai_alerts`, `pubsub:macro` carry real-time updates to `api-gateway` for WebSocket fan-out and to `ai-copilot` for reactive pattern/journal hooks.
  - **Synchronous Internal HTTP:** `api-gateway` forwards commands (`POST /orders`, `DELETE /orders/:id`, `POST /positions/:instrumentKey/square-off`, `POST /patterns`, `POST /analytics/breakeven`, `POST /ai/analyze-range`, `POST /ai/risk-check`, `POST /replay/control`) over Fastify internal HTTP with `X-Request-Id` correlation headers and strict timeouts (`1500 ms` for `trading-engine`, `2000 ms` for `analytics-service`/`market-ingestor`, `30000 ms` for `ai-copilot`).

### 1.3 Gateway API & WebSocket Surface (`api-gateway`, Port `4000`)
- **Auth & Health:** `POST /api/auth/login`, `GET /healthz`, `GET /readyz`, `GET /metrics`
- **Market & Replay:** `GET /api/market/indices`, `GET /api/market/macro`, `GET /api/market/quote/:symbol`, `GET /api/market/replay/status`, `POST /api/market/replay/control`
- **Analytics & Patterns:** `GET /api/analytics/candles?symbol=&tf=&limit=`, `GET /api/analytics/option-chain/:symbol?expiry=`, `POST /api/analytics/breakeven`, `GET /api/analytics/patterns`, `POST /api/analytics/patterns`, `DELETE /api/analytics/patterns/:id`, `GET /api/analytics/pattern-hits?symbol=&tf=`
- **Paper Trading:** `GET /api/trading/account?mode=`, `POST /api/trading/account/reset`, `GET /api/trading/orders?mode=`, `POST /api/trading/orders`, `DELETE /api/trading/orders/:id`, `GET /api/trading/positions?mode=`, `POST /api/trading/positions/:key/square-off`, `POST /api/trading/positions/flatten`, `GET /api/trading/executions?mode=`
- **AI Co-Pilot:** `POST /api/ai/briefing`, `POST /api/ai/chat`, `POST /api/ai/analyze-range`, `POST /api/ai/risk-check`, `GET /api/ai/alerts`, `GET /api/ai/journal`
- **WebSocket (`/ws`):** Authenticated bidirectional/subscription socket supporting channels `ticks:<symbol>`, `candles:<symbol>:<tf>`, `chain:<symbol>:<expiry>`, `macro`, `patterns`, `orders`, and `ai_alerts`.

### 1.4 Security, Health & Oracle VPS Resource Budget
- **Single-User Auth:** `api-gateway` enforces a single-user signed JWT (or Bearer token login via `POST /api/auth/login` against `APP_USERNAME`/`APP_PASSWORD_HASH` in `.env`) on all HTTP routes (except `/healthz`) and on WebSocket handshake.
- **Observability:** Every service exposes `/healthz` (process alive), `/readyz` (Redis/Postgres connectivity verified), and `/metrics` (request p50/p95, cache hit rate, Redis lag).
- **Resource Limits (`docker-compose.yml`):** Tuned for Oracle Cloud Always Free Ampere A1 (`linux/arm64`, 2 OCPUs / 12 GB RAM) using multi-arch Alpine/Slim images (`node:22-alpine`, `postgres:16-alpine`, `redis:7-alpine`, `caddy:2-alpine`) with zero x86-only native addons (~`2.5 GB` total ceiling, leaving ample headroom for optional local Ollama):
  - `postgres`: `1024 MB` limit (`shared_buffers=256MB`, WAL enabled)
  - `redis`: `512 MB` limit (`maxmemory 384mb`, `allkeys-lru` for caches; streams explicitly bounded)
  - Each Node service: `--max-old-space-size=320` (`384 MB` container limit for `analytics-service`/`trading-engine`, `256 MB` for `api-gateway`/`market-ingestor`/`ai-copilot`)
  - `caddy`: `128 MB` limit

---

## 2. Market Ingestion, Global Macro & Candle/Analytics Pipeline

### 2.1 `market-ingestor` (Port `4001`)
Adapts the proven `stock-nse-india` pattern (with the Akamai WAF & endpoint fixes verified in our setup) behind **singleflight request coalescing** and an **upstream max-5 concurrency semaphore**:

- **NSE Upstream Resilience:**
  - Uses desktop `User-Agent`, `axios` + `tough-cookie` jar, and `fetch` fallback on `403`/`502`/`503` when `www.nseindia.com` redirects to `www.nseindia.in`.
  - Normalizes double-encoded JSON strings returned by `/api/option-chain-v3`.
  - Uses `/api/equity-stockIndex` fallback when `/api/equity-stockIndices` returns `404`.
- **Two Independent Poll Loops (Circuit-Breaker Isolated):**
  1. **NSE Fast Loop (`3–5 s` interval when NSE market is `Open` or when actively subscribed):**
     - Polls `/api/allIndices` (all `139` NSE indices in 1 request), active watchlisted equities (`/api/quote-equity` / pre-open fallback), and subscribed index option chains (`NIFTY`, `BANKNIFTY`, `FINNIFTY` for active expiry).
  2. **24/7 Global Macro & Commodities Loop (`45 s` interval):**
     - Pulls **Gift Nifty** (`giftnifty.LASTPRICE`, `DAYCHANGE`, `PERCHANGE`, `TIMESTMP`) and `USDINR` currency future from NSE `/api/marketStatus`.
     - Pulls global benchmarks & commodities via Yahoo Finance JSON chart endpoint (`query1.finance.yahoo.com/v8/finance/chart/<ticker>?interval=5m&range=1d`):
       - **US & Global Indices:** `^GSPC` (S&P 500), `^IXIC` (NASDAQ), `^DJI` (Dow), `^N225` (Nikkei 225), `^HSI` (Hang Seng), `^GDAXI` (DAX)
       - **Commodities & Macro Rates:** `BZ=F` (Brent Crude), `CL=F` (WTI Crude), `GC=F` (Gold), `SI=F` (Silver), `DX-Y.NYB` (DXY Dollar Index), `^TNX` (US 10Y Yield), `INR=X` (USD/INR spot)
- **24/7 Market Replay Driver:**
  - Automatically records live NSE sessions into PostgreSQL `replay_snapshots` (throttled every `3 s` during market hours) and ships a seeded realistic `NIFTY`/`BANKNIFTY` multi-hour session (`scripts/seed-replay.ts`) so Replay works immediately after deployment.
  - Modes controlled via `POST /replay/control` (`LIVE` | `REPLAY`, speed `1` | `5` | `10`, pause/resume, jump timestamp).
  - Emits ticks onto the exact same Redis `stream:ticks` channel with `mode: 'REPLAY'` so `analytics-service`, `trading-engine`, and `ai-copilot` operate identically 24/7.
- **Freshness Envelope:** Every published payload includes `{ sourceTimestamp, ingestedAt, mode: 'LIVE' | 'REPLAY' | 'CLOSED', isStale }`. Failures increment a per-source circuit breaker with exponential backoff (`5s -> 15s -> 30s -> 60s`) without blocking other feeds.

### 2.2 `analytics-service` (Port `4002`)
Consumes `stream:ticks` via consumer group and maintains hot state in Redis + historical candles in PostgreSQL:

- **Real-Time Multi-Timeframe Candle Builder (`1m`, `5m`, `15m`, `1h`, `1D`):**
  - Because `charting.nseindia.com` currently returns `0` candles, historical bootstrapping uses `/api/index/intraday/*` (1-day intraday points) and `/api/equity/historical/*` (daily OHLCV), while live/replay ticks continuously aggregate OHLCV bars (`open`, `high`, `low`, `close`, `volume`).
  - Forming bar updates publish immediately to `pubsub:candles`; closed bars batch-flush to PostgreSQL `candles` table and trigger indicator + pattern evaluation.
- **Technical Indicators:**
  - Computed over rolling windows per `(symbol, timeframe)`: `EMA (9, 21, 50)`, `RSI (14)`, `MACD (12, 26, 9)`, `Bollinger Bands (20, 2)`, `ATR (14)`, and intraday `VWAP`.
- **Black-Scholes-Merton (BSM) Options Pricing, Greeks & Breakeven Engine:**
  - **Dynamic Factors:** Every contract prices and updates dynamically from:
    - Underlying Spot ($S$)
    - Strike ($K$)
    - Exact fractional Time to Expiry ($T = \frac{\text{expiryTimestamp (15:30 IST)} - \text{now}}{365 \times 24 \times 3600}$)
    - Risk-free rate ($r = 0.068$, configurable via `.env`)
    - Implied Volatility ($\sigma$, taken from NSE option chain or solved via Newton-Raphson inversion when NSE IV is missing/zero)
  - **Outputs per Contract:** `delta`, `gamma`, `thetaPerDay`, `thetaPerHour`, `vega`, `theoreticalPrice`.
  - **Replay / What-If Repricing:** During Replay (when underlying spot or replay clock advances), option premiums dynamically reprice using live BSM `ΔS`, `ΔT` (Theta decay toward 15:30 expiry), and `Δσ` (IV shifts) when tick chain snapshots are interpolated, and powers the interactive **What-If Simulator** (`Spot Δ`, `Time +Hours`, `IV Δ%`).
  - **Chain Analytics:** **PCR (OI & Volume)**, **Max Pain Strike**, **Top 3 Call/Put OI Walls & OI Change Leaders**, and **ATM Straddle Price & IV Skew**.
  - **Deterministic Breakeven & Required Index Jump Calculator (`POST /analytics/breakeven`):**
    - Accepts single-leg or multi-leg option structures + `holdingHorizonHours` + `ivShiftPct` + simulated statutory fees.
    - Returns:
      1. **Expiry Breakeven(s)** and exact **Index Jump Required** (`points` and `%` from current Spot, including fees).
      2. **Time- & IV-Adjusted Breakeven (`BSM` Inversion):** Solves exact underlying Spot $S^*$ where `BSM(S*, K, T - horizon, r, σ + ivShift) == EntryCost + Fees`, revealing exact **Theta burn (`₹/hr`)**, **IV crush penalty**, and **Feasibility Ratio** (`RequiredJumpPoints / Current5mATR`).
- **Favorite / Custom Candlestick Pattern Engine:**
  - Evaluates on every closed `5m` (and selectable `1m`/`15m`) candle plus forming-candle preview:
    - **Built-in Catalog:** `BULLISH_ENGULFING`, `BEARISH_ENGULFING`, `BULLISH_PINBAR_HAMMER`, `BEARISH_SHOOTING_STAR`, `INSIDE_BAR`, `NR7`, `DOJI`, `DRAGONFLY_DOJI`, `GRAVESTONE_DOJI`, `MORNING_STAR`, `EVENING_STAR`.
    - **User-Defined Custom Pattern Rules (`pattern_configs` table):** Users pin favorite patterns and optionally create/tune custom rules via structured JSON thresholds (`bodyToRangeMax`, `lowerWickToBodyMin`, `upperWickToBodyMax`, `minVolumeRatioVs20SMA`, `trendFilter: 'ABOVE_EMA21' | 'BELOW_EMA21' | 'ANY'`, `requireConfluence: ['VWAP' | 'PUT_OI_WALL' | 'CALL_OI_WALL' | 'MAX_PAIN']`).
  - Detected hits persist in `pattern_hits`, update `cache:patterns:<symbol>:<tf>`, and emit `pubsub:patterns`.

### 2.3 Analytics & Ingestion PostgreSQL Tables
- `candles`: `symbol`, `timeframe`, `ts` (bucket start UTC), `open`, `high`, `low`, `close`, `volume`, `vwap`, `is_closed` (`PRIMARY KEY (symbol, timeframe, ts)`).
- `replay_snapshots`: `id`, `session_date`, `seq`, `recorded_at`, `payload_type` (`INDICES` | `CHAIN` | `QUOTE`), `symbol`, `payload` (`JSONB`).
- `pattern_configs`: `id`, `name`, `base_pattern`, `is_pinned`, `enabled`, `timeframes` (`TEXT[]`), `rules_json` (`JSONB` — body/wick/volume/trend/confluence parameters), `created_at`.
- `pattern_hits`: `id`, `pattern_config_id`, `symbol`, `timeframe`, `candle_ts`, `direction` (`BULLISH` | `BEARISH` | `NEUTRAL`), `confidence`, `confluence_tags` (`TEXT[]`), `ai_summary`, `created_at`.

---

## 3. Paper Trading Engine, Margin Rules & ACID Ledger (`trading-engine`, Port `4003`)

### 3.1 PostgreSQL Schema Ownership
`trading-engine` exclusively owns transactional state inside PostgreSQL 16 (separate schemas/migration ownership):
- `accounts`: `id`, `mode` (`LIVE` | `REPLAY`), `initial_capital`, `cash_balance`, `blocked_margin`, `realized_pnl`, `updated_at`. Separate virtual wallets for `LIVE` vs `REPLAY` (each starting at `₹10,00,000`, resettable) keep live paper history unpolluted by fast-forward replay experiments.
- `orders`: `id`, `client_order_id` (`UNIQUE`), `account_id`, `instrument_key`, `instrument_type` (`EQUITY` | `OPTIDX` | `OPTSTK`), `underlying`, `strike`, `option_type` (`CE` | `PE` | `NULL`), `expiry`, `side` (`BUY` | `SELL`), `order_type` (`MARKET` | `LIMIT` | `SL` | `BRACKET`), `qty`, `limit_price`, `trigger_price`, `stop_loss_price`, `target_price`, `parent_order_id`, `status` (`OPEN` | `FILLED` | `CANCELLED` | `REJECTED`), `rejection_reason`, `created_at`, `updated_at`.
- `executions`: `id`, `order_id`, `account_id`, `instrument_key`, `side`, `qty`, `fill_price`, `brokerage`, `stt`, `exchange_txn_fee`, `gst`, `stamp_duty`, `total_charges`, `executed_at`.
- `positions`: `id`, `account_id`, `instrument_key`, `underlying`, `strike`, `option_type`, `expiry`, `net_qty`, `avg_price`, `blocked_margin`, `realized_pnl`, `sl_price`, `target_price`, `updated_at`.

### 3.2 Lot Sizes, Margin & Statutory Fee Model
- **Lot Sizes:** Enforces integer multiples of configured lot sizes (`NIFTY: 75`, `BANKNIFTY: 30`, `FINNIFTY: 65`, equities `1`) and `₹0.05` tick precision.
- **Margin Blocking:**
  - **Option Buy (`BUY CE/PE`) & Equity Buy:** Blocks/debits `fillPrice * qty + estimatedCharges`.
  - **Option Sell (`SELL CE/PE`):** Blocks simulated SPAN + Exposure margin (`0.15 * spot * qty + max(0, atmProximityBuffer)`), granting **automatic spread margin relief** when paired with a long leg on the same underlying and expiry (crediting margin difference against max spread loss `|K_short - K_long| * qty`).
- **Simulated Statutory Costs:** Deducted per execution into `executions.total_charges` using explicit Indian F&O / intraday equity rates:
  - Brokerage: `₹20` flat per executed option order (`min(₹20, 0.03% of turnover)` for equity)
  - NSE Exchange Txn Fee: `0.03503%` on option premium (`0.00297%` on equity turnover)
  - SEBI Turnover Fee: `0.0001%` on turnover
  - STT: `0.1%` on sell-side option premium (`0.025%` on sell-side equity turnover)
  - Stamp Duty: `0.003%` on buy-side value
  - GST: `18%` on `(brokerage + exchangeTxnFee + sebiFee)`

### 3.3 Order State Machine, Trigger Matching & Concurrency Control
- **In-Memory Trigger Index:** Maintains `Map<instrumentKey, ActiveTrigger[]>` for all `OPEN` `LIMIT`/`SL` orders and active `POSITION` `SL`/`Target` legs.
- **Tick Evaluation Loop:** Consumes `stream:ticks`; on LTP update for `instrumentKey`, checks only triggers registered under that key (`O(1)` lookup).
- **ACID Execution (`SERIALIZABLE` / `SELECT ... FOR UPDATE`):**
  - Every fill, manual cancel, or 1-click Square-Off locks the `accounts` and `positions` row inside a PostgreSQL transaction, eliminating race conditions between simultaneous Bracket SL ticks and manual square-off clicks.
  - Idempotency enforced via `client_order_id` (`UNIQUE`): duplicate submissions return the original order record rather than double-filling.
  - Market orders validate `!tick.isStale` (max age `15 s` in `LIVE` mode) before filling; stale quotes or insufficient `availableMargin` return explicit `422` errors.
- **Expiry Settlement:** Background sweep settles any open option position past `15:30 IST` on its expiry date at `max(0, spot - strike)` (CE) or `max(0, strike - spot)` (PE).
- **Event Broadcast:** Emits fill, position, and account balance updates to Redis `pubsub:orders` for instant WebSocket delivery and automated AI post-trade journaling.

---

## 4. AI Co-Pilot Microservice (`ai-copilot`, Port `4004`)

### 4.1 Multi-Provider Adapter & Quant Fallback
Configured via `.env`:
- `AI_PROVIDER=gemini | openrouter | ollama`
- `AI_MODEL` (e.g., `gemini-2.5-flash`, `anthropic/claude-3.5-sonnet` via OpenRouter, or `qwen2.5:14b` via local `OLLAMA_BASE_URL`)
- **Deterministic Quant Fallback:** If no API key is provided, the provider returns an error/rate limit, or latency exceeds timeout, `ai-copilot` generates a structured quantitative analysis using EMA/RSI/MACD trend alignment, PCR/Max Pain, Gift Nifty gap/bias, and BSM breakeven math—ensuring zero broken UI states.

### 4.2 Context Assembler & 4 Core Workflows
Every AI request assembles a compact, strictly structured context object (`ContextBundle`) from Redis + PostgreSQL:
- **Chart Window:** Last `N` `5m` OHLCV bars + `EMA 9/21/50`, `RSI (14)`, `MACD`, `VWAP`, `ATR (14)`
- **Option Chain Telemetry:** Spot, `INDIA VIX`, PCR, Max Pain, Top 3 Call/Put OI walls, ATM IV skew
- **Global Macro & Commodities:** **Gift Nifty** (`LASTPRICE`, `%`), `S&P 500`, `NASDAQ`, `Nikkei`, `Hang Seng`, `Brent/WTI Crude`, `Gold`, `DXY`, `USD/INR`, `US 10Y`
- **Favorite Pattern Matches & Open Positions:** Recent pinned pattern hits + active positions/Greeks

#### Workflows:
1. **5-Min Favorite Pattern Alerting & Scoring (Event-Driven):**
   - Subscribes to `pubsub:patterns`. When a user-pinned or custom pattern fires on `5m` (or configured timeframe), `ai-copilot` evaluates confluence (VWAP distance, OI walls, Gift Nifty/global macro alignment, RSI divergence) and pushes a rich alert via `pubsub:ai_alerts` -> WebSocket toast + badge.
2. **Interactive Chart Range Q&A (`POST /api/ai/analyze-range`):**
   - Input: `{ symbol, timeframe, fromTs, toTs, question }`.
   - Fetches the exact `candles` rows inside `[fromTs, toTs]` (plus `15` prior context bars for indicator continuity), any `pattern_hits` inside the range, macro snapshot, and option-chain metrics.
   - Answers user questions grounded explicitly in those timestamps, prices, volumes, and indicator states.
3. **Options Pricing, Breakeven & Pre-Trade Risk Co-Pilot (`POST /api/ai/risk-check`, `POST /api/ai/chat`):**
   - Calls `analytics-service` `POST /analytics/breakeven` before answering pricing/strategy questions so all breakeven points, required index jumps (`pts` & `%`), Theta burn (`₹/hr`), and IV-crush impacts are **computed deterministically**, then interpreted by the LLM against `ATR`, OI walls, and Gift Nifty/commodity risk (e.g., Crude oil spike pressure on Indian equities).
   - Pre-trade risk check flags: single-trade risk `> 3%` of virtual capital, naked short options without hedge leg, or entries targeting breakeven beyond major OI resistance/ATR reach.
4. **Automated Post-Trade Journal (`trade_journal` table):**
   - `trade_journal` columns: `id`, `account_id`, `mode`, `instrument_key`, `side`, `entry_price`, `exit_price`, `qty`, `gross_pnl`, `total_charges`, `net_pnl`, `held_minutes`, `patterns_present` (`TEXT[]`), `ai_review_markdown`, `tags` (`TEXT[]`), `created_at`.
   - Listens to `pubsub:orders` for position-closing fills (`realizedPnl` finalized).
   - Generates and saves structured critique: entry vs 5m pattern/VWAP alignment, risk-to-reward ratio, Theta decay drag held, macro alignment, and tagged behavioral feedback.

---

## 5. Frontend Design System & Trading Terminal (`apps/web`)

Built with **React 18 + Vite + TypeScript + Tailwind CSS + TradingView `lightweight-charts`** (with `framer-motion` restricted strictly to smooth `150ms` drawer/modal transitions, honoring `prefers-reduced-motion`).

### 5.1 Design Philosophy (Zero "AI Slop", Maximum Utility)
- **Aesthetic Direction — Precision Institutional Dark Desk:** Calm, low-glare matte dark workspace focused on legibility, clear visual hierarchy, and fast execution. Explicitly **avoids** generic AI dashboard clichés: no neon/purple glows, no decorative gradient borders, no heavy backdrop-blur glassmorphism cards, no redundant vanity KPI rows, and no flashing/bouncing widgets.
- **Color Token System (Matte Slate-Obsidian Palette):**
  - `--bg-canvas`: `#0B0D10` (main viewport void)
  - `--bg-surface`: `#12151B` (panels, separated by `16px` gutters or crisp `1px solid #1E242E` hairlines — max 2 elevation layers, zero drop-shadow glow)
  - `--bg-elevated`: `#191E26` (active inputs, row hover, selected timeframe)
  - `--text-primary` / `--text-secondary` / `--text-muted`: `#EAECEF` / `#949BA6` / `#5F6773`
  - `--accent-primary`: `#3B82F6` (restrained cobalt-steel solely for active focus states, timeframe selection, and neutral primary triggers)
  - **Semantic Market Colors (Reserved Strictly for Market State & Order Sides):** Bull/Buy/Profit `#16A34A` (`#22C55E` text), Bear/Sell/Loss `#DC2626` (`#EF4444` text), Theta/Warning `#D97706` (`#F59E0B` text).
- **Typography:**
  - **UI & Headings:** `IBM Plex Sans` (clean, neutral institutional legibility; sentence case, plain active-voice labels).
  - **Numeric / Data:** `JetBrains Mono` with `font-variant-numeric: tabular-nums` enforced on **all** prices, strikes, OI, Greeks, P&L, timestamps, and RTT latency (`ms`) so live updates never cause layout jitter.
- **Negative Space & Anti-Clutter Discipline:**
  - `16px` (`gap-4`) structural spacing between workspace panes and `16px–20px` internal panel padding so numbers and controls breathe.
  - Progressive disclosure: keeps secondary data (full 13-ticker Global Macro table, custom pattern builder, What-If sliders, AI Co-Pilot) inside clean slide-over drawers/modals rather than permanently crowding the main grid.
  - Option Chain defaults to **±10 strikes around ATM** (with an `All Strikes` toggle) and `12px` vertical row rhythm instead of cramped multi-line cells.
  - Live tick updates use a quiet `250ms` background tint pulse on the changed LTP cell only.

### 5.2 Signature Experience & Component Architecture
```text
apps/web/src/
├── styles/tokens.css            # CSS custom properties matching Tailwind theme
├── components/
│   ├── ui/                      # Button, Drawer, Modal, Tabs, NumericCell, Badge (44px touch floor)
│   ├── layout/WorkspaceShell.tsx
│   ├── macro/MacroDrawer.tsx    # Full Gift Nifty, US/Asia/EU indices, Brent/Gold/USDINR popover
│   ├── chart/CandleWorkspace.tsx # 5m TradingView chart, pattern markers, Range Select & Breakeven Line
│   ├── options/OptionChain.tsx  # ±10 ATM split matrix with direct B/S hover triggers
│   ├── trading/OrderTicket.tsx  # Lot stepper, Margin/Fee preview, BSM Breakeven & Jump readout
│   ├── trading/PortfolioDock.tsx # Tabbed Positions / Open Orders / Executions / AI Journal
│   └── ai/CopilotDrawer.tsx     # Collapsible 400px right rail (Briefing, 5m Alerts, Range Q&A, Risk)
```
- **Signature Feature — Interactive Chart-Range AI Lens & Live Breakeven Ruler:**
  1. Selecting any bar range directly on the `5m` chart (`Click Start → End` or `Shift+Drag`) highlights the window and opens an inline prompt to ask `ai-copilot` about those exact candles.
  2. Previewing or holding an option position projects its **Expiry Breakeven** and **Time-Adjusted Breakeven** price lines directly onto the underlying spot chart (`lightweight-charts` price lines), giving instant visual distance against candles, VWAP, and OI walls.
- **Layout Zones:**
  - **Top Workspace Bar (`48px`):** Active index (`NIFTY 50` / `BANKNIFTY` / `FINNIFTY`), Spot + `%`, `Gift Nifty`, `INDIA VIX`, `LIVE / REPLAY (1x/5x/10x)` switch, WS latency (`ms`), Available Margin + Day P&L, and `Macro` / `AI Co-Pilot` drawer triggers.
  - **Left Column (`65%`):** Candlestick Chart (`~62%` height) + Tabbed Portfolio/Ledger Dock (`~38%` height: `Positions` | `Open Orders` | `Executions` | `AI Journal`).
  - **Right Column (`35%`):** Option Chain Matrix (`±10 ATM`, top `~58%`) paired with Compact Order Ticket + BSM Breakeven/Jump Strip + `What-If` modal trigger (bottom `~42%`).
  - **Collapsible AI Co-Pilot Drawer (`400px` slide-over, `Ctrl+K`):** Houses **Live Briefing**, **5m Favorite Pattern Alerts** (with subtle unread badge), **Selected Range Q&A**, and **Pre-Trade Risk / Strategy Chat** without permanently stealing chart width.

---

## 6. Testing & Verification Plan

1. **Unit Tests (`vitest`):**
   - `packages/shared`: BSM pricing, Newton-Raphson IV solver, Theta-to-expiry decay, expiry & intraday breakeven inversion, simulated brokerage/STT fees.
   - `analytics-service`: OHLCV bar aggregation across timeframes, EMA/RSI/MACD/VWAP/ATR calculations, PCR/Max Pain, built-in & custom candlestick pattern detectors.
   - `trading-engine`: Long/Short margin + spread relief calculation, order state machine, `Limit`/`SL`/`Bracket` tick triggering, expiry settlement math.
   - `ai-copilot`: Context assembly, deterministic quant fallback, range query slicing, mock LLM adapter contracts.
2. **Integration Tests (Ephemeral Redis + PostgreSQL):**
   - `stream:ticks` -> `analytics-service` -> `trading-engine` flow: Replay tick triggering Bracket SL, `client_order_id` idempotency, concurrent manual Square-Off vs Bracket SL `SELECT ... FOR UPDATE` safety, closing fill triggering `trade_journal` creation.
3. **Performance & Deployment Verification:**
   - `scripts/benchmark.ts`: Measure `api-gateway` Redis-cached GET latency (`target p95 < 5 ms`) and WebSocket broadcast RTT.
   - `docker compose up --build`: Verify all containers pass `/healthz` and `/readyz`, Caddy reverse-proxies HTTP + WebSocket cleanly, and `LIVE` / `REPLAY` switching works end-to-end.
