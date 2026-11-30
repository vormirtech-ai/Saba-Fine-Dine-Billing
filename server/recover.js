/**
 * `npm run recover` gives the Admin account a new PIN. It works on the database
 * file, so only somebody at this computer can use it. It is never reachable
 * over the restaurant's wi-fi, and it is safe to run while Saba is open.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTill, weakPin } from '../app/src/shared/till.js';
import { crypto, uid, randomPin } from './crypto.js';
import { openStore } from './store.js';

const dataDir = process.env.SABA_DATA || fileURLToPath(new URL('../data/', import.meta.url));
if (!existsSync(join(dataDir, 'saba.db'))) {
  console.error(`There is no Saba database in ${dataDir}`);
  process.exit(1);
}

const store = openStore(dataDir);
try {
  const till = await createTill({ store, crypto, uid, host: 'server' });
  let pin = randomPin();
  while (weakPin(pin)) pin = randomPin();
  await till.recoverOwner(pin);
  console.log(`The new Admin PIN is ${pin}. Write it down: it is not shown again.`);
} catch (error) {
  console.error(`The PIN could not be changed: ${error.message}`);
  process.exitCode = 1;
} finally {
  store.close();
}
