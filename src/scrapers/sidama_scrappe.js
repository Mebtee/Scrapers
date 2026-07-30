// src/scrapers/sidama_scrappe.js
//
// Source (verified Jul 2026): https://sidamabanksc.com/exchange-rate/
// (Note: https://sidamabanksc.com/daily-exchange-rate/ is a DIFFERENT page on this same site —
// it only embeds two Canva design iframes with no real markup to parse, so it can't be scraped
// this way. This scraper targets /exchange-rate/, which is rendered by a custom WordPress plugin
// ("sidama-exchange-rates") as plain server-rendered HTML — a normal HTTP GET + cheerio is enough,
// no headless browser needed.
//
// Layout is a card grid, NOT a <table>:
//   .ser-card-grid > .ser-card   (one per currency)
//     .ser-card-title .ser-code   -> currency code, e.g. "USD"
//     .ser-line                   -> one row per label; each has two spans:
//                                    label span (e.g. "Cash Buying") and a value span
//                                    containing either .ser-value + .ser-unit ("159.6891 Birr")
//                                    or just .ser-unit ("No Trade") when there's nothing to report.
// The four rates we care about per currency are "Cash Buying/Selling" and
// "Transactional Buying/Selling". The two "Prev Weighted Buying/Selling" rows are
// intentionally NOT collected here — they're a separate weighted-average figure,
// not this bank's daily cash/transaction rate, and are very often "No Trade".
//
// The as-of date is plain text: "Rates effective: July 30, 2026" inside a `.ser-badge` div.
//
// Some currencies (e.g. AUD, INR, JPY, SAR in the observed page) show 0.0000 across the
// board, which on this page means "not currently traded", not a real 0 rate. Those rows
// are dropped rather than passed through as buying/selling: 0.

const cheerio = require('cheerio');
const httpClient = require('../utils/httpClient');
const { extractCurrencyCode, parseRate, collapseWhitespace } = require('../utils/parseHelpers');
const logger = require('../utils/logger');

const BANK_CODE = 'SID';
const BANK_NAME = 'Sidama Bank';
const URL = 'https://sidamabanksc.com/exchange-rate/';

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

function findEffectiveDate($) {
  let date = '';
  $('.ser-badge').each((_, el) => {
    if (date) return;
    const t = collapseWhitespace($(el).text());
    const m = t.match(/rates effective:?\s*(.+)/i);
    if (m) date = m[1];
  });
  return date;
}

// Reads one .ser-line row and returns { label, value } where value is a number,
// or null when the row shows "No Trade" (or otherwise has nothing numeric).
function parseLine($, lineEl) {
  const spans = $(lineEl).children('span');
  if (spans.length < 2) return null;

  const label = collapseWhitespace($(spans[0]).text()).toLowerCase();
  const valueSpan = $(spans[1]);
  const valueText = valueSpan.find('.ser-value').text();
  const value = valueText ? parseRate(valueText) : null;

  return { label, value };
}

function parseCard($, cardEl) {
  const card = $(cardEl);
  const codeText = card.find('.ser-card-title .ser-code').text();
  const code = extractCurrencyCode(codeText) || collapseWhitespace(codeText).toUpperCase();
  if (!code) return null;

  const rates = {};
  card.find('.ser-line').each((_, lineEl) => {
    const parsed = parseLine($, lineEl);
    if (parsed) rates[parsed.label] = parsed.value;
  });

  return {
    currency: code,
    cashBuying: rates['cash buying'] ?? null,
    cashSelling: rates['cash selling'] ?? null,
    transBuying: rates['transactional buying'] ?? null,
    transSelling: rates['transactional selling'] ?? null,
  };
}

async function scrapeSidama() {
  logger.info(`[${BANK_CODE}] fetching ${URL}`);
  const { data: html } = await httpClient.get(URL);
  const $ = cheerio.load(html);

  const date = findEffectiveDate($);

  const cash = [];
  const transaction = [];

  $('.ser-card-grid .ser-card').each((_, cardEl) => {
    const parsed = parseCard($, cardEl);
    if (!parsed) return;

    const { currency, cashBuying, cashSelling, transBuying, transSelling } = parsed;

    // Drop rows with no real rate ("No Trade") or the site's "not currently
    // traded" placeholder of 0.0000 on both sides.
    if (cashBuying !== null && cashSelling !== null && !(cashBuying === 0 && cashSelling === 0)) {
      cash.push({ currency, buying: cashBuying, selling: cashSelling });
    }
    if (transBuying !== null && transSelling !== null && !(transBuying === 0 && transSelling === 0)) {
      transaction.push({ currency, buying: transBuying, selling: transSelling });
    }
  });

  if (cash.length === 0 && transaction.length === 0) {
    throw new Error(`[${BANK_CODE}] No rate cards parsed — page structure may have changed.`);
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

module.exports = scrapeSidama;

if (require.main === module) {
  scrapeSidama()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}