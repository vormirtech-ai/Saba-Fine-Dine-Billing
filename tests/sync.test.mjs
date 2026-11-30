import { suite, test, equal, deepEqual, ok, rejects, nextPort } from './kit.mjs';
import { makeTill, dish, dine, opId, OWNER_PIN } from './helpers.mjs';
import { startMock } from './mock-postgrest.mjs';
import { createCloud, reconcile } from '../app/src/shared/sync.js';
import { createServerClient } from '../app/src/net/client.js';
import { COMMANDS } from '../app/src/shared/commands.js';

async function withCloud(run) {
  const mock = await startMock({ port: nextPort() });
  const tills = [];
  const join = async (options = {}) => {
    const t = await makeTill(options);
    t.cloud = createCloud({ till: t.till });
    t.answer = await t.cloud.connect({ url: mock.url, key: mock.key, join: true });
    tills.push(t);
    return t;
  };
  try { await run({ mock, db: mock.state, join }); } finally { await mock.stop(); }
}

const itemPrice = async (t, id) => (await t.as('owner').ask('menuAdmin')).items.find((i) => i.id === id).pricePaise;
const setPrice = (t, id, pricePaise) => t.as('owner').do('saveItem', { item: { id, pricePaise } });

suite('sharing between tills');

test('a price changed on one till reaches the other, and the later change wins', async () => {
  await withCloud(async ({ join }) => {
    const a = await join();
    const b = await join();
    deepEqual([a.answer.joined, b.answer.joined], [false, true]);
    await setPrice(a, 'rasmalai', 3000);
    await a.cloud.syncNow();
    await b.cloud.syncNow();
    equal(await itemPrice(b, 'rasmalai'), 3000);
    await setPrice(b, 'rasmalai', 3500);
    await b.cloud.syncNow();
    await a.cloud.syncNow();
    equal(await itemPrice(a, 'rasmalai'), 3500);
  });
});

test('a bill raised with the line down arrives later, once, with a tagged number', async () => {
  await withCloud(async ({ db, join }) => {
    const a = await join();
    const b = await join();
    db.down = true;
    equal((await a.cloud.syncNow()).state, 'error');
    const { orderId, billNo } = await a.as('biller').do('saveBill', { draft: dine('t4', dish('rasmalai')) });
    ok(/^\d+-[A-Z0-9]{3}$/.test(billNo), billNo);
    for (let i = 0; i < 5; i += 1) await setPrice(a, 'rasmalai', 2600 + i);
    const waiting = (await a.store.outbox()).filter((entry) => entry.id === 'rasmalai');
    equal(waiting.length, 1);
    db.down = false;
    equal((await a.cloud.syncNow()).state, 'shared');
    equal((await a.store.outbox()).length, 0);
    await b.cloud.syncNow();
    const row = (await b.as('owner').ask('orders', { tab: 'CURRENT' })).rows.find((r) => r.id === orderId);
    deepEqual([row.no, row.total, row.mine, row.canCancel], [billNo, 2500, false, false]);
    equal((await b.as('owner').ask('snapshot')).orders.length, 0);
  });
});

test('tills billing at the same moment never share a number', async () => {
  await withCloud(async ({ join }) => {
    const [a, b] = [await join(), await join()];
    const bill = (t) => t.as('biller').do('saveBill', { draft: { type: 'PICKUP', lines: [dish('rasmalai')] } });
    const results = await Promise.all([a, b, a, b, a, b].map(bill));
    const numbers = results.map((r) => r.billNo);
    equal(new Set(numbers).size, 6, numbers.join());
    ok(numbers.every((no) => /^\d+$/.test(no)), 'shared numbers need no tag');
    const before = Math.max(...numbers.map(Number));
    await rejects(a.as('biller').do('saveBill', { draft: { type: 'PICKUP', lines: [] } }), /Add at least one dish/);
    equal((await bill(a)).billNo, String(before + 1));
  });
});

test('nothing in the cloud can change this till’s bills, roles or PINs', async () => {
  await withCloud(async ({ db, join }) => {
    const a = await join();
    const { orderId } = await a.as('biller').do('saveBill', { draft: dine('t4', dish('rasmalai')) });
    await a.cloud.syncNow();
    const bill = structuredClone((await a.order(orderId)).order);
    const put = (kind, payload) => db.put({ kind, ref: payload.id, payload });
    put('orders', { ...bill, lines: [], payments: [] });
    put('orders', { ...bill, origin: 'another-till', lines: [] });
    put('users', { id: a.people.waiter.id, name: 'Waiter', role: 'owner', active: true, pin: '1' });
    put('users', { id: 'usr-evil', name: 'Evil', role: 'owner', active: true });
    put('users', { id: 'usr-owner', name: 'Admin', role: 'waiter', active: false });
    put('secrets', { id: 'usr-evil', method: 'scrypt', salt: '', hash: '' });
    put('sessions', { id: 'x', userId: 'usr-owner', expires: 9e15 });
    put('counters', { id: 'invoice', value: 0 });
    put('__proto__', { id: 'x' });
    db.put({ kind: 'orders', ref: orderId, payload: {}, deleted: true });
    db.put({ kind: 'users', ref: 'usr-owner', payload: {}, deleted: true });
    equal((await a.cloud.syncNow()).state, 'shared');

    deepEqual((await a.order(orderId)).order, bill);
    const { users } = await a.as('owner').ask('admin');
    const found = (id) => users.find((user) => user.id === id);
    deepEqual([found(a.people.waiter.id).role, found('usr-evil').role, found('usr-evil').active], ['waiter', 'waiter', false]);
    deepEqual([found('usr-owner').role, found('usr-owner').active], ['owner', true]);
    ok(!a.store.rows.has('secrets::usr-evil') && !a.store.rows.has('sessions::x'));
    ok(await a.till.login({ userId: 'usr-owner', pin: OWNER_PIN }));
  });
});

test('PINs, sessions, connection settings and counters never leave a till', async () => {
  await withCloud(async ({ db, join }) => {
    const a = await join();
    await a.till.login({ userId: 'usr-owner', pin: OWNER_PIN });
    await a.as('biller').do('saveBill', { draft: dine('t4', dish('rasmalai')) });
    await a.cloud.syncNow();
    const kinds = new Set([...db.rows.values()].map((row) => row.kind));
    for (const kind of ['secrets', 'sessions', 'attempts', 'device', 'counters', 'ops']) ok(!kinds.has(kind), kind);
    ok(!JSON.stringify([...db.rows.values()]).includes('scrypt'));
  });
});

test('hours kept on two tills offline are combined on both, and on a third', async () => {
  await withCloud(async ({ db, join }) => {
    const [a, b] = [await join(), await join()];
    const user = { id: 'usr-owner', name: 'Admin', role: 'owner' };
    const clock = (t, action) => {
      t.clock.at += 60_000;
      return t.till.execute('clock', { action }, { user, opId: opId() });
    };
    db.down = true;
    await clock(a, 'IN'); await clock(a, 'OUT');
    await clock(b, 'IN'); await clock(b, 'OUT'); await clock(b, 'IN');
    db.down = false;
    const spells = async (t) => (await t.as('owner').ask('hours'))[0]?.spells.length;
    await a.cloud.syncNow();
    // Till B combines before sending, so nothing is lost even if A never returns.
    await b.cloud.syncNow();
    equal([...db.rows.values()].find((row) => row.kind === 'attendance').payload.spells.length, 3);
    await a.cloud.syncNow();
    const c = await join();
    deepEqual([await spells(a), await spells(b), await spells(c)], [3, 3, 3]);

    for (let i = 0; i < 2; i += 1) for (const t of [a, b, c]) await t.cloud.syncNow();
    const before = JSON.stringify([...db.rows.values()]);
    for (const t of [a, b, c]) await t.cloud.syncNow();
    equal(JSON.stringify([...db.rows.values()]), before, 'tills must not pass a record back and forth');
  });
});

test('1,300 records saved in the same instant all arrive', async () => {
  await withCloud(async ({ db, join }) => {
    const a = await join();
    const add = (count, prefix) => {
      for (let i = 0; i < count; i += 1) {
        const id = `${prefix}-${i}`;
        db.put({ kind: 'materials', ref: id, payload: { id, name: id, unit: 'kg', lowQty: 0 } });
      }
    };
    db.frozen = new Date(Date.now() + 1000).toISOString();
    add(1300, 'same');
    db.frozen = new Date(Date.now() + 2000).toISOString();
    add(700, 'later');
    db.frozen = null;
    equal((await a.cloud.syncNow()).state, 'shared');
    equal((await a.as('owner').ask('stock')).materials.length, 2000);
  });
});

test('work leaves the outbox only once accepted, and newer edits stay in it', async () => {
  await withCloud(async ({ db, join }) => {
    const a = await join();
    db.refuseWrites = true;
    await setPrice(a, 'rasmalai', 4000);
    equal((await a.cloud.syncNow()).state, 'error');
    const sent = await a.store.outbox();
    ok(sent.some((entry) => entry.id === 'rasmalai'));
    await setPrice(a, 'rasmalai', 4100);
    await a.store.clearOutbox(sent);
    ok((await a.store.outbox()).some((entry) => entry.id === 'rasmalai'));
    db.refuseWrites = false;
    await a.cloud.syncNow();
    equal(db.rows.get('items::rasmalai').payload.pricePaise, 4100);
  });
});

test('joining asks first, keeps this till’s bills and names what went wrong', async () => {
  await withCloud(async ({ mock, join }) => {
    const a = await join();
    await setPrice(a, 'rasmalai', 9900);
    await a.cloud.syncNow();
    const b = await makeTill();
    const cloud = createCloud({ till: b.till });
    const { orderId } = await b.as('biller').do('saveBill', { draft: dine('t4', dish('rasmalai')) });
    await rejects(cloud.connect({ url: mock.url, key: 'wrong' }), /refused the key/);
    await rejects(cloud.connect({ url: `${mock.url}1`, key: mock.key }), /could not be reached|project URL/);
    await rejects(cloud.connect({ url: 'http://example.com', key: 'x' }), /must start with https/);
    const service = `x.${Buffer.from('{"role":"service_role"}').toString('base64url')}.y`;
    await rejects(cloud.connect({ url: mock.url, key: service }), /secret service key/);

    const question = await cloud.connect({ url: mock.url, key: mock.key });
    ok(question.needsJoin && question.replaced > 100, JSON.stringify(question));
    equal(await itemPrice(b, 'rasmalai'), 2500);
    await cloud.connect({ url: mock.url, key: mock.key, join: true });
    equal(await itemPrice(b, 'rasmalai'), 9900);
    equal((await b.order(orderId)).bill.total, 2500);
    ok(await b.till.login({ userId: 'usr-owner', pin: OWNER_PIN }));
  });
});

test('a server that used plain numbers cannot join tills that already did', async () => {
  await withCloud(async ({ mock, join }) => {
    const a = await join();
    await a.as('biller').do('saveBill', { draft: dine('t4', dish('rasmalai')) });
    const server = await makeTill({ host: 'server' });
    equal((await server.as('biller').do('saveBill', { draft: dine('t4', dish('rasmalai')) })).billNo, '1');
    const cloud = createCloud({ till: server.till });
    await rejects(cloud.connect({ url: mock.url, key: mock.key, join: true }), /new, empty database/);
  });
});

test('a bill from another till replaces only that till’s own copy', () => {
  const from = (origin) => ({ id: 'o', origin });
  const decide = (local, incoming) => reconcile('orders', local, incoming, { device: 'me', pending: false });
  equal(decide(undefined, from('me')), undefined);
  equal(decide(undefined, from(undefined)), undefined);
  equal(decide(from('me'), from('b')), undefined);
  equal(decide(from('b'), from('c')), undefined);
  ok(decide(from('b'), from('b')));
});

suite('a screen that loses the till');

function fakeTill() {
  const saved = new Map();
  const state = { up: true, seen: [], refuse: null };
  const storage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
  const fetch = async (url, { body }) => {
    if (!state.up) throw new TypeError('Failed to fetch');
    const reply = (status, data) => ({ ok: status < 400, status, json: async () => data });
    if (url.endsWith('/me')) return reply(200, { result: { user: { id: 'u1', name: 'Asha', role: 'waiter' } } });
    const name = url.split('/').pop();
    if (state.refuse === name) return reply(409, { error: { message: 'Not available today.', code: 'REFUSED' } });
    state.seen.push([name, JSON.parse(body)]);
    return reply(200, { result: {} });
  };
  return { state, saved, make: () => createServerClient({ fetch, storage }) };
}

test('kitchen work waits in order, survives a reload and is sent once', async () => {
  const { state, make } = fakeTill();
  const first = make();
  await first.me();
  state.up = false;
  deepEqual(await first.command('sendKot', { draft: 1 }), { queued: true });
  deepEqual(await first.command('sendKot', { draft: 2 }), { queued: true });
  await rejects(first.command('settle', {}), /Nothing was saved/);
  await rejects(first.command('sendKot', { approverPin: '4826' }), /Nothing was saved/);
  await rejects(first.logout(), /still waiting/);
  equal((await first.status()).waiting, 2);

  const second = make();
  state.up = true;
  await second.me();
  await second.command('settle', { orderId: 'x' });
  deepEqual(state.seen.map(([name, body]) => [name, body.args.draft]), [['sendKot', 1], ['sendKot', 2], ['settle', undefined]]);
  equal(new Set(state.seen.map(([, body]) => body.opId)).size, 3);
  equal((await second.status()).waiting, 0);
});

test('waiting work the till refuses is reported, not silently dropped', async () => {
  const { state, make } = fakeTill();
  const client = make();
  const problems = [];
  client.onRejected((problem) => problems.push(problem.message));
  await client.me();
  state.up = false;
  await client.command('sendKot', { draft: 1 });
  state.up = true;
  state.refuse = 'sendKot';
  await client.command('setKotStatus', {});
  deepEqual(problems, ['Not available today.']);
  deepEqual(Object.keys(COMMANDS).includes('setKotStatus'), true);
});
