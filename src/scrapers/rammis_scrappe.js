// src/scrapers/rammis_scrappe.js
//
// Source (verified Jul 2026): https://rammisbank.et/currency-exchange
//
// *** IMPORTANT — this page is NOT server-rendered like Dashen / Goh Betoch. ***
// A plain HTTP GET (cheerio.load on the raw response body, as httpClient.get does
// for the other scrapers) returns the table with every cell as a literal "--"
// placeholder and a "Loading rates..." label underneath it. The actual buying/
// selling numbers are populated afterwards by client-side JS (the page advertises
// "Real-time rates updated every minute" and a "Refresh" control), almost
// certainly via an XHR/fetch call to a JSON endpoint. I was not able to identify
// that endpoint from static analysis of the page and web search alone — finding
// it would normally mean opening the page in a real browser and inspecting the
// Network tab for the XHR request the table's "Loading rates..." spinner
// triggers, then hitting that JSON endpoint directly (far cheaper and more
// reliable than rendering a full browser on every scrape).
//
// Until that endpoint is found, this scraper falls back to headless-browser
// rendering with Playwright: load the page, wait for the table's numeric cells
// to stop reading "--", then parse the rendered HTML with cheerio exactly like
// the other scrapers do. Swap renderWithPlaywright() for a direct JSON call as
// soon as the real API endpoint is known — it will be much faster and won't
// need the playwright dependency at all.
//
// Table layout (single table, no separate cash/transaction split — same
// situation as Goh Betoch): Flag | Currency Code | Currency Name | Buying Rate | Selling Rate.
// The page has no printed "as of" date (rates are described as live/updated
// every minute), so `date` is derived from the scrape time itself rather than
// parsed off the page.

const cheerio = require('cheerio');
const { chromium } = require('playwright');
const { extractCurrencyCode, parseRate } = require('../utils/parseHelpers');
const logger = require('../utils/logger');

const BANK_CODE = 'RMS';
const BANK_NAME = 'Rammis Bank';
const URL = 'https://rammisbank.et/currency-exchange';

const RENDER_TIMEOUT_MS = 20000;

// "23 Jul 2026" — matches the format used by the other bank scrapers.
function formatDate(d) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

async function renderWithPlaywright() {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.goto(URL, { waitUntil: 'networkidle', timeout: RENDER_TIMEOUT_MS });

    // Wait until at least one rate cell has been filled in by the client-side
    // JS (i.e. no longer shows the "--" placeholder).
    await page.waitForFunction(
      () => {
        const rows = Array.from(document.querySelectorAll('table tr'));
        return rows.some((row) => {
          const cells = Array.from(row.querySelectorAll('td'));
          return cells.some((c) => /\d/.test(c.textContent) && c.textContent.trim() !== '--');
        });
      },
      null,
      { timeout: RENDER_TIMEOUT_MS }
    );

    return await page.content();
  } finally {
    await browser.close();
  }
}

// The page has more than one <table>-like element (the live rates table plus,
// further down, the "Exchange Rate History" widget). Only the live rates
// table has both a "Buying" and a "Selling" column in its header — match on
// that instead of blindly parsing every <table> on the page.
function isRateTable($, tableEl) {
  const headerText = $(tableEl).find('tr').first().text().toLowerCase();
  return headerText.includes('buying') && headerText.includes('selling');
}

function parseRateTable($, tableEl) {
  const table = $(tableEl);
  const rows = table.find('tr');
  if (rows.length === 0) return [];

  const entries = [];
  rows.slice(1).each((_, rowEl) => {
    const cells = $(rowEl).find('td, th');
    if (cells.length === 0) return;

    // Currency code lives in a dedicated column here (not combined with a flag
    // image alt/text the way Dashen/Goh Betoch embed it), so scan all cells for
    // a 3-letter ISO code rather than assuming column 0.
    let code = null;
    cells.each((__, cellEl) => {
      if (code) return;
      const candidate = extractCurrencyCode($(cellEl).text());
      if (candidate) code = candidate;
    });
    if (!code) return;

    const numbers = [];
    cells.each((__, cellEl) => {
      const val = parseRate($(cellEl).text());
      if (val !== null) numbers.push(val);
    });
    if (numbers.length < 2) return; // still showing "--" or otherwise incomplete

    entries.push({ currency: code, buying: numbers[0], selling: numbers[1] });
  });

  return entries;
}

async function scrapeRammis() {
  logger.info(`[${BANK_CODE}] rendering ${URL}`);
  const html = await renderWithPlaywright();
  const $ = cheerio.load(html);

  let rates = [];
  $('table').each((_, tableEl) => {
    if (rates.length > 0) return; // already found the live rates table
    if (!isRateTable($, tableEl)) return;
    rates = parseRateTable($, tableEl);
  });

  // Safety net: keep only the first entry per currency in case of any
  // duplicate/malformed rows within the matched table.
  const seen = new Set();
  rates = rates.filter((r) => {
    if (seen.has(r.currency)) return false;
    seen.add(r.currency);
    return true;
  });

  if (rates.length === 0) {
    throw new Error(`[${BANK_CODE}] No rate rows parsed — page structure may have changed, or rates hadn't loaded in time.`);
  }

  const now = new Date();

  return {
    bankCode: BANK_CODE,
    bankName: BANK_NAME,
    sourceUrl: URL,
    scrapedAt: now.toISOString(),
    // No printed "as of" date on this page — rates are live/updated every
    // minute, so we use the scrape date itself.
    date: formatDate(now),
    // No separate cash vs transaction table on this page; both arrays carry
    // the same single set of rates (mirrors the Goh Betoch scraper's approach).
    cash: rates,
    transaction: rates,
  };
}

module.exports = scrapeRammis;

if (require.main === module) {
  scrapeRammis()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}