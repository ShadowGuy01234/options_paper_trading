# Desk — AI-Assisted NSE Options & Equity Paper Trading Platform

Microservice paper trading terminal built with **TypeScript, Node.js, Fastify, Redis 7, PostgreSQL 16, Caddy 2, and React + TradingView Lightweight Charts**, sized for an **Oracle Cloud Always Free Arm Compute Instance (`linux/arm64`, Ampere A1, 12 GB RAM, 2 OCPUs)**.

## Architecture
- **`caddy`** (`:80`, `:443`): Edge reverse proxy (auto-TLS via `SITE_ADDRESS`) serving the built `apps/web` SPA and forwarding `/api/*` + `/ws` to `api-gateway`.
- **`api-gateway`** (`:4000`): Fastify HTTP + WebSocket fan-out hub, HS256 JWT auth, and `<1 ms` Redis hot-cache reads.
- **`market-ingestor`** (`:4001`): Singleflight + circuit-breaker NSE adapter (`stock-nse-india` pattern with Akamai `fetch` cookie fallback), 24/7 Global Macro & Commodities loop (`Gift Nifty`, S&P 500, NASDAQ, Nikkei, Hang Seng, DAX, Brent/WTI Crude, Gold, Silver, DXY, US 10Y, USD/INR), and `1x/5x/10x` Market Replay driver.
- **`analytics-service`** (`:4002`): Multi-timeframe (`1m/5m/15m/1h/1D`) OHLCV candle builder, indicators (`EMA 9/21/50`, `RSI`, `MACD`, `BB`, `ATR`, `VWAP`), Black-Scholes-Merton Greeks + Newton-Raphson IV solver, PCR/Max Pain/OI walls, expiry + time/IV-adjusted breakeven solver, and built-in + custom geometric candlestick pattern engine.
- **`trading-engine`** (`:4003`): PostgreSQL `SELECT ... FOR UPDATE` ACID ledger, `client_order_id` idempotency, long & short option margin with spread relief, simulated Indian F&O statutory charges, and `O(1)` in-memory `Limit`/`SL`/`Bracket` tick trigger matcher.
- **`ai-copilot`** (`:4004`): Multi-provider LLM router (`Gemini`, `OpenRouter`, `Ollama`) with deterministic quant fallback: 5m pattern alerts, interactive selected-range Q&A, BSM breakeven pre-trade risk check, live macro briefings, and automatic post-trade journaling.

---

## Local Quick Start (Docker Compose)

1. Copy `.env.example` to `.env` and customize `JWT_SECRET`, `APP_PASSWORD`, and optional `GEMINI_API_KEY` / `OPENROUTER_API_KEY` / `OLLAMA_BASE_URL`.
2. Start all services (includes `docker-compose.dev.yml` for local `127.0.0.1` Postgres/Redis debug ports):
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build -d
   ```
3. Seed the sample NIFTY/BANKNIFTY/FINNIFTY 5m replay session:
   ```bash
   npm run seed:replay
   ```
4. Open `http://localhost` and sign in (`trader` / `papertrade-dev` by default in `.env`).
5. Optional latency & end-to-end smoke benchmark:
   ```bash
   npm run benchmark
   ```

---

## Oracle Cloud Arm64 (`aarch64`) VPS Deployment

1. Open ports `80` and `443` in your Oracle Cloud VCN Security List and OS firewall (`ufw` / `iptables`).
2. Install Docker + Compose plugin on Ubuntu/Oracle Linux (`arm64`), clone this repository, and create `.env` from `.env.example`:
   - Set `SITE_ADDRESS=your-domain.com` (for automatic Let's Encrypt HTTPS via Caddy) or `:80` for IP-only access.
   - Set strong `APP_PASSWORD`, `JWT_SECRET`, and `POSTGRES_PASSWORD`.
   - Set `AI_PROVIDER` (`gemini`, `openrouter`, or `ollama`) and corresponding API key.
3. Launch the production stack (no host DB/Redis ports exposed):
   ```bash
   docker compose up --build -d
   docker compose exec -T api-gateway node -e "console.log('healthy')"
   ```
4. Seed initial replay data so after-hours demos work right away:
   ```bash
   docker compose run --rm -e DATABASE_URL=postgres://paper_trade:paper_trade_secret@postgres:5432/paper_trade market-ingestor sh -c "exit 0"
   # Or run from host with docker-compose.dev.yml temporarily, or via node/tsx locally pointing at 127.0.0.1
   ```
