// src/scrapers/siket_scrappe.js
//
// Source (verified Jul 2026): https://siketbank.com/exchange-rate
// Plain server-rendered page (Laravel/Blade) — no JavaScript rendering needed, plain HTTP GET is enough.
//
// The page has ONE table with a two-row <thead>:
//   Row 1: Currency (rowspan 2) | Cash (colspan 2) | Transaction (colspan 2) | Weighted Average (colspan 2)
//   Row 2:                        Buying | Selling  | Buying | Selling       | Buying | Selling
//
// Each <tbody> row's currency cell is a <th> containing a flag <img> (empty alt) plus the code in a
// nested "<div class='ms-3 text-start'>" — NOT a plain <td>, so we read that div directly rather than
// assuming the first cell is a simple text node.
//
// QUIRK: the USD row's code renders as literally "US" (missing the trailing D) in Siket's own markup —
// we special-case that, since a generic 3-letter-code regex would otherwise silently skip that row.
//
// The last two <td> columns (Weighted Average) sometimes contain "No Trade" instead of numbers, and
// aren't requested here anyway — we only take the first four numeric columns (cash buying/selling,
// transaction buying/selling) and ignore the rest.
//
// The as-of date is in a heading: "Jul 30, 2026 Exchange Rate".

const cheerio = require('cheerio');
const httpClient = require('../utils/httpClient');
const { parseRate, collapseWhitespace } = require('../utils/parseHelpers');
const logger = require('../utils/logger');

const BANK_CODE = 'SIK';
const BANK_NAME = 'Siket Bank';
const URL = 'https://siketbank.com/exchange-rate';

// Known quirks in Siket's own currency labels.
const CODE_FIXUPS = {
  US: 'USD',
};

function parseValue(text) {
  if (/no\s*trade/i.test(text)) return null;
  return parseRate(text);
}

// Normalizes scraped date text (e.g. "Jul 30, 2026 Exchange Rate") into "30 Jul 2026"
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

async function scrapeSiket() {
  logger.info(`[${BANK_CODE}] fetching ${URL}`);
  const { data: html } = await httpClient.get(URL);
  const $ = cheerio.load(html);

  let date = '';
  $('h1, h2, h3, h4, h5, h6').each((_, el) => {
    const t = collapseWhitespace($(el).text());
    if (/exchange rate/i.test(t) && /\d{4}/.test(t) && !date) date = t;
  });

  const cash = [];
  const transaction = [];

  $('table tbody tr').each((_, rowEl) => {
    const row = $(rowEl);

    let code = collapseWhitespace(row.find('.ms-3.text-start').first().text()).toUpperCase();
    if (CODE_FIXUPS[code]) code = CODE_FIXUPS[code];
    if (!/^[A-Z]{2,4}$/.test(code)) return;

    const cells = row.find('td');
    if (cells.length < 4) return;

    const cashBuying        = parseValue($(cells[0]).text());
    const cashSelling       = parseValue($(cells[1]).text());
    const transactionBuying  = parseValue($(cells[2]).text());
    const transactionSelling = parseValue($(cells[3]).text());

    if (cashBuying !== null && cashSelling !== null) {
      cash.push({ currency: code, buying: cashBuying, selling: cashSelling });
    }
    if (transactionBuying !== null && transactionSelling !== null) {
      transaction.push({ currency: code, buying: transactionBuying, selling: transactionSelling });
    }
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

module.exports = scrapeSiket;

if (require.main === module) {
  scrapeSiket()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}