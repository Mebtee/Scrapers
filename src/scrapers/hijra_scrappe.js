// src/scrapers/hijra_scrapper.js
//
// Source: https://hijra-bank.com/
//
// Hijra Bank's exchange rate widget is a hand-authored HTML block (an
// Elementor "HTML widget") rather than a table plugin, with two tabs toggled
// client-side via a tiny inline <script> — "Daily Exchange Rate" and
// "Weighted Average". Both tabs' full markup (including their tables) is
// already present in the server-rendered page source, just hidden by a
// "hidden" CSS class on the inactive one, so a plain HTTP GET + cheerio
// parse is enough — no headless browser needed.
//
// Two things make this site's markup unlike the other banks:
//   1. Currency cells give only the full currency name ("US Dollar", "Euro",
//      "Pound Sterling", ...) with no ISO code anywhere in the cell, so a
//      name -> code lookup table is required instead of a regex extraction.
//   2. The "Daily Exchange Rate" table already has both cash and transaction
//      columns side by side (Cash Buying / Cash Selling / Txn Buying / Txn
//      Selling), so — unlike Wegagen/Siinqee — no cash-only-to-transaction
//      fallback is needed here.
//
// The "Weighted Average" tab is intentionally NOT used, matching the same
// choice made for DBE's and Omo Bank's weighted-average tables — this
// output format only has `cash` and `transaction`.
//
// Requires: axios, cheerio (npm install axios cheerio)

const axios   = require('axios');
const cheerio = require('cheerio');
const logger  = require('../utils/logger');

const BANK_CODE  = 'HJB';
const BANK_NAME  = 'Hijra Bank';
const PAGE_URL   = 'https://hijra-bank.com/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// Currency full-name -> ISO 4217 code. Extend this if new currencies show
// up on the page — unmapped names are skipped (and logged) rather than
// guessed, since a wrong guessed code is worse than a missing row.
const CURRENCY_NAME_TO_CODE = {
  'us dollar':          'USD',
  'euro':               'EUR',
  'pound sterling':     'GBP',
  'saudi riyal':        'SAR',
  'uae dirham':         'AED',
  'canadian dollar':    'CAD',
  'swiss franc':        'CHF',
  'chinese yuan':       'CNY',
  'japanese yen':       'JPY',
  'kenyan shilling':    'KES',
  'south african rand': 'ZAR',
  'swedish krona':      'SEK',
  'norwegian krone':    'NOK',
  'danish krone':       'DKK',
  'indian rupee':       'INR',
  'kuwaiti dinar':      'KWD',
  'qatari riyal':       'QAR',
  'omani rial':         'OMR',
  'bahraini dinar':     'BHD',
  'djibouti franc':     'DJF',
  'australian dollar':  'AUD',
};

async function scrapeHijra() {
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

  const $dailyTable = $('#daily table.rate-table').first();
  if (!$dailyTable.length) {
    throw new Error(`[${BANK_CODE}] Daily exchange rate table not found`);
  }

  const rates = parseDailyTable($, $dailyTable);
  if (!rates.length) {
    throw new Error(`[${BANK_CODE}] Daily exchange rate table had no parsable rows`);
  }

  const date = normalizeDateString(extractDateSentence($));

  const cash = rates.map(r => ({
    currency: r.code,
    buying:   r.cashBuying,
    selling:  r.cashSelling,
  }));

  const transaction = rates.map(r => ({
    currency: r.code,
    buying:   r.txnBuying,
    selling:  r.txnSelling,
  }));

  logger.info(`[${BANK_CODE}] scraped ${cash.length} currencies for ${date}`);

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

// Maps a currency cell's visible name (e.g. "US Dollar") to its ISO code.
// Strips any leading/trailing whitespace and does a case-insensitive match
// against CURRENCY_NAME_TO_CODE.
function codeForCurrencyName(name) {
  const key = name.trim().toLowerCase();
  return CURRENCY_NAME_TO_CODE[key] || '';
}

// Parses the "Daily Exchange Rate" table into
// [{ code, cashBuying, cashSelling, txnBuying, txnSelling }].
// The table has no <thead>/<tbody> — its first <tr> (all <th>) is the
// header, and every following <tr> is a data row — so column positions are
// located from that header row's text rather than assumed fixed indices.
function parseDailyTable($, $table) {
  const $rows = $table.find('tr');
  if ($rows.length < 2) return [];

  const headerCells = $($rows[0]).find('th')
    .map((_, cell) => $(cell).text().trim().toLowerCase())
    .get();

  const cashBuyIdx  = headerCells.findIndex(h => h.includes('cash') && h.includes('buying'));
  const cashSellIdx = headerCells.findIndex(h => h.includes('cash') && h.includes('selling'));
  const txnBuyIdx   = headerCells.findIndex(h => h.includes('txn')  && h.includes('buying'));
  const txnSellIdx  = headerCells.findIndex(h => h.includes('txn')  && h.includes('selling'));

  const rates = [];
  $rows.slice(1).each((_, row) => {
    const $cells = $(row).find('td');
    if (!$cells.length) return;

    const currencyName = $cells.first().find('span').first().text().trim()
      || $cells.first().text().trim();
    const code = codeForCurrencyName(currencyName);

    if (!code) {
      logger.warn(`[${BANK_CODE}] unmapped currency name "${currencyName}" — skipping row`);
      return;
    }

    const cellsText = $cells.map((__, c) => $(c).text().trim()).get();

    const cashBuying  = parseVal(cashBuyIdx  >= 0 ? cellsText[cashBuyIdx]  : cellsText[1]);
    const cashSelling = parseVal(cashSellIdx >= 0 ? cellsText[cashSellIdx] : cellsText[2]);
    const txnBuying   = parseVal(txnBuyIdx   >= 0 ? cellsText[txnBuyIdx]   : cellsText[3]);
    const txnSelling  = parseVal(txnSellIdx  >= 0 ? cellsText[txnSellIdx]  : cellsText[4]);

    if (cashBuying == null && cashSelling == null && txnBuying == null && txnSelling == null) return;

    rates.push({ code, cashBuying, cashSelling, txnBuying, txnSelling });
  });

  return rates;
}

// Pulls the date sentence out of the ".exchange-sub" element, e.g.
// "Applicable on 20-Jul-26".
function extractDateSentence($) {
  return $('.exchange-sub').first().text().trim();
}

// Matches "20-Jul-26" (2-digit year) or "20-Jul-2026" (4-digit year) inside
// a sentence like "Applicable on 20-Jul-26", and normalizes to "20 Jul 2026"
// style. A 2-digit year is assumed to be 20xx.
function normalizeDateString(sentence) {
  if (!sentence) return '';

  const match = sentence.match(
    /\b(\d{1,2})-(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*-(\d{2}|\d{4})\b/i
  );
  if (!match) return sentence;

  const [, day, monAbbr, yearRaw] = match;
  const year = yearRaw.length === 2 ? `20${yearRaw}` : yearRaw;

  const parsed = new Date(`${day} ${monAbbr} ${year}`);
  if (isNaN(parsed.getTime())) return sentence;

  return parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

module.exports = scrapeHijra;

if (require.main === module) {
  scrapeHijra()
    .then(r => console.log(JSON.stringify(r, null, 2)))
    .catch(err => { console.error(err.message); process.exit(1); });
}