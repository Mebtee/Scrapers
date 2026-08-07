// src/scrapers/awash_scrappe.js
//
// Source (verified Jul 2026): https://awashbank.com/
//
// *** IMPORTANT — same situation as the Rammis Bank scraper. ***
// The rates are NOT in the static HTML. There's a floating widget near the end of the
// homepage body:
//
//   <div class="exchange-rates-ajax-container"
//        data-shortcode-type="rates_widgest"
//        data-selected-currencies="USD, GBP, EUR, AED, SAR, CNY,JPY,CHF"
//        data-title="EXCHANGE Rate" data-more-link="#">
//     <div class="loading-wrapper"><div class="loading-spinner">Loading exchange rates...</div></div>
//   </div>
//
// The actual numbers are fetched client-side via WordPress admin-ajax.php (plugin
// "exchange-rates-final"), using a nonce embedded in the page:
//
//   var exchangeRatesVars = { ajaxurl: ".../wp-admin/admin-ajax.php", nonce: "...", ... };
//
// I was not able to determine the WP `action` name that JS sends, or the exact markup
// that replaces "Loading exchange rates..." once the AJAX call resolves, from static
// analysis alone — that would need a browser's Network tab to capture the actual
// request/response. Two implications:
//
//   1. This uses Playwright (like Rammis) to render the page and wait for the loading
//      spinner to be replaced.
//   2. BECAUSE the final markup is unknown, this does NOT rely on specific CSS classes
//      for the loaded content (guessing those would likely be wrong). Instead it takes
//      the flattened text of the widget container and, for each currency code listed in
//      the widget's own `data-selected-currencies` attribute, looks for that code
//      followed by two decimal numbers (buying, selling) nearby in the text. This is a
//      best-effort heuristic — if the real widget lays out currencies very differently
//      (e.g. shows only one rate per currency, or interleaves unrelated numbers), this
//      will need retuning once you can see the actual rendered HTML/network response.
//
// If you can grab the actual XHR request (URL + body) that fires when the spinner
// disappears, replacing this whole render step with a direct POST to admin-ajax.php
// would be far faster and much more reliable than Playwright + text-scraping.
//
// No cash/transaction split is implied by this widget (it only advertises a single
// "EXCHANGE Rate" per currency), so both arrays carry the same parsed entries — flag
// this for correction once the real structure is known, in case it turns out to be
// cash-only, transaction-only, or genuinely split some other way.

const { chromium } = require('playwright');
const logger = require('../utils/logger');

const BANK_CODE = 'AWB';
const BANK_NAME = 'Awash Bank';
const URL = 'https://awashbank.com/';

const NAV_TIMEOUT_MS = 60000;
const WIDGET_TIMEOUT_MS = 30000;
const WIDGET_SELECTOR = '.exchange-rates-ajax-container';

// Some sites (including, apparently, this one) stall or hang requests from an
// obviously-headless/automated client rather than returning a normal error. Presenting
// a realistic desktop Chrome user agent and standard headers is a common, non-malicious
// mitigation for that — this is just fetching public exchange-rate data, the same as a
// person opening the page in a regular browser.
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/124.0.0.0 Safari/537.36';

// "2026-08-01" -> "1 Aug 2026", matching the standard cross-bank output format used by
// the other scrapers (Dashen, Goh Betoch, Rammis, Sidama, ZamZam).
function formatDate(d) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

async function renderWidget() {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({
      userAgent: DESKTOP_UA,
      viewport: { width: 1366, height: 900 },
      extraHTTPHeaders: {
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    const page = await context.newPage();
    // NOTE: this page never reaches "networkidle" — it keeps a live-chat widget,
    // Google Tag Manager, and a looping background video running continuously, all of
    // which count as ongoing network/resource activity. Wait only for the DOM itself
    // to finish loading, then separately wait for the widget's own content below.
    await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });

    // The widget observed in the static HTML sits inside a floating panel with
    // classes like "ufw_wb_closed ufw_wb_hidden" — it may be a collapsed panel whose
    // content only populates once opened, rather than eagerly on page load. Try
    // clicking a plausible toggle button defensively; if none exists or it's not
    // needed, this is a harmless no-op.
    try {
      const toggle = page.locator('.ufw_btn, .ufw_btn_wrap a').first();
      if (await toggle.count()) {
        await toggle.click({ timeout: 3000 });
      }
    } catch (err) {
      // Ignore — the widget may already be open/eager-loaded, or no toggle exists.
    }

    // Wait until the widget's own loading spinner text is gone, i.e. the AJAX call
    // has resolved and replaced the placeholder with real content.
    await page.waitForFunction(
      (selector) => {
        const el = document.querySelector(selector);
        return el && !el.textContent.includes('Loading exchange rates');
      },
      WIDGET_SELECTOR,
      { timeout: WIDGET_TIMEOUT_MS }
    );

    const selectedCurrencies = await page.getAttribute(WIDGET_SELECTOR, 'data-selected-currencies');
    const widgetText = await page.$eval(WIDGET_SELECTOR, (el) => el.textContent || '');

    return { selectedCurrencies, widgetText };
  } finally {
    await browser.close();
  }
}

function parseCurrencyList(raw) {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^[A-Z]{3}$/.test(s));
}

// For each known currency code, look for that code followed (within a short window of
// text) by two decimal numbers, taken as buying then selling.
function parseRatesFromText(text, currencyCodes) {
  const entries = [];
  const collapsed = text.replace(/\s+/g, ' ');

  currencyCodes.forEach((code) => {
    // Find the code, then capture up to ~80 chars after it, then pull the first two
    // decimal numbers out of that window.
    const codeIndex = collapsed.indexOf(code);
    if (codeIndex === -1) return;

    const window_ = collapsed.slice(codeIndex, codeIndex + 80);
    const numberMatches = window_.match(/\d+(?:\.\d+)?/g);
    if (!numberMatches || numberMatches.length < 2) return;

    const buying = parseFloat(numberMatches[0]);
    const selling = parseFloat(numberMatches[1]);
    if (Number.isNaN(buying) || Number.isNaN(selling)) return;

    entries.push({ currency: code, buying, selling });
  });

  return entries;
}

async function scrapeAwash() {
  logger.info(`[${BANK_CODE}] rendering ${URL}`);
  const { selectedCurrencies, widgetText } = await renderWidget();

  const currencyCodes = parseCurrencyList(selectedCurrencies);
  if (currencyCodes.length === 0) {
    throw new Error(`[${BANK_CODE}] Could not read data-selected-currencies from the widget.`);
  }

  const rates = parseRatesFromText(widgetText, currencyCodes);
  if (rates.length === 0) {
    throw new Error(`[${BANK_CODE}] No rates parsed from widget text — layout may differ from what was assumed; inspect the live widget's HTML/network response.`);
  }

  const now = new Date();

  return {
    bankCode: BANK_CODE,
    bankName: BANK_NAME,
    sourceUrl: URL,
    scrapedAt: now.toISOString(),
    // No printed "as of" date was found in the widget's static markup; using the
    // scrape date. Revisit if the loaded widget turns out to include one.
    date: formatDate(now),
    // Unknown whether this widget distinguishes cash vs transaction rates — both
    // arrays hold the same parsed entries until the real structure is confirmed.
    cash: rates,
    transaction: rates,
  };
}

module.exports = scrapeAwash;

if (require.main === module) {
  scrapeAwash()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}