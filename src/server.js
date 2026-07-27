// src/server.js
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { PORT } = require('./config');
const { getAllRates, getBankRates } = require('./store/rateStore');
const { runAll } = require('./scrapers/index');
const logger = require('./utils/logger');
require('./scheduler'); // starts the daily cron job as a side effect of being required

const app = express();
app.use(cors());
app.use(express.json());

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

// Latest rates for every bank scraped so far.
app.get('/api/rates', (req, res) => {
  res.json(getAllRates());
});

// Latest rates for one bank, e.g. /api/rates/DSH
app.get('/api/rates/:bankCode', (req, res) => {
  const data = getBankRates(req.params.bankCode.toUpperCase());
  if (!data) {
    return res.status(404).json({ error: 'No data for this bank yet — has the scraper run?' });
  }
  res.json(data);
});

// Manual trigger for testing. Put auth in front of this before deploying anywhere public — anyone
// who can hit it can force five outbound scrape jobs on demand.
app.post('/api/scrape/run', async (req, res) => {
  try {
    const summary = await runAll();
    res.json({ triggeredAt: new Date().toISOString(), summary });
  } catch (err) {
    logger.error('Manual scrape run failed:', err);
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  logger.info(`EthioBanks scraper API listening on port ${PORT}`);
});
