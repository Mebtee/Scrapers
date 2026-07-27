// src/scrapers/coop_scrappe.js
//
// Source (verified Jun 2026): https://coopbankoromia.com.et/daily-exchange-rates/
// Plain server-rendered WordPress page (exchange-rates plugin) — no JavaScript rendering needed, plain
// HTTP GET is enough.
//
// The page has TWO tables:
//   1. Main daily rate table -> one row per currency:
//      Currency | Cash Buying | Cash Selling | Transaction Buying | Transaction Selling
//      Preceded by a heading "Exchange Rate for:  July 13, 2026" -> the as-of date.
//   2. "Weighted Average Rate" table -> Currency | Buying | Selling (no cash/transaction split, and
//      often contains "-" placeholders) — ignored here since it's not what was asked for. It has its
//      own separate, older "Weighted Average Rate For:" date which we deliberately don't use.
//
// We identify the main table by requiring its text to mention BOTH "cash" and "transaction", which the
// weighted-average table never does.

const cheerio = require('cheerio');
const httpClient = require('../utils/httpClient');
const { extractCurrencyCode, parseRate, collapseWhitespace } = require('../utils/parseHelpers');
const logger = require('../utils/logger');

const BANK_CODE = 'COOP';
const BANK_NAME = 'Cooperative Bank of Oromia';
const URL = 'https://coopbankoromia.com.et/daily-exchange-rates/';

// Normalizes scraped date text (e.g. "July 13, 2026") into "13 Jul 2026"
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

async function scrapeCoop() {
  logger.info(`[${BANK_CODE}] fetching ${URL}`);
  const { data: html } = await httpClient.get(URL);
  const $ = cheerio.load(html);

  const cash = [];
  const transaction = [];
  let date = '';

  // The page shows a heading like "Exchange Rate for:  July 13, 2026" above the
  // main cash/transaction table. There's a separate, older "Weighted Average
  // Rate For:" date lower on the page which we deliberately don't match here.
  $('h1, h2, h3, h4, h5, h6, caption').each((_, el) => {
    const t = collapseWhitespace($(el).text());
    const m = t.match(/^exchange rate for:?\s*(.+)$/i);
    if (m && !date) date = m[1];
  });

  $('table').each((_, tableEl) => {
    const table = $(tableEl);
    const tableText = table.text().toLowerCase();
    const isMainRateTable = tableText.includes('cash') && tableText.includes('transaction');
    if (!isMainRateTable) return;

    table.find('tr').each((__, rowEl) => {
      const cells = $(rowEl).find('td');
      if (cells.length === 0) return;

      const code = extractCurrencyCode($(cells[0]).text());
      if (!code) return;

      const numbers = [];
      cells.each((___, cellEl) => {
        const val = parseRate($(cellEl).text());
        if (val !== null) numbers.push(val);
      });
      if (numbers.length < 4) return; // need cashBuy, cashSell, txnBuy, txnSell

      const [cashBuying, cashSelling, transactionBuying, transactionSelling] = numbers;
      cash.push({ currency: code, buying: cashBuying, selling: cashSelling });
      transaction.push({ currency: code, buying: transactionBuying, selling: transactionSelling });
    });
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

module.exports = scrapeCoop;

if (require.main === module) {
  scrapeCoop()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}