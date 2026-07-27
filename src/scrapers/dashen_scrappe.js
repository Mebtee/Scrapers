// src/scrapers/dashen_scrappe.js
//
// Source (verified Jun 2026): https://dashenbanksc.com/daily-exchange-rates/
// Plain server-rendered WordPress page — no JavaScript rendering needed, plain HTTP GET is enough.
//
// The page contains two separate <table> elements:
//   1. "Transactions Buying/Selling" -> Currency Code | Currency Name | Transaction Buying | Transaction Selling | Spread
//   2. "Cash Buying/Selling"         -> Currency Code | Currency Name | Cash Buying        | Cash Selling        | Spread
// Both are preceded by a heading "Applicable on July 23, 2026" -> the as-of date.
// A third "Weighted Average Rate" block also exists but is rendered as a list, not a <table>, and is
// skipped here since only cash + transactional rates were requested. It carries its own separate,
// older "Weighted Average Rate on <date>" date which we deliberately don't use.

const cheerio = require('cheerio');
const httpClient = require('../utils/httpClient');
const { extractCurrencyCode, parseRate, collapseWhitespace } = require('../utils/parseHelpers');
const logger = require('../utils/logger');

const BANK_CODE = 'DSH';
const BANK_NAME = 'Dashen Bank';
const URL = 'https://dashenbanksc.com/daily-exchange-rates/';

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

function parseTable($, tableEl) {
  const table = $(tableEl);
  const rows = table.find('tr');
  const headerText = rows.first().text().toLowerCase();

  let type = null;
  if (headerText.includes('transaction')) type = 'transaction';
  else if (headerText.includes('cash')) type = 'cash';
  if (!type) return null; // not one of the two rate tables we care about

  const entries = [];
  rows.slice(1).each((_, rowEl) => {
    const cells = $(rowEl).find('td');
    if (cells.length === 0) return;

    const code = extractCurrencyCode($(cells[0]).text());
    if (!code) return;

    const numbers = [];
    cells.each((__, cellEl) => {
      const val = parseRate($(cellEl).text());
      if (val !== null) numbers.push(val);
    });
    if (numbers.length < 2) return; // need at least buying + selling

    // First two numeric cells are buying/selling; any further value (e.g. spread) is ignored here.
    entries.push({ currency: code, buying: numbers[0], selling: numbers[1] });
  });

  return { type, entries };
}

async function scrapeDashen() {
  logger.info(`[${BANK_CODE}] fetching ${URL}`);
  const { data: html } = await httpClient.get(URL);
  const $ = cheerio.load(html);

  const cash = [];
  const transaction = [];
  let date = '';

  // The page shows a heading like "Applicable on July 23, 2026" above the
  // transaction/cash tables. A separate, older "Weighted Average Rate on
  // <date>" date also appears further down (inside a plain list, not a
  // heading) — we deliberately don't match that one here.
  $('h1, h2, h3, h4, h5, h6, caption').each((_, el) => {
    const t = collapseWhitespace($(el).text());
    const m = t.match(/^applicable on:?\s*(.+)$/i);
    if (m && !date) date = m[1];
  });

  $('table').each((_, tableEl) => {
    const parsed = parseTable($, tableEl);
    if (!parsed) return;
    if (parsed.type === 'cash') cash.push(...parsed.entries);
    if (parsed.type === 'transaction') transaction.push(...parsed.entries);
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

module.exports = scrapeDashen;

if (require.main === module) {
  scrapeDashen()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}