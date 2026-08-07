// src/scrapers/siinqee_scrapper.js
//
// Source: https://siinqeebank.com/
//
// Siinqee Bank embeds its exchange rate table directly in the homepage HTML,
// inside an off-canvas panel triggered by clicking the "Exchange" icon
// (id="exchange") — the panel's markup, including the table, is already
// present in the server-rendered page source (just hidden by CSS until
// clicked), so a plain HTTP GET + cheerio parse is enough. No headless
// browser needed.
//
// The table has only three columns — Currency (flag icon + code combined
// in one cell), Buying, Selling — with no separate "transaction" rate
// section, so (like the Wegagen DOM-fallback and the DBE weighted-average
// fallback) the same figures are used for both `cash` and `transaction`.
//
// The date appears as its own line ("30-Jul-2026" style) directly above the
// table rather than the "Month D, YYYY" style seen on other bank sites, so
// the date pattern below matches both styles.
//
// Requires: axios, cheerio (npm install axios cheerio)

const axios   = require('axios');
const cheerio = require('cheerio');
const logger  = require('../utils/logger');

const BANK_CODE  = 'SIB';
const BANK_NAME  = 'Siinqee Bank';
const PAGE_URL   = 'https://siinqeebank.com/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

async function scrapeSiinqee() {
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

  // Find every table on the page whose header row has both a "buying" and a
  // "selling" column, mark each so we can locate its position afterward, and
  // parse each one — we don't assume the first match is the right one, in
  // case a hidden/duplicate mobile variant of the same widget exists earlier
  // in the DOM. Whichever candidate yields the most valid parsed rows wins.
  const candidates = [];
  $('table').each((_, table) => {
    const headerCells = $(table)
      .find('tr')
      .first()
      .find('th, td')
      .map((__, cell) => $(cell).text().trim().toLowerCase())
      .get();

    if (headerCells.some(h => h.includes('buying')) && headerCells.some(h => h.includes('selling'))) {
      const marker = `m${candidates.length}`;
      $(table).attr('data-sib-marker', marker);
      candidates.push({ table, marker, rates: parseRatesTable($, table) });
    }
  });

  if (!candidates.length) {
    throw new Error(`[${BANK_CODE}] No exchange rate table found`);
  }

  const best = candidates.reduce((a, b) => (b.rates.length > a.rates.length ? b : a));

  if (!best.rates.length) {
    // Help diagnose next time, without throwing away the run entirely.
    const $sample = $(candidates[0].table).find('tr').eq(1);
    logger.error(`[${BANK_CODE}] no rows parsed; sample data row HTML: ${$.html($sample)}`);
    throw new Error(`[${BANK_CODE}] Rate table had no parsable rows`);
  }

  const markedHtml = $.html();
  const date = normalizeDateString(findDateNear(markedHtml, best.marker));

  const cash = best.rates.map(r => ({
    currency: r.code,
    buying:   r.buying,
    selling:  r.selling,
  }));

  // No separate transactional rate table is published — mirror cash rates.
  const transaction = cash.map(r => ({ ...r }));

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

// Extracts a 3-letter currency code from a cell's text, tolerating stray
// characters (e.g. non-empty img alt text, odd whitespace) rather than
// requiring the entire trimmed cell to be exactly 3 letters.
function extractCode(rawText) {
  const match = rawText.toUpperCase().match(/\b[A-Z]{3}\b/);
  return match ? match[0] : '';
}

// Parses the rates table into [{ code, buying, selling }]. Unlike DBE/Wegagen,
// there's no dedicated "Code" column — the currency cell holds a flag <img>
// plus the code as trailing text (e.g. "<img> USD"), so:
//   1. images/noscript/svg are stripped from a cloned cell before reading
//      text, so an unexpectedly non-empty alt attribute can't pollute it;
//   2. the code is pulled out with a regex match instead of requiring the
//      whole cell to equal exactly 3 letters.
// Row iteration falls back from "tbody tr" to "tr (skipping the header)" in
// case the live markup ever omits an explicit <tbody> tag.
function parseRatesTable($, table) {
  const $table = $(table);

  const headerCells = $table
    .find('tr')
    .first()
    .find('th, td')
    .map((_, cell) => $(cell).text().trim().toLowerCase())
    .get();

  const codeIdx    = headerCells.findIndex(h => h.includes('currency') || h.includes('code'));
  const buyingIdx  = headerCells.findIndex(h => h.includes('buying'));
  const sellingIdx = headerCells.findIndex(h => h.includes('selling'));

  let $rows = $table.find('tbody tr');
  if (!$rows.length) {
    $rows = $table.find('tr').slice(1); // no <tbody>: skip the header row instead
  }

  const rates = [];
  $rows.each((_, row) => {
    const $cells = $(row).find('td');
    if (!$cells.length) return;

    const cells = $cells.map((__, c) => {
      const $clean = $(c).clone();
      $clean.find('img, noscript, svg, script, style').remove();
      return $clean.text().trim();
    }).get();

    const rawCode = codeIdx >= 0 ? cells[codeIdx] : cells[0];
    const code    = extractCode(rawCode || '');

    if (!code) return; // skip blank/placeholder rows

    const buying  = parseVal(buyingIdx  >= 0 ? cells[buyingIdx]  : cells[1]);
    const selling = parseVal(sellingIdx >= 0 ? cells[sellingIdx] : cells[2]);

    if (buying == null && selling == null) return; // skip fully empty rows

    rates.push({ code, buying, selling });
  });

  return rates;
}

// Matches both "July 23, 2026" style dates and the "30-Jul-2026" dash style
// Siinqee Bank uses.
const DATE_PATTERN = new RegExp(
  '\\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?\\s+\\d{1,2},?\\s+\\d{4}\\b'
  + '|'
  + '\\b\\d{1,2}-(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*-\\d{4}\\b',
  'gi'
);

// Finds the date string closest before the rate table identified by its
// data-sib-marker="mN" value. The date label isn't necessarily an immediate
// DOM sibling of the <table> — it may sit inside a wrapping div — so
// instead of walking DOM siblings we scan the raw HTML preceding the
// marker, strip tags, and take the *last* date match in that text (i.e.
// whichever date is textually closest to the table).
function findDateNear(markedHtml, marker) {
  const idx = markedHtml.indexOf(`data-sib-marker="${marker}"`);
  if (idx === -1) return '';

  const before = markedHtml.slice(0, idx).replace(/<[^>]*>/g, ' ');
  const matches = before.match(DATE_PATTERN);
  return matches && matches.length ? matches[matches.length - 1] : '';
}

// Normalizes a scraped date string (e.g. "July 23, 2026" or "30-Jul-2026")
// into "23 Jul 2026" / "30 Jul 2026" style.
function normalizeDateString(raw) {
  if (!raw) return raw;
  const normalizedForParsing = raw.replace(/-/g, ' '); // "30-Jul-2026" -> "30 Jul 2026"
  const parsed = new Date(normalizedForParsing);
  if (isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

module.exports = scrapeSiinqee;

if (require.main === module) {
  scrapeSiinqee()
    .then(r => console.log(JSON.stringify(r, null, 2)))
    .catch(err => { console.error(err.message); process.exit(1); });
}