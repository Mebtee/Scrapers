// src/store/rateStore.js
// Minimal persistence layer: keeps the latest scrape result per bank in memory and mirrors it to a
// JSON file on disk so data survives a server restart. This is intentionally simple — swap it for a
// real database (e.g. PostgreSQL, per the original exchange_rates table design) once you move past
// the prototype stage and need history, not just "latest".

const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('../config');

const FILE_PATH = path.join(DATA_DIR, 'rates.json');

function loadFromDisk() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(FILE_PATH)) {
      return JSON.parse(fs.readFileSync(FILE_PATH, 'utf-8'));
    }
  } catch (err) {
    console.error('Failed to load rates.json, starting fresh:', err.message);
  }
  return {};
}

let memoryStore = loadFromDisk();

function persist() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE_PATH, JSON.stringify(memoryStore, null, 2));
}

function saveBankRates(bankCode, result) {
  memoryStore[bankCode] = result;
  persist();
}

function getBankRates(bankCode) {
  return memoryStore[bankCode] || null;
}

function getAllRates() {
  return memoryStore;
}

module.exports = { saveBankRates, getBankRates, getAllRates };
