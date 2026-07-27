// src/scrapers/dbe_scrapper.js
//
// Source: https://dbe.com.et/
//
// Development Bank of Ethiopia publishes its exchange rates directly in the
// homepage markup — the tables are server-rendered (no client-side hydration,
// no Cloudflare challenge observed like on Wegagen), so a plain HTTP GET +
// cheerio parse is enough. No headless browser needed.
//
// The homepage has (in order) two rate tables:
//   1. "Prevailing Exchange Rate"       -> full set of currencies, used here
//                                          as both the cash and the base
//                                          transaction rates.
//   2. "Weighted Average Exchange Rate" -> often sparsely filled in (only a
//                                          couple of currencies populated),
//                                          so it's used opportunistically to
//                                          override transaction rates where
//                                          it actually has data, and we fall
//                                          back to the prevailing rate
//                                          otherwise.
//
// Requires: axios, cheerio (npm install axios cheerio)

const axios   = require('axios');
const cheerio = require('cheerio');
const logger  = require('../utils/logger');

const BANK_CODE  = 'DBE';
const BANK_NAME  = 'Development Bank of Ethiopia';
const PAGE_URL   = 'https://dbe.com.et/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

async function scrapeDbe() {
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
  // "selling" column — that's what identifies a rates table regardless of
  // theme-specific classes/ids. Each match gets a marker attribute so we can
  // later locate its position in the serialized HTML (see findDateNear).
  const rateTables = [];
  $('table').each((_, table) => {
    const headerCells = $(table)
      .find('tr')
      .first()
      .find('th, td')
      .map((__, cell) => $(cell).text().trim().toLowerCase())
      .get();

    if (headerCells.some(h => h.includes('buying')) && headerCells.some(h => h.includes('selling'))) {
      $(table).attr('data-dbe-marker', `m${rateTables.length}`);
      rateTables.push(table);
    }
  });

  if (!rateTables.length) {
    throw new Error(`[${BANK_CODE}] No exchange rate table found`);
  }

  const prevailing = parseRatesTable($, rateTables[0]);
  const weighted   = rateTables[1] ? parseRatesTable($, rateTables[1]) : [];

  if (!prevailing.length) {
    throw new Error(`[${BANK_CODE}] Prevailing rate table had no parsable rows`);
  }

  // Re-serialize once now that markers are in place, so the date search below
  // scans the same HTML string it's locating positions within (rather than
  // trying to match cheerio's re-serialized table against the original raw
  // fetch, which isn't guaranteed to line up byte-for-byte).
  const markedHtml = $.html();
  const date = normalizeDateString(findDateNear(markedHtml, 0));

  const cash = prevailing.map(r => ({
    currency: r.code,
    buying:   r.buying,
    selling:  r.selling,
  }));

  const weightedByCode = new Map(weighted.map(r => [r.code, r]));
  const transaction = prevailing.map(r => {
    const w = weightedByCode.get(r.code);
    return {
      currency: r.code,
      buying:   w && w.buying  != null ? w.buying  : r.buying,
      selling:  w && w.selling != null ? w.selling : r.selling,
    };
  });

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

// Parses a single rates table into [{ code, buying, selling }], using the
// header row to locate the code/buying/selling columns so it isn't tied to a
// fixed column order.
function parseRatesTable($, table) {
  const $table = $(table);

  const headerCells = $table
    .find('tr')
    .first()
    .find('th, td')
    .map((_, cell) => $(cell).text().trim().toLowerCase())
    .get();

  const codeIdx    = headerCells.findIndex(h => h.includes('code'));
  const buyingIdx  = headerCells.findIndex(h => h.includes('buying'));
  const sellingIdx = headerCells.findIndex(h => h.includes('selling'));

  const rates = [];
  $table.find('tr').slice(1).each((_, row) => {
    const cells = $(row).find('td').map((__, c) => $(c).text().trim()).get();
    if (!cells.length) return;

    const rawCode = codeIdx >= 0 ? cells[codeIdx] : (cells[1] || cells[0] || '');
    const code    = rawCode.toUpperCase().trim();

    if (!/^[A-Z]{3}$/.test(code)) return; // skip blank/placeholder rows

    const buying  = parseVal(buyingIdx  >= 0 ? cells[buyingIdx]  : cells[2]);
    const selling = parseVal(sellingIdx >= 0 ? cells[sellingIdx] : cells[3]);

    if (buying == null && selling == null) return; // skip fully empty rows

    rates.push({ code, buying, selling });
  });

  return rates;
}

const DATE_PATTERN = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2},?\s+\d{4}\b/gi;

// Finds the date string (e.g. "July 23, 2026") that sits closest before the
// rate table identified by `markerIndex` (its data-dbe-marker="mN" value).
// The date label isn't necessarily an immediate DOM sibling of the <table> —
// WordPress table plugins commonly wrap tables in extra container/controls
// divs — so instead of walking DOM siblings we scan the raw HTML preceding
// the marker, strip tags, and take the *last* date match in that text.
// Taking the last match is what makes this reliable even though the page
// also has earlier, unrelated dates (e.g. news post dates further up the
// page): whichever date is textually closest to the table is the one that
// belongs to it.
function findDateNear(markedHtml, markerIndex) {
  const idx = markedHtml.indexOf(`data-dbe-marker="m${markerIndex}"`);
  if (idx === -1) return '';

  const before = markedHtml.slice(0, idx).replace(/<[^>]*>/g, ' ');
  const matches = before.match(DATE_PATTERN);
  return matches && matches.length ? matches[matches.length - 1] : '';
}

// Normalizes a scraped date string (e.g. "July 23, 2026") into "23 Jul 2026".
function normalizeDateString(raw) {
  if (!raw) return raw;
  const parsed = new Date(raw);
  if (isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

module.exports = scrapeDbe;

if (require.main === module) {
  scrapeDbe()
    .then(r => console.log(JSON.stringify(r, null, 2)))
    .catch(err => { console.error(err.message); process.exit(1); });
}