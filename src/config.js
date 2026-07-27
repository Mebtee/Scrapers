// src/config.js
require('dotenv').config();
const path = require('path');

module.exports = {
  PORT: process.env.PORT || 4000,

  // Cron syntax, UTC. Default: 05:30 UTC == 08:30 EAT.
  SCRAPE_CRON: process.env.SCRAPE_CRON || '30 5 * * *',

  USER_AGENT:
    process.env.SCRAPER_USER_AGENT ||
    'EthioBanksRateBot/1.0 (+https://yourdomain.example; contact: you@yourdomain.example)',

  REQUEST_TIMEOUT_MS: 20000,

  DATA_DIR: path.join(__dirname, '..', 'data'),
  DEBUG_DIR: path.join(__dirname, '..', 'debug'),
};
