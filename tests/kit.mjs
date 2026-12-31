/**
 * A test runner small enough to read. Suites register cases; `run()` runs them
 * in order, because several share a real server and its database.
 */
import assert from 'node:assert/strict';

export const equal = assert.equal;
export const deepEqual = assert.deepEqual;
export const ok = assert.ok;
export const throws = assert.throws;
export const rejects = assert.rejects;

const cases = [];
let current = '';
export const suite = (name) => { current = name; };
export const test = (name, fn) => cases.push({ suite: current, name, fn });

// One counter for every suite. Separate "random" ranges overlap sooner or later,
// and then the failure reads as "fetch failed" with no hint of the cause.
// It stays below 40,000: Windows reserves blocks above 49,152 for itself, and
// a test given one of those fails with "listen EACCES".
let port = 20000 + (process.pid % 1900) * 10;
export const nextPort = () => { port += 1; return port; };

export async function run() {
  let failed = 0;
  let heading = '';
  for (const item of cases) {
    if (item.suite !== heading) { heading = item.suite; console.log(`\n${heading}`); }
    try {
      await item.fn();
      console.log(`  ok    ${item.name}`);
    } catch (error) {
      failed += 1;
      console.log(`  FAIL  ${item.name}\n${String(error.stack || error).replace(/^/gm, '        ')}`);
    }
  }
  console.log(`\n${cases.length - failed} passed, ${failed} failed, ${cases.length} total`);
  return failed;
}
