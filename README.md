# EthioBanks Rate Scraper

A Node.js backend that scrapes cash, transactional, and (where published) weighted-average
exchange rates from **29 Ethiopian bank** websites, stores the latest result per bank,
syncs history to **Supabase**, emails a categorized run report, exposes the data over a small
REST API, and re-scrapes on a schedule (every 30 minutes by default).

## How it works

- `src/scrapers/registry.js` **auto-discovers** every `*_scrappe.js` file in `src/scrapers/`,
  reading each file's `BANK_CODE` / `BANK_NAME` constants. To add a bank, drop a new scraper
  file in that folder — no registration needed.
- `src/scrapers/index.js` runs all of them concurrently (`Promise.allSettled`, so one bank
  failing never blocks the others), with **3 retries per bank** (5 s apart), validates that
  selling > buying on every row, then:
  - saves the latest snapshot to memory + `data/rates.json`
  - pushes to Supabase **only when the bank's published date is today AND the rates changed**
  - writes a per-bank row into a `scrape_logs` table
  - sends an HTML + text email report categorizing every bank as
    ✅ updated today / ⚠️ stale / ❌ failed

## Banks covered (29)

| Code | Bank | Rendering |
|---|---|---|
| ABY | Abay Bank | HTTP + Cheerio |
| ADB | Addis International Bank | Playwright |
| AHD | Ahadu Bank | HTTP + Cheerio |
| AMH | Amhara Bank | HTTP + Cheerio |
| AWB | Awash Bank | Playwright |
| BOA | Bank of Abyssinia | HTTP + Cheerio |
| BRH | Berhan Bank | Playwright |
| BUN | Bunna Bank | HTTP + Cheerio |
| CBE | Commercial Bank of Ethiopia | HTTP + Cheerio |
| COOP | Cooperative Bank of Oromia | HTTP + Cheerio |
| DBE | Development Bank of Ethiopia | HTTP + Cheerio |
| DSH | Dashen Bank | HTTP + Cheerio |
| ENT | Enat Bank | Playwright |
| GAD | Gadaa Bank | HTTP + Cheerio |
| GBE | Global Bank Ethiopia | HTTP + Cheerio |
| GOH | Goh Betoch Bank | HTTP + Cheerio |
| HIB | Hibret Bank | HTTP + Cheerio |
| HJB | Hijra Bank | HTTP + Cheerio |
| OMB | Omo Bank S.C. | HTTP + Cheerio |
| ORB | Oromia Bank | HTTP + Cheerio |
| RMS | Rammis Bank | Playwright |
| SID | Sidama Bank | HTTP + Cheerio |
| SIK | Siket Bank | HTTP + Cheerio |
| SIB | Siinqee Bank | HTTP + Cheerio |
| TSD | Tsedey Bank | HTTP + Cheerio |
| TSH | Tsehay Bank | HTTP + Cheerio |
| WBE | Wegagen Bank | Playwright |
| ZMN | Zemen Bank | HTTP + Cheerio |
| ZZB | ZamZam Bank | HTTP + Cheerio |

Each scraper file documents its source URL and page structure in comments at the top.

## Setup

```bash
npm install                        # also installs Chromium for Playwright via postinstall
cp .env.example .env               # then fill in email + Supabase credentials
npm run test:db                    # verify Supabase connectivity
```

Key `.env` variables:

| Variable | Purpose |
|---|---|
| `PORT` | API port (default `4000`) |
| `SCRAPE_CRON` | Cron expression, UTC (default `*/30 * * * *`) |
| `SCRAPER_USER_AGENT` | Descriptive, non-spoofed User-Agent sent to banks |
| `EMAIL_USER` / `EMAIL_PASS` | Gmail address + **App Password** for run reports |
| `ALERT_EMAIL` | Recipient of the run report |
| `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` | Supabase write access (recommended) |
| `DATABASE_URL` | Alternative: direct Postgres connection string |
| `SUPABASE_KEY` | Publishable key — read-only unless you run `supabase/scraper-write-access.sql` |

## Running

```bash
# API server + cron scheduler together
npm start

# Run all discovered scrapers once (also emails the report)
npm run scrape

# Individual banks with npm scripts
npm run scrape:dashen
npm run scrape:boa
npm run scrape:coop
npm run scrape:cbe
npm run scrape:awash
npm run scrape:zemen
npm run scrape:amhara
npm run scrape:ahadu
npm run scrape:addis

# Any other bank directly, e.g.
node src/scrapers/wegagen_scrappe.js
```

## API

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/health` | Liveness check |
| GET | `/api/rates` | Latest snapshot for every bank scraped so far |
| GET | `/api/rates/:bankCode` | Latest snapshot for one bank (e.g. `/api/rates/DSH`) |
| POST | `/api/scrape/run` | Trigger a full scrape of all banks immediately |

Example response shape:

```json
{
  "bankCode": "DSH",
  "bankName": "Dashen Bank",
  "sourceUrl": "https://dashenbanksc.com/daily-exchange-rates/",
  "scrapedAt": "2026-08-21T05:30:02.123Z",
  "date": "23 Jul 2026",
  "cash": [{ "currency": "USD", "buying": 156.075, "selling": 159.1965 }],
  "transaction": [{ "currency": "USD", "buying": 156.075, "selling": 159.1965 }]
}
```

Some banks additionally return a `weighted` array when their site publishes weighted-average
rates. The `date` field is the bank's own published date ("23 Jul 2026" style) — not the scrape
time — and is what determines whether results are considered fresh.

> `POST /api/scrape/run` has no authentication — fine locally, but put an API key in front of it
> before exposing anything publicly.

## Storage

Two layers:

1. **Local latest-snapshot cache** — in-memory map mirrored to `data/rates.json` so the newest
   data survives restarts (`src/store/rateStore.js`). One snapshot per bank only.
2. **Supabase (Postgres)** — historical record (`src/store/supabaseSync.js`):
   - `banks` — upserted registry of bank codes/names/types (`src/data/bankMeta.js`)
   - `exchange_rates` — one row per currency per bank per day: cash buying/selling,
     transactional buying/selling, weighted-average buying/selling
   - `scrape_logs` — one row per bank per run: status, scenario, duration, errors

Writes happen through whichever credential is configured, in order of preference:
service-role key → direct Postgres (`DATABASE_URL`) → publishable key (read-only unless the
policies in `supabase/scraper-write-access.sql` are applied). Rates are pushed only when the
bank's published date is today and the values changed since the previous run — stale pages and
unchanged data never create duplicate rows.

## Scheduling

`src/scheduler.js` runs the full job via `node-cron`. Default `*/30 * * * *` (every 30 minutes,
UTC); override with `SCRAPE_CRON` in `.env`.

## Project layout

```
src/
  server.js            Express API
  scheduler.js         node-cron job
  config.js            env + paths
  scrapers/
    registry.js        auto-discovery of *_scrappe.js files
    index.js           orchestration: retries, validation, DB sync, email report
    *_scrappe.js       one file per bank
  store/
    rateStore.js       memory + data/rates.json latest snapshots
    supabaseSync.js    Supabase / Postgres writes
  utils/               http client, browser helper, date parsing, rate comparison, logger
scripts/
  test-db-connection.js
supabase/
  scraper-write-access.sql
```

## Notes for production

- **Identify your bot honestly.** Keep the descriptive `SCRAPER_USER_AGENT`; if a bank blocks
  it, check that bank's `robots.txt` and terms before changing tactics.
- **CAPTCHA / bot challenges are a stop sign**, not a puzzle — fall back to manual entry for
  that bank rather than scripting around them.
- **Wire validation failures into alerting.** Selling ≤ buying rows are logged as warnings;
  the email report covers run-level failures, but hook both into your monitoring.
- **Playwright banks dump debug artifacts** (rendered HTML + screenshot) so selector breakage
  after a site redesign is easy to diagnose.
