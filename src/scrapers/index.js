// src/scrapers/index.js
// Discovers and runs every *_scrappe.js in this folder, emails a categorized report,
// and syncs to Supabase when rates are fresh and changed.

require('dotenv').config();
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const { discoverScrapers } = require('./registry');
const { saveBankRates, getBankRates } = require('../store/rateStore');
const {
  canWriteToDatabase,
  logConnectionHint,
  testDatabaseConnection,
  upsertBankRecord,
  insertExchangeRates,
  insertScrapeLog,
} = require('../store/supabaseSync');
const { isBankDateToday, todayIsoInAddisAbaba, parseBankDateToIso } = require('../utils/dateHelpers');
const { hasRatesChanged } = require('../utils/rateCompare');
const logger = require('../utils/logger');

const EMAIL_USER = process.env.EMAIL_USER || 'laelaytemesgenn@gmail.com';
const EMAIL_PASS = process.env.EMAIL_PASS;
const ALERT_EMAIL = process.env.ALERT_EMAIL || 'laelaytemesgenet12@gmail.com';

const SCRAPERS = discoverScrapers();

const MAX_RETRIES = 3;
const RETRY_DELAY = 5000;

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function runWithRetry(code, name, fn) {
  const started = Date.now();
  let lastError;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      logger.info(`[${code}] attempt ${attempt}/${MAX_RETRIES}`);
      const data = await fn();
      logger.info(`[${code}] success on attempt ${attempt}`);
      return { success: true, data, attempts: attempt, durationMs: Date.now() - started };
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

  logger.error(`[${code}] all ${MAX_RETRIES} attempts failed`);
  return {
    success: false,
    error: lastError?.message || String(lastError),
    attempts: MAX_RETRIES,
    durationMs: Date.now() - started,
  };
}

function validate(result) {
  const problems = [];
  for (const list of [result.cash, result.transaction]) {
    for (const entry of list || []) {
      if (entry.buying != null && entry.selling != null && entry.selling <= entry.buying) {
        problems.push(`${entry.currency}: selling (${entry.selling}) <= buying (${entry.buying})`);
      }
    }
  }
  return problems;
}

function categorizeSuccess(data) {
  const updatedToday = isBankDateToday(data.date);
  return updatedToday ? 'updated_today' : 'stale';
}

async function sendSummaryEmail(summary, runAt) {
  if (!EMAIL_PASS) {
    logger.warn('[Email] EMAIL_PASS not set in .env — skipping email alert.');
    return;
  }

  const updatedToday = summary.filter(s => s.category === 'updated_today');
  const stale = summary.filter(s => s.category === 'stale');
  const failed = summary.filter(s => s.category === 'failed');
  const total = summary.length;
  const todayEAT = todayIsoInAddisAbaba();

  const subject =
    failed.length > 0
      ? `EthioBanks Scraper — ${failed.length} failed, ${updatedToday.length} updated today (${runAt})`
      : `EthioBanks Scraper — ${updatedToday.length}/${total} updated today (${runAt})`;

  function formatSection(title, items, emoji) {
    if (items.length === 0) return `${emoji} ${title}\n  (none)\n`;
    const lines = items.map(s => {
      const pub = s.publishedDate || '—';
      const iso = s.publishedDateIso || '—';
      const extra =
        s.category !== 'failed'
          ? `cash: ${s.cashCount}, txn: ${s.transactionCount}, db: ${s.dbPushed ? 'pushed' : 'not pushed'}`
          : s.error;
      return `  ${s.name} (${s.code}) — published: ${pub} (${iso}) — ${extra}`;
    });
    return `${emoji} ${title} (${items.length})\n${lines.join('\n')}\n`;
  }

  const text = [
    'EthioBanks Scraper Run Summary',
    `Run time (UTC): ${runAt}`,
    `Today (EAT): ${todayEAT}`,
    `Scrapers discovered: ${total}`,
    '',
    formatSection('Working and updated today', updatedToday, '✅'),
    formatSection('Working but not updated (stale published date)', stale, '⚠️'),
    formatSection('Not working', failed, '❌'),
  ].join('\n');

  function tableRows(items, bg) {
    return items
      .map(s => {
        const statusCell =
          s.category === 'failed'
            ? `<span style="color:#dc2626">${s.error}</span>`
            : `cash: ${s.cashCount}, txn: ${s.transactionCount}<br/>DB: ${s.dbPushed ? '✅ pushed' : '— skipped'}`;
        return `<tr style="background:${bg}">
      <td style="padding:8px;border-bottom:1px solid #e2e8f0">${s.name}</td>
      <td style="padding:8px;border-bottom:1px solid #e2e8f0">${s.code}</td>
      <td style="padding:8px;border-bottom:1px solid #e2e8f0">${s.publishedDate || '—'}<br/><small>${s.publishedDateIso || ''}</small></td>
      <td style="padding:8px;border-bottom:1px solid #e2e8f0">${statusCell}</td>
    </tr>`;
      })
      .join('');
  }

  const html = `<!DOCTYPE html>
<html><body style="font-family:sans-serif;padding:20px;max-width:800px;margin:0 auto">
  <h2>EthioBanks Scraper Report</h2>
  <p><b>Run (UTC):</b> ${runAt}<br/><b>Today (EAT):</b> ${todayEAT}<br/><b>Total scrapers:</b> ${total}</p>

  <h3 style="color:#15803d">✅ Working and updated today (${updatedToday.length})</h3>
  <table style="border-collapse:collapse;width:100%;font-size:14px;margin-bottom:20px">
    <thead><tr style="background:#f8fafc">
      <th style="padding:8px;text-align:left">Bank</th><th>Code</th><th>Published date</th><th>Details</th>
    </tr></thead>
    <tbody>${tableRows(updatedToday, '#f0fdf4') || '<tr><td colspan="4">None</td></tr>'}</tbody>
  </table>

  <h3 style="color:#ca8a04">⚠️ Working but not updated (${stale.length})</h3>
  <table style="border-collapse:collapse;width:100%;font-size:14px;margin-bottom:20px">
    <thead><tr style="background:#f8fafc">
      <th style="padding:8px;text-align:left">Bank</th><th>Code</th><th>Published date</th><th>Details</th>
    </tr></thead>
    <tbody>${tableRows(stale, '#fffbeb') || '<tr><td colspan="4">None</td></tr>'}</tbody>
  </table>

  <h3 style="color:#dc2626">❌ Not working (${failed.length})</h3>
  <table style="border-collapse:collapse;width:100%;font-size:14px">
    <thead><tr style="background:#f8fafc">
      <th style="padding:8px;text-align:left">Bank</th><th>Code</th><th>Published date</th><th>Error</th>
    </tr></thead>
    <tbody>${tableRows(failed, '#fef2f2') || '<tr><td colspan="4">None</td></tr>'}</tbody>
  </table>

  <hr style="margin-top:24px;border:none;border-top:1px solid #e2e8f0"/>
  <p style="font-size:12px;color:#94a3b8">EthioBanks Scraper — ${EMAIL_USER}</p>
</body></html>`;

  try {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: EMAIL_USER, pass: EMAIL_PASS },
    });

    await transporter.sendMail({
      from: `"EthioBanks Scraper" <${EMAIL_USER}>`,
      to: ALERT_EMAIL,
      subject,
      text,
      html,
    });

    logger.info(`[Email] Summary sent to ${ALERT_EMAIL}`);
  } catch (err) {
    logger.error(`[Email] Failed to send: ${err.message}`);
  }
}

async function runAll() {
  const runAt = new Date().toISOString();
  const runId = crypto.randomUUID();

  logger.info(`Starting scrape run ${runId} at ${runAt} — ${SCRAPERS.length} scrapers`);

  logConnectionHint();
  if (!canWriteToDatabase()) {
    const check = await testDatabaseConnection();
    logger.warn(`[DB] ${check.message}`);
  } else {
    for (const s of SCRAPERS) {
      await upsertBankRecord({ bankCode: s.code, bankName: s.name, sourceUrl: null });
    }
  }

  const results = await Promise.allSettled(
    SCRAPERS.map(s => runWithRetry(s.code, s.name, s.fn))
  );

  const summary = [];

  for (let i = 0; i < SCRAPERS.length; i++) {
    const { code, name } = SCRAPERS[i];
    const res = results[i];
    const outcome =
      res.status === 'fulfilled'
        ? res.value
        : { success: false, error: String(res.reason), attempts: MAX_RETRIES, durationMs: 0 };

    if (outcome.success) {
      const data = outcome.data;
      const problems = validate(data);
      if (problems.length) logger.warn(`[${code}] validation issues:`, problems);

      const categoryKey = categorizeSuccess(data);
      const previous = getBankRates(code);
      const changed = hasRatesChanged(previous, data);
      let dbPushed = false;
      let scenario = categoryKey === 'updated_today' ? 'updated' : 'stale';

      saveBankRates(code, data);

      if (categoryKey === 'updated_today' && changed) {
        await upsertBankRecord({
          bankCode: data.bankCode || code,
          bankName: data.bankName || name,
          sourceUrl: data.sourceUrl,
        });
        const ins = await insertExchangeRates(data);
        dbPushed = ins.inserted > 0;
        if (!dbPushed && !ins.skipped) {
          logger.warn(`[${code}] rates updated today and changed but DB insert did not succeed`);
        }
      } else if (categoryKey === 'updated_today' && !changed) {
        logger.info(`[${code}] updated today but rates unchanged — skipping DB push`);
        await upsertBankRecord({
          bankCode: data.bankCode || code,
          bankName: data.bankName || name,
          sourceUrl: data.sourceUrl,
        });
      } else {
        logger.info(`[${code}] stale published date (${data.date}) — skipping DB push`);
      }

      await insertScrapeLog({
        run_id: runId,
        bank_code: code,
        status: 'success',
        scenario,
        currencies_count: (data.cash || []).length,
        error_message: problems.length ? problems.join('; ') : null,
        duration_ms: outcome.durationMs,
      });

      summary.push({
        code,
        name: data.bankName || name,
        category: categoryKey,
        publishedDate: data.date,
        publishedDateIso: parseBankDateToIso(data.date),
        cashCount: (data.cash || []).length,
        transactionCount: (data.transaction || []).length,
        attempts: outcome.attempts,
        dbPushed,
        problems,
      });
    } else {
      await insertScrapeLog({
        run_id: runId,
        bank_code: code,
        status: 'failed',
        scenario: 'failed',
        currencies_count: 0,
        error_message: outcome.error,
        duration_ms: outcome.durationMs,
      });

      summary.push({
        code,
        name,
        category: 'failed',
        publishedDate: null,
        publishedDateIso: null,
        error: outcome.error,
        attempts: outcome.attempts,
        dbPushed: false,
      });
    }
  }

  const counts = {
    updated: summary.filter(s => s.category === 'updated_today').length,
    stale: summary.filter(s => s.category === 'stale').length,
    failed: summary.filter(s => s.category === 'failed').length,
  };
  logger.info(
    `Run complete: ${counts.updated} updated today, ${counts.stale} stale, ${counts.failed} failed`
  );

  await sendSummaryEmail(summary, runAt);
  return summary;
}

module.exports = { runAll, discoverScrapers: () => SCRAPERS };

if (require.main === module) {
  runAll().then(summary => {
    console.log('\n── Final Summary ──');
    console.log(JSON.stringify(summary, null, 2));
  });
}
