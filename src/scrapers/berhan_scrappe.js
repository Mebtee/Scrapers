// src/scrapers/berhan_scrappe.js
//
// Source: https://berhanbanksc.com/exchange-rates/
//
// DOM structure (verified Jul 2026):
//   Date:  <h3 class="innerContainer">Jul 17, 2026</h3>
//   Rates: <div class="row customRow mb-2">
//            <div class="col-6">
//              <img src=".../images/USD.png" .../>   ← currency code from filename
//              <span>1 USD ($)</span>
//            </div>
//            <div class="col-3">159.7162</div>       ← buying
//            <div class="col-3">162.9105</div>       ← selling
//          </div>
//
//   No cash/transactional split — single rate pair only.
//   Same values reported under both cash and transaction for consistency.

const { chromium } = require('playwright');
const logger = require('../utils/logger');

const BANK_CODE  = 'BRH';
const BANK_NAME  = 'Berhan Bank';
const URL        = 'https://berhanbanksc.com/exchange-rates/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// Order here is preserved in the final output (missing currencies are
// still included, with buying/selling set to null).
const CURRENCY_ORDER = [
  'USD', 'EUR', 'GBP', 'CAD', 'AED', 'SAR', 'CHF', 'DKK', 'NOK', 'SEK',
  'JPY', 'INR', 'CNY', 'AUD', 'KWD', 'ZAR', 'DJF', 'SDR', 'YUA',
];
const VALID_CURRENCIES = new Set(CURRENCY_ORDER);

// Normalizes scraped date text (e.g. "Jul 17, 2026") into "17 Jul 2026"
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

async function scrapeBerhan() {
  logger.info(`[${BANK_CODE}] launching browser`);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ userAgent: USER_AGENT });
  const page    = await context.newPage();

  try {
    await page.goto(URL, { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForSelector('.customRow', { timeout: 20000 });

    const { date, rates } = await page.evaluate((validCurrencies) => {
      const parseVal = (s) => {
        if (!s) return null;
        const n = parseFloat(s.replace(/,/g, '').trim());
        return isNaN(n) ? null : n;
      };

      // ── Date ────────────────────────────────────────────────────────────────
      // <h3 class="innerContainer">Jul 17, 2026</h3>
      let date = '';
      document.querySelectorAll('h3.innerContainer, h2.innerContainer, .innerContainer').forEach(el => {
        const t = (el.innerText || '').trim();
        if (/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/i.test(t) && !date) {
          date = t;
        }
      });
      // Fallback: any h3 with a month name
      if (!date) {
        document.querySelectorAll('h1,h2,h3,h4,p').forEach(el => {
          const t = (el.innerText || '').trim();
          if (/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b.*\d{4}/i.test(t) && !date) {
            date = t;
          }
        });
      }

      // ── Rates ────────────────────────────────────────────────────────────────
      // Each .customRow: [col-6: flag img + label] [col-3: buying] [col-3: selling]
      const rates = [];

      document.querySelectorAll('.customRow').forEach(row => {
        // Currency code from image src: .../images/USD.png
        const img = row.querySelector('img');
        let currency = null;
        if (img) {
          const src = img.src || img.getAttribute('data-lazy-src') || '';
          const m   = src.match(/\/([A-Z]{2,4})\.png/i);
          if (m) currency = m[1].toUpperCase();
        }
        // Fallback: parse from text "1 USD ($)"
        if (!currency) {
          const label = (row.querySelector('.col-6')?.innerText || '').trim();
          const m     = label.match(/\b([A-Z]{3})\b/);
          if (m && validCurrencies.includes(m[1])) currency = m[1];
        }
        if (!currency) return;

        // Numbers: the two col-3 divs
        const cols = [...row.querySelectorAll('.col-3')].map(c => (c.innerText || '').trim());
        const buying  = parseVal(cols[0]);
        const selling = parseVal(cols[1]);
        if (buying === null || selling === null) return;

        rates.push({ currency, buying, selling });
      });

      return { date, rates };
    }, [...VALID_CURRENCIES]);

    if (rates.length === 0) {
      throw new Error(`[${BANK_CODE}] No rates parsed — page structure may have changed`);
    }

    logger.info(`[${BANK_CODE}] scraped ${rates.length} currencies for ${date}`);

    const byCurrency = new Map(rates.map(r => [r.currency, r]));
    // Always emit the full currency list, in a fixed order, filling any
    // currency not found on the page with null buying/selling.
    const fullRates = CURRENCY_ORDER.map(currency => {
      const r = byCurrency.get(currency);
      return {
        currency,
        buying:  r ? r.buying  : null,
        selling: r ? r.selling : null,
      };
    });

    return {
      bankCode:    BANK_CODE,
      bankName:    BANK_NAME,
      sourceUrl:   URL,
      scrapedAt:   new Date().toISOString(),
      date:        normalizeDate(date),
      // Berhan has no cash/transactional split — same rates reported under both
      cash:        fullRates,
      transaction: fullRates,
    };

  } finally {
    await context.close();
    await browser.close();
  }
}

module.exports = scrapeBerhan;

if (require.main === module) {
  scrapeBerhan()
    .then(r => console.log(JSON.stringify(r, null, 2)))
    .catch(err => { console.error(err.message); process.exit(1); });
}