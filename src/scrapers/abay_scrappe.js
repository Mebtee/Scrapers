// src/scrapers/abay_scrappe.js
//
// Source (verified Jul 2026): https://www.abaybanksc.com/
//
// Unlike the other banks, Abay does NOT have a dedicated exchange-rate page — the rates are
// embedded directly in the homepage. Plain server-rendered WordPress page, plain HTTP GET is enough.
//
// The homepage shows a "FOREIGN CURRENCY EXCHANGE RATE" section with THREE separate <table>s, each
// preceded by its own date heading:
//
//   28 JULY 2026                          <- older date, only used by the table below
//   WEIGHTED AVERAGE RATE                 <- Currency | Buying | Selling (often has blank cells,
//                                             e.g. GBP with no buying/selling) — NOT requested, skipped
//
//   29 JULY 2026                          <- current date, used by both tables below
//   CASH RATE                             <- Currency | Buying | Selling
//   TRANSACTION RATE                      <- Currency | Buying | Selling (usually lists more
//                                             currencies than the Cash Rate table)
//
// Each currency row's first cell has a flag <img> plus the currency code as plain text (e.g. "USD").
//
// We walk headings + tables together in document order, tracking the most recently seen date
// heading, and use each table's own text to classify it (skipping "weighted average" entirely,
// since only cash + transactional rates were requested).

const cheerio = require('cheerio');
const httpClient = require('../utils/httpClient');
const { extractCurrencyCode, parseRate, collapseWhitespace } = require('../utils/parseHelpers');
const logger = require('../utils/logger');

const BANK_CODE = 'ABY';
const BANK_NAME = 'Abay Bank';
const URL = 'https://www.abaybanksc.com/';

// Matches a bare date heading like "29 JULY 2026" (day, full month name, year — no comma).
const DATE_HEADING_RE = /^\d{1,2}\s+[A-Za-z]{3,}\s+\d{4}$/;

// Normalizes scraped date text into "29 Jul 2026" to match the standard cross-bank output format.
// Handles both "29 JULY 2026" (day-month-year, Abay's format) and "July 29, 2026" (month-day-year,
// in case the heading format ever changes) just to be safe.
function normalizeDate(raw) {
  if (!raw) return raw;

  let m = raw.match(/^(\d{1,2})\s+([A-Za-z]{3,})\s+(\d{4})$/); // "29 JULY 2026"
  if (m) {
    const day = parseInt(m[1], 10);
    const month = m[2].slice(0, 1).toUpperCase() + m[2].slice(1, 3).toLowerCase();
    return `${day} ${month} ${m[3]}`;
  }

  m = raw.match(/([A-Za-z]{3,})\s+(\d{1,2}),?\s+(\d{4})/); // "July 29, 2026"
  if (m) {
    const month = m[1].slice(0, 1).toUpperCase() + m[1].slice(1, 3).toLowerCase();
    const day = parseInt(m[2], 10);
    return `${day} ${month} ${m[3]}`;
  }

  return raw;
}

// Classifies a table by its own text, and extracts its currency rows.
// Returns null for the "weighted average" table (not requested) or anything unrecognized.
function parseTable($, tableEl) {
  const table = $(tableEl);
  const tableText = table.text().toLowerCase();

  if (tableText.includes('weighted average')) return null;

  let type = null;
  if (tableText.includes('transaction')) type = 'transaction';
  else if (tableText.includes('cash')) type = 'cash';
  if (!type) return null;

  const entries = [];
  table.find('tr').each((_, rowEl) => {
    const cells = $(rowEl).find('td');
    if (cells.length === 0) return;

    const code = extractCurrencyCode($(cells[0]).text());
    if (!code) return;

    const numbers = [];
    cells.each((__, cellEl) => {
      const val = parseRate($(cellEl).text());
      if (val !== null) numbers.push(val);
    });
    if (numbers.length < 2) return; // need both buying + selling present

    entries.push({ currency: code, buying: numbers[0], selling: numbers[1] });
  });

  return { type, entries };
}

async function scrapeAbay() {
  logger.info(`[${BANK_CODE}] fetching ${URL}`);
  const { data: html } = await httpClient.get(URL);
  const $ = cheerio.load(html);

  const cash = [];
  const transaction = [];
  let currentDateText = '';
  let date = '';

  // Walk headings and tables together, in document order, so we always know which date
  // heading most recently preceded the table we're looking at.
  $('h1, h2, h3, h4, h5, h6, table').each((_, el) => {
    const tag = (el.tagName || '').toLowerCase();

    if (tag !== 'table') {
      const text = collapseWhitespace($(el).text());
      if (DATE_HEADING_RE.test(text)) currentDateText = text;
      return;
    }

    const parsed = parseTable($, el);
    if (!parsed) return;

    if (parsed.type === 'cash') {
      cash.push(...parsed.entries);
      if (!date) date = currentDateText;
    } else if (parsed.type === 'transaction') {
      transaction.push(...parsed.entries);
      if (!date) date = currentDateText;
    }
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

module.exports = scrapeAbay;

if (require.main === module) {
  scrapeAbay()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}