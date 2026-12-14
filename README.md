# StrikeLab — AI-Assisted NSE Options & Paper Trading Platform

Microservice paper trading terminal built with **TypeScript, Node.js, Fastify, Redis 7, PostgreSQL 16, Caddy 2, and React + TradingView Lightweight Charts**, sized for an **Oracle Cloud Always Free Arm Compute Instance (`VM.Standard.A1.Flex`, `linux/arm64`, 2 OCPUs, 12 GB RAM)**.

## Architecture
- **`caddy`** (`:80`, `:443`): Edge reverse proxy (auto-TLS via `SITE_ADDRESS`) serving the built `apps/web` SPA and forwarding `/api/*` + `/ws` to `api-gateway`.
- **`api-gateway`** (`:4000`): Fastify HTTP + WebSocket fan-out hub, HS256 JWT auth, and `<5 ms` Redis hot-cache reads.
- **`market-ingestor`** (`:4001`): Singleflight + circuit-breaker NSE adapter (`getGraphChart`, `option-chain-v3`, `marketStatus`), 24/7 Global Macro & Commodities loop (`Gift Nifty`, S&P 500, NASDAQ, Nikkei, Hang Seng, DAX, Brent/WTI Crude, Gold, Silver, DXY, US 10Y, USD/INR), and lazy-streamed `1x/5x/10x` Market Replay driver.
- **`analytics-service`** (`:4002`): Multi-timeframe (`1m/5m/15m/1h/1D`) OHLCV candle builder, indicators (`EMA 9/21/50`, `RSI`, `MACD`, `BB`, `ATR`, `VWAP`), Black-Scholes-Merton Greeks + Newton-Raphson IV solver, PCR/Max Pain/OI walls, expiry + horizon breakeven solver, built-in/custom candlestick pattern scanner, and movement-triggered **Call/Put OI Shift & Floor↔Ceiling reversal detector**.
- **`trading-engine`** (`:4003`): PostgreSQL `SELECT ... FOR UPDATE` ACID ledger, `client_order_id` idempotency, long & short option margin with spread relief, simulated Indian F&O statutory charges, and `O(1)` in-memory `Limit`/`SL`/`Bracket` tick trigger matcher.
- **`ai-copilot`** (`:4004`): Multi-provider LLM router (`Gemini`, `OpenRouter`, `Ollama`) with deterministic quant fallback: 5m pattern & OI reversal alerts, interactive selected-range Q&A, BSM breakeven pre-trade risk check, live macro briefings, and automatic post-trade journaling.

---

## Local Quick Start (Docker Compose)

1. Copy `.env.example` to `.env` and customize `APP_PASSWORD`, `JWT_SECRET`, and optional `GEMINI_API_KEY` / `OPENROUTER_API_KEY`.
2. Start all services (includes `docker-compose.dev.yml` exposing `127.0.0.1:5433` Postgres & `127.0.0.1:6379` Redis):
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build -d
   ```
3. Run DB migrations & seed the latest NSE session for Replay:
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.dev.yml --profile tools run --rm db-tools npm run migrate
   docker compose -f docker-compose.yml -f docker-compose.dev.yml --profile tools run --rm db-tools npm run seed:replay
   docker compose -f docker-compose.yml -f docker-compose.dev.yml restart market-ingestor analytics-service ai-copilot
   ```
4. Open `http://localhost` and sign in with `.env` credentials (`trader` / `papertrade-dev` fallback in local dev).
5. Optional latency & end-to-end smoke benchmark:
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.dev.yml --profile tools run --rm db-tools npm run benchmark
   ```

---

## Oracle Cloud Always Free (`VM.Standard.A1.Flex`, 2 OCPU / 12 GB RAM) Deployment

### 1. Push your local commits first
```powershell
git push origin main
```

### 2. Provision the Oracle Cloud VM & Open VCN Ingress
1. In **Oracle Cloud Console -> Compute -> Instances -> Create Instance**:
   - **Image:** Ubuntu `22.04` or `24.04` (`aarch64` / Arm) — or Oracle Linux 8/9 (`aarch64`).
   - **Shape:** `VM.Standard.A1.Flex` -> **2 OCPUs**, **12 GB memory** (Always Free eligible).
   - **Networking:** Assign a Public IPv4 address.
   - Add your SSH public key and download/save the private key.
2. In **Networking -> Virtual Cloud Networks -> Your VCN -> Subnets -> Default Security List -> Add Ingress Rules**:
   - Source CIDR `0.0.0.0/0`, IP Protocol `TCP`, Destination Port Range **`80`** (HTTP)
   - Source CIDR `0.0.0.0/0`, IP Protocol `TCP`, Destination Port Range **`443`** (HTTPS — needed if you configure a domain for Caddy Let's Encrypt TLS)

### 3. SSH In & Run Setup
```bash
ssh ubuntu@<YOUR_OCI_PUBLIC_IP>

git clone https://github.com/ShadowGuy01234/options_paper_trading.git
cd options_paper_trading
chmod +x deploy/oracle-setup.sh
./deploy/oracle-setup.sh
```
The script automatically:
- Installs Docker Engine & Docker Compose v2 on `arm64`.
- Opens ports `80` and `443` in Oracle's persistent `iptables` / `firewalld`.
- Generates strong random `JWT_SECRET`, `POSTGRES_PASSWORD`, and `APP_PASSWORD` in `.env` (preserving any values you set).
- Builds all images (`COMPOSE_PARALLEL_LIMIT=2`), starts Postgres & Redis, runs `migrate` + `seed:replay` via `db-tools`, and brings up the full production stack (with DB & Redis ports kept internal-only).

### 4. Optional Domain HTTPS & AI Key
Edit `.env` on the VM:
```env
SITE_ADDRESS=desk.yourdomain.com
AI_PROVIDER=gemini
AI_MODEL=gemini-2.5-flash
GEMINI_API_KEY=your-key-here
```
Then apply `.env` changes without losing database volumes:
```bash
docker compose up -d
```

### 5. Useful Day-2 Commands on the VM
```bash
# View container status & memory usage
docker compose ps
docker stats --no-stream

# Pull updates from GitHub & redeploy
git pull origin main
COMPOSE_PARALLEL_LIMIT=2 docker compose up --build -d

# Refresh replay snapshots with latest NSE session
docker compose --profile tools run --rm db-tools npm run seed:replay
docker compose restart market-ingestor analytics-service ai-copilot
```
