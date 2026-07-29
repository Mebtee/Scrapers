// bank_type for public.banks — extend as you add scrapers.

const BANK_TYPE_BY_CODE = {
  CBE: 'state_owned',
  DBE: 'state_owned',
  DSH: 'private',
  AWB: 'private',
  BOA: 'private',
  COOP: 'private',
  ZMN: 'private',
  AMH: 'private',
  AHD: 'private',
  ANB: 'private',
  ADB: 'private',
  BRH: 'private',
  ENT: 'private',
  GOH: 'private',
  RMS: 'private',
  WBE: 'private',
};

function getBankType(bankCode) {
  return BANK_TYPE_BY_CODE[bankCode] || 'private';
}

module.exports = { getBankType, BANK_TYPE_BY_CODE };
