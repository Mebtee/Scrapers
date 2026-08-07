// src/scrapers/oromia_scrappe.js
//
// Source (verified Aug 2026): https://oromiabank.com/exchange-rates/
//
// UNLIKE every other bank here, Cash and Transaction rates are NOT in the server-rendered HTML —
// they're loaded client-side via AJAX (Ninja Tables Pro plugin). Only the "Weighted Average" table
// is rendered directly into the page HTML (confirmed by "render_type":"legacy_table" vs
// "render_type":"ajax_table" for the other two, in the page's own embedded JS config). We don't want
// weighted-average data anyway, per the convention used for every other bank here.
//
// TWO-STAGE FETCH REQUIRED:
//   1. GET the page HTML and extract the two AJAX "data_request_url" values (one for the Cash table,
//      id 12397; one for the Transaction table, id 8233) plus the current ninja_table_public_nonce.
//      The nonce is baked into the page at load time and WILL go stale — it must be scraped fresh on
//      every run, never hardcoded.
//   2. GET each of those two AJAX endpoints directly to retrieve the actual current rate rows.
//
// Both tables use identical underlying field keys (confirmed live from the actual AJAX response):
// each row is wrapped as { options: {...}, value: { date, currency, country, cash_buying,
// cash_selling, ___id___ } } — the real data sits under `.value`.
//
// Despite the `default_sorting=old_first` URL param, the API actually returns rows NEWEST-FIRST in
// practice (confirmed live: row 0 was today's date, the last of 3000 rows was over a year old) — so
// we take the LEADING run of rows sharing the first row's date, not the trailing run.
//
// Date format from the API is D/M/YYYY (e.g. "6/8/2026" for 6 August 2026), though the page's
// historical Weighted Average table shows several other formats have been used over time, so
// normalizeDate() stays permissive about separators (slash or space) and digit padding.

const cheerio = require('cheerio');
const httpClient = require('../utils/httpClient');
const logger = require('../utils/logger');

const BANK_CODE = 'ORB';
const BANK_NAME = 'Oromia Bank';
const PAGE_URL = 'https://oromiabank.com/exchange-rates/';

const CASH_TABLE_ID = '12397';
const TRANSACTION_TABLE_ID = '8233';

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parseValue(raw) {
  if (raw === null || raw === undefined) return null;
  if (/no\s*trade/i.test(String(raw))) return null;
  const n = parseFloat(String(raw).replace(/,/g, '').trim());
  return isNaN(n) ? null : n;
}

// Normalizes the site's numeric date formats (D/M/YYYY, DD MM YYYY, and even a stray "DD/MM//YYYY"
// double-slash typo seen in some rows) into "D Mon YYYY" to match the standard cross-bank format.
function normalizeDate(raw) {
  if (!raw) return raw;
  const cleaned = raw.trim().replace(/\/+/g, '/').replace(/\s+/g, ' ');
  const m = cleaned.match(/^(\d{1,2})[\/\s](\d{1,2})[\/\s](\d{4})$/);
  if (!m) return raw;
  const day = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  const year = m[3];
  if (month < 1 || month > 12) return raw;
  return `${day} ${MONTH_NAMES[month - 1]} ${year}`;
}

// Extracts the data_request_url for a given ninja table id, and unescapes the JSON's `\/` sequences.
function extractAjaxUrl(html, tableId) {
  const re = /"data_request_url":"([^"]+)"/g;
  let match;
  while ((match = re.exec(html)) !== null) {
    const url = match[1].replace(/\\\//g, '/');
    if (url.includes(`table_id=${tableId}`)) return url;
  }
  return null;
}

// Defensively pulls a rows array out of whatever shape the AJAX endpoint actually returns.
function extractRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload.data)) return payload.data;
  if (payload && Array.isArray(payload.rows)) return payload.rows;
  if (payload && payload.data && Array.isArray(payload.data.data)) return payload.data.data;
  return null;
}

// Takes the leading run of rows sharing the same date as the very first row. Despite the
// `default_sorting=old_first` URL param, the API actually returns rows NEWEST-FIRST in practice
// (confirmed live: first row was today's date, last row was over a year old) — so the latest date's
// block sits at the START of the array, not the end.
function latestDateBlock(rows) {
  if (!rows.length) return [];
  const firstDate = rows[0].value.date;
  const block = [];
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].value.date !== firstDate) break;
    block.push(rows[i]);
  }
  return block;
}

async function fetchTableRows(html, tableId, label) {
  const ajaxUrl = extractAjaxUrl(html, tableId);
  if (!ajaxUrl) {
    throw new Error(`[${BANK_CODE}] Could not find AJAX data_request_url for ${label} table (id ${tableId}) — page structure may have changed.`);
  }

  logger.info(`[${BANK_CODE}] fetching ${label} data from ${ajaxUrl}`);
  const { data: payload } = await httpClient.get(ajaxUrl, {
    headers: { Accept: 'application/json' },
  });

  const rows = extractRows(payload);
  if (!rows) {
    logger.error(`[${BANK_CODE}] ${label} raw payload (first 1000 chars): ${JSON.stringify(payload).slice(0, 1000)}`);
    throw new Error(
      `[${BANK_CODE}] Unrecognized AJAX response shape for ${label} table. Tried payload, ` +
      `payload.data, payload.rows, payload.data.data — none were arrays. See the logged raw ` +
      `payload above and adjust extractRows().`
    );
  }
  logger.info(`[${BANK_CODE}] ${label} table: ${rows.length} rows returned.`);
  return rows;
}

async function scrapeOromia() {
  logger.info(`[${BANK_CODE}] fetching ${PAGE_URL}`);
  const { data: html } = await httpClient.get(PAGE_URL);

  const [cashRows, transactionRows] = await Promise.all([
    fetchTableRows(html, CASH_TABLE_ID, 'Cash'),
    fetchTableRows(html, TRANSACTION_TABLE_ID, 'Transaction'),
  ]);

  const cashBlock = latestDateBlock(cashRows);
  const transactionBlock = latestDateBlock(transactionRows);

  const cash = cashBlock
    .map((r) => ({
      currency: (r.value.currency || '').trim().toUpperCase(),
      buying: parseValue(r.value.cash_buying),
      selling: parseValue(r.value.cash_selling),
    }))
    .filter((r) => r.currency && (r.buying !== null || r.selling !== null));

  const transaction = transactionBlock
    .map((r) => ({
      currency: (r.value.currency || '').trim().toUpperCase(),
      buying: parseValue(r.value.cash_buying),
      selling: parseValue(r.value.cash_selling),
    }))
    .filter((r) => r.currency && (r.buying !== null || r.selling !== null));

  if (cash.length === 0 && transaction.length === 0) {
    throw new Error(`[${BANK_CODE}] No usable rate rows after filtering — page or AJAX structure may have changed.`);
  }

  const date = cashBlock[0]?.value?.date || transactionBlock[0]?.value?.date || '';

  return {
    bankCode: BANK_CODE,
    bankName: BANK_NAME,
    sourceUrl: PAGE_URL,
    scrapedAt: new Date().toISOString(),
    date: normalizeDate(date),
    cash,
    transaction,
  };
}

module.exports = scrapeOromia;

if (require.main === module) {
  scrapeOromia()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}