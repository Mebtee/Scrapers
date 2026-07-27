// src/scrapers/ahadu_scrappe.js
//
// Source (verified Jun 2026): https://ahadubank.com/
//
// Ahadu doesn't have a dedicated exchange-rate page — the rates are a carousel widget embedded on the
// homepage. Confirmed by fetching the page without executing JavaScript: the rates ARE present in the
// static HTML (no Playwright needed), but they're rendered as a slider of cards, not a <table>:
//
//   <img alt="usd" .../> ###### US - DOLLAR   Buying: 157.0886   Selling: 160.2304
//   <img alt="GBP" .../> ###### Pound Sterling   Buying:209.8341   Selling: 214.0308
//   ...
//
// The heading text ("US - DOLLAR", "Pound Sterling") doesn't reliably contain the 3-letter ISO code,
// but each card's image `alt` attribute does (e.g. alt="usd", alt="GBP") — so we use that as the
// currency code instead of trying to parse it out of the name.
//
// IMPORTANT CAVEAT: Ahadu's homepage only publishes ONE exchange rate per currency — there's no visible
// Cash/Transaction split like the other banks. Rather than guess which one it is, this scraper reports
// the same figure under both `cash` and `transaction`. If you find out which rate type this actually is
// (e.g. by asking the bank or comparing to a day where cash/transaction diverge elsewhere), update the
// comment and the `type` fields below accordingly.
//
// There's a second carousel further down the page for "Weighted Average Rate" (cards labelled
// "CURR : USD", "Buying Rate :", "Selling Rate :") — that's intentionally NOT picked up here, since the
// "Buying:" / "Selling:" regex below requires the label immediately followed by a number, which
// "Buying Rate : X" doesn't match.
//
// PUBLISHED DATE: directly above the rate carousel there's a small heading that's just a date on its
// own, e.g. "July 23 , 2026" (note the stray space before the comma). This is distinct from the date
// shown further down for the weighted-average carousel ("WEIGHTED AVERAGE RATE FOR : 23/7/2026"), which
// we deliberately ignore since it belongs to the other rate type. We match the first standalone element
// whose full text is "<Month> <D[D]> , <YYYY>" and reformat it to "D Mon YYYY" to match the other
// scrapers' date field.

const cheerio = require('cheerio');
const httpClient = require('../utils/httpClient');
const { parseRate, collapseWhitespace } = require('../utils/parseHelpers');
const logger = require('../utils/logger');

const BANK_CODE = 'AHD';
const BANK_NAME = 'Ahadu Bank';
const URL = 'https://ahadubank.com/';

function extractRateCards($) {
  const entries = [];

  $('img').each((_, imgEl) => {
    const alt = ($(imgEl).attr('alt') || '').trim();
    // Currency-code-looking alt text only (2-5 letters, no "flag"/"icon" suffixes which belong to the
    // separate weighted-average carousel further down the page).
    if (!/^[A-Za-z]{2,5}$/.test(alt)) return;

    // Climb up from the image until we find a container whose text actually contains a parseable
    // "Buying: <number>" — this is structure-agnostic so it survives the exact nesting changing.
    let container = $(imgEl).parent();
    let depth = 0;
    while (container.length && depth < 6) {
      const text = collapseWhitespace(container.text());
      if (/buying:?\s*[\d,]+\.\d+/i.test(text)) break;
      container = container.parent();
      depth += 1;
    }
    if (!container.length) return;

    const text = collapseWhitespace(container.text());
    const buyMatch = text.match(/Buying:?\s*([\d,]+\.\d+)/i);
    const sellMatch = text.match(/Selling:?\s*([\d,]+\.\d+)/i);
    if (!buyMatch || !sellMatch) return;

    entries.push({
      currency: alt.toUpperCase(),
      buying: parseRate(buyMatch[1]),
      selling: parseRate(sellMatch[1]),
    });
  });

  // De-duplicate in case the climb-up logic matched the same card via more than one image.
  const seen = new Set();
  return entries.filter((e) => {
    const key = `${e.currency}:${e.buying}:${e.selling}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const MONTH_ABBR = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function formatDate(monthName, day, year) {
  const monthIndex = new Date(`${monthName} 1, 2000`).getMonth();
  if (Number.isNaN(monthIndex)) return null;
  return `${parseInt(day, 10)} ${MONTH_ABBR[monthIndex]} ${year}`;
}

function ownText($, el) {
  // Text belonging directly to this element, ignoring nested child elements, so we don't match a
  // wrapper container whose combined text includes the date plus lots of unrelated content.
  return collapseWhitespace(
    $(el)
      .contents()
      .filter((__, node) => node.type === 'text')
      .text()
  );
}

function extractPublishedDate($) {
  // The page has MULTIPLE date-shaped strings (e.g. the blog post byline "February 6, 2020 July 23,
  // 2026" near the top, and "WEIGHTED AVERAGE RATE FOR : 23/7/2026" further down) — scanning the whole
  // document for anything date-shaped is too broad and can grab the wrong one. Instead we scope the
  // search: start only once we've passed the "Exchange Rates" heading in document order, and stop as
  // soon as we reach the first rate-card currency image (alt="usd" etc.), since the date label always
  // sits between those two landmarks.
  let pastHeading = false;
  let result = null;

  $('*').each((_, el) => {
    const $el = $(el);

    if (!pastHeading) {
      if (/^exchange rates$/i.test(ownText($, el))) {
        pastHeading = true;
      }
      return;
    }

    const tag = (el.tagName || '').toLowerCase();
    if (tag === 'img') {
      const alt = ($el.attr('alt') || '').trim();
      if (/^[A-Za-z]{2,5}$/.test(alt)) {
        return false; // reached the first rate card — stop, we're past where the date would be
      }
    }

    const match = ownText($, el).match(/^([A-Za-z]+)\s+(\d{1,2})\s*,\s*(\d{4})$/);
    if (match) {
      const [, monthName, day, year] = match;
      const formatted = formatDate(monthName, day, year);
      if (formatted) {
        result = formatted;
        return false; // found it — stop scanning
      }
    }
  });

  return result;
}

async function scrapeAhadu() {
  logger.info(`[${BANK_CODE}] fetching ${URL}`);
  const { data: html } = await httpClient.get(URL);
  const $ = cheerio.load(html);

  const entries = extractRateCards($);

  if (entries.length === 0) {
    throw new Error(`[${BANK_CODE}] No rate rows parsed from ${URL}. The page structure may have changed.`);
  }

  const date = extractPublishedDate($);
  if (!date) {
    logger.warn(`[${BANK_CODE}] Could not find a published date on ${URL}; continuing without it.`);
  }

  return {
    bankCode: BANK_CODE,
    bankName: BANK_NAME,
    sourceUrl: URL,
    scrapedAt: new Date().toISOString(),
    date,
    // Same figures in both — see the caveat above about Ahadu not publishing a cash/transaction split.
    cash: entries,
    transaction: entries,
  };
}

module.exports = scrapeAhadu;

if (require.main === module) {
  scrapeAhadu()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((err) => {
      logger.error(err);
      process.exit(1);
    });
}