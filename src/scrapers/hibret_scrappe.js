// src/scrapers/hibret_scrappe.js
//
// Source (verified Jul 2026): https://www.hibretbank.com.et/
//
// Hibret Bank's homepage embeds a plain, genuinely server-rendered HTML table right in the page markup
// (confirmed directly from the raw HTML, not just a rendered view):
//
//   <table id="exchange-rate">
//     <tr>
//       <th class="heading-date">30 JUL, 2026</th>
//       <th class="heading-other">BUYING</th>
//       <th class="heading-other">SELLING</th>
//     </tr>
//     <tr>
//       <td class="body-rate-name"><img .../> 1 USD</td>
//       <td class="body-other">161.3524</td>
//       <td class="body-other">164.5795</td>
//     </tr>
//     ... (EUR, GBP, CHF)
//   </table>
//
// No Playwright needed — plain axios/cheerio sees this fine. We target the table by its id
// ("#exchange-rate") since we've directly confirmed that's stable, rather than a generic "find any
// table with rate-shaped rows" scan.
//
// IMPORTANT CAVEAT #1: Hibret only publishes ONE Buying/Selling rate per currency — there's no visible
// Cash/Transaction split like some other banks. Same situation as Ahadu: rather than guess which one it
// is, this scraper reports the same figures under both `cash` and `transaction`.
//
// IMPORTANT CAVEAT #2 (the trap): further down the SAME page there's a completely separate
// "Average Exchange Rate" table (class="hibret-exchange-rate-table", no id) with its own date, which is
// NOT necessarily the same as the main table's date — e.g. at time of writing the main table showed
// "30 JUL, 2026" while the average-rate table showed "27 JUL, 2026". That table is a different rate
// type (weighted average, not cash/transaction) and is intentionally NEVER read here. Targeting
// "#exchange-rate" specifically by id (rather than "the first exchange-rate-looking table on the page")
// is what keeps this scraper from ever accidentally picking up that second table or its date.
//
// PUBLISHED DATE: lives directly in the header cell, <th class="heading-date">30 JUL, 2026</th> — no
// backward-scanning heuristics needed here, we can select it directly.

const cheerio = require('cheerio');
const axios = require('axios');
const https = require('https');
const { extractCurrencyCode, parseRate, collapseWhitespace } = require('../utils/parseHelpers');
const { REQUEST_TIMEOUT_MS } = require('../config');
const logger = require('../utils/logger');

const BANK_CODE = 'HIB';
const BANK_NAME = 'Hibret Bank';
const URL = 'https://www.hibretbank.com.et/';

// Browser-like UA, since the shared bot UA has caused silent blocks on other banks' sites before (see
// amhara_scrappe.js) — using it here too, defensively, even though Hibret hasn't shown that symptom yet.
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// WORKAROUND for UNABLE_TO_VERIFY_LEAF_SIGNATURE on some machines — see the identical note in
// amhara_scrappe.js for full detail. Short version: this is almost always local HTTPS-inspecting
// software (antivirus/corporate proxy) presenting a cert Node's bundled CA list doesn't trust, even
// though the OS/browser does. The correct fix is at the system level (`node --use-system-ca` or
// NODE_EXTRA_CA_CERTS). This agent is a fallback, scoped to ONLY this bank's request via the dedicated
// `httpsAgent` below — not a global TLS override — and disables certificate verification, which is a
// real security tradeoff (it also stops us from detecting a genuinely spoofed cert for this domain, not
// just an intercepted one). Set HIB_SKIP_TLS_VERIFY=false once the underlying trust-store issue is
// fixed properly.
const insecureAgent = new https.Agent({ rejectUnauthorized: false });
const SKIP_TLS_VERIFY = process.env.HIB_SKIP_TLS_VERIFY !== 'false';

const MONTH_ABBR = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function formatDate(monthName, day, year) {
  // Date.parse handles "JUL 1, 2000" style month abbreviations case-insensitively, so this works
  // whether the source text is "JUL", "Jul", or the full month name.
  const monthIndex = new Date(`${monthName} 1, 2000`).getMonth();
  if (Number.isNaN(monthIndex)) return null;
  return `${parseInt(day, 10)} ${MONTH_ABBR[monthIndex]} ${year}`;
}

// Hibret's date format is "30 JUL, 2026" — day first, then month, unlike some other banks' "Month Day,
// Year" — so the capture groups here are ordered (day, month, year) rather than (month, day, year).
function extractTableDate($, tableEl) {
  const text = collapseWhitespace($(tableEl).find('th.heading-date').first().text());
  const match = text.match(/^(\d{1,2})\s+([A-Za-z]+)\s*,?\s*(\d{4})$/);
  if (!match) return null;
  const [, day, monthName, year] = match;
  return formatDate(monthName, day, year);
}

async function scrapeHibret() {
  logger.info(`[${BANK_CODE}] fetching ${URL}`);
  const { data: html } = await axios.get(URL, {
    timeout: REQUEST_TIMEOUT_MS,
    headers: {
      'User-Agent': BROWSER_USER_AGENT,
      Accept: 'text/html,application/xhtml+xml',
    },
    ...(SKIP_TLS_VERIFY ? { httpsAgent: insecureAgent } : {}),
  });
  const $ = cheerio.load(html);

  const table = $('table#exchange-rate').first();
  if (table.length === 0) {
    throw new Error(`[${BANK_CODE}] Could not find table#exchange-rate on ${URL}. The page structure may have changed.`);
  }

  const rows = table.find('tr').toArray();
  if (rows.length < 2) {
    throw new Error(`[${BANK_CODE}] table#exchange-rate on ${URL} has no data rows. The page structure may have changed.`);
  }

  // Detect Buying/Selling column positions from the header text rather than hardcoding indices, so
  // this survives the bank adding/reordering columns.
  const headerCells = $(rows[0]).find('th, td').toArray();
  let buyIdx = -1;
  let sellIdx = -1;
  headerCells.forEach((cellEl, i) => {
    const text = collapseWhitespace($(cellEl).text());
    if (buyIdx === -1 && /buy/i.test(text)) buyIdx = i;
    else if (sellIdx === -1 && /sell/i.test(text)) sellIdx = i;
  });

  if (buyIdx === -1 || sellIdx === -1) {
    throw new Error(`[${BANK_CODE}] Could not find BUYING/SELLING columns on ${URL}. The page structure may have changed.`);
  }

  const rates = [];
  rows.slice(1).forEach((rowEl) => {
    const cells = $(rowEl).find('td, th').toArray();
    if (cells.length === 0) return;

    let code = null;
    cells.forEach((cellEl) => {
      if (code) return;
      const candidate = extractCurrencyCode($(cellEl).text());
      if (candidate) code = candidate;
    });
    if (!code) return;

    const getCellVal = (idx) =>
      idx >= 0 && idx < cells.length ? parseRate($(cells[idx]).text()) : null;

    const buying = getCellVal(buyIdx);
    const selling = getCellVal(sellIdx);
    if (buying !== null && selling !== null) {
      rates.push({ currency: code, buying, selling });
    }
  });

  if (rates.length === 0) {
    throw new Error(`[${BANK_CODE}] No rate rows parsed from ${URL}. The page structure may have changed.`);
  }

  const date = extractTableDate($, table);
  if (!date) {
    logger.warn(`[${BANK_CODE}] Could not find a published date on ${URL}; continuing without it.`);
  }

  return {
    bankCode: BANK_CODE,
    bankName: BANK_NAME,
    sourceUrl: URL,
    scrapedAt: new Date().toISOString(),
    date,
    // Same figures in both — see the caveat above about Hibret not publishing a cash/transaction split.
    cash: rates,
    transaction: rates,
  };
}

module.exports = scrapeHibret;

if (require.main === module) {
  scrapeHibret()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}