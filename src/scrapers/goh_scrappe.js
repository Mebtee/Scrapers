// src/scrapers/goh_betoch_scrappe.js
//
// Source (verified Jul 2026): https://www.gohbetbank.com/todays-exchange-rate/
// Plain server-rendered WordPress page (Slider Revolution) — no JS rendering needed, plain HTTP GET is enough.
//
// Unlike Dashen, this page contains only ONE <table>, with columns:
//   Currency Code | Currency Name | buying | SELLING | Weighted Average Buying Rate | Weighted Average Selling Rate
// The bank does not publish a separate "cash" vs "transaction" rate table here — there is a single
// daily buying/selling rate. To keep the cross-bank output shape consistent with other scrapers
// (which do distinguish cash/transaction), the same parsed entries are placed in BOTH the `cash`
// and `transaction` arrays. The trailing "Weighted Average Buying/Selling Rate" columns are ignored
// (in the observed page they duplicate the plain buying/selling values 1:1), only the first two
// numeric cells (buying, selling) are used.
//
// The as-of date is shown as plain text "Applicable on July 23, 2026" directly above the table,
// not inside a heading tag, so we scan common text-bearing tags rather than just h1-h6/caption.

const cheerio = require('cheerio');
const httpClient = require('../utils/httpClient');
const { extractCurrencyCode, parseRate, collapseWhitespace } = require('../utils/parseHelpers');
const logger = require('../utils/logger');

const BANK_CODE = 'GOH';
const BANK_NAME = 'Goh Betoch Bank';
const URL = 'https://www.gohbetbank.com/todays-exchange-rate/';

// Normalizes scraped date text (e.g. "July 23, 2026") into "23 Jul 2026"
// to match the standard cross-bank output format.
function normalizeDate(raw) {
  if (!raw) return raw;
  const m = raw.match(/([A-Za-z]{3,})\s+(\d{1,2}),?\s+(\d{4})/);
  if (!m) return raw;
  const month = m[1].slice(0, 1).toUpperCase() + m[1].slice(1, 3).toLowerCase();
  const day = parseInt(m[2], 10);
  const year = m[3];
  return `${day} ${month} ${year}`;
}

function findApplicableDate($) {
  let date = '';
  // The date line isn't inside a heading here, so scan the common text-bearing
  // tags in document order and stop at the first match.
  $('h1, h2, h3, h4, h5, h6, caption, p, div, span, strong, em').each((_, el) => {
    if (date) return;
    // Only look at this element's own direct text (avoid re-matching the same
    // sentence once per ancestor as we walk up nested wrapper tags).
    const ownText = collapseWhitespace($(el).clone().children().remove().end().text());
    const m = ownText.match(/^applicable on:?\s*(.+)$/i);
    if (m) date = m[1];
  });
  return date;
}

function parseRateTable($, tableEl) {
  const table = $(tableEl);
  const rows = table.find('tr');
  if (rows.length === 0) return [];

  const entries = [];
  rows.slice(1).each((_, rowEl) => {
    const cells = $(rowEl).find('td, th');
    if (cells.length === 0) return;

    const code = extractCurrencyCode($(cells[0]).text());
    if (!code) return;

    const numbers = [];
    cells.each((__, cellEl) => {
      const val = parseRate($(cellEl).text());
      if (val !== null) numbers.push(val);
    });
    if (numbers.length < 2) return; // need at least buying + selling

    // First two numeric cells are buying/selling; the weighted-average
    // buying/selling columns that may follow are ignored here.
    entries.push({ currency: code, buying: numbers[0], selling: numbers[1] });
  });

  return entries;
}

async function scrapeGohBetoch() {
  logger.info(`[${BANK_CODE}] fetching ${URL}`);
  const { data: html } = await httpClient.get(URL);
  const $ = cheerio.load(html);

  const date = findApplicableDate($);

  let rates = [];
  $('table').each((_, tableEl) => {
    const parsed = parseRateTable($, tableEl);
    if (parsed.length > 0) rates = rates.concat(parsed);
  });

  if (rates.length === 0) {
    throw new Error(`[${BANK_CODE}] No rate rows parsed — page structure may have changed.`);
  }

  return {
    bankCode: BANK_CODE,
    bankName: BANK_NAME,
    sourceUrl: URL,
    scrapedAt: new Date().toISOString(),
    date: normalizeDate(date),
    // This bank publishes a single buying/selling rate (no separate cash vs
    // transaction tables), so both arrays carry the same entries.
    cash: rates,
    transaction: rates,
  };
}

module.exports = scrapeGohBetoch;

if (require.main === module) {
  scrapeGohBetoch()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}