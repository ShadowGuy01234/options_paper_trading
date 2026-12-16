<div align="center">

# StrikeLab

### Practice NSE Options Trading. Zero Risk. Real Market Flow.

[![Live App](https://img.shields.io/badge/Live%20Demo-strikelab.duckdns.org-00D09C?style=for-the-badge&logo=googlechrome&logoColor=white)](http://strikelab.duckdns.org/)
[![Markets](https://img.shields.io/badge/Markets-NIFTY%20%7C%20BANKNIFTY%20%7C%20FINNIFTY-0F172A?style=for-the-badge)](http://strikelab.duckdns.org/)
[![Modes](https://img.shields.io/badge/Modes-Live%20%26%201x--10x%20Replay-2563EB?style=for-the-badge)](http://strikelab.duckdns.org/)
[![Oracle Cloud](https://img.shields.io/badge/Deploy-Oracle%20Cloud%20Always%20Free-F80000?style=for-the-badge&logo=oracle&logoColor=white)](deploy/oracle-setup.sh)
[![CI/CD](https://img.shields.io/badge/CI%2FCD-GitHub%20Actions-2088FF?style=for-the-badge&logo=githubactions&logoColor=white)](.github/workflows/ci-cd.yml)

**StrikeLab** is an NSE options paper-trading terminal for **NIFTY 50**, **BANKNIFTY**, and **FINNIFTY**. Built for both beginners learning option Greeks and active traders backtesting intraday setups after market hours, it pairs TradingView-grade multi-timeframe charts with a live option chain, `1x–10x` session replay, OI shift detection, and an AI trading co-pilot.

**[Launch StrikeLab → strikelab.duckdns.org](http://strikelab.duckdns.org/)**

[Screenshots](#see-strikelab-in-action) · [Features](#key-capabilities) · [Architecture](#architecture) · [Quick Start](#quick-start) · [Oracle Cloud Deploy](#option-2-deploy-free-on-oracle-cloud-vmstandarda1flex)

</div>

---

## See StrikeLab in Action

| Light Workspace · 1D Trend, EMA 9/21 & Option Chain | Dark Full Terminal · 15m Candles, Pattern Markers & OI Flips |
| :---: | :---: |
| [![StrikeLab Light Workspace](docs/screenshots/workspace.png)](http://strikelab.duckdns.org/) | [![StrikeLab Dark Full Terminal](docs/screenshots/workspace-dark.png)](http://strikelab.duckdns.org/) |

<details open>
<summary><strong>2-Step Adaptive Setup Wizard ("Customize Your Workspace")</strong></summary>
<br />
<p align="center">
  <a href="http://strikelab.duckdns.org/">
    <img src="docs/screenshots/wizard.png" alt="StrikeLab 2-Step Setup Wizard" width="88%" />
  </a>
</p>
</details>

---

## Key Capabilities

<table>
  <tr>
    <td width="50%" valign="top">
      <h3><img src="https://api.iconify.design/lucide/wand-2.svg?color=%232563EB" width="18" height="18" />&nbsp; Adaptive Workspace</h3>
      <p>Start uncluttered and unlock complexity only when you want it via the <strong>2-step Setup Wizard</strong>:</p>
      <ul>
        <li><strong>Beginner (Clean):</strong> Candlestick chart, Option Chain, and open positions.</li>
        <li><strong>Options Trader:</strong> Adds AI briefings, technical indicators, and OI shift signals.</li>
        <li><strong>Full Terminal:</strong> Unlocks Global Macro, chart drawing tools, market depth, and watchlist.</li>
      </ul>
      <p><em>Switch themes (Light / Dark) or reconfigure panels anytime via <strong>Customize</strong>.</em></p>
    </td>
    <td width="50%" valign="top">
      <h3><img src="https://api.iconify.design/lucide/trending-up.svg?color=%2300D09C" width="18" height="18" />&nbsp; 2-Year Daily to 1-Minute Charts</h3>
      <p>Analyze macro structure on a <strong>2-year daily (<code>1D</code>) chart</strong>, then zoom down to <code>1h</code>, <code>15m</code>, <code>5m</code>, or <code>1m</code> candles for execution timing.</p>
      <ul>
        <li>Overlays: EMA <code>9/21</code>, Session VWAP, Bollinger Bands, Volume, and candlestick pattern markers.</li>
        <li>Tools: Trendlines, horizontal levels, bar/price ruler, <code>%</code> / <code>log</code> scales, and viewport position lock (<code>Hold Pos</code>).</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3><img src="https://api.iconify.design/lucide/layers.svg?color=%232563EB" width="18" height="18" />&nbsp; Option Chain, Greeks &amp; Breakeven</h3>
      <p>Inspect real-time Call &amp; Put premiums, Open Interest, intraday OI change, Implied Volatility, PCR, Max Pain, ATM straddle pricing, and Black-Scholes Greeks.</p>
      <p>Click any strike to preview your <strong>exact expiry and 2-hour breakeven lines</strong> directly on the chart before placing a paper trade.</p>
    </td>
    <td width="50%" valign="top">
      <h3><img src="https://api.iconify.design/lucide/rotate-ccw.svg?color=%2300D09C" width="18" height="18" />&nbsp; Live &amp; 1x–10x Market Replay</h3>
      <p>Practice anytime—not just between 9:15 AM and 3:30 PM IST. Switch to <strong>Replay Mode</strong> to play, pause, step, or fast-forward recorded NSE sessions at <code>1x</code>, <code>5x</code>, or <code>10x</code> speed with separate virtual margin accounts for Live and Replay.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3><img src="https://api.iconify.design/lucide/sparkles.svg?color=%232563EB" width="18" height="18" />&nbsp; Built-In AI Co-Pilot</h3>
      <ul>
        <li><strong>AI Range Q&amp;A:</strong> Select any two candles on the chart and ask why price moved.</li>
        <li><strong>Market Briefings:</strong> Concise summaries of trend structure, OI walls, and global cues.</li>
        <li><strong>Auto Trade Journal:</strong> Automatic post-trade review on every closed paper position.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3><img src="https://api.iconify.design/lucide/globe-2.svg?color=%2300D09C" width="18" height="18" />&nbsp; Global Macro &amp; Paper Execution</h3>
      <p>Track Gift Nifty, S&amp;P 500, NASDAQ, Nikkei, Brent Crude, Gold, Silver, US 10Y, and USD/INR alongside NSE indices.</p>
      <p>Supports <strong>Market</strong>, <strong>Limit</strong>, <strong>Stop-Loss</strong>, and <strong>Bracket</strong> paper orders starting with <strong>₹10,00,000</strong> virtual capital and realistic Indian F&amp;O brokerage/tax modeling.</p>
    </td>
  </tr>
</table>

---

## Architecture

StrikeLab runs as a TypeScript monorepo orchestrated with Docker Compose behind Caddy:

| Service / Package | Responsibility |
| :--- | :--- |
| [`apps/web`](apps/web) | React + Vite + Tailwind CSS + TradingView Lightweight Charts UI |
| [`services/api-gateway`](services/api-gateway) | Fastify JWT auth, REST proxy, Redis cache, and `/ws` real-time fan-out |
| [`services/market-ingestor`](services/market-ingestor) | NSE / Yahoo market data ingestion, global macro poller, and `1x–10x` Replay driver |
| [`services/analytics-service`](services/analytics-service) | Multi-timeframe OHLCV aggregation, indicators, BSM Greeks, OI shift & pattern detection |
| [`services/trading-engine`](services/trading-engine) | Simulated order matching (`MARKET`/`LIMIT`/`SL`/`BRACKET`), margin, fees & P&L |
| [`services/ai-copilot`](services/ai-copilot) | Market briefings, range analysis, risk checks & trade reviews (Gemini / OpenRouter / Ollama) |
| [`packages/shared`](packages/shared) | Shared schemas, Black-Scholes math, breakeven calculator & fee models |
| [`caddy/Caddyfile`](caddy/Caddyfile) | Reverse proxy serving static SPA, `/api/*`, and `/ws` |

---

## How It Works

1. **Create an Account or Sign In** at **[strikelab.duckdns.org](http://strikelab.duckdns.org/)** (new accounts start with **₹10,00,000** virtual capital in both `LIVE` and `REPLAY` modes).
2. **Choose Your Layout** in the Setup Wizard—pick your default index (`NIFTY 50`, `BANKNIFTY`, or `FINNIFTY`), chart history, and modules.
3. **Analyze & Trade** using the chart, Option Chain, OI reversal signals, and AI Co-Pilot without risking real capital.

---

## Quick Start

### Option 1: Run Locally with Docker

```bash
git clone https://github.com/ShadowGuy01234/options_paper_trading.git
cd options_paper_trading
cp .env.example .env

# Start all services
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build -d

# Run database migrations & seed 2Y OHLCV charts + Replay session
docker compose -f docker-compose.yml -f docker-compose.dev.yml --profile tools run --rm db-tools npm run migrate
docker compose -f docker-compose.yml -f docker-compose.dev.yml --profile tools run --rm db-tools npm run seed:replay
docker compose -f docker-compose.yml -f docker-compose.dev.yml restart market-ingestor analytics-service ai-copilot
```

Open **`http://localhost`** in your browser and sign in.

### Option 2: Deploy Free on Oracle Cloud (`VM.Standard.A1.Flex`)

StrikeLab is tuned for Oracle Cloud's Always Free Arm tier (**2 OCPUs, 12 GB RAM**):

1. Provision an Ubuntu `22.04` / `24.04` (`aarch64`) `VM.Standard.A1.Flex` instance and open TCP ports **`80`** and **`443`** in your VCN Security List.
2. SSH into your VM and run the one-command installer:
   ```bash
   sudo apt-get update && sudo apt-get install -y git
   git clone https://github.com/ShadowGuy01234/options_paper_trading.git
   cd options_paper_trading
   chmod +x deploy/oracle-setup.sh
   ./deploy/oracle-setup.sh
   ```
3. Access your instance via `http://<YOUR_OCI_PUBLIC_IP>` (or point a domain like `strikelab.duckdns.org` to it, or set `SITE_ADDRESS=yourdomain.com` in `.env` for automatic Caddy HTTPS).

---

<details>
<summary><strong>Developer &amp; Configuration Reference</strong> (Environment, Checks &amp; CI/CD)</summary>

- **Environment Variables (`.env`):** `APP_USERNAME`, `APP_PASSWORD`, `JWT_SECRET`, `SITE_ADDRESS`, `DEFAULT_MODE` (`REPLAY` | `LIVE`), `INITIAL_VIRTUAL_CAPITAL`, `AI_PROVIDER` (`gemini` | `openrouter` | `ollama`), `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `OLLAMA_BASE_URL`
- **Local Verification:**
  ```bash
  npm run typecheck
  npm run build
  npm test
  ```
- **Automated CI/CD:** Pushing to `main` runs typecheck, build, and tests, then deploys to Oracle Cloud via [`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml) (requires `OCI_HOST`, `OCI_USER`, and `OCI_SSH_KEY` secrets). You can also trigger `workflow_dispatch` with `reseed_replay: true` to refresh Postgres replay snapshots on demand.

</details>
