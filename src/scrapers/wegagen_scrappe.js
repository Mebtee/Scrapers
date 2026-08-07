// src/scrapers/wegagen_scrappe.js
//
// Source: https://www.wegagen.com/exchange-rate-cash-notes/
//
// Wegagen is protected by Cloudflare on both the main site and Strapi API.
// Fix: launch Playwright with anti-detection args so Cloudflare issues a
// real cf_clearance cookie, then intercept the Strapi API response which
// fires automatically as part of the page load.
// Fallback: parse the rendered DOM table if API interception misses.

const { chromium } = require('playwright');
const logger = require('../utils/logger');

const BANK_CODE  = 'WBE';
const BANK_NAME  = 'Wegagen Bank';
const PAGE_URL   = 'https://www.wegagen.com/exchange-rate-cash-notes/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

async function scrapeWegagen() {
  logger.info(`[${BANK_CODE}] launching browser`);

  const browser = await chromium.launch({
    headless: true,
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-web-security',
    ],
  });

  const context = await browser.newContext({
    userAgent: USER_AGENT,
    // Spoof viewport + locale to look like a real browser
    viewport:           { width: 1366, height: 768 },
    locale:             'en-US',
    timezoneId:         'Africa/Addis_Ababa',
    // Hide automation flag
    extraHTTPHeaders: {
      'Accept-Language': 'en-US,en;q=0.9',
      'Accept':          'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    },
  });

  // Remove navigator.webdriver flag that Cloudflare checks
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    Object.defineProperty(navigator, 'plugins',   { get: () => [1, 2, 3] });
    Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
  });

  const page = await context.newPage();

  // Intercept Strapi API response
  let apiJson = null;
  page.on('response', async (res) => {
    if (res.url().includes('exchange-rates') && res.status() === 200) {
      try { apiJson = await res.json(); } catch (_) {}
    }
  });

  try {
    logger.info(`[${BANK_CODE}] navigating to page`);
    await page.goto(PAGE_URL, { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(5000);

    // ── Strategy 1: intercepted API JSON ─────────────────────────────────────
    if (apiJson?.data?.length > 0) {
      logger.info(`[${BANK_CODE}] got ${apiJson.data.length} rows from intercepted API`);
      return buildResult(parseApiJson(apiJson));
    }

    // ── Strategy 2: call API from browser with Cloudflare cookies already set ─
    logger.info(`[${BANK_CODE}] trying browser-context fetch with CF cookies`);
    const browserFetch = await page.evaluate(async (apiUrl) => {
      try {
        const res  = await fetch(apiUrl, {
          credentials: 'include',
          headers: { 'Accept': 'application/json' },
        });
        const data = await res.json();
        return { ok: true, data };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }, 'https://weg.back.strapi.wegagen.com/api/exchange-rates?populate=*');

    if (browserFetch.ok && browserFetch.data?.data?.length > 0) {
      logger.info(`[${BANK_CODE}] got data via browser fetch`);
      return buildResult(parseApiJson(browserFetch.data));
    }

    // ── Strategy 3: parse DOM table ───────────────────────────────────────────
    logger.info(`[${BANK_CODE}] parsing DOM table`);
    const domResult = await page.evaluate(() => {
      const parseVal = (s) => {
        if (!s) return null;
        const n = parseFloat(s.replace(/,/g, '').trim());
        return isNaN(n) ? null : n;
      };

      // Date
      let date = '';
      document.querySelectorAll('p, span, th, h1, h2, h3, h4').forEach(el => {
        const t = (el.innerText || '').trim()
          .replace(/^On\s+(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\s+/i, '');
        if (/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b.*\d{4}/i.test(t) &&
            t.length < 40 && !date) date = t;
      });

      // First table = exchange rates
      // Columns: Currency Code | Unit | Cash Buying | Cash Selling | Txn Buying | Txn Selling
      const table = document.querySelector('table');
      if (!table) return { date, rates: [] };

      const rates = [];
      table.querySelectorAll('tbody tr').forEach(row => {
        const cells = [...row.querySelectorAll('td')].map(c => c.innerText.trim());
        if (cells.length < 4) return;
        const currency = cells[0].toUpperCase().trim();
        if (!currency || currency.length < 2 || currency.length > 5 || /^\d/.test(currency)) return;
        rates.push({
          currency,
          cashBuying:          parseVal(cells[2]),
          cashSelling:         parseVal(cells[3]),
          transactionalBuying: parseVal(cells[4]) ?? parseVal(cells[2]),
          transactionalSelling:parseVal(cells[5]) ?? parseVal(cells[3]),
        });
      });

      return { date, rates };
    });

    if (!domResult.rates?.length) {
      throw new Error(`[${BANK_CODE}] No rates found via API or DOM`);
    }

    const rates = domResult.rates.map(r => ({ ...r, currency: normalizeCurrencyCode(r.currency) }));
    const date  = normalizeDateString(domResult.date);
    logger.info(`[${BANK_CODE}] scraped ${rates.length} currencies from DOM for ${date}`);

    return {
      bankCode:    BANK_CODE,
      bankName:    BANK_NAME,
      sourceUrl:   PAGE_URL,
      scrapedAt:   new Date().toISOString(),
      date,
      cash:        rates.map(r => ({ currency: r.currency, buying: r.cashBuying,          selling: r.cashSelling })),
      transaction: rates.map(r => ({ currency: r.currency, buying: r.transactionalBuying, selling: r.transactionalSelling })),
    };

  } finally {
    await context.close();
    await browser.close();
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

// The Strapi API (and possibly the DOM fallback) sometimes uses non-ISO currency
// names instead of the standard 3-letter code — e.g. "EURO" instead of "EUR". Map
// known variants here; anything not listed passes through unchanged (uppercased).
const CURRENCY_CODE_FIXUPS = {
  EURO: 'EUR',
  POUND: 'GBP',
  STERLING: 'GBP',
  DOLLAR: 'USD',
};

function normalizeCurrencyCode(code) {
  if (!code) return code;
  const upper = code.toUpperCase().trim();
  return CURRENCY_CODE_FIXUPS[upper] ?? upper;
}

// Formats a Date object as "23 Jul 2026" (day, short month, year).
function formatDate(d) {
  if (!(d instanceof Date) || isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

// Best-effort normalizer for whatever date string was scraped off the page
// (e.g. "July 23, 2026", "23 July 2026", "2026-07-23") into "23 Jul 2026".
function normalizeDateString(raw) {
  if (!raw) return raw;
  const parsed = new Date(raw);
  const formatted = formatDate(parsed);
  return formatted || raw;
}

function parseApiJson(json) {
  const rates = [];
  let date = '';
  for (const item of json.data) {
    const attr     = item.attributes ?? item;
    const currency = normalizeCurrencyCode(attr.code ?? attr.currency ?? '');
    const buying   = parseFloat(attr.buying  ?? 0);
    const selling  = parseFloat(attr.selling ?? 0);
    const itemDate = attr.date ?? '';
    if (!currency || isNaN(buying) || buying === 0) continue;
    if (!date && itemDate) date = itemDate;
    rates.push({ currency, buying, selling });
  }
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const d = new Date(date + 'T00:00:00');
    date = formatDate(d) || date;
  }
  return { date, rates };
}

function buildResult({ date, rates }) {
  logger.info(`[${BANK_CODE}] scraped ${rates.length} currencies for ${date}`);
  return {
    bankCode:    BANK_CODE,
    bankName:    BANK_NAME,
    sourceUrl:   PAGE_URL,
    scrapedAt:   new Date().toISOString(),
    date,
    cash:        rates.map(r => ({ currency: r.currency, buying: r.buying, selling: r.selling })),
    transaction: rates.map(r => ({ currency: r.currency, buying: r.buying, selling: r.selling })),
  };
}

module.exports = scrapeWegagen;

if (require.main === module) {
  scrapeWegagen()
    .then(r => console.log(JSON.stringify(r, null, 2)))
    .catch(err => { console.error(err.message); process.exit(1); });
}