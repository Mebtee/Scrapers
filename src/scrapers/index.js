// src/scrapers/index.js
// Runs all bank scrapers in parallel. Each one is isolated (Promise.allSettled) so one failing
// bank never blocks the others from saving fresh data.
//
// EXCEPTION HANDLING:
//   - Each scraper retries up to 3 times before being marked as failed.
//   - After all scrapers finish, sends a summary email to laelaytemesgenet12@gmail.com
//     listing which scrapers worked and which didn't, with error details.
//   - Email is sent from laelaytemesgenn@gmail.com using Gmail App Password from .env.

require('dotenv').config();
const nodemailer     = require('nodemailer');
const scrapeDashen  = require('./dashen_scrappe');
const scrapeAwash   = require('./awash_scrappe');
const scrapeBoa     = require('./boa_scrappe');
const scrapeCoop    = require('./coop_scrappe');
const scrapeCbe     = require('./cbe_scrappe');
const scrapeZemen   = require('./zemen_scrappe');
const scrapeAmhara  = require('./amhara_scrappe');
const scrapeAhadu   = require('./ahadu_scrappe');
const scrapeAnbesa  = require('./anbesa_scrappe');
const scrapeAddis   = require('./addis_scrappe');
const { saveBankRates } = require('../store/rateStore');
const logger        = require('../utils/logger');

// ── Email config ──────────────────────────────────────────────────────────────
// Add to your .env file:
//   EMAIL_USER=laelaytemesgenn@gmail.com
//   ALERT_EMAIL=laelaytemesgenet12@gmail.com

const EMAIL_USER  = process.env.EMAIL_USER  || 'laelaytemesgenn@gmail.com';
const EMAIL_PASS  = process.env.EMAIL_PASS  || 'zoks kjje pbwk aafz';
const ALERT_EMAIL = process.env.ALERT_EMAIL || 'laelaytemesgenet12@gmail.com';

// ── Scraper registry ──────────────────────────────────────────────────────────

const SCRAPERS = [
  { code: 'DSH',  name: 'Dashen Bank',                  fn: scrapeDashen },
  { code: 'AWB',  name: 'Awash Bank',                   fn: scrapeAwash  },
  { code: 'BOA',  name: 'Bank of Abyssinia',            fn: scrapeBoa    },
  { code: 'COOP', name: 'Cooperative Bank of Oromia',   fn: scrapeCoop   },
  { code: 'CBE',  name: 'Commercial Bank of Ethiopia',  fn: scrapeCbe    },
  { code: 'ZMN',  name: 'Zemen Bank',                   fn: scrapeZemen  },
  { code: 'AMH',  name: 'Amhara Bank',                  fn: scrapeAmhara },
  { code: 'AHD',  name: 'Ahadu Bank',                   fn: scrapeAhadu  },
  { code: 'ANB',  name: 'Anbesa Bank',                  fn: scrapeAnbesa },
  { code: 'ADB',  name: 'Addis International Bank',     fn: scrapeAddis  },
];

// ── Retry logic ───────────────────────────────────────────────────────────────

const MAX_RETRIES  = 3;
const RETRY_DELAY  = 5000; // ms between retries

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

/**
 * Run a single scraper with up to MAX_RETRIES attempts.
 * Returns { success: true, data } or { success: false, error, attempts }
 */
async function runWithRetry(code, name, fn) {
  let lastError;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      logger.info(`[${code}] attempt ${attempt}/${MAX_RETRIES}`);
      const data = await fn();
      logger.info(`[${code}] ✅ success on attempt ${attempt}`);
      return { success: true, data, attempts: attempt };
    } catch (err) {
      lastError = err;
      const msg = err.message || String(err);
      logger.warn(`[${code}] attempt ${attempt} failed: ${msg}`);

      if (attempt < MAX_RETRIES) {
        logger.info(`[${code}] retrying in ${RETRY_DELAY / 1000}s...`);
        await sleep(RETRY_DELAY);
      }
    }
  }

  logger.error(`[${code}] ❌ all ${MAX_RETRIES} attempts failed`);
  return {
    success: false,
    error: lastError?.message || String(lastError),
    attempts: MAX_RETRIES,
  };
}

// ── Validation ────────────────────────────────────────────────────────────────

function validate(result) {
  const problems = [];
  for (const list of [result.cash, result.transaction]) {
    for (const entry of list) {
      if (entry.selling <= entry.buying) {
        problems.push(`${entry.currency}: selling (${entry.selling}) <= buying (${entry.buying})`);
      }
    }
  }
  return problems;
}

// ── Email notification ────────────────────────────────────────────────────────

async function sendSummaryEmail(summary, runAt) {
  if (!EMAIL_PASS) {
    logger.warn('[Email] EMAIL_PASS not set in .env — skipping email alert.');
    return;
  }

  const working = summary.filter(s => s.status === 'ok');
  const failed  = summary.filter(s => s.status === 'error');
  const total   = summary.length;

  const subject = failed.length > 0
    ? `🚨 EthioBanks Scraper Alert — ${failed.length}/${total} scrapers failed (${runAt})`
    : `✅ EthioBanks Scraper — All ${total} scrapers working (${runAt})`;

  // ── Plain text body ───────────────────────────────────────────────────────
  const workingLines = working.map(s =>
    `  ✅ ${s.name} (${s.code}) — cash: ${s.cashCount}, transaction: ${s.transactionCount}, succeeded on attempt ${s.attempts}`
  ).join('\n');

  const failedLines = failed.map(s =>
    `  ❌ ${s.name} (${s.code}) — failed after ${s.attempts} attempts\n     Error: ${s.error}`
  ).join('\n');

  const text = [
    `EthioBanks Scraper Run Summary`,
    `Run time: ${runAt}`,
    ``,
    `RESULTS: ${working.length} working / ${failed.length} failed / ${total} total`,
    ``,
    working.length > 0 ? `WORKING SCRAPERS:\n${workingLines}` : 'No scrapers succeeded.',
    ``,
    failed.length > 0  ? `FAILED SCRAPERS:\n${failedLines}` : 'No scrapers failed.',
    ``,
    failed.length > 0
      ? `ACTION NEEDED: Check the failed bank websites — their HTML structure may have changed.`
      : `All scrapers are healthy. No action needed.`,
  ].join('\n');

  // ── HTML body ─────────────────────────────────────────────────────────────
  const workingRows = working.map(s => `
    <tr style="background:#f0fdf4">
      <td style="padding:8px;border-bottom:1px solid #e2e8f0">✅ ${s.name}</td>
      <td style="padding:8px;border-bottom:1px solid #e2e8f0">${s.code}</td>
      <td style="padding:8px;border-bottom:1px solid #e2e8f0;color:#15803d">Working</td>
      <td style="padding:8px;border-bottom:1px solid #e2e8f0">cash: ${s.cashCount}, txn: ${s.transactionCount}</td>
      <td style="padding:8px;border-bottom:1px solid #e2e8f0">Attempt ${s.attempts}/${MAX_RETRIES}</td>
    </tr>`).join('');

  const failedRows = failed.map(s => `
    <tr style="background:#fef2f2">
      <td style="padding:8px;border-bottom:1px solid #e2e8f0">❌ ${s.name}</td>
      <td style="padding:8px;border-bottom:1px solid #e2e8f0">${s.code}</td>
      <td style="padding:8px;border-bottom:1px solid #e2e8f0;color:#dc2626">Failed</td>
      <td style="padding:8px;border-bottom:1px solid #e2e8f0;color:#dc2626" colspan="2">${s.error}</td>
    </tr>`).join('');

  const html = `
    <!DOCTYPE html>
    <html>
    <body style="font-family:sans-serif;padding:20px;max-width:700px;margin:0 auto">
      <h2 style="color:${failed.length > 0 ? '#dc2626' : '#15803d'}">
        ${failed.length > 0 ? '🚨 Scraper Alert' : '✅ Scrapers Healthy'}
      </h2>
      <p><b>Run time:</b> ${runAt}</p>
      <p><b>Results:</b> ${working.length} working &nbsp;|&nbsp; ${failed.length} failed &nbsp;|&nbsp; ${total} total</p>

      <table style="border-collapse:collapse;width:100%;font-size:14px">
        <thead>
          <tr style="background:#f8fafc">
            <th style="padding:8px;border-bottom:2px solid #e2e8f0;text-align:left">Bank</th>
            <th style="padding:8px;border-bottom:2px solid #e2e8f0;text-align:left">Code</th>
            <th style="padding:8px;border-bottom:2px solid #e2e8f0;text-align:left">Status</th>
            <th style="padding:8px;border-bottom:2px solid #e2e8f0;text-align:left">Data</th>
            <th style="padding:8px;border-bottom:2px solid #e2e8f0;text-align:left">Attempts</th>
          </tr>
        </thead>
        <tbody>
          ${workingRows}
          ${failedRows}
        </tbody>
      </table>

      ${failed.length > 0 ? `
      <div style="margin-top:20px;padding:12px;background:#fef2f2;border-left:4px solid #dc2626;border-radius:4px">
        <b>Action needed:</b> Check the failed bank websites — their HTML structure may have changed,
        or the site may be temporarily down. Run the individual scrapers to debug:
        <ul>
          ${failed.map(s => `<li><code>npm run scrape:${s.code.toLowerCase()}</code> — ${s.name}</li>`).join('')}
        </ul>
      </div>` : `
      <div style="margin-top:20px;padding:12px;background:#f0fdf4;border-left:4px solid #15803d;border-radius:4px">
        All scrapers are healthy. No action needed.
      </div>`}

      <hr style="margin-top:24px;border:none;border-top:1px solid #e2e8f0"/>
      <p style="font-size:12px;color:#94a3b8">EthioBanks Scraper Monitor — sent from ${EMAIL_USER}</p>
    </body>
    </html>`;

  // ── Send ──────────────────────────────────────────────────────────────────
  try {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: EMAIL_USER, pass: EMAIL_PASS },
    });

    await transporter.sendMail({
      from:    `"EthioBanks Scraper" <${EMAIL_USER}>`,
      to:      ALERT_EMAIL,
      subject,
      text,
      html,
    });

    logger.info(`[Email] Summary sent to ${ALERT_EMAIL}`);
  } catch (err) {
    logger.error(`[Email] Failed to send: ${err.message}`);
  }
}

// ── Main runner ───────────────────────────────────────────────────────────────

async function runAll() {
  const runAt = new Date().toISOString();
  logger.info(`Starting scrape run at ${runAt}`);

  // Run all scrapers concurrently, each with retry logic
  const results = await Promise.allSettled(
    SCRAPERS.map(s => runWithRetry(s.code, s.name, s.fn))
  );

  const summary = [];

  results.forEach((res, i) => {
    const { code, name } = SCRAPERS[i];

    // runWithRetry never rejects — it always resolves with { success, ... }
    const outcome = res.status === 'fulfilled' ? res.value : { success: false, error: String(res.reason), attempts: MAX_RETRIES };

    if (outcome.success) {hh
      const problems = validate(outcome.data);
      if (problems.length) logger.warn(`[${code}] validation issues:`, problems);

      saveBankRates(code, outcome.data);

      summary.push({
        code,
        name,
        status:           'ok',
        cashCount:        outcome.data.cash.length,
        transactionCount: outcome.data.transaction.length,
        attempts:         outcome.attempts,
        problems,
      });
    } else {
      summary.push({
        code,
        name,
        status:   'error',
        error:    outcome.error,
        attempts: outcome.attempts,
      });
    }
  });

  // Log summary to console
  const working = summary.filter(s => s.status === 'ok');
  const failed  = summary.filter(s => s.status === 'error');
  logger.info(`Run complete: ${working.length} succeeded, ${failed.length} failed`);

  // Always send email (working + failed list)
  await sendSummaryEmail(summary, runAt);

  return summary;
}

module.exports = { runAll };

if (require.main === module) {
  runAll().then(summary => {
    console.log('\n── Final Summary ──');
    console.log(JSON.stringify(summary, null, 2));
  });
}