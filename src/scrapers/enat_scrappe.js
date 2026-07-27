// src/scrapers/enat_scrappe.js
//
// Source (verified Jul 2026): https://www.enatbanksc.com/
//
// Unlike Dashen (plain server-rendered WordPress table), Enat Bank's site is a
// Next.js/React app. The "Exchange Rate" widget shows three tabs — Cash, Transaction,
// Weighted — but only the currently ACTIVE tab's rows exist in the DOM at any given
// moment. Confirmed by fetching the raw page: a static HTML GET only ever contains the
// six "Cash" rows; Transaction/Weighted are not present until the corresponding tab
// button is clicked and React re-renders. So this scraper drives a real headless
// browser (Playwright) instead of cheerio + axios.
//
// "Weighted" is intentionally skipped — only cash + transaction were requested, same
// as Dashen skips its own Weighted Average block.
//
// NOTE: because Enat's markup is unhashed Tailwind/Next output that can change on every
// deploy, extraction below avoids hardcoded class names. It instead looks for DOM leaf
// nodes whose entire text is a bare 3-letter currency code (e.g. "USD") and reads the
// two nearest numeric values as buying/selling. This is more resilient to CSS/class
// churn, but isn't foolproof — if Enat's card layout changes shape, re-check the row
// grouping (the `hops` walk in extractRatesFromPage) against the live DOM.

const { chromium } = require('playwright');
const { collapseWhitespace } = require('../utils/parseHelpers');
const logger = require('../utils/logger');

const BANK_CODE = 'ENT';
const BANK_NAME = 'Enat Bank';
const URL = 'https://www.enatbanksc.com/';

const CURRENCY_CODE_RE = /^[A-Z]{3}$/;

// Normalizes scraped date text (e.g. "Jul 23, 2026" or "July 23, 2026") into "23 Jul 2026"
// to match the standard cross-bank output format.
function normalizeDate(raw) {
  if (!raw) return raw;
  const m = raw.match(/([A-Za-z]{3,})\s+(\d{1,2}),?\s+(\d{4})/);
  if (!m) return raw;
  const month = m[1].slice(0, 1).toUpperCase() + m[1].slice(1, 3).toLowerCase();
  const day = parseInt(m[2], 10);
  const year = m[3];
  return `${day} ${month} ${year}`;
}

// Runs inside the page context (not Node, via page.evaluate). Finds every element whose
// own text is a bare 3-letter currency code and reads the two numeric values near it.
/* istanbul ignore next -- browser context only */
function extractRatesFromPage() {
  const CODE_RE = /^[A-Z]{3}$/;
  const results = [];

  const allEls = Array.from(document.querySelectorAll('body *'));
  for (const el of allEls) {
    if (el.children.length > 0) continue; // must be a leaf holding just the code

    const ownText = (el.textContent || '').trim();
    if (!CODE_RE.test(ownText)) continue;

    // Walk up a few ancestors to a "row/card" container and read the numbers in it.
    let card = el.parentElement;
    let numbers = [];
    let hops = 0;
    while (card && hops < 4 && numbers.length < 2) {
      const text = card.innerText || card.textContent || '';
      numbers = (text.match(/-?\d[\d,]*\.?\d*/g) || [])
        .map((s) => parseFloat(s.replace(/,/g, '')))
        .filter((n) => !Number.isNaN(n));
      card = card.parentElement;
      hops += 1;
    }
    if (numbers.length < 2) continue;

    results.push({ currency: ownText, buying: numbers[0], selling: numbers[1] });
  }

  // De-dupe (walking ancestors can match the same card more than once).
  const seen = new Set();
  return results.filter((r) => {
    const key = `${r.currency}:${r.buying}:${r.selling}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Clicks a leaf element (no children) whose trimmed text matches `label`, case-insensitive.
// Returns true if something was clicked.
async function clickTab(page, label) {
  const locator = page
    .locator('button, [role="tab"], a, div, span')
    .filter({ hasText: new RegExp(`^\\s*${label}\\s*$`, 'i') });

  const count = await locator.count();
  for (let i = 0; i < count; i += 1) {
    const candidate = locator.nth(i);
    const isLeaf = await candidate.evaluate((el) => el.children.length === 0);
    if (isLeaf) {
      await candidate.click();
      return true;
    }
  }
  logger.warn(`[${BANK_CODE}] could not find a "${label}" tab to click`);
  return false;
}

async function scrapeEnat() {
  logger.info(`[${BANK_CODE}] fetching ${URL}`);
  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
    });
    const page = await context.newPage();
    await page.goto(URL, { waitUntil: 'networkidle', timeout: 30000 });

    // Wait for the exchange-rate widget to actually have rendered.
    await page.waitForFunction(
      () => document.body.innerText.includes('Buying') && document.body.innerText.includes('Selling'),
      null,
      { timeout: 15000 }
    );

    // The as-of date sits right after the "Exchange Rate" heading, e.g. "Jul 23, 2026".
    const dateRaw = await page.evaluate(() => {
      const heading = Array.from(document.querySelectorAll('h1,h2,h3,h4')).find(
        (h) => h.textContent.trim().toLowerCase() === 'exchange rate'
      );
      if (!heading) return '';
      let el = heading.nextElementSibling;
      let hops = 0;
      while (el && hops < 5) {
        const t = el.textContent.trim();
        if (/[A-Za-z]{3,}\s+\d{1,2},?\s+\d{4}/.test(t)) return t;
        el = el.nextElementSibling;
        hops += 1;
      }
      return '';
    });

    // --- Cash tab (active by default on page load) ---
    await clickTab(page, 'Cash');
    await page.waitForTimeout(400);
    const cashRaw = await page.evaluate(extractRatesFromPage);

    // --- Transaction tab ---
    const switched = await clickTab(page, 'Transaction');
    if (switched) {
      await page.waitForTimeout(400);
    }
    const transactionRaw = await page.evaluate(extractRatesFromPage);

    const clean = (rows) =>
      rows
        .filter((r) => CURRENCY_CODE_RE.test(r.currency))
        .map((r) => ({ currency: r.currency, buying: r.buying, selling: r.selling }));

    const cash = clean(cashRaw);
    const transaction = clean(transactionRaw);

    if (cash.length === 0 && transaction.length === 0) {
      throw new Error(`[${BANK_CODE}] No rate rows parsed — page structure may have changed.`);
    }

    return {
      bankCode: BANK_CODE,
      bankName: BANK_NAME,
      sourceUrl: URL,
      scrapedAt: new Date().toISOString(),
      date: normalizeDate(collapseWhitespace(dateRaw)),
      cash,
      transaction,
    };
  } finally {
    await browser.close();
  }
}

module.exports = scrapeEnat;

if (require.main === module) {
  scrapeEnat()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}