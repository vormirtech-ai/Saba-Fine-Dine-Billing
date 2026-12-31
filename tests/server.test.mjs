/** Real servers, real databases and real HTTP. Nothing here is mocked. */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { suite, test, equal, deepEqual, ok, rejects, nextPort } from './kit.mjs';
import { dish, dine, opId } from './helpers.mjs';
import { start } from '../server/app.js';
import { encode, fold, layout, parseTarget, wrap } from '../server/printer.js';
import { createTill } from '../app/src/shared/till.js';
import { openStore } from '../server/store.js';
import { crypto, uid } from '../server/crypto.js';

const root = fileURLToPath(new URL('..', import.meta.url));

async function withServer(run, options = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'saba-test-'));
  const logs = [];
  const server = await start({ port: nextPort(), host: '127.0.0.1', dataDir, menu: 'practice', log: (m) => logs.push(m), ...options });
  try {
    await run({ server, dataDir, logs, base: `http://127.0.0.1:${server.port}` });
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
}

function client(base) {
  let cookie = '';
  async function call(method, path, body, headers = {}) {
    const response = await fetch(base + path, {
      method,
      headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body && JSON.stringify(body),
    });
    if (response.headers.get('set-cookie')) [cookie] = response.headers.get('set-cookie').split(';');
    const data = await response.json();
    return { status: response.status, ...data };
  }
  return {
    call,
    login: (userId, pin) => call('POST', '/api/login', { userId, pin }),
    command: (name, args) => call('POST', `/api/command/${name}`, { args, opId: opId() }),
    query: (name, args) => call('POST', `/api/query/${name}`, { args }),
  };
}

suite('server');

test('the file npm start runs really does listen, and says so', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'saba-spawn-'));
  const port = nextPort();
  const child = spawn(process.execPath, ['server/main.js'], {
    cwd: root, env: { ...process.env, PORT: String(port), SABA_DATA: dataDir },
  });
  let output = '';
  try {
    await new Promise((resolve, reject) => {
      const alarm = setTimeout(() => reject(new Error(`no answer in 15 seconds: ${output}`)), 15_000);
      const read = (chunk) => {
        output += chunk;
        if (/listening on port/.test(output) && /Admin PIN is \d{6}/.test(output)) { clearTimeout(alarm); resolve(); }
      };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      child.once('exit', (code) => {
        clearTimeout(alarm);
        reject(new Error(`exited with code ${code} instead of listening: ${output}`));
      });
    });
    const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
    equal(health.result.app, 'saba-pos');
  } finally {
    const gone = new Promise((resolve) => { child.once('exit', resolve); });
    if (child.exitCode === null) { child.kill(); await gone; }
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('signing in is needed, and the role is enforced by the server', async () => {
  await withServer(async ({ server, base }) => {
    const guest = client(base);
    equal((await guest.query('snapshot')).status, 401);
    equal((await guest.command('sendKot', {})).status, 401);
    equal((await guest.call('GET', '/api/backup')).status, 401);
    equal((await guest.login('usr-owner', '0000')).status, 401);

    const owner = client(base);
    equal((await owner.login('usr-owner', server.firstPin)).status, 200);
    const waiter = (await owner.command('saveUser', { user: { name: 'Waiter', role: 'waiter' } })).result;
    equal((await owner.call('POST', '/api/pin', { userId: waiter.id, pin: '5937' })).status, 200);

    const w = client(base);
    await w.login(waiter.id, '5937');
    equal((await w.query('snapshot')).status, 200);
    equal((await w.query('report', { name: 'sales' })).status, 403);
    equal((await w.query('constructor')).status, 404);
    equal((await w.command('settle', {})).status, 403);
    for (const [method, path] of [['GET', '/api/backup'], ['POST', '/api/restore'], ['POST', '/api/pin'],
      ['POST', '/api/cloud/connect'], ['GET', '/api/cloud/pairing']]) {
      equal((await w.call(method, path, method === 'POST' ? {} : undefined)).status, 403, path);
    }
    await w.call('POST', '/api/logout', {});
    equal((await w.query('snapshot')).status, 401);
  });
});

test('requests from other websites and unknown host names are refused', async () => {
  await withServer(async ({ server, base }) => {
    const owner = client(base);
    await owner.login('usr-owner', server.firstPin);
    equal((await owner.call('POST', '/api/logout', {}, { origin: 'https://evil.example' })).status, 403);
    equal((await owner.call('GET', '/api/me')).status, 200);
    const status = await new Promise((resolve, reject) => {
      request(`${base}/api/staff`, { headers: { host: 'evil.example' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject).end();
    });
    equal(status, 421);
  });
});

test('only the app’s own files are served', async () => {
  await withServer(async ({ base }) => {
    match(await (await fetch(`${base}/src/mode.js`)).text(), 'server');
    equal((await fetch(`${base}/src/shared/money.js`)).status, 200);
    for (const path of ['/..%2fpackage.json', '/..%5cpackage.json', '/%2e%2e/server/app.js', '/C:%5cWindows%5cwin.ini', '/src/%00.js']) {
      equal((await fetch(base + path)).status, 404, path);
    }
  });
});

function match(text, part) { ok(text.includes(part), `${part} not found in ${text}`); }

test('bills, sessions and the Admin PIN survive a restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'saba-restart-'));
  const options = { host: '127.0.0.1', dataDir, menu: 'practice', log() {} };
  try {
    const first = await start({ ...options, port: nextPort() });
    const owner = client(`http://127.0.0.1:${first.port}`);
    await owner.login('usr-owner', first.firstPin);
    const bill = (await owner.command('saveBill', { draft: dine('t4', dish('rasmalai')) })).result;
    equal(bill.billNo, '1');
    const began = Date.now();
    await first.stop();
    ok(Date.now() - began < 3000, 'stopping must not wait for quiet screens');

    const second = await start({ ...options, port: nextPort() });
    equal(second.firstPin, null);
    const again = client(`http://127.0.0.1:${second.port}`);
    equal((await again.login('usr-owner', first.firstPin)).status, 200);
    equal((await again.query('order', { id: bill.orderId })).result.bill.total, 2500);
    equal((await again.command('saveBill', { draft: dine('t5', dish('rasmalai')) })).result.billNo, '2');
    await second.stop();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a lost PIN is replaced from this computer while the till is running', async () => {
  await withServer(async ({ server, dataDir, base }) => {
    const run = spawnSync(process.execPath, ['server/recover.js'], {
      cwd: root, env: { ...process.env, SABA_DATA: dataDir }, encoding: 'utf8',
    });
    equal(run.status, 0, run.stderr);
    const pin = /PIN is (\d{6})/.exec(run.stdout)[1];
    equal((await client(base).login('usr-owner', server.firstPin)).status, 401);
    equal((await client(base).login('usr-owner', pin)).status, 200);
    equal((await client(base).call('POST', '/api/recover', {})).status, 404);
  });
});

test('every screen hears about a change straight away', async () => {
  await withServer(async ({ server, base }) => {
    const owner = client(base);
    const login = await fetch(`${base}/api/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'usr-owner', pin: server.firstPin }),
    });
    const stop = new AbortController();
    const live = await fetch(`${base}/api/live`, {
      headers: { cookie: login.headers.get('set-cookie').split(';')[0] }, signal: stop.signal,
    });
    const reader = live.body.getReader();
    await reader.read();
    await owner.login('usr-owner', server.firstPin);
    await owner.command('sendKot', { draft: dine('t4', dish('rasmalai')) });
    match(new TextDecoder().decode((await reader.read()).value), 'event: change');
    stop.abort();
  });
});

test('restoring keeps a safety copy of what was there', async () => {
  await withServer(async ({ server, dataDir, base }) => {
    const owner = client(base);
    await owner.login('usr-owner', server.firstPin);
    const backup = (await owner.call('GET', '/api/backup')).result;
    await owner.command('saveBill', { draft: dine('t4', dish('rasmalai')) });
    equal((await owner.call('POST', '/api/restore', backup)).status, 200);
    const dir = join(dataDir, 'backups');
    const safety = readdirSync(dir).find((name) => name.includes('before-restore'));
    equal(JSON.parse(readFileSync(join(dir, safety), 'utf8')).records.orders.length, 1);
    await owner.login('usr-owner', server.firstPin);
    equal((await owner.query('orders', { tab: 'CURRENT' })).result.total, 0);
  });
});

test('two processes cannot overwrite each other’s changes', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'saba-two-'));
  const a = openStore(dataDir);
  const b = openStore(dataDir);
  try {
    await (await createTill({ store: a, crypto, uid, host: 'server' })).install({ pin: '4826' });
    const revision = await a.revision();
    const change = (id) => ({ writes: [{ kind: 'areas', id, doc: { id } }], outbox: [], revision: revision + 1 });
    await b.commit(change('from-b'));
    await rejects(a.commit(change('from-a')), /changed while saving/);
    const ids = (await a.load()).records.map((record) => record.id);
    deepEqual([ids.includes('from-b'), ids.includes('from-a')], [true, false]);
  } finally {
    a.close();
    b.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('the database queues an edited record once, and keeps an edit made while sending', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'saba-outbox-'));
  const store = openStore(dataDir);
  try {
    const save = (revision) => store.commit({
      writes: [{ kind: 'items', id: 'a', doc: { id: 'a', revision } }],
      outbox: [{ key: 'items::a', kind: 'items', id: 'a', seq: revision }],
      revision,
    });
    await save(1);
    const sent = await store.outbox();
    await save(2);
    equal((await store.outbox()).length, 1);
    await store.clearOutbox(sent);
    deepEqual((await store.outbox()).map((entry) => entry.seq), [2]);
    await store.clearOutbox(await store.outbox());
    equal((await store.outbox()).length, 0);
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

suite('printer');

test('no printed line is wider than the paper, and nothing is lost', () => {
  const long = 'Grandmother’s slow-cooked lamb shank with saffron rice, crispy onions, mint and a very long description';
  for (const width of [32, 48]) {
    for (const row of [{ text: long }, { left: long, right: '1250.00' }, { text: 'x'.repeat(200) },
      { text: long, big: true }, { left: 'Grand Total', right: '123456.00', big: true }, { text: `   + ${long}` }]) {
      const lines = layout(row, width);
      const limit = row.big ? width / 2 : width;
      ok(lines.every((line) => line.length <= limit), `${JSON.stringify(row)} at ${width}`);
      const letters = (text) => fold(text).replace(/\s/g, '');
      equal(letters(lines.join('')), letters(`${row.text ?? row.left}${row.right ?? ''}`));
    }
  }
  deepEqual(wrap('one two three', 7), ['one two', 'three']);
});

test('a bill starts with the logo as a picture', () => {
  const header = '\x1dv0\x00\x20\x00\x00\x01'; // 32 bytes across, 256 rows
  const bytes = encode([{ logo: true }, { text: 'Saba Fine Dine' }], 48).toString('latin1');
  equal(bytes.split(header).length - 1, 1);
  equal(bytes.indexOf(header) < bytes.indexOf('Saba Fine Dine'), true);
  equal(bytes.length > 8192, true);
});

test('names cannot smuggle printer commands, and targets cannot be ordinary files', () => {
  equal(fold('Café ₹5\x1b@ चाय'), 'Cafe Rs.5 @ ?');
  const bytes = encode([{ text: 'Tea\x1dV\x00' }], 32).toString('latin1');
  equal(bytes.split('\x1dV').length - 1, 1);
  deepEqual(parseTarget('tcp://192.168.1.50:9100'), { host: '192.168.1.50', port: 9100 });
  ok(parseTarget('\\\\till\\Kitchen Printer').path);
  for (const bad of ['C:\\Windows\\win.ini', '/etc/passwd', '/dev/lp0/../../etc/passwd', 'tcp://x:99999', '']) {
    equal(parseTarget(bad), null, bad);
  }
});

test('a KOT prints once, and a dead printer never holds up an order', async () => {
  let received = '';
  const paper = createServer((socket) => {
    socket.on('data', (chunk) => { received += chunk.toString('latin1'); });
    socket.on('error', () => {});
    socket.on('end', () => socket.end());
  });
  const port = nextPort();
  await new Promise((done) => { paper.listen(port, '127.0.0.1', done); });
  try {
    await withServer(async ({ server, base, logs }) => {
      const owner = client(base);
      await owner.login('usr-owner', server.firstPin);
      const printer = (name, target) => ({ name, target, width: 48, role: 'KOT', groupIds: [] });
      await owner.command('saveSettings', {
        changes: { printers: [printer('Kitchen', `tcp://127.0.0.1:${port}`), printer('Broken', `tcp://127.0.0.1:${nextPort()}`)] },
      });
      const body = { args: { draft: dine('t4', dish('tandoori-pasta', 1000, { note: 'Spicy' })), print: true }, opId: opId() };
      for (let i = 0; i < 2; i += 1) equal((await owner.call('POST', '/api/command/sendKot', body)).status, 200);
      await owner.command('sendKot', { draft: dine('t5', dish('rasmalai')), print: true });
      await server.printers.idle();
      equal(received.split('KOT 1\n').length - 1, 1);
      match(received, '[Note] Spicy');
      equal(received.includes('\x1dv0'), false, 'the kitchen gets no logo');
      equal(logs.filter((line) => line.includes('Broken')).length, 1);
      equal((await owner.call('GET', '/api/status')).result.problems.length, 1);
    });
  } finally {
    paper.close();
  }
});
