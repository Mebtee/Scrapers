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
// deploy, extraction below avoids hardcoded class names.
//
// FIX HISTORY:
//  - v1 walked up ancestors looking for a container with 2+ numbers anywhere in its
//    text. On the live layout the first qualifying ancestor was shared by ALL rows, so
//    every currency read USD's numbers.
//  - v2 tried constraining that walk to containers holding exactly one currency code.
//    That failed differently: confirmed via a live fetch, each row is NOT wrapped in
//    its own container at all — flag image, "#### CODE" heading, buying number, and
//    selling number are flat siblings in one continuous sequence (flag, H4, num, num,
//    flag, H4, num, num, ...). No ancestor is ever scoped to a single row, so the v2
//    walk never found a qualifying container for real rows, and the only false-positive
//    match was the footer's "FAQ" link sitting near phone numbers.
//  - v3 (current): since the layout is flat and sequential, extraction now reads
//      FORWARD through the document in order instead of climbing ancestors. It finds
//      each currency code specifically as a heading element ("#### USD" renders as an
//      <h4>, which also naturally excludes the footer's plain <a>FAQ</a> link — not a
//      heading), then takes the next two elements in document order whose own text is
//      a bare number as that row's buying/selling.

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

// Runs inside the page context (not Node, via page.evaluate). Reads the exchange-rate
// widget as a flat sequence: each currency code appears as a heading element (e.g.
// "#### USD" -> <h4>USD</h4>), immediately followed — later in document order, not
// necessarily as a direct sibling — by two bare numbers (buying, then selling).
/* istanbul ignore next -- browser context only */
function extractRatesFromPage() {
  const CODE_RE = /^[A-Z]{3}$/;
  const NUMBER_RE = /^-?\d[\d,]*\.?\d*$/;
  const HEADING_RE = /^H[1-6]$/;

  // Leaf elements only, in document order — querySelectorAll preserves document order.
  const allEls = Array.from(document.querySelectorAll('body *')).filter(
    (el) => el.children.length === 0
  );

  const results = [];
  for (let i = 0; i < allEls.length; i += 1) {
    const el = allEls[i];
    if (!HEADING_RE.test(el.tagName)) continue; // currency codes render as headings

    const codeText = (el.textContent || '').trim();
    if (!CODE_RE.test(codeText)) continue;

    // Read forward for the next two bare numbers, bailing out if we hit the next
    // currency-code heading first (which would mean this row has no numbers, e.g. a
    // malformed/partial row — better to skip it than misattribute the next row's data).
    const numbers = [];
    for (let j = i + 1; j < allEls.length && numbers.length < 2; j += 1) {
      const candidate = allEls[j];
      const text = (candidate.textContent || '').trim();

      if (HEADING_RE.test(candidate.tagName) && CODE_RE.test(text)) break;

      if (NUMBER_RE.test(text)) {
        numbers.push(parseFloat(text.replace(/,/g, '')));
      }
    }

    if (numbers.length === 2) {
      results.push({ currency: codeText, buying: numbers[0], selling: numbers[1] });
    }
  }

  // De-dupe defensively (shouldn't be needed with this approach, but cheap insurance).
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

    // The as-of date sits right after the "Exchange Rate" heading, e.g. "Aug 6, 2026".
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