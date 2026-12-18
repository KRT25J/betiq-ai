# BetIQ AI — starter implementation

A Cloudflare Workers + D1 multi-sport odds dashboard with scheduled ingestion, Telegram alerts (next integration step), and a paper-betting ledger. This starter is intentionally read-only: it does not log in to bookmakers or place wagers.

## Important data limitation

This starter uses The Odds API as an optional odds provider. Its free plan, sport coverage, bookmaker coverage, historical access and live/in-play availability can change. A free key does **not** guarantee live odds for every sport or bookmaker. The app does not fabricate missing data. The default sport keys are examples; check the provider's current `/sports` endpoint and replace `SPORTS_KEYS` with keys actually available to your plan.

No fully free provider reliably supplies comprehensive real-time odds across all sports and bookmakers. Free public scores/fixtures can be added as separate adapters, but they are not interchangeable with odds.

## 1. Create the project

Install Node.js LTS and Git. Extract this folder, open a terminal in it, then run:

```bash
npm install
npx wrangler login
npm run db:create
```

The D1 command prints a database ID. Replace `REPLACE_WITH_D1_DATABASE_ID` in `wrangler.toml` with that ID.

Apply the database schema:

```bash
npm run db:migrate:remote
```

For local development:

```bash
npm run db:migrate:local
npm run dev
```

## 2. Configure secrets

Create an API key at the provider you choose. For this starter, The Odds API is the adapter. Add secrets:

```bash
npx wrangler secret put ODDS_API_KEY
npx wrangler secret put ADMIN_TOKEN
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
```

The first two are used by the current code. Telegram credentials are reserved for the alert integration step; do not paste secrets into chat or commit them to Git.

Optional non-secret variables can be added under `[vars]` in `wrangler.toml`:

```toml
[vars]
ODDS_REGIONS = "us,uk,eu"
SPORTS_KEYS = "soccer_epl,basketball_nba,cricket_t20_international"
```

Use only sport keys that your odds provider actually lists and your plan supports. Provider regions and bookmaker availability may not match Indian operators.

## 3. Deploy

```bash
npm run deploy
```

Open the `workers.dev` URL shown by Wrangler. Cloudflare will serve the dashboard and `/api/*` endpoints.

## 4. Telegram alert setup (next implementation step)

1. In Telegram, open `@BotFather`, create a bot, and copy its token.
2. Send `/start` to your bot.
3. Obtain your chat ID using Telegram's official bot API `getUpdates` endpoint, without sharing the token publicly.
4. Store both as Worker secrets using the commands above.

The worker sends Telegram alerts when a bookmaker price changes by the configured threshold (default 5%) between polls. This is only a market-movement notification, not a value-bet recommendation. Set `ODDS_MOVE_ALERT_PCT` under `[vars]` to change the threshold. A real value-bet alert requires a validated, calibrated sport-specific probability model, which is deliberately not fabricated in this starter.

## 5. API endpoints

- `GET /api/health`
- `GET /api/events`
- `GET /api/summary`
- `GET /api/paper-bets`
- `POST /api/refresh`
- `POST /api/paper-bets` (requires `Authorization: Bearer ADMIN_TOKEN`)
- `PATCH /api/paper-bets/:id` (requires admin token; body `{ "status": "won" | "lost" | "void" }`)

## 6. Monitoring cadence

Cloudflare Cron triggers every 5 minutes. The worker attempts to throttle idle periods to 30 minutes when no event window is detected. Cron execution time is approximate and provider rate limits still apply. A 5-minute polling interval is not guaranteed live-market coverage.

## 7. What is not implemented yet

- Telegram delivery and user-configurable alert thresholds.
- A trained/calibrated probability model. No model probability is invented in this version.
- Full sport-specific features (player availability, lineups, weather, surface, injuries).
- Automatic settlement from verified results.
- Live/in-play feed guarantee.
- Bookmaker integrations or real-money wagering.

Build and validate these pieces incrementally. Track paper predictions over a substantial sample before interpreting accuracy or ROI.
