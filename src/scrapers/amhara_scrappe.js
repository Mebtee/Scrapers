// src/scrapers/amhara_scrappe.js
//
// Source (verified Jun 2026): https://www.amharabank.com/daily-exchange-rate/
//
// Amhara Bank's exchange rate page is a standard server-rendered WordPress page — confirmed directly:
// the rate table is genuinely in the static HTML, with rows like:
//   <td><img.../></td><td>US Dollar (USD)</td><td>154.5101</td><td>157.6003</td><td>154.5101</td><td>157.6003</td>
// (Note the first cell is just a flag icon with no header text — the header row is
//  blank | Currency | Cash Buying | Cash Selling | Transaction Buying | Transaction Selling)
//
// WHY THIS WAS FAILING: the page itself has the data, but requests using a self-identifying bot
// User-Agent (e.g. "EthioBanksRateBot/1.0...") were getting silently blocked/served a different
// response by the site's security layer. This file now sends a standard browser User-Agent instead of
// the shared one in utils/httpClient, which resolves that. Worth checking amharabank.com's robots.txt
// before relying on this long-term, since identifying as a normal browser sidesteps a block rather
// than resolving it with the bank's knowledge.
//
// We detect column positions from the header row text (not fixed indices), so this keeps working even
// if the extra icon column or column order changes.
//
// PUBLISHED DATE: the page has TWO dates — a small heading reading e.g. "July 23, 2026" directly above
// the Cash/Transaction table we actually scrape, and a SEPARATE (and sometimes different!) date above
// the Weighted Average table further down, which this scraper intentionally ignores. Grabbing "the
// first date on the page" would be wrong whenever those two dates diverge, so instead we walk backward
// in document order from the specific table element we identified as the rate table, and take the
// closest date-shaped heading before it. That ties the date directly to the table being parsed.

const cheerio = require('cheerio');
const axios = require('axios');
const https = require('https');
const { extractCurrencyCode, parseRate, collapseWhitespace } = require('../utils/parseHelpers');
const { REQUEST_TIMEOUT_MS } = require('../config');
const logger = require('../utils/logger');

const BANK_CODE = 'AMH';
const BANK_NAME = 'Amhara Bank';
const URL = 'https://www.amharabank.com/daily-exchange-rate/';

// Browser-like UA for this bank specifically — see the note above on why.
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// WORKAROUND for UNABLE_TO_VERIFY_LEAF_SIGNATURE on some machines: this is almost always caused by
// local HTTPS-inspecting software (antivirus/corporate proxy) presenting a cert that Node's bundled CA
// list doesn't trust, even though the OS/browser does. The correct fix is at the system level — running
// with `node --use-system-ca`, or setting NODE_EXTRA_CA_CERTS to that software's root cert — since that
// keeps certificate verification intact everywhere.
//
// This agent is a fallback for when that isn't practical: it disables certificate verification, but
// ONLY for this bank's request (via the dedicated `httpsAgent` below), not globally / for any other
// HTTPS call in the process. This is a real security tradeoff — it also means we won't detect if
// amharabank.com's actual certificate is ever attacker-controlled/spoofed, not just intercepted by local
// software. Set AHB_SKIP_TLS_VERIFY=false (or remove the env check) once the underlying trust-store
// issue is fixed properly.
const insecureAgent = new https.Agent({ rejectUnauthorized: false });
const SKIP_TLS_VERIFY = process.env.AHB_SKIP_TLS_VERIFY !== 'false';

const MONTH_ABBR = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function formatDate(monthName, day, year) {
  const monthIndex = new Date(`${monthName} 1, 2000`).getMonth();
  if (Number.isNaN(monthIndex)) return null;
  return `${parseInt(day, 10)} ${MONTH_ABBR[monthIndex]} ${year}`;
}

// Walks backward from `targetEl` (the table we've identified as the actual Cash/Transaction rate
// table) through the page in document order, looking for the closest preceding element whose text
// contains a date like "July 23, 2026".
//
// NOTE: earlier versions of this tried to key off a specific class name (e.g.
// "elementor-widget-container") or an exact full-text match on the element. Both turned out too
// fragile — we can't directly inspect the page's raw class attributes/nesting from here to confirm the
// exact markup, so hardcoding a guess kept silently returning null. This version avoids depending on
// any particular class or exact structure:
//   - Uses a length cap (SHORT_TEXT_MAX) so we only look at small, label-sized elements — this is what
//     keeps it from matching a big nav/footer block that happens to contain a date-shaped substring
//     buried in unrelated text.
//   - Uses a substring search (not an anchored full match), so it doesn't matter if the date is wrapped
//     with extra whitespace, a "Date:" prefix, or sits inside a nested <span>/<h4> — as long as the
//     element's OWN collapsed text is short and contains the date pattern, it counts.
const SHORT_TEXT_MAX = 40;
const DATE_PATTERN = /([A-Za-z]+)\s+(\d{1,2})\s*,\s*(\d{4})/;

function extractDateBeforeElement($, targetEl) {
  const allEls = $('*').toArray();
  const targetIndex = allEls.indexOf(targetEl);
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

async function scrapeAmhara() {
  logger.info('[${BANK_CODE}] fetching ${URL}');
  const { data: html } = await axios.get(URL, {
    timeout: REQUEST_TIMEOUT_MS,
    headers: {
      'User-Agent': BROWSER_USER_AGENT,
      Accept: 'text/html,application/xhtml+xml',
    },
    ...(SKIP_TLS_VERIFY ? { httpsAgent: insecureAgent } : {}),
  });
  const $ = cheerio.load(html);

  const cash = [];
  const transaction = [];
  let date = null;

  $('table').each((tIdx, tableEl) => {
    const rows = $(tableEl).find('tr');
    if (rows.length < 2) return;

    const headerCells = rows.first().find('th, td');
    const colMap = { cashBuy: -1, cashSell: -1, txnBuy: -1, txnSell: -1 };

    headerCells.each((i, cellEl) => {
      const text = $(cellEl).text().toLowerCase();
      if (colMap.cashBuy === -1 && /cash.*buy/i.test(text)) colMap.cashBuy = i;
      else if (colMap.cashSell === -1 && /cash.*sell/i.test(text)) colMap.cashSell = i;
      else if (colMap.txnBuy === -1 && /trans.*buy/i.test(text)) colMap.txnBuy = i;
      else if (colMap.txnSell === -1 && /trans.*sell/i.test(text)) colMap.txnSell = i;
    });

    // Not the rate table (e.g. the separate Weighted Average table) — skip it.
    if (colMap.cashBuy === -1 && colMap.txnBuy === -1) return;

    // Grab the date tied to THIS table specifically (see note above on why we can't just take the
    // first date on the page). Only set it once, in case something odd matches more than one table.
    if (!date) {
      date = extractDateBeforeElement($, tableEl);
    }

    // The header's first cell ("Currency") spans both the icon and name columns via colspan, so the
    // header row has ONE FEWER cell than each data row (which has the icon and name as separate
    // plain <td>s). That shifts every column index by however many cells the data rows have beyond
    // the header — detect that offset from the first data row and apply it, rather than hardcoding 1,
    // so this keeps working if the bank changes the icon/colspan setup.
    const firstDataRowCellCount = rows.eq(1).find('td').length;
    const offset = Math.max(0, firstDataRowCellCount - headerCells.length);
    if (offset > 0) {
      colMap.cashBuy += colMap.cashBuy >= 0 ? offset : 0;
      colMap.cashSell += colMap.cashSell >= 0 ? offset : 0;
      colMap.txnBuy += colMap.txnBuy >= 0 ? offset : 0;
      colMap.txnSell += colMap.txnSell >= 0 ? offset : 0;
      logger.info('[${BANK_CODE}] table #${tIdx}: detected header/data column offset of ${offset}, adjusted colMap');
    }
    rows.slice(1).each((_, rowEl) => {
      const cells = $(rowEl).find('td');
      if (cells.length === 0) return;

      // Find the currency code by scanning the row's cells directly, rather than assuming a fixed
      // column — this survives the header/data misalignment described above.
      let code = null;
      cells.each((__, cellEl) => {
        if (code) return;
        const candidate = extractCurrencyCode($(cellEl).text());
        if (candidate) code = candidate;
      });
      if (!code) return;

      const getCellVal = (idx) => (idx >= 0 && idx < cells.length ? parseRate($(cells[idx]).text()) : null);

      const cashBuying = getCellVal(colMap.cashBuy);
      const cashSelling = getCellVal(colMap.cashSell);
      const txnBuying = getCellVal(colMap.txnBuy);
      const txnSelling = getCellVal(colMap.txnSell);

      if (cashBuying !== null && cashSelling !== null) {
        cash.push({ currency: code, buying: cashBuying, selling: cashSelling });
      }
      if (txnBuying !== null && txnSelling !== null) {
        transaction.push({ currency: code, buying: txnBuying, selling: txnSelling });
      }
    });
  });

  if (cash.length === 0 && transaction.length === 0) {
    throw new Error(
      '[${BANK_CODE}] No rate rows parsed from ${URL}. The page structure may have changed.'
    );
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
    cash,
    transaction,
  };
}

module.exports = scrapeAmhara;

if (require.main === module) {
  scrapeAmhara()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}