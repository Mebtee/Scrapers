#!/usr/bin/env node
require('dotenv').config();
const { testDatabaseConnection, getWriteMode } = require('../src/store/supabaseSync');

(async () => {
  console.log('Supabase URL:', process.env.SUPABASE_URL || '(default project URL)');
  console.log('Write mode:', getWriteMode());
  const result = await testDatabaseConnection();
  console.log('\n--- Result ---');
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.canWrite ? 0 : 1);
})();
