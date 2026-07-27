// src/scrapers/boa_scrappe.js
//
// Source (verified Jun 2026): https://www.bankofabyssinia.com/exchange-rate-2/
// Plain server-rendered WordPress page (WordPress Download Manager plugin) — no JavaScript rendering
// needed, plain HTTP GET is enough.
//
// The page has ONE table that stacks both sections vertically, e.g.:
//   "July 23, 2026"                                           <- as-of date row (first row)
//   "Cash Rates"                                              <- section label row
//   Currency type | Cash Buying Rate | Cash Selling Rate       <- header row
//   USD | 154.3088 | 157.3950                                  <- data rows...
//   "Transaction Rates"                                       <- section label row
//   Currency type | Transaction Buying Rate | Transaction Selling Rate <- header row
//   USD | 154.0329 | 157.1136                                  <- data rows...
//
// We walk every <tr> in document order and track which section we're currently in.

const cheerio = require('cheerio');
const httpClient = require('../utils/httpClient');
const { extractCurrencyCode, parseRate, collapseWhitespace } = require('../utils/parseHelpers');
const logger = require('../utils/logger');

const BANK_CODE = 'BOA';
const BANK_NAME = 'Bank of Abyssinia';
const URL = 'https://www.bankofabyssinia.com/exchange-rate-2/';

// Normalizes scraped date text (e.g. "July 23, 2026") into "23 Jul 2026"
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

async function scrapeBoa() {
  logger.info(`[${BANK_CODE}] fetching ${URL}`);
  const { data: html } = await httpClient.get(URL);
  const $ = cheerio.load(html);

  const cash = [];
  const transaction = [];
  let section = null;
  let date = '';

  const MONTH_YEAR_RE = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{4}\b/i;

  $('table tr').each((_, rowEl) => {
    const rowText = collapseWhitespace($(rowEl).text());
    if (!rowText) return;

    // The very first row (before the "Cash Rates" label) is the as-of date,
    // e.g. "July 23, 2026".
    if (!section && !date && MONTH_YEAR_RE.test(rowText)) {
      date = rowText;
      return;
    }

    if (/^cash rates$/i.test(rowText)) {
      section = 'cash';
      return;
    }
    if (/^transaction rates$/i.test(rowText)) {
      section = 'transaction';
      return;
    }
    if (/currency type/i.test(rowText)) return; // header row, skip

    const cells = $(rowEl).find('td');
    if (cells.length === 0 || !section) return;

    const code = extractCurrencyCode($(cells[0]).text());
    if (!code) return;

    const numbers = [];
    cells.each((__, cellEl) => {
      const val = parseRate($(cellEl).text());
      if (val !== null) numbers.push(val);
    });
    if (numbers.length < 2) return;

    const entry = { currency: code, buying: numbers[0], selling: numbers[1] };
    if (section === 'cash') cash.push(entry);
    else transaction.push(entry);
  });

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

module.exports = scrapeBoa;

if (require.main === module) {
  scrapeBoa()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}