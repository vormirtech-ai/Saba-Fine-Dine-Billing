import { suite, test, equal, deepEqual, ok, rejects, throws, nextPort } from './kit.mjs';
import { memoryStore, uid, opId, dish, dine } from './helpers.mjs';
import { startMock } from './mock-postgrest.mjs';
import { createTill } from '../app/src/shared/till.js';
import { createCloud, reconcile } from '../app/src/shared/sync.js';
import { sharedLogins } from '../app/src/net/client.js';
import { loginEmail } from '../app/src/shared/accounts.js';
import { allowed } from '../app/src/shared/config.js';
import { Refusal } from '../app/src/shared/unit.js';
import { crypto } from '../server/crypto.js';

suite('shared logins');

// The browser keeps the sign-in token here; Node has none.
const saved = new Map();
globalThis.localStorage ||= {
  getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, String(value)), removeItem: (key) => saved.delete(key),
};

/** One phone with the site open: its own till in memory, signing in through the mock. */
async function phone(mock) {
  const clock = { at: Date.now() };
  const store = memoryStore();
  const till = await createTill({ store, crypto, uid, host: 'browser', now: () => clock.at });
  const cloud = createCloud({ till });
  let me = null;
  const needs = async (ability) => {
    if (!allowed(me, ability)) throw new Refusal('Only the Admin can do that.', { code: 'FORBIDDEN' });
    return me;
  };
  const execute = (name, args) => { clock.at += 1000; return till.execute(name, args, { user: me, opId: opId() }); };
  const accounts = await sharedLogins({ till, cloud, url: mock.url, key: mock.key, needs, execute });
  return {
    till, cloud, accounts, clock, do: execute,
    ask: (name, args = {}) => till.query(name, args, { user: me }),
    get me() { return me; },
    signIn: async (login, password) => { me = await accounts.signIn(login, password); return me; },
    setUp: async (values) => { me = await accounts.setUp(values); return me; },
  };
}

async function restaurant() {
  const mock = await startMock({ port: nextPort(), auth: true });
  const admin = await phone(mock);
  await admin.setUp({ code: mock.state.code, name: 'Asha', login: 'Admin', password: 'admin-pass' });
  await admin.accounts.addLogin({ name: 'Ravi', login: 'ravi', role: 'captain', password: 'ravi-pass' });
  return { mock, admin };
}

test('a login ID is one name whatever its case, and odd ones are refused', () => {
  equal(loginEmail(' Ravi '), 'ravi@staff.saba-pos.app');
  equal(loginEmail('Owner@Example.com'), 'owner@example.com');
  throws(() => loginEmail('r'), /2 to 31 letters/);
  throws(() => loginEmail('ravi kumar'), /2 to 31 letters/);
});

test('the restaurant is set up once, only with the setup code, and becomes the Admin\u2019s', async () => {
  const mock = await startMock({ port: nextPort(), auth: true });
  try {
    const first = await phone(mock);
    equal(await first.accounts.isStarted(), false);
    await rejects(first.setUp({ code: 'WRONG', name: 'Asha', login: 'admin', password: 'admin-pass' }), /setup code is not right/);
    const me = await first.setUp({ code: mock.state.code.toLowerCase(), name: 'Asha', login: 'admin2', password: 'admin-pass' });
    deepEqual([me.name, me.role], ['Asha', 'owner']);
    equal(await first.accounts.isStarted(), true);
    // Its menu became the restaurant's.
    equal([...mock.rows.values()].filter((row) => row.kind === 'items').length, 248);

    const second = await phone(mock);
    await rejects(second.setUp({ code: mock.state.code, name: 'Mallory', login: 'mallory', password: 'mallory-pass' }), /already set up/);
    await rejects(second.signIn('mallory', 'mallory-pass'), /not on the staff list/);
    equal(second.till.installed(), false, 'a stranger got nothing onto the phone');
  } finally { await mock.stop(); }
});

test('the captain signs in on another phone and gets the same restaurant, with the role the Admin gave', async () => {
  const { mock, admin } = await restaurant();
  try {
    const captain = await phone(mock);
    await rejects(captain.signIn('ravi', 'wrong-pass'), /login ID or password is not right/);
    const me = await captain.signIn('Ravi', 'ravi-pass');
    deepEqual([me.name, me.role], ['Ravi', 'captain']);
    equal((await captain.ask('snapshot')).menu.items.length, 248);
    equal(captain.till.accounts(), true);
    // A role sent by another device as a record never counts.
    equal(captain.till.internal.records.get('users', 'usr-owner').role, 'waiter');
    await rejects(captain.accounts.logins(), /Only the Admin/);
  } finally { await mock.stop(); }
});

test('the captain\u2019s order is billed on one phone and settled by the Admin on another', async () => {
  const { mock, admin } = await restaurant();
  try {
    const captain = await phone(mock);
    await captain.signIn('ravi', 'ravi-pass');
    const { orderId } = await captain.do('sendKot', { draft: dine('t3', dish('butter-naan', 2000)) });
    await captain.cloud.syncNow();

    // The Admin sees it on the table and adds to it.
    await admin.do('sendKot', { draft: { id: orderId, lines: [dish('dal-tadka')] } });
    await admin.cloud.syncNow();
    await captain.cloud.syncNow();
    const { order } = await captain.ask('order', { id: orderId });
    deepEqual(order.lines.map((line) => line.name), ['Butter Naan', 'Dal Tadka']);

    await captain.do('saveBill', { draft: { id: orderId } });
    await rejects(captain.do('settle', { orderId, method: 'CASH', customerPaid: 100000 }), /role cannot do that/i);
    await captain.cloud.syncNow();
    const settled = await admin.do('settle', { orderId, method: 'CASH', customerPaid: 100000 });
    ok(settled.change > 0);
    await admin.cloud.syncNow();
    await captain.cloud.syncNow();
    equal((await captain.ask('order', { id: orderId })).order.status, 'SETTLED');
    equal(mock.rows.get(`orders::${orderId}`).payload.status, 'SETTLED');
  } finally { await mock.stop(); }
});

test('an older copy of an order never replaces a newer one', async () => {
  const shared = { device: 'a', shared: true };
  equal(reconcile('orders', { id: 'o', rev: 5 }, { id: 'o', rev: 4 }, { ...shared, pending: false }), undefined);
  equal(reconcile('orders', { id: 'o', rev: 5 }, { id: 'o', rev: 6 }, { ...shared, pending: true }), undefined);
  deepEqual(reconcile('orders', { id: 'o', rev: 5, origin: 'a' }, { id: 'o', rev: 6, origin: 'a' }, { ...shared, pending: false }), { id: 'o', rev: 6, origin: 'a' });

  const mock = await startMock({ port: nextPort(), auth: true });
  try {
    mock.state.put({ kind: 'orders', ref: 'o', payload: { id: 'o', rev: 6, who: 'b' } });
    mock.state.put({ kind: 'orders', ref: 'o', payload: { id: 'o', rev: 6, who: 'a' } });
    equal(mock.rows.get('orders::o').payload.who, 'b');
  } finally { await mock.stop(); }
});

test('a login the Admin switches off stops working on every phone', async () => {
  const { mock, admin } = await restaurant();
  try {
    const captain = await phone(mock);
    await captain.signIn('ravi', 'ravi-pass');
    const token = globalThis.localStorage.getItem('saba-billing-3e7a.session');
    ok(await captain.till.userFor(token));

    const ravi = (await admin.accounts.logins()).find((row) => row.login === 'ravi');
    await admin.accounts.updateLogin(ravi, { name: 'Ravi', role: 'captain', active: false });
    captain.clock.at += 61_000; // it asks again once a minute
    await captain.cloud.syncNow();
    equal(await captain.till.userFor(token), null);
    equal((await captain.cloud.status()).state, 'error');
    await rejects(captain.signIn('ravi', 'ravi-pass'), /not on the staff list, or has been switched off/);

    // And the Admin can never be left without an Admin.
    const asha = (await admin.accounts.logins()).find((row) => row.role === 'owner');
    await rejects(admin.accounts.updateLogin(asha, { name: 'Asha', role: 'manager', active: true }), /active Admin is needed/);
  } finally { await mock.stop(); }
});

test('a new password from the Admin works, and the sign-in is renewed before it runs out', async () => {
  const { mock, admin } = await restaurant();
  try {
    const ravi = (await admin.accounts.logins()).find((row) => row.login === 'ravi');
    await admin.accounts.setPassword(ravi, 'fresh-pass');
    const captain = await phone(mock);
    await rejects(captain.signIn('ravi', 'ravi-pass'), /not right/);
    mock.state.expiresIn = 60;
    await captain.signIn('ravi', 'fresh-pass');
    const before = captain.till.internal.records.get('device', 'sync').session.access;
    await captain.cloud.syncNow();
    const after = captain.till.internal.records.get('device', 'sync').session.access;
    ok(after !== before, 'the token was renewed');
    equal((await captain.cloud.status()).state, 'shared');
  } finally { await mock.stop(); }
});
