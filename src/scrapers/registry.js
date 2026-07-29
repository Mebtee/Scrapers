// Auto-discover every *_scrappe.js module in this folder (except index.js).

const fs = require('fs');
const path = require('path');

function readScraperMeta(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  const codeMatch = src.match(/const\s+BANK_CODE\s*=\s*['"]([^'"]+)['"]/);
  const nameMatch = src.match(/const\s+BANK_NAME\s*=\s*['"]([^'"]+)['"]/);
  return {
    code: codeMatch ? codeMatch[1] : null,
    name: nameMatch ? nameMatch[1] : null,
  };
}

function discoverScrapers() {
  const dir = __dirname;
  const files = fs
    .readdirSync(dir)
    .filter(f => f.endsWith('_scrappe.js'))
    .sort();

  const scrapers = [];

  for (const file of files) {
    const filePath = path.join(dir, file);
    const meta = readScraperMeta(filePath);
    // eslint-disable-next-line import/no-dynamic-require, global-require
    const fn = require(filePath);

    if (typeof fn !== 'function') {
      continue;
    }

    scrapers.push({
      file,
      code: meta.code || file.replace('_scrappe.js', '').toUpperCase(),
      name: meta.name || meta.code || file,
      fn,
    });
  }

  return scrapers;
}

module.exports = { discoverScrapers };
