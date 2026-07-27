// src/scrapers/cbe_scrappe.js
//
// Source: https://combanketh.et/cbeapi/daily-exchange-rates
//
// CBE runs a Strapi CMS backend that exposes a public REST API at /cbeapi/daily-exchange-rates.
// The React frontend at /exchange-rates calls this endpoint — no browser automation needed.
// We bypass the SPA entirely and hit the JSON API directly with a plain HTTP GET.
//
// API response structure (array, newest first when sorted):
// [
//   {
//     "_id": "...",
//     "Date": "2026-06-18",
//     "ExchangeRate": [
//       {
//         "__component": "exchange-rate.exchange-rate",
//         "cashBuying": 58.12,
//         "cashSelling": 59.28,
//         "transactionalBuying": 58.12,
//         "transactionalSelling": 59.28,
//         "currency": {
//           "CurrencyCode": "USD",
//           "CurrencyName": "US DOLLAR"
//         }
//       },
//       ...
//     ]
//   }
// ]
//
// We request _limit=1&_sort=Date:DESC to get only the latest day's record.

const httpClient = require('../utils/httpClient');
const logger = require('../utils/logger');

const BANK_CODE = 'CBE';
const BANK_NAME = 'Commercial Bank of Ethiopia';
const API_URL =
  'https://combanketh.et/cbeapi/daily-exchange-rates?_limit=1&_sort=Date:DESC';

const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

// Normalizes CBE's ISO date (e.g. "2026-06-18") into "18 Jun 2026" to
// match the standard cross-bank output format.
function normalizeDate(raw) {
  if (!raw) return raw;
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return raw;
  const [, year, month, day] = m;
  const monthName = MONTH_NAMES[parseInt(month, 10) - 1];
  if (!monthName) return raw;
  return `${parseInt(day, 10)} ${monthName} ${year}`;
}

async function scrapeCbe() {
  logger.info(`[${BANK_CODE}] fetching ${API_URL}`);

  const { data } = await httpClient.get(API_URL, {
    headers: {
      Accept: 'application/json',
      // Mimic the browser request the React SPA would make
      Referer: 'https://combanketh.et/exchange-rates',
      Origin: 'https://combanketh.et',
    },
  });

  if (!Array.isArray(data) || data.length === 0) {
    throw new Error(`[${BANK_CODE}] API returned empty or unexpected response.`);
  }

  const record = data[0];
  const rates = record.ExchangeRate;

  if (!Array.isArray(rates) || rates.length === 0) {
    throw new Error(
      `[${BANK_CODE}] No ExchangeRate entries in latest record (Date: ${record.Date}).`
    );
  }

  const cash = [];
  const transaction = [];

  for (const entry of rates) {
    const code = entry.currency?.CurrencyCode?.trim().toUpperCase();
    if (!code) continue;

    // Cash rates
    if (entry.cashBuying || entry.cashSelling) {
      cash.push({
        currency: code,
        buying: entry.cashBuying ?? null,
        selling: entry.cashSelling ?? null,
      });
    }

    // Transactional rates (CBE publishes both; some currencies have 0 for one type)
    if (entry.transactionalBuying || entry.transactionalSelling) {
      transaction.push({
        currency: code,
        buying: entry.transactionalBuying ?? null,
        selling: entry.transactionalSelling ?? null,
      });
    }
  }

  if (cash.length === 0 && transaction.length === 0) {
    throw new Error(`[${BANK_CODE}] Parsed zero rate rows from API response.`);
  }

  return {
    bankCode: BANK_CODE,
    bankName: BANK_NAME,
    sourceUrl: API_URL,
    scrapedAt: new Date().toISOString(),
    date: normalizeDate(record.Date),
    cash,
    transaction,
  };
}

module.exports = scrapeCbe;

if (require.main === module) {
  scrapeCbe()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}