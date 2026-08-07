// src/scrapers/tsehay_scrappe.js
//
// Source (verified Aug 2026): https://tsehaybank.com.et/exchange-rate/
// Plain server-rendered WordPress page (TablePress plugin) — no JS rendering needed,
// a plain HTTP GET is enough.
//
// The page contains two separate TablePress tables:
//   1. #tablepress-7  -> "Daily Exchange Rate: <date>" (heading just above it), the
//      table we want. Two header rows (Currency | Cash(colspan2) | Transaction(colspan2),
//      then Buying/Selling under each). Body rows: currency cell (flag <img> + bolded
//      code, e.g. "USD"), then 4 numeric cells: cash buying, cash selling, transaction
//      buying, transaction selling. The final row is a blank spacer row and is skipped
//      automatically since it has no numeric cells.
//   2. #tablepress-15 -> "Weighted Average Actual Buying and Selling Rates" — a
//      separate weighted-average figure (often "No Trade" for every currency), not the
//      daily cash/transaction rate. Deliberately skipped, same reasoning as the
//      equivalent secondary table on Dashen's and ZamZam's pages.

const cheerio = require('cheerio');
const httpClient = require('../utils/httpClient');
const { extractCurrencyCode, parseRate, collapseWhitespace } = require('../utils/parseHelpers');
const logger = require('../utils/logger');

const BANK_CODE = 'TSH';
const BANK_NAME = 'Tsehay Bank';
const URL = 'https://tsehaybank.com.et/exchange-rate/';
const RATE_TABLE_ID = '#tablepress-7';

// "August 06, 2026" -> "6 Aug 2026", matching the standard cross-bank output format.
function normalizeDate(raw) {
  if (!raw) return raw;
  const m = raw.match(/([A-Za-z]{3,})\s+(\d{1,2}),?\s+(\d{4})/);
  if (!m) return raw;
  const month = m[1].slice(0, 1).toUpperCase() + m[1].slice(1, 3).toLowerCase();
  const day = parseInt(m[2], 10);
  const year = m[3];
  return `${day} ${month} ${year}`;
}

// The heading above the table reads "Daily Exchange Rate: August 06, 2026".
function findHeadingDate($) {
  let date = '';
  $('h1, h2, h3, h4').each((_, el) => {
    if (date) return;
    const t = collapseWhitespace($(el).text());
    const m = t.match(/daily exchange rate:?\s*(.+)$/i);
    if (m) date = m[1];
  });
  return date;
}

function parseRateTable($) {
  const table = $(RATE_TABLE_ID);
  if (table.length === 0) return [];

  const cash = [];
  const transaction = [];

  table.find('tbody tr').each((_, rowEl) => {
    const cells = $(rowEl).find('td');
    if (cells.length < 5) return; // needs currency + 4 rate columns

    const code = extractCurrencyCode($(cells[0]).text());
    if (!code) return;

    const cashBuying = parseRate($(cells[1]).text());
    const cashSelling = parseRate($(cells[2]).text());
    const transBuying = parseRate($(cells[3]).text());
    const transSelling = parseRate($(cells[4]).text());

    if (cashBuying !== null && cashSelling !== null) {
      cash.push({ currency: code, buying: cashBuying, selling: cashSelling });
    }
    if (transBuying !== null && transSelling !== null) {
      transaction.push({ currency: code, buying: transBuying, selling: transSelling });
    }
  });

  return { cash, transaction };
}

async function scrapeTsehay() {
  logger.info(`[${BANK_CODE}] fetching ${URL}`);
  const { data: html } = await httpClient.get(URL);
  const $ = cheerio.load(html);

  const date = findHeadingDate($);
  const { cash, transaction } = parseRateTable($);

  if (cash.length === 0 && transaction.length === 0) {
    throw new Error(`[${BANK_CODE}] No rate rows parsed — page structure may have changed.`);
  }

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

module.exports = scrapeTsehay;

if (require.main === module) {
  scrapeTsehay()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}