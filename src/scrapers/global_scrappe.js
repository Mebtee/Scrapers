// src/scrapers/gbe_scrappe.js
//
// Source (verified Jul 2026): https://www.globalbankethiopia.com/
//
// Global Bank Ethiopia's homepage embeds TWO structurally-identical tables built with the WP Table
// Builder plugin (class "wptb-preview-table"), both sharing the exact same 3-column header
// (Currency | Buying | Selling):
//
//   1. Under heading "Exchange Rate" — the one this scraper wants.
//   2. Under heading "Weighted Average Rate (July 29, 2026)" — a DIFFERENT rate type, published on a
//      DIFFERENT (older) date, and intentionally NEVER read here.
//
// Because both tables look identical in isolation, we can't tell them apart by table structure alone —
// we have to walk backward from each table to its nearest preceding heading and check what it says.
// Any table whose nearest heading contains "Weighted Average" is skipped outright.
//
// PUBLISHED DATE CAVEAT: directly above each table sits a small shortcode div showing a date (e.g.
// "July 30, 2026"). At the time this was written, that widget showed the SAME date ("July 30, 2026")
// above BOTH tables — including the Weighted Average one, whose own heading explicitly says
// "(July 29, 2026)". That mismatch is a strong signal this date widget is just "today's date" being
// rendered generically, not necessarily the actual publish/freshness date of the table beneath it. We
// still use it (it's the only date-shaped text near the Exchange Rate table, and for that table it does
// match the real date), but this is worth re-checking if figures ever look stale despite date="today".
//
// IMPORTANT CAVEAT: like Ahadu Bank and Hibret Bank, Global Bank Ethiopia's "Exchange Rate" table only
// publishes ONE Buying/Selling rate per currency — no visible Cash/Transaction split — so this scraper
// reports the same figures under both `cash` and `transaction`.

const cheerio = require('cheerio');
const httpClient = require('../utils/httpClient');
const { extractCurrencyCode, parseRate, collapseWhitespace } = require('../utils/parseHelpers');
const logger = require('../utils/logger');

const BANK_CODE = 'GBE';
const BANK_NAME = 'Global Bank Ethiopia';
const URL = 'https://www.globalbankethiopia.com/';

const MONTH_ABBR = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function formatDate(monthName, day, year) {
  const monthIndex = new Date(`${monthName} 1, 2000`).getMonth();
  if (Number.isNaN(monthIndex)) return null;
  return `${parseInt(day, 10)} ${MONTH_ABBR[monthIndex]} ${year}`;
}

// A row counts as a "data row" once it has at least one cell containing a parseable rate number — used
// to find where the header row ends and the currency rows begin, without assuming a fixed row count.
function isDataRow($, rowEl) {
  let found = false;
  $(rowEl)
    .find('td, th')
    .each((_, cellEl) => {
      if (found) return;
      if (parseRate($(cellEl).text()) !== null) found = true;
    });
  return found;
}

// Walks backward from `tableEl` to find the nearest preceding heading (h1-h6) with non-empty text —
// this is how we tell the "Exchange Rate" table apart from the structurally-identical
// "Weighted Average Rate" table, since neither table carries any distinguishing markup of its own.
function nearestHeadingBefore($, tableEl) {
  const allEls = $('*').toArray();
  const targetIndex = allEls.indexOf(tableEl);
  if (targetIndex === -1) return null;

  for (let i = targetIndex - 1; i >= 0; i -= 1) {
    const el = allEls[i];
    const tag = (el.tagName || '').toLowerCase();
    if (/^h[1-6]$/.test(tag)) {
      const text = collapseWhitespace($(el).text());
      if (text) return text;
    }
  }
  return null;
}

// Walks backward from `tableEl` looking for the closest preceding short, date-shaped text (see the
// caveat at the top of the file about what this date widget actually represents).
function extractDateBeforeElement($, tableEl) {
  const SHORT_TEXT_MAX = 40;
  const DATE_PATTERN = /([A-Za-z]+)\s+(\d{1,2})\s*,?\s*(\d{4})/;

  const allEls = $('*').toArray();
  const targetIndex = allEls.indexOf(tableEl);
  if (targetIndex === -1) return null;

  for (let i = targetIndex - 1; i >= 0; i -= 1) {
    const text = collapseWhitespace($(allEls[i]).text());
    if (!text || text.length > SHORT_TEXT_MAX) continue;

    const match = text.match(DATE_PATTERN);
    if (match) {
      const [, monthName, day, year] = match;
      const formatted = formatDate(monthName, day, year);
      if (formatted) return formatted;
    }
  }
  return null;
}

async function scrapeGBE() {
  logger.info(`[${BANK_CODE}] fetching ${URL}`);
  const { data: html } = await httpClient.get(URL);
  const $ = cheerio.load(html);

  const rates = [];
  let date = null;

  $('table').each((_, tableEl) => {
    if (rates.length > 0) return; // already found the rate table

    const nearestHeading = nearestHeadingBefore($, tableEl) || '';
    if (/weighted\s+average/i.test(nearestHeading)) return; // wrong table — skip

    const rows = $(tableEl).find('tr').toArray();
    if (rows.length < 2) return;

    let splitIdx = 0;
    while (splitIdx < rows.length && !isDataRow($, rows[splitIdx])) splitIdx += 1;
    if (splitIdx === 0 || splitIdx === rows.length) return; // no header, or no data rows

    const headerCells = $(rows[splitIdx - 1]).find('td, th').toArray();
    let buyIdx = -1;
    let sellIdx = -1;
    headerCells.forEach((cellEl, i) => {
      const text = collapseWhitespace($(cellEl).text());
      if (buyIdx === -1 && /buy/i.test(text)) buyIdx = i;
      else if (sellIdx === -1 && /sell/i.test(text)) sellIdx = i;
    });
    if (buyIdx === -1 || sellIdx === -1) return; // not a rate table after all

    rows.slice(splitIdx).forEach((rowEl) => {
      const cells = $(rowEl).find('td, th').toArray();
      if (cells.length === 0) return;

      let code = null;
      cells.forEach((cellEl) => {
        if (code) return;
        const candidate = extractCurrencyCode($(cellEl).text());
        if (candidate) code = candidate;
      });
      if (!code) return;

      const getCellVal = (idx) =>
        idx >= 0 && idx < cells.length ? parseRate($(cells[idx]).text()) : null;

      const buying = getCellVal(buyIdx);
      const selling = getCellVal(sellIdx);
      if (buying !== null && selling !== null) {
        rates.push({ currency: code, buying, selling });
      }
    });

    if (rates.length > 0) {
      date = extractDateBeforeElement($, tableEl);
    }
  });

  if (rates.length === 0) {
    throw new Error(`[${BANK_CODE}] No rate rows parsed from ${URL}. The page structure may have changed.`);
  }

  if (!date) {
    logger.warn(`[${BANK_CODE}] Could not find a published date on ${URL}; continuing without it.`);
  }

  return {
    bankCode: BANK_CODE,
    bankName: BANK_NAME,
    sourceUrl: URL,
    scrapedAt: new Date().toISOString(),
    date,
    // Same figures in both — see the caveat above about GBE not publishing a cash/transaction split.
    cash: rates,
    transaction: rates,
  };
}

module.exports = scrapeGBE;

if (require.main === module) {
  scrapeGBE()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}