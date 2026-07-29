function sortEntries(list) {
  return [...(list || [])].sort((a, b) => a.currency.localeCompare(b.currency));
}

function normalizeRateSnapshot(data) {
  return {
    date: data.date || '',
    cash: sortEntries(data.cash).map(e => ({
      currency: e.currency,
      buying: e.buying,
      selling: e.selling,
    })),
    transaction: sortEntries(data.transaction).map(e => ({
      currency: e.currency,
      buying: e.buying,
      selling: e.selling,
    })),
    weighted: sortEntries(data.weighted || []).map(e => ({
      currency: e.currency,
      buying: e.buying,
      selling: e.selling,
    })),
  };
}

function hasRatesChanged(previous, next) {
  if (!previous) return true;
  return JSON.stringify(normalizeRateSnapshot(previous)) !== JSON.stringify(normalizeRateSnapshot(next));
}

module.exports = { hasRatesChanged, normalizeRateSnapshot };
