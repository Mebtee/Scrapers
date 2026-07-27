# EthioBanks Rate Scraper — Starter Backend

A Node.js backend that scrapes cash and transactional exchange rates from five Ethiopian bank
websites, stores the latest result per bank, exposes them over a small REST API, and re-scrapes
daily on a schedule.

Sources scraped (only these five — no other sites are ever requested by this code):

| Bank | URL | Rendering |
|---|---|---|
| Dashen Bank | https://dashenbanksc.com/daily-exchange-rates/ | Server-rendered HTML |
| Bank of Abyssinia | https://www.bankofabyssinia.com/exchange-rate-2/ | Server-rendered HTML |
| Cooperative Bank of Oromia | https://coopbankoromia.com.et/daily-exchange-rates/ | Server-rendered HTML |
| Awash Bank | https://awashbank.com/am-et/.../ (Amharic exchange-rate page) | **JavaScript-rendered** |
| Commercial Bank of Ethiopia (CBE) | https://combanketh.et/exchange-rates?srcPage=home | **JavaScript-rendered** (React) |

## Why two different scraping methods

Dashen, Bank of Abyssinia, and Coopbank serve the rate table directly in the page's HTML, so their
scrapers (`dashen_scrappe.js`, `boa_scrappe.js`, `coop_scrappe.js`) just do a plain HTTP GET +
Cheerio parse — no browser needed. I confirmed this by fetching all three URLs directly and the rate
tables were present in the raw markup with no placeholder text.

Awash and CBE build their rate tables with client-side JavaScript. Fetching their raw HTML returns a
"Loading exchange rates…" / "No data available" placeholder with no numbers in it, so
`awash_scrappe.js` and `cbe_scrappe.js` use Playwright to load the page in a real (headless) browser,
wait for the placeholder to clear, and then parse the rendered HTML.

**Important caveat on Awash and CBE specifically:** because their data only appears after JavaScript
runs, I could not confirm the exact final table structure (column order, whether there's a Cash/
Transaction toggle, etc.) without driving an actual browser session — which is exactly what these
two files do at runtime, but I can't run that ahead of time to hand you guaranteed-correct selectors.
I wrote them as best-effort generic scrapers (look for `<table>`/`<tr>`, detect a Cash/Transaction
`<select>` if one exists) and made them **always** dump the rendered HTML + a screenshot to `./debug/`
on every run. The first time you run them, open those files, confirm the table layout matches what the
code assumes, and adjust the `SELECTORS` object at the top of the file if not. The other three banks
were verified directly against their live pages and should work as-is.

## Setup

```bash
npm install
npx playwright install chromium   # needed for Awash + CBE (also runs automatically via postinstall)
cp .env.example .env               # then edit if you want different settings
```

## Running

```bash
# Run the API server (also starts the daily cron scheduler)
npm start

# Or run scrapers individually, useful while debugging one bank at a time
npm run scrape:dashen
npm run scrape:boa
npm run scrape:coop
npm run scrape:awash
npm run scrape:cbe

# Or run all five at once, isolated, and save results
npm run scrape
```

Each scraper file can also be run directly: `node src/scrapers/dashen_scrappe.js`.

## API

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/health` | Liveness check |
| GET | `/api/rates` | Latest result for every bank scraped so far |
| GET | `/api/rates/:bankCode` | Latest result for one bank (`DSH`, `AWB`, `BOA`, `COOP`, `CBE`) |
| POST | `/api/scrape/run` | Trigger a scrape of all five banks immediately |

Example response shape (same for every bank):

```json
{
  "bankCode": "DSH",
  "bankName": "Dashen Bank",
  "sourceUrl": "https://dashenbanksc.com/daily-exchange-rates/",
  "scrapedAt": "2026-06-18T05:30:02.123Z",
  "cash": [{ "currency": "USD", "buying": 156.075, "selling": 159.1965 }],
  "transaction": [{ "currency": "USD", "buying": 156.075, "selling": 159.1965 }]
}
```

`POST /api/scrape/run` has no authentication — fine for local development, but add an API key or
similar before exposing this anywhere public, since it lets anyone trigger five outbound requests on
demand.

## Storage

Results are kept in memory and mirrored to `data/rates.json` so the latest data survives a restart.
This only keeps the *latest* snapshot per bank, not history — swap `src/store/rateStore.js` for a real
database (e.g. PostgreSQL with a table like `bank_id, currency_code, rate_type, buying, selling,
rate_date`) once you need historical rates, trend charts, or multiple snapshots per day.

## Scheduling

`src/scheduler.js` runs all five scrapers daily via `node-cron`, default `30 5 * * *` (05:30 UTC =
08:30 EAT). Change `SCRAPE_CRON` in `.env` to adjust.

## A few things worth doing before this touches production

- **Identify your bot honestly.** `SCRAPER_USER_AGENT` in `.env` currently sends a descriptive,
  non-spoofed User-Agent. If a bank's site starts blocking it, check that bank's `robots.txt` and
  terms of use before deciding how to respond, rather than just swapping in a browser-spoofing UA.
- **Don't hammer all five at once on a schedule that retries aggressively.** The current code already
  isolates failures per bank (`Promise.allSettled`) but doesn't retry — add bounded retries with
  backoff if you want resilience to transient network blips, not infinite retry loops.
- **Validate before trusting.** `src/scrapers/index.js` already flags rows where the selling rate
  isn't above the buying rate (a sign of a broken parse), but only logs a warning — wire that into
  your alerting (Telegram, email, etc.) before relying on this unattended.
- **CAPTCHA / bot-challenge pages are a stop sign, not a puzzle.** If any bank starts serving a
  verification challenge instead of the rate page, treat that as a signal to fall back to manual entry
  for that bank rather than trying to script around it.
