// src/scheduler.js
// Runs the full scrape job daily. Default: 05:30 UTC == 08:30 EAT, matching the "publish by 09:00 EAT"
// target from the original project spec. Override with SCRAPE_CRON in .env (cron syntax, UTC).

const cron = require('node-cron');
const { SCRAPE_CRON } = require('./config');
const { runAll } = require('./scrapers/index');
const logger = require('./utils/logger');

logger.info(`Scheduling daily scrape job: "${SCRAPE_CRON}" (cron syntax, UTC)`);

cron.schedule(SCRAPE_CRON, async () => {
  logger.info('Scheduled scrape starting...');
  try {
    const summary = await runAll();
    logger.info('Scheduled scrape finished:', summary);
  } catch (err) {
    logger.error('Scheduled scrape crashed:', err);
  }
});
