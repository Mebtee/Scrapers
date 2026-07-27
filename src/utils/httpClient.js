// src/utils/httpClient.js
// Plain HTTP client for banks whose rate page is server-rendered (no JS needed): Dashen, Bank of
// Abyssinia, Cooperative Bank of Oromia. Awash and CBE need a real browser — see utils/browser.js.

const axios = require('axios');
const { USER_AGENT, REQUEST_TIMEOUT_MS } = require('../config');

const httpClient = axios.create({
  timeout: REQUEST_TIMEOUT_MS,
  headers: {
    'User-Agent': USER_AGENT,
    Accept: 'text/html,application/xhtml+xml',
  },
});

module.exports = httpClient;
