<div align="center">

# StrikeLab

### Practice NSE Options Trading. Zero Risk. Real Market Flow.

[![Platform](https://img.shields.io/badge/Markets-NIFTY%20%7C%20BANKNIFTY%20%7C%20FINNIFTY-00D09C?style=for-the-badge)](http://129.203.105.139)
[![Mode](https://img.shields.io/badge/Modes-Live%20%26%201x--10x%20Replay-2563EB?style=for-the-badge)](http://129.203.105.139)
[![Stack](https://img.shields.io/badge/Deploy-Oracle%20Cloud%20Always%20Free-F80000?style=for-the-badge&logo=oracle&logoColor=white)](deploy/oracle-setup.sh)
[![CI/CD](https://img.shields.io/badge/CI%2FCD-GitHub%20Actions-2088FF?style=for-the-badge&logo=githubactions&logoColor=white)](.github/workflows/ci-cd.yml)

**StrikeLab** is a modern options paper-trading desk for **NIFTY 50**, **BANKNIFTY**, and **FINNIFTY**. Whether you're learning how Calls and Puts move or testing strategies after market hours, StrikeLab gives you a clean, customizable workspace with real option chains, 2-year charts, market replay, and an AI trading co-pilot.

[Live Demo](#quick-start) · [Features](#why-strikelab) · [How It Works](#how-it-works) · [Deploy Free on OCI](#option-2-deploy-free-on-oracle-cloud-vmstandarda1flex)

</div>

---

## See StrikeLab in Action

| Beginner Workspace (52W+ NIFTY Chart & Option Chain) | 2-Step Setup Wizard ("Customize Your Workspace") |
| :---: | :---: |
| ![StrikeLab Workspace](docs/screenshots/workspace.png) | ![StrikeLab Setup Wizard](docs/screenshots/wizard.png) |

---

## Why StrikeLab?

<table>
  <tr>
    <td width="50%" valign="top">
      <h3><img src="https://api.iconify.design/lucide/wand-2.svg?color=%232563EB" width="18" height="18" />&nbsp; Workspace That Adapts to You</h3>
      <p>Most trading terminals overwhelm beginners with dozens of cryptic buttons. StrikeLab greets you with a <strong>2-step Setup Wizard</strong> so you only see what you need:</p>
      <ul>
        <li><strong>Beginner (Clean):</strong> Price chart, Option Chain, and open positions.</li>
        <li><strong>Options Trader:</strong> Adds AI briefings, indicators, and OI shift signals.</li>
        <li><strong>Full Terminal:</strong> Unlocks Global Macro, drawing tools, and depth.</li>
      </ul>
      <p><em>Change your layout anytime with one click on <strong>Customize</strong>.</em></p>
    </td>
    <td width="50%" valign="top">
      <h3><img src="https://api.iconify.design/lucide/trending-up.svg?color=%2300D09C" width="18" height="18" />&nbsp; 52-Week+ to 1-Minute Charts</h3>
      <p>Start with a <strong>2-year daily view</strong> to understand the broader market trend, then drill down into <code>1h</code>, <code>15m</code>, <code>5m</code>, or <code>1m</code> candles when you're ready to time an entry.</p>
      <p>Includes optional EMA <code>9/21</code>, Session VWAP, Bollinger Bands, Volume, and candlestick pattern markers.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3><img src="https://api.iconify.design/lucide/layers.svg?color=%232563EB" width="18" height="18" />&nbsp; Option Chain Without Guesswork</h3>
      <p>Click any Call or Put strike to inspect its live price, Open Interest, Implied Volatility, and Greeks—and preview your <strong>exact breakeven price</strong> right on the chart before placing a virtual order.</p>
    </td>
    <td width="50%" valign="top">
      <h3><img src="https://api.iconify.design/lucide/rotate-ccw.svg?color=%2300D09C" width="18" height="18" />&nbsp; Practice After Market Hours</h3>
      <p>No need to wait for 9:15 AM IST. Switch to <strong>Replay Mode</strong> to step through real NSE sessions at <code>1x</code>, <code>5x</code>, or <code>10x</code> speed with synchronized index candles and option chain pricing.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3><img src="https://api.iconify.design/lucide/sparkles.svg?color=%232563EB" width="18" height="18" />&nbsp; Built-In AI Co-Pilot</h3>
      <ul>
        <li><strong>Range Q&amp;A:</strong> Highlight any section of the chart and ask what happened.</li>
        <li><strong>Market Briefings:</strong> Concise summaries of market structure and global cues.</li>
        <li><strong>Auto Trade Journal:</strong> Every closed paper trade gets an automatic review.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3><img src="https://api.iconify.design/lucide/globe-2.svg?color=%2300D09C" width="18" height="18" />&nbsp; Global Cues at a Glance</h3>
      <p>Track Gift Nifty, S&amp;P 500, NASDAQ, Nikkei, Brent Crude, Gold, Silver, US 10Y, and USD/INR alongside Indian indices in one unified view.</p>
    </td>
  </tr>
</table>

---

## How It Works

1. **Sign In** to your private StrikeLab desk (starts with **₹10,00,000** in virtual capital).
2. **Pick Your View** in the Setup Wizard—choose your index (`NIFTY`, `BANKNIFTY`, or `FINNIFTY`), chart history, and only the panels you want.
3. **Practice & Learn** with Market, Limit, Stop-Loss, and Bracket paper orders, realistic Indian F&O charges, and instant P&L tracking.

---

## Quick Start

### Option 1: Run Locally with Docker

```bash
git clone https://github.com/ShadowGuy01234/options_paper_trading.git
cd options_paper_trading
cp .env.example .env

# Start StrikeLab
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build -d

# Initialize database & load 2Y charts + Replay session
docker compose -f docker-compose.yml -f docker-compose.dev.yml --profile tools run --rm db-tools npm run migrate
docker compose -f docker-compose.yml -f docker-compose.dev.yml --profile tools run --rm db-tools npm run seed:replay
docker compose -f docker-compose.yml -f docker-compose.dev.yml restart market-ingestor analytics-service ai-copilot
```

Open **http://localhost** in your browser and sign in.

### Option 2: Deploy Free on Oracle Cloud (`VM.Standard.A1.Flex`)

StrikeLab is tuned for Oracle Cloud's Always Free Arm tier (**2 OCPUs, 12 GB RAM**):

1. Provision an Ubuntu `22.04` / `24.04` (`aarch64`) `VM.Standard.A1.Flex` instance and open ports **`80`** and **`443`** in your VCN Security List.
2. SSH into your VM and run the one-command installer:
   ```bash
   sudo apt-get update && sudo apt-get install -y git
   git clone https://github.com/ShadowGuy01234/options_paper_trading.git
   cd options_paper_trading
   chmod +x deploy/oracle-setup.sh
   ./deploy/oracle-setup.sh
   ```
3. Visit `http://<YOUR_OCI_PUBLIC_IP>` (or set `SITE_ADDRESS=yourdomain.com` in `.env` for automatic HTTPS).

---

<details>
<summary><strong>Developer & Configuration Reference</strong> (Environment, Tests & CI/CD)</summary>

- **Key Environment Variables (`.env`)**: `APP_USERNAME`, `APP_PASSWORD`, `JWT_SECRET`, `SITE_ADDRESS`, `DEFAULT_MODE` (`REPLAY` | `LIVE`), `INITIAL_VIRTUAL_CAPITAL`, `AI_PROVIDER` (`gemini` | `openrouter` | `ollama`), `GEMINI_API_KEY`
- **Local Checks**: `npm run typecheck`, `npm run build`, `npm test`
- **Auto-Deploy via GitHub Actions**: Add `OCI_HOST`, `OCI_USER`, and `OCI_SSH_KEY` to repository Secrets—every push to `main` automatically tests, builds, and deploys to your Oracle VM via [`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml).

</details>
