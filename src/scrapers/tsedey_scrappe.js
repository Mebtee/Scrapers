// src/scrapers/tsedey_scrappe.js
//
// Source (verified Aug 2026): https://www.tsedeybank.com.et/
// No dedicated exchange-rate page and NO server-rendered rate table at all — unlike every other bank
// here. Instead, the rates live as a JSON array baked directly into the homepage's HTML, inside an
// Alpine.js `x-data='{...}'` attribute on the floating "Exchange Rate" widget (and duplicated in a
// second "ex-rate" section further down the page). A plain HTTP GET is enough; no JS execution needed
// since the JSON is already sitting in the static markup, e.g.:
//
//   x-data='{ rates: [
//     {"id":2,"name":"US DOLLAR","code":"USD","category":"non-cash","buying_rate":"159.9999",
//      "selling_rate":"163.1999","weighted_average_buying":"159.9999",
//      "weighted_average_selling":"163.1999","updated_at":"...","updated_at_formatted":"..."},
//     ...
//   ], selectedCategory: "cash", perPage: 4, ... get filteredRates() {...}, ... }'
//
// The full x-data value is NOT valid JSON (unquoted keys, getter functions), so we don't try to parse
// the whole thing — we pull out just the `rates: [...]` array substring, which IS valid JSON since
// every entry inside it uses double-quoted keys/values.
//
// category is "cash" or "non-cash" — "non-cash" is Tsedey's name for what every other bank here calls
// "transaction". Some currencies (USD, EUR, GBP, AED, SAR) have both a "cash" and "non-cash" entry;
// most others (AUD, CAD, CHF, CNY, DJF, DKK, INR, JPY, KES, KWD, NOK, SEK, ZAR) only have "non-cash".
//
// buying_rate/selling_rate are strings, sometimes literally "NO TRADE" instead of a number.
//
// The as-of date sits in a small badge right above the widget's table, inside an HTML comment-labeled
// "Date Indicator" div, e.g. "Aug 01, 2026" — NOT the same as the "Mon DD, YYYY" dates sprinkled
// through the page's news/CSR/events sections, which we deliberately avoid matching.

const httpClient = require('../utils/httpClient');
const logger = require('../utils/logger');

const BANK_CODE = 'TSD';
const BANK_NAME = 'Tsedey Bank';
const URL = 'https://www.tsedeybank.com.et/';

const RATES_JSON_RE = /rates:\s*(\[[\s\S]*?\])\s*,\s*selectedCategory/;
const DATE_BADGE_RE = /Date Indicator\s*-->\s*<div[^>]*>\s*([A-Za-z]{3,9}\s+\d{1,2},\s*\d{4})\s*<\/div>/;

function parseValue(raw) {
  if (raw === null || raw === undefined) return null;
  if (/no\s*trade/i.test(String(raw))) return null;
  const n = parseFloat(String(raw).replace(/,/g, '').trim());
  return isNaN(n) ? null : n;
}

// Normalizes scraped date text (e.g. "Aug 01, 2026") into "1 Aug 2026"
// to match the standard cross-bank output format.
function normalizeDate(raw) {
  if (!raw) return raw;
  const m = raw.match(/([A-Za-z]{3,})\s+(\d{1,2}),?\s+(\d{4})/);
  if (!m) return raw;
  const month = m[1].slice(0, 1).toUpperCase() + m[1].slice(1, 3).toLowerCase();
  const day   = parseInt(m[2], 10);
  const year  = m[3];
  return `${day} ${month} ${year}`;
}

async function scrapeTsedey() {
  logger.info(`[${BANK_CODE}] fetching ${URL}`);
  const { data: html } = await httpClient.get(URL);

  const ratesMatch = html.match(RATES_JSON_RE);
  if (!ratesMatch) {
    throw new Error(`[${BANK_CODE}] Could not locate embedded rates JSON — page structure may have changed.`);
  }

  let rates;
  try {
    rates = JSON.parse(ratesMatch[1]);
  } catch (err) {
    throw new Error(`[${BANK_CODE}] Failed to parse embedded rates JSON: ${err.message}`);
  }
  if (!Array.isArray(rates) || rates.length === 0) {
    throw new Error(`[${BANK_CODE}] Embedded rates JSON was empty or not an array.`);
  }

  const cash = [];
  const transaction = [];

  for (const entry of rates) {
    const code = (entry.code || '').trim().toUpperCase();
    if (!code) continue;

    const buying = parseValue(entry.buying_rate);
    const selling = parseValue(entry.selling_rate);
    if (buying === null && selling === null) continue;

    const record = { currency: code, buying, selling };
    if (entry.category === 'cash') cash.push(record);
    else if (entry.category === 'non-cash') transaction.push(record);
  }

  if (cash.length === 0 && transaction.length === 0) {
    throw new Error(`[${BANK_CODE}] No usable rate rows in embedded JSON.`);
  }

  const dateMatch = html.match(DATE_BADGE_RE);
  const date = dateMatch ? dateMatch[1] : '';

  return {
    bankCode: BANK_CODE,
    bankName: BANK_NAME,
    sourceUrl: URL,
    scrapedAt: new Date().toISOString(),
    date: normalizeDate(date),
    cash,
    transaction,
  };
}

module.exports = scrapeTsedey;

if (require.main === module) {
  scrapeTsedey()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}