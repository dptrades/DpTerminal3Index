# AntiGravity V5 — Equities & Options Analytics Dashboard

Next.js 16 (App Router), React 19, and TypeScript dashboard for multi-timeframe technical confluence, institutional options flow, sector breadth, conviction scanning, backtesting, and automated paper trading.

## Features & Routes

- `/` — Main Stock Deep Dive (multi-timeframe technicals, live quotes, options recommendations & unusual activity, AI analysis, news sentiment)
- `/terminal` — SPY / QQQ / IWM Market Internals & Regime Terminal (breadth, VIX, sector performance, tactical/positional readiness)
- `/picks` — Weekly Top Picks (mega-cap watchlist scored across technical, fundamental, analyst, and news-sentiment pillars)
- `/conviction` — Alpha Hunter Scanner (broader universe + smart discovery for volume/breakout setups)
- `/sectors` — Live Sector Heatmap & industry breakdown
- `/backtest` — Historical Strategy Backtester (earnings-zone awareness, regime gating, equity curve)
- `/forward-test` — Live Paper Trading Forward Test simulator
- `/paper-trade` — Alpaca Paper Trading automation & Exit Monitor dashboard

## Getting Started

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure environment variables:**
   ```bash
   cp .env.example .env.local
   ```
   Fill in required API keys (`JWT_SECRET`, `ADMIN_API_KEY`, `CRON_SECRET`, `ALPACA_API_KEY`, `ALPACA_API_SECRET`, etc.).

3. **Run the development server:**
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000) in your browser.

## Scripts

- `npm run dev` — Start Next.js development server
- `npm run build` — Production build
- `npm start` — Start production server
- `npm run lint` — Run ESLint
- `npm test` — Run Vitest unit test suite (`tests/`)

## CI & Deployment

- GitHub Actions workflow (`.github/workflows/ci.yml`) runs `npx tsc --noEmit`, `npm run lint`, `npm test`, and `npm run build` on pushes to `main` and pull requests.
- GitHub Actions schedule (`.github/workflows/trading-schedule.yml`) triggers daily forward-test/paper-trade entries (`14:15 UTC` Mon–Fri) and hourly intraday exit monitoring (`14:30–20:30 UTC` Mon–Fri) against the live Vercel deployment using the `CRON_SECRET` GitHub repository secret (and optional `APP_URL` repository variable, defaulting to `https://dptrade.vercel.app`).
- `Dockerfile` provides a multi-stage standalone Node 20 container image with a writable `/app/data` directory for local/self-hosted deployments.
- Vercel deployments persist portfolio state and auth stores via Vercel Blob (`BLOB_READ_WRITE_TOKEN`) and optional GitHub sync (`GITHUB_TOKEN`).
