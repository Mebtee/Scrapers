// src/utils/browser.js
// Shared Playwright session helper for banks whose rate page is rendered client-side via JavaScript:
// Awash Bank and CBE. Always closes the browser/context, even on error.

const { chromium } = require('playwright');
const { USER_AGENT } = require('../config');

/**
 * @param {(page: import('playwright').Page) => Promise<any>} fn
 * @param {{ headless?: boolean }} options
 */
async function withPage(fn, { headless = true } = {}) {
  const browser = await chromium.launch({ headless });
  const context = await browser.newContext({ userAgent: USER_AGENT });
  const page = await context.newPage();
  try {
    return await fn(page);
  } finally {
    await context.close();
    await browser.close();
  }
}

module.exports = { withPage };
