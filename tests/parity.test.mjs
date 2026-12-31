/**
 * One service through both tills: the real server over HTTP, and the till the
 * browser version runs. Every figure must be the same. Nothing that changes
 * the money is switched off: a parity test that skips the service charge
 * cannot notice when the service charge is wrong.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { suite, test, deepEqual, equal, ok, nextPort } from './kit.mjs';
import { memoryStore, opId } from './helpers.mjs';
import { start } from '../server/app.js';
import { createTill } from '../app/src/shared/till.js';
import { crypto, uid } from '../app/src/net/crypto.js';
import { DEFAULT_SETTINGS } from '../app/src/shared/config.js';

const PIN = '482615';
const owner = { id: 'usr-owner', name: 'Admin', role: 'owner' };

async function browserTill() {
  const till = await createTill({ store: memoryStore(), crypto, uid, host: 'browser' });
  await till.install({ pin: PIN, menu: 'practice' });
  return {
    pin: PIN,
    command: (name, args) => till.execute(name, args, { user: owner, opId: opId() }),
    query: (name, args) => till.query(name, args, { user: owner }),
    stop: async () => {},
  };
}

async function serverTill() {
  const dataDir = mkdtempSync(join(tmpdir(), 'saba-parity-'));
  const server = await start({ port: nextPort(), host: '127.0.0.1', dataDir, menu: 'practice', log() {} });
  const base = `http://127.0.0.1:${server.port}/api/`;
  let cookie = '';
  async function post(path, body) {
    const response = await fetch(base + path, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body),
    });
    if (response.headers.get('set-cookie')) [cookie] = response.headers.get('set-cookie').split(';');
    const data = await response.json();
    if (!response.ok) throw new Error(`${path}: ${data.error.message}`);
    return data.result;
  }
  await post('login', { userId: owner.id, pin: server.firstPin });
  return {
    pin: server.firstPin,
    command: (name, args) => post(`command/${name}`, { args, opId: opId() }),
    query: (name, args) => post(`query/${name}`, { args }),
    async stop() { await server.stop(); rmSync(dataDir, { recursive: true, force: true }); },
  };
}

/** The same evening, on whichever till it is given. */
async function service(till) {
  const figures = {};
  const note = async (label, id) => {
    const { bill, order } = await till.query('order', { id });
    figures[label] = { ...bill, status: order.status, lines: order.lines.map((l) => [l.name, l.qty, l.amountPaise ?? null, Boolean(l.voided)]) };
  };
  await till.command('saveSettings', {
    changes: {
      tariff: {
        taxes: [{ label: 'CGST', bps: 250 }, { label: 'SGST', bps: 250 }],
        taxInclusive: false, taxCharges: true, serviceBps: 1000, roundOff: true,
      },
    },
  });
  await till.command('saveOffer', { offer: { name: 'Two plus one', buyItemId: 'rasmalai', buyQty: 2, getItemId: 'rasmalai', getQty: 1 } });
  const offerId = (await till.query('snapshot')).menu.offers[0].id;

  const pizza = {
    itemId: 'mexican-farm-house', variationId: 'large', qty: 1000,
    addons: [{ groupId: 'pizza-large', optionId: 'extra-cheese', qty: 1 }, { groupId: 'pizza-large', optionId: 'thin-crust', qty: 1 }],
  };
  const { orderId } = await till.command('sendKot', {
    draft: {
      type: 'DINE', tableId: 't4', covers: 3,
      lines: [pizza, { itemId: 'rasmalai', qty: 3000 }, { itemId: 'green-salad', qty: 2000 }, { open: { name: 'Corkage', paise: 33333 }, qty: 1000 }],
    },
  });
  await note('with service charge', orderId);

  const salad = (await till.query('order', { id: orderId })).order.lines.find((l) => l.itemId === 'green-salad');
  await till.command('voidLine', { orderId, lineId: salad.id, qty: 1000, reason: 'Not ordered' });
  await note('after a removal', orderId);
  await till.command('updateOrder', { draft: { id: orderId, offerId, charges: { delivery: 1234, container: 777 } } });
  await note('with an offer and charges', orderId);
  await till.command('updateOrder', {
    reason: 'Anniversary', draft: { id: orderId, discounts: [{ scope: 'pizza', mode: 'PCT', value: 1733, reason: 'Anniversary' }] },
  });
  await note('with a discount a manager approved', orderId);
  await till.command('updateOrder', {
    reason: 'Slow service', draft: { id: orderId, charges: { delivery: 1234, container: 777, noService: true } },
  });
  await note('without service charge', orderId);

  const { childIds } = await till.command('splitBill', { orderId, mode: 'PERCENT', percents: [3333, 6667] });
  for (const [i, id] of childIds.entries()) await note(`part ${i + 1}`, id);
  await till.command('addPayment', { orderId: childIds[0], method: 'OTHER', other: 'Paytm', paise: 10000 });
  await note('after a part payment', childIds[0]);
  const { balance } = (await till.query('order', { id: childIds[0] })).bill;
  figures.change = (await till.command('settle', { orderId: childIds[0], method: 'CASH', customerPaid: balance + 5000, tip: 1000 })).change;
  await till.command('settle', { orderId: childIds[1], method: 'CARD', settlement: 5000, reason: 'Owner’s guest' });
  await note('settled for less', childIds[1]);

  const free = await till.command('saveBill', {
    reason: 'Guest of the house', draft: { type: 'PICKUP', complimentary: true, lines: [{ itemId: 'masala-dosa', qty: 1000 }] },
  });
  await note('complimentary', free.orderId);
  const wrong = await till.command('saveBill', {
    draft: { type: 'PICKUP', lines: [{ itemId: 'veg-burger', qty: 2000 }] }, paid: { method: 'CASH' },
  });
  await till.command('cancelOrder', { orderId: wrong.orderId, reason: 'Wrong bill', approverPin: till.pin });

  for (const name of ['category', 'item', 'variation', 'cover', 'tip']) {
    const { rows, total } = await till.query('report', { name });
    figures[`report ${name}`] = { rows: rows.map((r) => ({ ...r, name: name === 'cover' ? 'day' : r.name })), total };
  }
  figures['report sales'] = (await till.query('report', { name: 'sales' })).total;
  figures.day = (await till.query('dayPreview')).totals;
  return figures;
}

suite('both tills');

test('one whole service comes to the same figures on the server and in the browser', async () => {
  const [server, browser] = [await serverTill(), await browserTill()];
  try {
    const [a, b] = [await service(server), await service(browser)];
    // Prove that this service really covers what it claims to.
    equal(a['with service charge'].service, Math.round((78900 + 7500 + 14000 + 33333) / 10));
    ok(a['with service charge'].tax > 0 && a['with an offer and charges'].offer === 2500);
    equal(a['with a discount a manager approved'].discount, Math.round(78900 * 0.1733));
    equal(a['without service charge'].service, 0);
    ok(a['settled for less'].waived > 0 && a.complimentary.complimentaryValue === 10000);
    equal(a['part 1'].total + a['part 2'].total, a['without service charge'].total);
    equal(a.change, 4000);
    deepEqual(a, b);
  } finally {
    await server.stop();
  }
});

test('the comparison fails when one till uses a different service charge', async () => {
  const [one, two] = [await browserTill(), await browserTill()];
  const real = two.command;
  two.command = (name, args) => {
    const changed = structuredClone(args);
    if (name === 'saveSettings') changed.changes.tariff.serviceBps = 1100;
    return real(name, changed);
  };
  const [a, b] = [await service(one), await service(two)];
  let caught = null;
  try { deepEqual(a, b); } catch (error) { caught = error; }
  ok(caught, 'a wrong service charge went unnoticed');
  ok(/service/.test(caught.message), caught.message);
  equal(DEFAULT_SETTINGS.tariff.serviceBps, 0);
});
