// src/scrapers/omo_scrapper.js
//
// Source: https://omobanksc.com/
//
// Omo Bank publishes its exchange rates via the TablePress WordPress plugin,
// as three separate tabbed panels on the homepage — "Cash Buying/Selling",
// "Transaction Buying/Selling", and "Weighted Average Buying/Selling Rate".
// All three panels' HTML (including their tables) are present in the
// server-rendered page source even though only the active tab is visible
// via CSS, so a plain HTTP GET + cheerio parse is enough — no headless
// browser needed.
//
// Unlike DBE/Wegagen/Siinqee, TablePress tags every cell with a stable
// "column-N" class regardless of layout quirks (like the date living in a
// colspan="2" header cell), so parsing here keys off those classes instead
// of positional/header-text heuristics.
//
// The "Weighted Average" tab is intentionally NOT used: every row in it
// currently just reads "No Trade" for both buying and selling, so it would
// contribute nothing but zero-length or garbage entries.
//
// Currency cells read like "USD – US Dollar" (code + en dash + full name)
// rather than a bare code, and dates are "DD/MM/YYYY" rather than the
// "Month D, YYYY" / "DD-Mon-YYYY" styles seen on other bank sites.
//
// Requires: axios, cheerio (npm install axios cheerio)

const axios   = require('axios');
const cheerio = require('cheerio');
const logger  = require('../utils/logger');

const BANK_CODE  = 'OMB';
const BANK_NAME  = 'Omo Bank S.C.';
const PAGE_URL   = 'https://omobanksc.com/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// The tab-panel container ids for the two rate types we care about.
const CASH_PANEL_ID        = 'tab_cash-buying/selling';
const TRANSACTION_PANEL_ID = 'tab_transaction-buying/selling';

async function scrapeOmo() {
  logger.info(`[${BANK_CODE}] fetching page`);

  const { data: html } = await axios.get(PAGE_URL, {
    headers: {
      'User-Agent':      USER_AGENT,
      'Accept':          'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    timeout: 30000,
  });

  const $ = cheerio.load(html);

  const cashPanel        = parsePanel($, CASH_PANEL_ID);
  const transactionPanel = parsePanel($, TRANSACTION_PANEL_ID);

  if (!cashPanel.rates.length) {
    throw new Error(`[${BANK_CODE}] No cash rates parsed from panel "${CASH_PANEL_ID}"`);
  }

  const date = normalizeSlashDate(cashPanel.date) || normalizeSlashDate(transactionPanel.date) || '';

  const cash = cashPanel.rates.map(r => ({
    currency: r.code,
    buying:   r.buying,
    selling:  r.selling,
  }));

  // Fall back to cash rates if the transaction panel didn't parse (rather
  // than shipping an empty array), same pattern used for the other banks
  // when no genuinely separate transaction table exists.
  const transaction = transactionPanel.rates.length
    ? transactionPanel.rates.map(r => ({ currency: r.code, buying: r.buying, selling: r.selling }))
    : cash.map(r => ({ ...r }));

  logger.info(`[${BANK_CODE}] scraped ${cash.length} cash / ${transaction.length} transaction currencies for ${date}`);

  return {
    bankCode:  BANK_CODE,
    bankName:  BANK_NAME,
    sourceUrl: PAGE_URL,
    scrapedAt: new Date().toISOString(),
    date,
    cash,
    transaction,
  };
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function parseVal(s) {
  if (!s) return null;
  const n = parseFloat(String(s).replace(/,/g, '').trim());
  return isNaN(n) ? null : n;
}

// Extracts the leading 3-letter currency code from a cell like
// "USD – US Dollar" (code, then an en dash / em dash / hyphen, then the
// full currency name). Falls back to a bare regex match if the separator
// isn't one of the expected dash characters.
function extractCode(rawText) {
  const firstPart = rawText.split(/[-–—]/)[0].trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(firstPart)) return firstPart;
  const match = rawText.toUpperCase().match(/\b[A-Z]{3}\b/);
  return match ? match[0] : '';
}

// Finds the tab panel by its id (ids here contain a "/", e.g.
// "tab_cash-buying/selling", so an attribute-equality selector is used
// rather than a plain #id selector, which can't contain unescaped slashes),
// then parses the first table inside it using TablePress's stable
// "column-N" cell classes rather than positional indexing or header text —
// this panel's header row uses a colspan="2" cell for the date, so the
// column count in <thead> doesn't line up 1:1 with <tbody> anyway.
function parsePanel($, panelId) {
  const $panel = $(`[id="${panelId}"]`);
  const $table = $panel.find('table').first();

  if (!$table.length) {
    return { date: '', rates: [] };
  }

  // The date lives in the header's column-1 cell (colspan="2"), alongside
  // no other text, so its raw content is just the date string itself.
  const date = $table.find('thead .column-1').first().text().trim();

  const rates = [];
  $table.find('tbody tr').each((_, row) => {
    const $row = $(row);

    const currencyText = $row.find('.column-2').text().trim();
    const code = extractCode(currencyText);
    if (!code) return; // skip blank/placeholder rows

    const buying  = parseVal($row.find('.column-3').text());
    const selling = parseVal($row.find('.column-4').text());

    if (buying == null && selling == null) return; // e.g. "No Trade" rows

    rates.push({ code, buying, selling });
  });

  return { date, rates };
}

// Normalizes a "DD/MM/YYYY" date string (as used on this site) into
// "23 Jul 2026" style. Deliberately does NOT use `new Date(str)` for
// parsing, since JS's Date constructor treats slash-separated dates as
// locale/engine-dependent (often MM/DD/YYYY), which would silently
// misinterpret a date like "05/07/2026".
function normalizeSlashDate(raw) {
  if (!raw) return '';
  const match = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return raw;

  const [, day, month, year] = match;
  const parsed = new Date(Number(year), Number(month) - 1, Number(day));
  if (isNaN(parsed.getTime())) return raw;

  return parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

module.exports = scrapeOmo;

if (require.main === module) {
  scrapeOmo()
    .then(r => console.log(JSON.stringify(r, null, 2)))
    .catch(err => { console.error(err.message); process.exit(1); });
}