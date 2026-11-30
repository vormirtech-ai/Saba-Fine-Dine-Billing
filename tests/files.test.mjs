import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { suite, test, equal, deepEqual, ok } from './kit.mjs';
import { qrGrid } from '../app/src/core/qr.js';
import { parseCsv, toCsv } from '../app/src/core/csv.js';
import { APP, STORAGE } from '../app/src/shared/config.js';
import { COMMANDS } from '../app/src/shared/commands.js';
import { QUERIES } from '../app/src/shared/queries.js';

const root = new URL('../app/', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const scripts = readdirSync(new URL('src/', root), { recursive: true })
  .map((file) => `src/${String(file).replace(/\\/g, '/')}`)
  .filter((file) => file.endsWith('.js'));

suite('files');

test('the offline copy lists every file the app needs', () => {
  const sw = read('sw.js');
  const source = sw.slice(sw.indexOf('const FILES'), sw.indexOf("self.addEventListener('install'"));
  const files = new Function(`${source}; return FILES;`)();
  deepEqual(scripts.filter((file) => !files.includes(file)), []);
  deepEqual(files.filter((file) => file !== './' && !existsSync(new URL(file, root))), []);
});

test('everything kept in the browser has this app’s own name', () => {
  // Saved records are under this name. Changing it would hide them.
  equal(STORAGE, 'saba-billing-3e7a');
  const sw = read('sw.js');
  ok(sw.includes(`const PREFIX = '${STORAGE}-';`) && sw.includes(`\`\${PREFIX}${APP.version}\``), 'sw.js');
  ok(sw.includes('name.startsWith(PREFIX)'), 'only this app’s caches may be deleted');
  equal(JSON.parse(readFileSync(new URL('../package.json', root))).version, APP.version);
  const allowed = { 'src/db/idb.js': ['saba', 'saba-till'], 'src/net/client.js': ['saba.waiting'] };
  for (const file of scripts) {
    const code = read(file).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    for (const [, name] of code.matchAll(/['"`](saba(?:[.-][\w-]+)?)(?:\.\$\{\w+\})?['"`]/g)) {
      const fine = [STORAGE, APP.id, 'saba-setup'].includes(name) || allowed[file]?.includes(name);
      ok(fine, `${file} uses the shared name "${name}"`);
    }
  }
});

test('every import points at a real file and a name it exports', async () => {
  for (const file of scripts) {
    for (const [, names, from] of read(file).matchAll(/import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g)) {
      const target = new URL(from, new URL(file, root));
      ok(existsSync(target), `${file} imports missing ${from}`);
      const code = readFileSync(target, 'utf8');
      for (const name of names.split(',').map((n) => n.trim().split(/\s+as\s+/)[0]).filter(Boolean)) {
        const exported = new RegExp(`export\\s+(async\\s+)?(const|let|function|class)\\s+${name.replace('$', '\\$')}\\b`).test(code)
          || new RegExp(`export\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`).test(code);
        ok(exported, `${file} imports ${name}, which ${from} does not export`);
      }
    }
  }
});

test('screens use only commands and queries that exist, and never touch storage', () => {
  for (const file of scripts.filter((name) => name.startsWith('src/views/') || name === 'src/main.js')) {
    const code = read(file);
    ok(!/indexedDB|db\/idb/.test(code), `${file} touches storage`);
    for (const [, name] of code.matchAll(/\b(?:act|saver)\('(\w+)'/g)) ok(Object.hasOwn(COMMANDS, name), `${file}: command ${name}`);
    for (const [, name] of code.matchAll(/\bask\('(\w+)'|\bscreen\(body, '(\w+)'/g).map((m) => [0, m[1] || m[2]])) {
      ok(Object.hasOwn(QUERIES, name), `${file}: query ${name}`);
    }
  }
});

test('every command can be reached from a screen', () => {
  const code = scripts.filter((name) => name.startsWith('src/views/')).map(read).join('\n');
  deepEqual(Object.keys(COMMANDS).filter((name) => !code.includes(`'${name}'`)), []);
});

test('the rules never read the clock, the page or the network by themselves', () => {
  for (const file of ['money', 'pricing', 'orders', 'commands', 'queries', 'reports', 'receipt', 'day']) {
    const code = read(`src/shared/${file}.js`).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    ok(!/Date\.now|new Date\(\)|document\.|window\.|fetch\(|Math\.random/.test(code), file);
  }
});

test('names cannot become spreadsheet formulas, and files read back the same', () => {
  const rows = [['Name', 'Price'], ['Dal, "special"', '10.50'], ['Two\nlines', '-5']];
  deepEqual(parseCsv(toCsv(rows)), rows);
  ok(toCsv([['=HYPERLINK("http://x")']]).includes("'=HYPERLINK"));
  equal(parseCsv('﻿a,b\r\n\r\n1,2').length, 2);
});

test('a QR code has the right size and corner squares, and refuses too much text', () => {
  equal(qrGrid('a').length, 21);
  for (const length of [17, 18, 230, 400, 858]) {
    const grid = qrGrid('x'.repeat(length));
    const n = grid.length;
    for (const [x, y] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
      ok(grid[y][x] && grid[y + 3][x + 3] && !grid[y + 1][x + 1], `${length} at ${x},${y}`);
    }
  }
  equal(qrGrid('x'.repeat(859)), null);
});
