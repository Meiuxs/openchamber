#!/usr/bin/env node
// Standalone offline package verification: node scripts/delivery/verify-package.mjs <staging> <version>
import { verifyStaging } from '../lib/offline-delivery.mjs';

const [staging, version] = process.argv.slice(2);
if (!staging || !version) {
  console.error('Usage: node scripts/delivery/verify-package.mjs <staging-dir> <version>');
  process.exit(2);
}

const { ok, errors } = verifyStaging(staging, version);
if (!ok) {
  console.error(`Offline package verification failed for ${staging}:`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}
console.log(`Offline package verified: ${staging} (${version})`);
