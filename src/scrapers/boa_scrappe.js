// src/scrapers/boa_scrappe.js
//
// Source (verified Jun 2026): https://www.bankofabyssinia.com/exchange-rate-2/
// Plain server-rendered WordPress page (WordPress Download Manager plugin) — no JavaScript rendering
// needed, plain HTTP GET is enough.
//
// The page has ONE table that stacks both sections vertically, e.g.:
//   "July 23, 2026"                                           <- as-of date row (first row)
//   "Cash Rates"                                              <- section label row
//   Currency type | Cash Buying Rate | Cash Selling Rate       <- header row
//   USD | 154.3088 | 157.3950                                  <- data rows...
//   "Transaction Rates"                                       <- section label row
//   Currency type | Transaction Buying Rate | Transaction Selling Rate <- header row
//   USD | 154.0329 | 157.1136                                  <- data rows...
//
// We walk every <tr> in document order and track which section we're currently in.
//
// TLS NOTE (added Jul 2026): bankofabyssinia.com serves ONLY its leaf certificate
// (*.bankofabyssinia.com), not the "GlobalSign GCC R6 AlphaSSL CA 2025" intermediate that signs it.
// Browsers tolerate this (cached/AIA-fetched intermediate); Node's TLS stack does not, so a plain
// axios/https GET fails everywhere with UNABLE_TO_VERIFY_LEAF_SIGNATURE — regardless of OS, Node
// version, or which machine runs this script. We fix this locally, in this file, by supplying the
// missing intermediate via a custom https.Agent, so this scraper works standalone on any device
// without relying on --use-system-ca flags or OS-level trust store changes.

const https = require('https');
const tls = require('tls');
const cheerio = require('cheerio');
const httpClient = require('../utils/httpClient');
const { extractCurrencyCode, parseRate, collapseWhitespace } = require('../utils/parseHelpers');
const logger = require('../utils/logger');

const BANK_CODE = 'BOA';
const BANK_NAME = 'Bank of Abyssinia';
const URL = 'https://www.bankofabyssinia.com/exchange-rate-2/';

// Missing intermediate certificate, verified against GlobalSign's official repository
// (SHA1 fingerprint 43:19:55:e6:e5:da:be:85:7f:13:36:c0:23:68:e5:49:5f:14:3e:ed matches published value).
const GLOBALSIGN_GCC_R6_ALPHASSL_2025 = `-----BEGIN CERTIFICATE-----
MIIFjTCCA3WgAwIBAgIRAIN9TriekS/nLK07x2kt3CAwDQYJKoZIhvcNAQELBQAw
TDEgMB4GA1UECxMXR2xvYmFsU2lnbiBSb290IENBIC0gUjYxEzARBgNVBAoTCkds
b2JhbFNpZ24xEzARBgNVBAMTCkdsb2JhbFNpZ24wHhcNMjUwNTIxMDIzNjUyWhcN
MjcwNTIxMDAwMDAwWjBVMQswCQYDVQQGEwJCRTEZMBcGA1UEChMQR2xvYmFsU2ln
biBudi1zYTErMCkGA1UEAxMiR2xvYmFsU2lnbiBHQ0MgUjYgQWxwaGFTU0wgQ0Eg
MjAyNTCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAJ/oiu0Bviq52UUE
ADbFWmgu3rC7KDSMoorLN1Wd03McG3Z1aP71DlPCE33838r72Dfuj5M9LXfiQLJp
Au6MwNExmKOzothw4x0zGf5oBYyrCMGm3fBpLPafwYQ3MchBOWMTbf83rKUPLH48
KCJ0MnU8GUl8oA/J81wIvbbKPuNrFf6hvJDccjzc4NyxLz3A89zjV2g5whCg5O0u
9YX4Zxk9JHuc/LvllOJO4waAYLjbWBJkz3rV3ts1SmSYnJqmyRTIjXwQgRvhEYqt
DbRskt0W7M6cPwCze3GTBN2UHNpHkMs3YmVxku68I0aOQn5+uz//fDROP3z1Z/7I
APteRtECAwEAAaOCAV8wggFbMA4GA1UdDwEB/wQEAwIBhjAdBgNVHSUEFjAUBggr
BgEFBQcDAQYIKwYBBQUHAwIwEgYDVR0TAQH/BAgwBgEB/wIBADAdBgNVHQ4EFgQU
xbSTj28r3B5Iv7cQMIXO0bK7SC0wHwYDVR0jBBgwFoAUrmwFo5MT4qLn4tcc1sfw
f8hnU6AwewYIKwYBBQUHAQEEbzBtMC4GCCsGAQUFBzABhiJodHRwOi8vb2NzcDIu
Z2xvYmFsc2lnbi5jb20vcm9vdHI2MDsGCCsGAQUFBzAChi9odHRwOi8vc2VjdXJl
Lmdsb2JhbHNpZ24uY29tL2NhY2VydC9yb290LXI2LmNydDA2BgNVHR8ELzAtMCug
KaAnhiVodHRwOi8vY3JsLmdsb2JhbHNpZ24uY29tL3Jvb3QtcjYuY3JsMCEGA1Ud
IAQaMBgwCAYGZ4EMAQIBMAwGCisGAQQBoDIKAQMwDQYJKoZIhvcNAQELBQADggIB
AB/uvBuZf4CiuSahwiXn4geF52roAH+6jxsEPTXTfb7bbeMDXsYgRRsOTNA70ruZ
Tnz5DfFMuBhNoFhIFb0qR1izdy6VkdKOqFPNF2dOFI1EcnY9l2ory9mrzHqVbrL4
vzUd17FLUVyjTVU7PAv4nxyhnO1GTeT83YlrdRF31NyR6bvZVTEERHmpbWSgeveJ
LRtaMzlGWiLZ8IwkH7o6GH3jp/KPtDW4Npu8w64HrRZdN2pqQhi7+YKwfHM7H+2U
dM1BGN0sjOWMVbMSB9MtCsleS2Mb7TRZEbOHxECJLLIluQypZr7Pol3+hAqrhyKI
k+6y+Da0NeDuWxW59Ku4NvClqW1UFX1SpfNGhzVfp/CH+vPM1tySomx2jE0EnYZu
GwVucXPBsp5nUWqUV9+143glVuS7GTg9hFPjNBInn17HbCoIIQIOzj5Vd9bK3A9U
GxXNpwenDHEalCsD/4eQYDHPhFE7sNe0D/OXu+FAM02VZkARx37Jp4bDdujvgL9P
vZPR3wThvDN1CTU8Bc3xea3yKFAraKcPZLkhReQUAm2VpR+HSJRPlUpYizlF9WkL
h3KcAVCBJWvnOkVwxyU5QJMcnwW95JlOtx+9100GL99jHE5rs3gXp7F4bg8H01QT
9jVOhBBmQ7nQoXuwI0tqal2QUqZz3eeu62CU7xBwtfYR
-----END CERTIFICATE-----`;

// Extends (not replaces) Node's normal trusted root store with the missing intermediate, so every
// other, correctly-configured site this scraper might ever talk to still verifies normally.
const boaAgent = new https.Agent({
  ca: [...tls.rootCertificates, GLOBALSIGN_GCC_R6_ALPHASSL_2025],
});

// Normalizes scraped date text (e.g. "July 23, 2026") into "23 Jul 2026"
// to match the standard cross-bank output format.
function normalizeDate(raw) {
  if (!raw) return raw;
  const m = raw.match(/([A-Za-z]{3,})\s+(\d{1,2}),?\s+(\d{4})/);
  if (!m) return raw;
  const month = m[1].slice(0, 1).toUpperCase() + m[1].slice(1, 3).toLowerCase();
  const day   = parseInt(m[2], 10);
  const year  = m[3];
  return `${day} ${month} ${year}`;
}

async function scrapeBoa() {
  logger.info(`[${BANK_CODE}] fetching ${URL}`);

  // Pass the custom agent through to whatever axios instance httpClient wraps. If httpClient.get
  // doesn't forward extra config keys, that's the one thing left to fix on the shared client side —
  // everything else needed for the TLS fix is self-contained right here.
  const { data: html } = await httpClient.get(URL, { httpsAgent: boaAgent });
  const $ = cheerio.load(html);

  const cash = [];
  const transaction = [];
  let section = null;
  let date = '';

  const MONTH_YEAR_RE = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{4}\b/i;

  $('table tr').each((_, rowEl) => {
    const rowText = collapseWhitespace($(rowEl).text());
    if (!rowText) return;

    // The very first row (before the "Cash Rates" label) is the as-of date,
    // e.g. "July 23, 2026".
    if (!section && !date && MONTH_YEAR_RE.test(rowText)) {
      date = rowText;
      return;
    }

    if (/^cash rates$/i.test(rowText)) {
      section = 'cash';
      return;
    }
    if (/^transaction rates$/i.test(rowText)) {
      section = 'transaction';
      return;
    }
    if (/currency type/i.test(rowText)) return; // header row, skip

    const cells = $(rowEl).find('td');
    if (cells.length === 0 || !section) return;

    const code = extractCurrencyCode($(cells[0]).text());
    if (!code) return;

    const numbers = [];
    cells.each((__, cellEl) => {
      const val = parseRate($(cellEl).text());
      if (val !== null) numbers.push(val);
    });
    if (numbers.length < 2) return;

    const entry = { currency: code, buying: numbers[0], selling: numbers[1] };
    if (section === 'cash') cash.push(entry);
    else transaction.push(entry);
  });

  if (cash.length === 0 && transaction.length === 0) {
    throw new Error(`[${BANK_CODE}] No rate rows parsed — page structure may have changed.`);
  }

  return {
    bankCode: BANK_CODE,
    bankName: BANK_NAME,
    sourceUrl: URL,
    scrapedAt: new Date().toISOString(),
    date: normalizeDate(date),
    cash,
    transaction,
  };
}

module.exports = scrapeBoa;

if (require.main === module) {
  scrapeBoa()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}