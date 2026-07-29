const { createClient } = require('@supabase/supabase-js');
const { parseBankDateToIso } = require('../utils/dateHelpers');
const { getBankType } = require('../data/bankMeta');
const logger = require('../utils/logger');

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://yblfghelsqwqnwumypfo.supabase.co';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SUPABASE_PUBLIC_KEY =
  process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY;
const DATABASE_URL = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL;

const API_KEY = SUPABASE_SERVICE_ROLE_KEY || SUPABASE_PUBLIC_KEY;

let supabaseClient = null;
let pgPool = null;

function usesPublishableKeyOnly() {
  return !SUPABASE_SERVICE_ROLE_KEY && !DATABASE_URL && Boolean(SUPABASE_PUBLIC_KEY);
}

function getWriteMode() {
  if (SUPABASE_SERVICE_ROLE_KEY) return 'supabase_service_role';
  if (DATABASE_URL) return 'postgres';
  if (SUPABASE_PUBLIC_KEY) return 'supabase_public_readonly';
  return 'none';
}

function getSupabaseClient() {
  if (!API_KEY) return null;
  if (!supabaseClient) {
    supabaseClient = createClient(SUPABASE_URL, API_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return supabaseClient;
}

function getPgPool() {
  if (!DATABASE_URL || SUPABASE_SERVICE_ROLE_KEY) return null;
  if (!pgPool) {
    // eslint-disable-next-line global-require
    const { Pool } = require('pg');
    pgPool = new Pool({
      connectionString: DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      max: 3,
    });
    pgPool.on('error', err => {
      logger.error('[Postgres] pool error:', err.message);
    });
  }
  return pgPool;
}

function indexRatesByCurrency(cash, transaction, weighted) {
  const currencies = new Set([
    ...(cash || []).map(r => r.currency),
    ...(transaction || []).map(r => r.currency),
    ...(weighted || []).map(r => r.currency),
  ]);

  const cashMap = new Map((cash || []).map(r => [r.currency, r]));
  const txnMap = new Map((transaction || []).map(r => [r.currency, r]));
  const wMap = new Map((weighted || []).map(r => [r.currency, r]));

  const rows = [];
  for (const currency of [...currencies].sort()) {
    const c = cashMap.get(currency);
    const t = txnMap.get(currency);
    const w = wMap.get(currency);
    rows.push({
      currency_code: currency,
      buying_rate: c?.buying ?? null,
      selling_rate: c?.selling ?? null,
      transactional_buying: t?.buying ?? null,
      transactional_selling: t?.selling ?? null,
      weighted_avg_buying: w?.buying ?? null,
      weighted_avg_selling: w?.selling ?? null,
    });
  }
  return rows;
}

async function upsertBankRecordPg(pool, { bankCode, bankName, sourceUrl }) {
  await pool.query(
    `INSERT INTO public.banks (bank_code, bank_name, bank_type, source_url, is_active)
     VALUES ($1, $2, $3, $4, true)
     ON CONFLICT (bank_code) DO UPDATE SET
       bank_name = EXCLUDED.bank_name,
       bank_type = EXCLUDED.bank_type,
       source_url = COALESCE(EXCLUDED.source_url, public.banks.source_url),
       is_active = true`,
    [bankCode, bankName, getBankType(bankCode), sourceUrl || null]
  );
}

async function upsertBankRecord({ bankCode, bankName, sourceUrl }) {
  const pool = getPgPool();
  if (pool) {
    try {
      await upsertBankRecordPg(pool, { bankCode, bankName, sourceUrl });
    } catch (err) {
      logger.error(`[Postgres] banks upsert failed for ${bankCode}: ${err.message}`);
    }
    return;
  }

  const supabase = getSupabaseClient();
  if (!supabase || !SUPABASE_SERVICE_ROLE_KEY) return;

  const { error } = await supabase.from('banks').upsert(
    {
      bank_code: bankCode,
      bank_name: bankName,
      bank_type: getBankType(bankCode),
      source_url: sourceUrl || null,
      is_active: true,
    },
    { onConflict: 'bank_code' }
  );

  if (error) {
    logger.error(`[Supabase] banks upsert failed for ${bankCode}: ${error.message}`);
  }
}

async function insertExchangeRatesPg(pool, scrapeResult) {
  const rateDate = parseBankDateToIso(scrapeResult.date);
  if (!rateDate) {
    logger.warn(
      `[Postgres] skip exchange_rates for ${scrapeResult.bankCode}: unparseable date "${scrapeResult.date}"`
    );
    return { inserted: 0, skipped: true };
  }

  const perCurrency = indexRatesByCurrency(
    scrapeResult.cash,
    scrapeResult.transaction,
    scrapeResult.weighted
  );
  if (perCurrency.length === 0) return { inserted: 0, skipped: true };

  const scrapedAt = scrapeResult.scrapedAt || new Date().toISOString();
  let inserted = 0;

  for (const row of perCurrency) {
    await pool.query(
      `INSERT INTO public.exchange_rates (
         bank_code, currency_code, buying_rate, selling_rate,
         transactional_buying, transactional_selling,
         weighted_avg_buying, weighted_avg_selling,
         rate_date, source, scraped_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'SCRAPER',$10)`,
      [
        scrapeResult.bankCode,
        row.currency_code,
        row.buying_rate,
        row.selling_rate,
        row.transactional_buying,
        row.transactional_selling,
        row.weighted_avg_buying,
        row.weighted_avg_selling,
        rateDate,
        scrapedAt,
      ]
    );
    inserted += 1;
  }

  logger.info(`[Postgres] inserted ${inserted} exchange_rates rows for ${scrapeResult.bankCode}`);
  return { inserted };
}

async function insertExchangeRates(scrapeResult) {
  const pool = getPgPool();
  if (pool) {
    try {
      return await insertExchangeRatesPg(pool, scrapeResult);
    } catch (err) {
      logger.error(
        `[Postgres] exchange_rates insert failed for ${scrapeResult.bankCode}: ${err.message}`
      );
      return { inserted: 0, error: err.message };
    }
  }

  const supabase = getSupabaseClient();
  if (!supabase || !SUPABASE_SERVICE_ROLE_KEY) {
    return { inserted: 0, skipped: true };
  }

  const rateDate = parseBankDateToIso(scrapeResult.date);
  if (!rateDate) {
    logger.warn(
      `[Supabase] skip exchange_rates for ${scrapeResult.bankCode}: unparseable date "${scrapeResult.date}"`
    );
    return { inserted: 0, skipped: true };
  }

  const perCurrency = indexRatesByCurrency(
    scrapeResult.cash,
    scrapeResult.transaction,
    scrapeResult.weighted
  );

  const scrapedAt = scrapeResult.scrapedAt || new Date().toISOString();
  const payload = perCurrency.map(row => ({
    bank_code: scrapeResult.bankCode,
    currency_code: row.currency_code,
    buying_rate: row.buying_rate,
    selling_rate: row.selling_rate,
    transactional_buying: row.transactional_buying,
    transactional_selling: row.transactional_selling,
    weighted_avg_buying: row.weighted_avg_buying,
    weighted_avg_selling: row.weighted_avg_selling,
    rate_date: rateDate,
    source: 'SCRAPER',
    scraped_at: scrapedAt,
  }));

  if (payload.length === 0) {
    return { inserted: 0, skipped: true };
  }

  const { error } = await supabase.from('exchange_rates').insert(payload);
  if (error) {
    logger.error(
      `[Supabase] exchange_rates insert failed for ${scrapeResult.bankCode}: ${error.message}`
    );
    return { inserted: 0, error: error.message };
  }

  logger.info(`[Supabase] inserted ${payload.length} exchange_rates rows for ${scrapeResult.bankCode}`);
  return { inserted: payload.length };
}

async function insertScrapeLogPg(pool, entry) {
  await pool.query(
    `INSERT INTO public.scrape_logs (
       run_id, bank_code, status, scenario, currencies_count, error_message, duration_ms
     ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      entry.run_id,
      entry.bank_code,
      entry.status,
      entry.scenario,
      entry.currencies_count ?? 0,
      entry.error_message ?? null,
      entry.duration_ms ?? null,
    ]
  );
}

async function insertScrapeLog(entry) {
  const pool = getPgPool();
  if (pool) {
    try {
      await insertScrapeLogPg(pool, entry);
    } catch (err) {
      logger.error(`[Postgres] scrape_logs insert failed for ${entry.bank_code}: ${err.message}`);
    }
    return;
  }

  const supabase = getSupabaseClient();
  if (!supabase || !SUPABASE_SERVICE_ROLE_KEY) return;

  const { error } = await supabase.from('scrape_logs').insert(entry);
  if (error) {
    logger.error(`[Supabase] scrape_logs insert failed for ${entry.bank_code}: ${error.message}`);
  }
}

function isConfigured() {
  return Boolean(SUPABASE_URL && (API_KEY || DATABASE_URL));
}

function canWriteToDatabase() {
  return Boolean(SUPABASE_SERVICE_ROLE_KEY || DATABASE_URL);
}

async function testDatabaseConnection() {
  const mode = getWriteMode();
  const result = {
    mode,
    canRead: false,
    canWrite: false,
    message: '',
  };

  if (mode === 'none') {
    result.message =
      'No database credentials. Set SUPABASE_SERVICE_ROLE_KEY or DATABASE_URL in .env (see .env.example).';
    return result;
  }

  if (usesPublishableKeyOnly()) {
    const supabase = getSupabaseClient();
    const { error } = await supabase.from('banks').select('bank_code').limit(1);
    result.canRead = !error;
    result.canWrite = false;
    result.message =
      'Connected for READ only. Your SUPABASE_KEY is publishable/anon — Supabase RLS blocks inserts. ' +
      'Add SUPABASE_SERVICE_ROLE_KEY (Dashboard → Settings → API → service_role) ' +
      'or DATABASE_URL (Dashboard → Settings → Database → connection string).';
    return result;
  }

  if (mode === 'postgres') {
    const pool = getPgPool();
    try {
      await pool.query('SELECT 1');
      await pool.query('SELECT bank_code FROM public.banks LIMIT 1');
      result.canRead = true;
      result.canWrite = true;
      result.message = 'Postgres (DATABASE_URL) connection OK — reads and writes enabled.';
    } catch (err) {
      result.message = `Postgres connection failed: ${err.message}`;
    }
    return result;
  }

  const supabase = getSupabaseClient();
  const read = await supabase.from('banks').select('bank_code').limit(1);
  result.canRead = !read.error;

  const probeId = require('crypto').randomUUID();
  const write = await supabase.from('scrape_logs').insert({
    run_id: probeId,
    bank_code: 'CBE',
    status: 'success',
    scenario: 'updated',
    currencies_count: 0,
    duration_ms: 0,
  });
  if (write.error) {
    result.canWrite = false;
    result.message = `Service role read OK but write failed: ${write.error.message}`;
  } else {
    result.canWrite = true;
    result.message = 'Supabase service_role connection OK — reads and writes enabled.';
    await supabase.from('scrape_logs').delete().eq('run_id', probeId);
  }
  return result;
}

function logConnectionHint() {
  const mode = getWriteMode();
  if (mode === 'none') {
    logger.warn('[DB] Not configured — set SUPABASE_URL plus SUPABASE_SERVICE_ROLE_KEY or DATABASE_URL');
    return;
  }
  if (usesPublishableKeyOnly()) {
    logger.warn(
      '[DB] Using publishable/anon key only — data will NOT be saved. ' +
        'Set SUPABASE_SERVICE_ROLE_KEY or DATABASE_URL in .env'
    );
    return;
  }
  logger.info(`[DB] Write mode: ${mode}`);
}

module.exports = {
  getSupabaseClient: getSupabaseClient,
  getWriteMode,
  isConfigured,
  canWriteToDatabase,
  testDatabaseConnection,
  logConnectionHint,
  upsertBankRecord,
  insertExchangeRates,
  insertScrapeLog,
};
