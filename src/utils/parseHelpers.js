// src/utils/parseHelpers.js
// Small, dependency-free helpers reused by every scraper so each one stays focused on locating the
// right HTML elements rather than re-implementing number/text cleanup.

/** Pull a 3-letter ISO-style currency code (e.g. "USD") out of a messy cell of text. */
function extractCurrencyCode(text) {
  if (!text) return null;
  const cleaned = String(text).replace(/\s+/g, ' ').trim();
  const match = cleaned.match(/\b([A-Z]{3})\b/);
  return match ? match[1] : null;
}

/** Parse a rate value, tolerating thousands separators, dashes, and em-dashes used as "no data". */
function parseRate(text) {
  if (text === null || text === undefined) return null;
  const cleaned = String(text).replace(/,/g, '').trim();
  if (cleaned === '' || cleaned === '-' || cleaned === '—' || cleaned === '–') return null;
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? num : null;
}

/** Collapse all whitespace runs (including newlines from multi-line cells) into single spaces. */
function collapseWhitespace(text) {
  return (text || '').replace(/\s+/g, ' ').trim();
}

module.exports = { extractCurrencyCode, parseRate, collapseWhitespace };
