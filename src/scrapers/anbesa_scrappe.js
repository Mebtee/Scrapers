// src/scrapers/anbesa_scrappe.js
//
// Source: https://anbesabank.com/home/
//
// THIS BANK CANNOT BE SCRAPED THE NORMAL WAY. Confirmed by fetching the page (and this would be true
// even with Playwright, since it's not a JavaScript-rendering problem): Anbesa publishes its daily
// rates as a PHOTO, not as text or HTML. The page literally embeds two JPG images under headings
// "Exchange Rate" and "Weighted Average Rate" (e.g. .../uploads/2026/01/Jan-22.jpg), which look like a
// phone photo or scan of a printed rate sheet pinned up at a branch.
//
// There is no DOM text, table, or API response anywhere on the page containing the actual numbers —
// they only exist as pixels. The only ways to get structured data out of this are:
//
//   1. OCR the daily image (e.g. with a vision-capable model or an OCR library). This is fundamentally
//      less reliable for financial data than text scraping: a misread digit (e.g. "157" as "187")
//      would silently corrupt a rate with no error to catch it, which is a meaningfully different (and
//      higher) risk profile than a parser failing loudly when a page's HTML changes.
//   2. Manual entry — matches the `scrape_type: 'manual'` fallback already described in the original
//      project spec for banks without machine-readable rates.
//
// This file intentionally throws rather than pretending to scrape, so failures here are visible in
// your monitoring (per src/scrapers/index.js's Promise.allSettled handling) instead of silently
// returning empty or wrong data.

const BANK_CODE = 'ANB';
const BANK_NAME = 'Anbesa Bank';
const URL = 'https://anbesabank.com/home/';

async function scrapeAnbesa() {
  throw new Error(
    `[${BANK_CODE}] ${BANK_NAME} publishes its rates as an image (JPG), not text/HTML, at ${URL}. ` +
      `This cannot be scraped without OCR. See the comment at the top of this file for options.`
  );
}

module.exports = scrapeAnbesa;

if (require.main === module) {
  scrapeAnbesa().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}