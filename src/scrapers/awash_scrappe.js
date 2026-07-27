// src/scrapers/awash_scrappe.js
//
// Source: https://awashbank.com/
// Strategy: Click Exchange Rate on homepage, handle "No rates" by rolling back input date, parse via token stream.

const { chromium } = require('playwright');
const logger = require('../utils/logger');

const BANK_CODE  = 'AWB';
const BANK_NAME  = 'Awash Bank';
const URL        = 'https://awashbank.com/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const VALID_CURRENCIES = new Set([
  'USD', 'EUR', 'GBP', 'CAD', 'AED', 'SAR', 'CHF', 'DKK', 'NOK', 'SEK', 
  'JPY', 'INR', 'CNY', 'AUD', 'KWD', 'ZAR', 'DJF', 'SDR'
]);

async function scrapeAwash() {
  logger.info(`[${BANK_CODE}] launching browser`);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ userAgent: USER_AGENT });
  const page    = await context.newPage();

  try {
    logger.info(`[${BANK_CODE}] navigating to homepage`);
    await page.goto(URL, { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);

    logger.info(`[${BANK_CODE}] clicking Exchange Rate trigger`);
    const clicked = await page.evaluate(() => {
      const elements = Array.from(document.querySelectorAll('a, button, div, span, p'));
      const trigger = elements.find(el => {
        const text = (el.innerText || '').trim().toLowerCase();
        return (text === 'exchange rate' || text === 'የምንዛሬ ዋጋ') && (el.offsetWidth > 0 || el.offsetHeight > 0);
      });
      if (trigger) { trigger.click(); return true; }

      const fallback = document.querySelector('.exchange-rate, .exchange-rate-btn, a[href*="exchange"]');
      if (fallback) { fallback.click(); return true; }
      return false;
    });

    if (!clicked) logger.warn(`[${BANK_CODE}] Exchange Rate trigger not clicked, proceeding anyway`);
    await page.waitForTimeout(5000);

    // SELF-HEALING CALENDAR: Loop back up to 3 days if no rates are available
    let daysBack = 0;
    while (daysBack < 3) {
      const hasNoRates = await page.evaluate(() => {
        const text = document.body.innerText || '';
        return text.includes('No exchange rates available') || text.includes('Please select another date');
      });

      if (!hasNoRates) break;

      daysBack++;
      logger.info(`[${BANK_CODE}] No rates available for today. Going back ${daysBack} day(s)...`);

      const dateChanged = await page.evaluate((back) => {
        const label = Array.from(document.querySelectorAll('*')).find(el => el.innerText?.trim().startsWith('Exchange Rate for:'));
        if (!label) return false;

        let parent = label.parentElement;
        let input = null, btn = null;
        for (let d = 0; d < 5 && parent; d++) {
          input = parent.querySelector('input:not([type="hidden"])');
          btn = Array.from(parent.querySelectorAll('button, input[type="submit"], a, span, div')).find(b => (b.innerText || b.value || '').toLowerCase().includes('search'));
          if (input && btn) break;
          parent = parent.parentElement;
        }
        if (!input || !btn) return false;

        const target = new Date();
        target.setDate(target.getDate() - back);
        const yyyy = target.getFullYear(), mm = String(target.getMonth()+1).padStart(2,'0'), dd = String(target.getDate()).padStart(2,'0');
        const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
        
        let val = `${yyyy}-${mm}-${dd}`;
        if ((input.getAttribute('type') || 'text').toLowerCase() === 'text') {
          val = `${months[target.getMonth()]} ${target.getDate()}, ${yyyy}`;
        }

        // Bypass read-only calendars & enter date
        input.removeAttribute('readonly');
        input.removeAttribute('disabled');
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, val);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        
        const form = input.closest('form');
        if (form) form.dispatchEvent(new Event('submit', { bubbles: true }));
        btn.click();
        return true;
      }, daysBack);

      if (!dateChanged) {
        logger.warn(`[${BANK_CODE}] Could not auto-change calendar date.`);
        break;
      }
      await page.waitForTimeout(6000);
    }

    const rawText = await page.evaluate(() => document.body.innerText || '');
    logger.info(`[${BANK_CODE}] raw page text length: ${rawText.length}`);

    const parseVal = (s) => {
      if (!s) return null;
      const c = s.trim().toUpperCase();
      if (['N/A', '-', 'NULL'].includes(c)) return null;
      const n = parseFloat(c.replace(/,/g, ''));
      return (isNaN(n) || n === 0) ? null : n;
    };

    // Extract date dynamically from field or patterns
    let date = await page.evaluate(() => {
      const label = Array.from(document.querySelectorAll('*')).find(el => (el.innerText || '').trim().startsWith('Exchange Rate for:'));
      if (label) {
        let parent = label.parentElement;
        for (let d = 0; d < 5 && parent; d++) {
          const inp = parent.querySelector('input');
          if (inp && inp.value) return inp.value;
          parent = parent.parentElement;
        }
      }
      return '';
    });

    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const [y, m, d] = date.split('-');
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      date = `${parseInt(d)} ${months[parseInt(m) - 1]} ${y}`;
    }

    if (!date) {
      const match = rawText.match(/(?:Last Updated|Updated|Date|As of|Exchange Rate for):\s*([^\n\r|<>]+)/i);
      date = match ? match[1].replace(/Search/gi, '').split(/[|<>\t\n]/)[0].trim() : '';
    }

    if (!date) {
      const d = new Date();
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      date = `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
    }

    // Tokenize page content
    const tokens = rawText.replace(/\|/g, ' ').split(/\s+/).map(t => t.trim()).filter(Boolean);
    const rates = [];
    const seen = new Set();
    const isRate = (t) => /^\d+(\.\d+)?$/.test(t.replace(/,/g, ''));

    let i = 0;
    while (i < tokens.length) {
      const token = tokens[i];
      const cur = token.replace(/[^A-Z]/gi, '').toUpperCase();

      if (VALID_CURRENCIES.has(cur) && !seen.has(cur)) {
        const vals = [];
        let j = i + 1;

        while (j < tokens.length && vals.length < 6) {
          const next = tokens[j];
          if (isRate(next) || ['N/A', '-', 'null'].includes(next.toLowerCase())) {
            vals.push(next);
            j++;
          } else break;
        }

        if (vals.length >= 2) {
          seen.add(cur);
          let [cb, cs, tb, ts, ab, as] = [null, null, null, null, null, null];

          if (vals.length >= 6) {
            [cb, cs, tb, ts, ab, as] = vals.map(parseVal);
          } else if (vals.length >= 4) {
            [cb, cs, tb, ts] = vals.map(parseVal);
          } else {
            [cb, cs] = vals.map(parseVal);
            [tb, ts] = [cb, cs];
          }

          rates.push({ currency: cur, cb, cs, tb, ts, ab, as });
          i = j;
          continue;
        }
      }
      i++;
    }

    if (rates.length === 0) {
      logger.error(`[${BANK_CODE}] snippet:\n${rawText.slice(0, 500)}`);
      throw new Error(`[${BANK_CODE}] No rates parsed from page`);
    }

    logger.info(`[${BANK_CODE}] scraped ${rates.length} currencies for ${date}`);

    return {
      bankCode:    BANK_CODE,
      bankName:    BANK_NAME,
      sourceUrl:   URL,
      scrapedAt:   new Date().toISOString(),
      date,
      cash:        rates.map(r => ({ currency: r.currency, buying: r.cb, selling: r.cs })),
      transaction: rates.map(r => ({ currency: r.currency, buying: r.tb, selling: r.ts })),
      weighted:    rates.map(r => ({ currency: r.currency, buying: r.ab, selling: r.as })),
    };

  } finally {
    await context.close();
    await browser.close();
  }
}

module.exports = scrapeAwash;

if (require.main === module) {
  scrapeAwash()
    .then(r => console.log(JSON.stringify(r, null, 2)))
    .catch(err => { console.error(err.message); process.exit(1); });
}