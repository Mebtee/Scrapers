// src/scrapers/zamzam_scrappe.js
//
// Source (verified Jul 2026): https://zamzambank.com/exchange-rates/
// Plain server-rendered WordPress page (custom "zzb-fx-manual" plugin) — no JS rendering needed,
// a plain HTTP GET is enough.
//
// The page contains two separate tables:
//   1. `table.zzb-fx-table`            -> the daily Cash/Transaction buying & selling rates we want.
//      <caption>Exchange Rate – July 30, 2026</caption> holds the as-of date.
//      Header is two rows (Currency | Cash(colspan2) | Transaction(colspan2), then Buying/Selling
//      under each). Body rows: currency cell (flag span + "USD – Us Dollar"), then 4 numeric cells
//      in order: cash buying, cash selling, transaction buying, transaction selling.
//   2. `table.zzb-fx-indicative-table`  -> "Weighted Average Daily Exchange Rates", with its own
//      "Applicable on <date>" date div (`.zzb-fx-indicative-date`) and its own, often-older date.
//      This is a separate weighted-average figure, not the daily cash/transaction rate, and rows
//      are frequently "No Trade" — deliberately skipped here, same as the equivalent block on
//      Dashen's page.

const cheerio = require('cheerio');
const httpClient = require('../utils/httpClient');
const { extractCurrencyCode, parseRate, collapseWhitespace } = require('../utils/parseHelpers');
const logger = require('../utils/logger');

const BANK_CODE = 'ZZB';
const BANK_NAME = 'ZamZam Bank';
const URL = 'https://zamzambank.com/exchange-rates/';

// "July 30, 2026" -> "30 Jul 2026", matching the standard cross-bank output format.
function normalizeDate(raw) {
  if (!raw) return raw;
  const m = raw.match(/([A-Za-z]{3,})\s+(\d{1,2}),?\s+(\d{4})/);
  if (!m) return raw;
  const month = m[1].slice(0, 1).toUpperCase() + m[1].slice(1, 3).toLowerCase();
  const day = parseInt(m[2], 10);
  const year = m[3];
  return `${day} ${month} ${year}`;
}

// Caption text looks like "Exchange Rate – July 30, 2026" (en/em dash separated).
function findCaptionDate($, table) {
  const caption = collapseWhitespace($(table).find('caption').first().text());
  const parts = caption.split(/[–—-]/);
  return parts.length > 1 ? parts[parts.length - 1].trim() : '';
}

// Currency cell text looks like "USD – Us Dollar" (flag <span> stripped by .text()).
function parseCurrencyCode(cellText) {
  const code = extractCurrencyCode(cellText);
  if (code) return code;
  const firstToken = collapseWhitespace(cellText).split(/[\s–—-]/)[0];
  return firstToken ? firstToken.toUpperCase() : null;
}

function parseMainTable($, table) {
  const rows = $(table).find('tbody tr');
  const entries = [];

  rows.each((_, rowEl) => {
    const cells = $(rowEl).find('td');
    if (cells.length < 5) return; // currency + 4 rate columns

    const code = parseCurrencyCode($(cells[0]).text());
    if (!code) return;

    const cashBuying = parseRate($(cells[1]).text());
    const cashSelling = parseRate($(cells[2]).text());
    const transBuying = parseRate($(cells[3]).text());
    const transSelling = parseRate($(cells[4]).text());

    if (cashBuying !== null && cashSelling !== null) {
      entries.push({ type: 'cash', currency: code, buying: cashBuying, selling: cashSelling });
    }
    if (transBuying !== null && transSelling !== null) {
      entries.push({ type: 'transaction', currency: code, buying: transBuying, selling: transSelling });
    }
  });

  return entries;
}

async function scrapeZamZam() {
  logger.info(`[${BANK_CODE}] fetching ${URL}`);
  const { data: html } = await httpClient.get(URL);
  const $ = cheerio.load(html);

  const table = $('table.zzb-fx-table').first();
  if (table.length === 0) {
    throw new Error(`[${BANK_CODE}] Main rate table not found — page structure may have changed.`);
  }

  const date = findCaptionDate($, table);
  const parsedEntries = parseMainTable($, table);

  const cash = [];
  const transaction = [];
  parsedEntries.forEach((e) => {
    const row = { currency: e.currency, buying: e.buying, selling: e.selling };
    if (e.type === 'cash') cash.push(row);
    else transaction.push(row);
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

module.exports = scrapeZamZam;

if (require.main === module) {
  scrapeZamZam()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}