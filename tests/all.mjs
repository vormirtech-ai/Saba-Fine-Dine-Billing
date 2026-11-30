/** `node tests/all.mjs` runs everything; add names to run only those suites. */
import { readdirSync } from 'node:fs';
import { run } from './kit.mjs';

const wanted = process.argv.slice(2);
const files = readdirSync(new URL('.', import.meta.url))
  .filter((file) => file.endsWith('.test.mjs'))
  .filter((file) => !wanted.length || wanted.includes(file.replace('.test.mjs', '')))
  .sort();

if (!files.length) {
  console.error(`No test suite is called ${wanted.join(', ')}`);
  process.exit(1);
}
for (const file of files) await import(new URL(file, import.meta.url));
process.exit((await run()) ? 1 : 0);
