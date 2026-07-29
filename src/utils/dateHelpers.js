// Parse bank-published date strings into YYYY-MM-DD (Addis Ababa calendar day for comparisons).

const MONTHS = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * @param {string} raw e.g. "23 Jul 2026", "July 23, 2026", "2026-07-23"
 * @returns {string|null} YYYY-MM-DD or null if unparseable
 */
function parseBankDateToIso(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();

  const iso = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  const dmy = trimmed.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$/);
  if (dmy) {
    const month = MONTHS[dmy[2].toLowerCase()];
    if (month) return `${dmy[3]}-${pad2(month)}-${pad2(parseInt(dmy[1], 10))}`;
  }

  const mdy = trimmed.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$/);
  if (mdy) {
    const month = MONTHS[mdy[1].toLowerCase()];
    if (month) return `${mdy[3]}-${pad2(month)}-${pad2(parseInt(mdy[2], 10))}`;
  }

  return null;
}

/** Today's date in Africa/Addis_Ababa as YYYY-MM-DD */
function todayIsoInAddisAbaba() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Addis_Ababa',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function isBankDateToday(rawDate) {
  const iso = parseBankDateToIso(rawDate);
  if (!iso) return false;
  return iso === todayIsoInAddisAbaba();
}

module.exports = {
  parseBankDateToIso,
  todayIsoInAddisAbaba,
  isBankDateToday,
};
