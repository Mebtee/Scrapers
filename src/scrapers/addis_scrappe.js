// src/scrapers/addis_scrappe.js
//
// Source: https://www.addisbanksc.com/
// Strategy: force-click .sticky-button or exchange button, wait for overlay, parse innerText.

const { chromium } = require('playwright');
const logger = require('../utils/logger');

const BANK_CODE  = 'ADB';
const BANK_NAME  = 'Addis International Bank';
const URL        = 'https://www.addisbanksc.com/';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// Whitelist of valid currency codes to prevent false positive matches
const VALID_CURRENCIES = new Set([
  'USD', 'EUR', 'GBP', 'CAD', 'AED', 'SAR', 'CHF', 'DKK', 'NOK', 'SEK', 
  'JPY', 'INR', 'CNY', 'AUD', 'KWD', 'ZAR', 'DJF', 'SDR'
]);

async function scrapeAddis() {
  logger.info(`[${BANK_CODE}] launching browser`);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ userAgent: USER_AGENT });
  const page    = await context.newPage();

  try {
    await page.goto(URL, { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForTimeout(4000);

    // Force-click the sticky Exchange button via JS
    logger.info(`[${BANK_CODE}] clicking Exchange button`);
    const clicked = await page.evaluate(() => {
      // 1. Try selector match
      const btn = document.querySelector('.sticky-button');
      if (btn) { btn.click(); return true; }
      
      // 2. Fallback: Search elements with "Exchange" text
      const elements = Array.from(document.querySelectorAll('button, a, div, span, p'));
      const exchangeEl = elements.find(el => {
        const text = (el.innerText || '').trim().toLowerCase();
        return text === 'exchange' || el.classList.contains('sticky-button');
      });
      if (exchangeEl) {
        exchangeEl.click();
        return true;
      }
      return false;
    });

    if (!clicked) {
      logger.warn(`[${BANK_CODE}] Exchange button not clicked. Proceeding with visible content in case overlay is default or loaded`);
    } else {
      // Wait for the overlay container/modal to fully render
      await page.waitForTimeout(5000);
    }

    // Capture all visible text on the page
    const rawText = await page.evaluate(() => document.body.innerText || '');
    logger.info(`[${BANK_CODE}] raw page text length: ${rawText.length}`);

    const parseVal = (s) => {
      if (!s) return null;
      const clean = s.trim().toUpperCase();
      if (clean === 'N/A' || clean === '-' || clean === 'NULL') return null;
      const n = parseFloat(clean.replace(/,/g, ''));
      return (isNaN(n) || n === 0) ? null : n;
    };

    // Extract date robustly using multiple regex fallbacks
    let date = '';
    const datePatterns = [
      /Last Updated:\s*([^\n\r|<>]+)/i,
      /Date:\s*([^\n\r|<>]+)/i,
      /As of:\s*([^\n\r|<>]+)/i,
      /Effective Date:\s*([^\n\r|<>]+)/i
    ];
    for (const pattern of datePatterns) {
      const match = rawText.match(pattern);
      if (match) {
        date = match[1].trim();
        break;
      }
    }
    // Fallback date if none found in text
    if (!date) {
      const d = new Date();
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      date = `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
    }

    // Split entire page text into normalized tokens
    const tokens = rawText
      .replace(/\|/g, ' ') // Replace column dividers with space
      .split(/\s+/)
      .map(t => t.trim())
      .filter(Boolean);

    const rates = [];
    const seen = new Set();
    
    let i = 0;
    while (i < tokens.length) {
      const token = tokens[i].toUpperCase();
      
      // Look for white-listed currencies we haven't processed yet
      if (VALID_CURRENCIES.has(token) && !seen.has(token)) {
        const currency = token;
        const vals = [];
        let j = i + 1;
        
        // Grab up to 6 rate-like tokens immediately following the currency code
        while (j < tokens.length && vals.length < 6) {
          const v = tokens[j];
          const isRateToken = /^[\d.,]+$/.test(v) || ['N/A', '-', 'null'].includes(v.toLowerCase());
          if (isRateToken) {
            vals.push(v);
            j++;
          } else {
            break;
          }
        }
        
        // Ensure we grabbed a valid set of rate data
        if (vals.length >= 2) {
          seen.add(currency);
          rates.push({
            currency,
            cashBuying:           parseVal(vals[0]),
            cashSelling:          parseVal(vals[1]),
            transactionalBuying:  parseVal(vals[2]),
            transactionalSelling: parseVal(vals[3]),
            avgBuying:            parseVal(vals[4]),
            avgSelling:           parseVal(vals[5]),
          });
          i = j;
          continue;
        }
      }
      i++;
    }

    if (rates.length === 0) {
      logger.error(`[${BANK_CODE}] Raw page text snippet:\n${rawText.slice(0, 1000)}`);
      throw new Error(`[${BANK_CODE}] No rates could be extracted from page text`);
    }

    logger.info(`[${BANK_CODE}] successfully scraped ${rates.length} currencies for date: ${date}`);

    return {
      bankCode:    BANK_CODE,
      bankName:    BANK_NAME,
      sourceUrl:   URL,
      scrapedAt:   new Date().toISOString(),
      date,
      cash:        rates.map(r => ({ currency: r.currency, buying: r.cashBuying,           selling: r.cashSelling })),
      transaction: rates.map(r => ({ currency: r.currency, buying: r.transactionalBuying,  selling: r.transactionalSelling })),
      weighted:    rates.map(r => ({ currency: r.currency, buying: r.avgBuying,            selling: r.avgSelling })),
    };

  } finally {
    await context.close();
    await browser.close();
  }
}

module.exports = scrapeAddis;

if (require.main === module) {
  scrapeAddis()
    .then(r => console.log(JSON.stringify(r, null, 2)))
    .catch(err => { console.error(err.message); process.exit(1); });
}