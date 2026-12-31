import { suite, test, equal, deepEqual, ok, rejects } from './kit.mjs';
import { makeTill, dish, dine, opId, MANAGER_PIN, OWNER_PIN } from './helpers.mjs';
import { weakPin } from '../app/src/shared/till.js';
import { businessDay } from '../app/src/shared/day.js';
import { sum } from '../app/src/shared/money.js';

const code = (wanted) => (error) => error.code === wanted;
const auditOf = async (t, kind) => (await t.as('owner').ask('audit')).filter((entry) => entry.kind === kind);

suite('a table, start to finish');

test('a new till starts with the Saba Fine Dine menu, sizes, choices and all', async () => {
  const t = await makeTill({ menu: 'restaurant' });
  const { menu } = await t.as('owner').ask('snapshot');
  equal(menu.items.length, 248);
  deepEqual(menu.groups.map((g) => g.name), ['Drinks, Soups & Sides', 'Vegetarian Starters', 'Non-Vegetarian Starters',
    'Vegetarian Main Course', 'Chicken Main Course', 'Mutton, Egg & Seafood', 'Rice, Noodles & Desserts']);
  equal(menu.items.some((i) => /pizza|burger/i.test(i.name)), false);
  const item = (id) => menu.items.find((i) => i.id === id);
  deepEqual(item('chicken-kadai').variations.map((v) => [v.name, v.pricePaise]), [['4 Pcs', 34900], ['6 Pcs', 44900], ['12 Pcs', 79900]]);
  equal(item('paneer-tikka').pricePaise, 29900);
  equal(item('egg-curry').diet, 'EGG');

  const { orderId } = await t.as('owner').do('saveBill', { draft: dine('t3',
    dish('butter-chicken', 1000, { variationId: '6-pcs', addons: [{ groupId: 'bone-or-boneless', optionId: 'boneless', qty: 1 }] }),
    dish('chicken-dum-biryani', 1000, { variationId: 'full', pricePaise: 32000 }),
    dish('butter-naan', 2000)) });
  const { order, bill } = await t.order(orderId);
  deepEqual(order.lines.map((l) => [l.name, l.variation, l.unitPaise]),
    [['Butter Chicken', '6 Pcs', 44900], ['Chicken Dum Biryani', 'Full', 32000], ['Butter Naan', '', 6000]]);
  equal(bill.total, 44900 + 32000 + 12000);
  await rejects(t.as('owner').do('sendKot', { draft: dine('t4', dish('butter-chicken', 1000, { variationId: '4-pcs' })) }), /Bone or Boneless/i);
});

test('a second KOT sends only the new dishes and adds to the table', async () => {
  const t = await makeTill();
  const biller = t.as('biller');
  const one = await biller.do('sendKot', { draft: dine('t4', dish('rasmalai'), dish('veg-burger')) });
  const two = await biller.do('sendKot', { draft: { id: one.orderId, lines: [dish('green-salad')] } });
  deepEqual([one.kotNo, two.kotNo], [1, 2]);
  const { order, bill } = await t.order(one.orderId);
  deepEqual(order.kots.map((kot) => kot.lines.map((line) => line.name)), [['Rasmalai', 'Veg Burger'], ['Green Salad']]);
  equal(bill.total, 17500);

  await biller.do('saveBill', { draft: { id: order.id }, print: true });
  let table = (await biller.ask('snapshot')).orders.find((o) => o.tableId === 't4');
  deepEqual([table.status, table.printCount], ['BILLED', 1]);
  equal((await t.as('owner').do('settle', { orderId: order.id, method: 'CASH', customerPaid: 50000 })).change, 32500);
  table = (await biller.ask('snapshot')).orders.find((o) => o.tableId === 't4');
  equal(table, undefined);
});

test('two captains opening one blank table share its order instead of making two', async () => {
  const t = await makeTill();
  const [a, b] = await Promise.all([
    t.as('waiter').do('sendKot', { draft: dine('t4', dish('rasmalai')) }),
    t.as('biller').do('sendKot', { draft: dine('t4', dish('veg-burger')) }),
  ]);
  equal(a.orderId, b.orderId);
  equal((await t.order(a.orderId)).bill.total, 10500);
});

test('a double click or a resend after a dropped connection happens once', async () => {
  const t = await makeTill();
  const request = { user: t.people.biller, opId: opId() };
  const args = { draft: dine('t4', dish('rasmalai')) };
  const answers = await Promise.all([1, 2, 3].map(() => t.till.execute('sendKot', structuredClone(args), request)));
  equal(new Set(answers.map((answer) => JSON.stringify(answer))).size, 1);
  equal((await t.order(answers[0].orderId)).order.kots.length, 1);
});

test('if saving fails, neither the bill nor its number is used', async () => {
  const t = await makeTill();
  const args = { draft: { type: 'PICKUP', lines: [dish('rasmalai')] } };
  t.store.failNext = true;
  await rejects(t.till.execute('saveBill', args, { user: t.people.biller, opId: opId() }), /disk full/);
  equal((await t.as('biller').ask('orders', { tab: 'CURRENT' })).rows.length, 0);
  const saved = await t.as('biller').do('saveBill', args);
  ok(saved.billNo.startsWith('1-'), saved.billNo);
});

test('a stale screen cannot overwrite a newer change', async () => {
  const t = await makeTill();
  const { orderId, rev } = await t.as('biller').do('sendKot', { draft: dine('t4', dish('rasmalai')) });
  await t.as('biller').do('updateOrder', { draft: { id: orderId, covers: 4 }, rev });
  await rejects(t.as('biller').do('updateOrder', { draft: { id: orderId, covers: 2 }, rev }), code('STALE'));
});

suite('the menu decides the price');

test('a price sent by a screen is ignored', async () => {
  const t = await makeTill();
  const line = dish('rasmalai', 1000, { unitPaise: 1, pricePaise: 1, amountPaise: 1 });
  const { orderId } = await t.as('waiter').do('sendKot', { draft: dine('t4', line) });
  equal((await t.order(orderId)).bill.total, 2500);
});

test('pizza add-ons follow the size, with exact minimums and maximums', async () => {
  const t = await makeTill();
  const add = (groupId, ...options) => options.map((optionId) => ({ groupId, optionId, qty: 1 }));
  const send = (line) => t.as('biller').do('sendKot', { draft: dine('t4', line) });
  const built = (toppings, cheese, more) => dish('choose-four-toppings', 1000, {
    variationId: 'medium',
    addons: [...add('pizza-choices', ...toppings), ...add('pizza-cheese', ...cheese), ...add('pizza-medium', ...more)],
  });
  const four = ['tomato', 'capsicum', 'mushroom', 'jalapeno'];
  await rejects(send(built(four.slice(1), ['cheddar'], [])), /min 4 addon\(s\) from group Choose Your Pizza Choices/);
  await rejects(send(built([...four, 'onion'], ['cheddar'], [])), /max 4 addon/);
  await rejects(send(built(four, [], [])), /min 1 addon\(s\) from group Choose Your Pizza Cheese/);
  await rejects(send(dish('mexican-farm-house')), /Choose a variation/);
  await rejects(
    send(dish('mexican-farm-house', 1000, { variationId: 'large', addons: add('pizza-small', 'extra-cheese') })),
    /does not go with this dish/,
  );
  const { orderId } = await send(built(four, ['cheddar'], ['pan-base', 'extra-toppings']));
  equal((await t.order(orderId)).bill.total, 35900);
  await t.as('biller').do('sendKot', {
    draft: {
      id: orderId,
      lines: [dish('mexican-farm-house', 1000, {
        variationId: 'large', addons: add('pizza-large', 'extra-cheese', 'thin-crust'),
      })],
    },
  });
  equal((await t.order(orderId)).bill.total, 35900 + 78900);
});

test('open items and ask-price dishes need a name and a real price', async () => {
  const t = await makeTill();
  const send = (line) => t.as('biller').do('sendKot', { draft: dine('t7', line) });
  await rejects(send({ open: { name: '', paise: 50000 } }), /Enter a name/);
  await rejects(send(dish('water-bottle')), /Check the price/);
  const { orderId } = await send({ open: { name: 'Decoration', paise: 50000 } });
  await t.as('biller').do('sendKot', { draft: { id: orderId, lines: [dish('water-bottle', 1000, { pricePaise: 2000 })] } });
  equal((await t.order(orderId)).bill.total, 52000);
});

suite('money leaving a bill');

test('removing a sent dish needs a reason and a manager, and leaves the docket alone', async () => {
  const t = await makeTill();
  const { orderId } = await t.as('biller').do('sendKot', { draft: dine('t4', dish('green-salad', 2000), dish('rasmalai')) });
  const { order } = await t.order(orderId);
  const args = { orderId, lineId: order.lines[0].id, qty: 1000 };
  await rejects(t.as('biller').do('voidLine', { ...args, reason: 'Not ordered' }), code('NEEDS_APPROVAL'));
  await rejects(t.as('manager').do('voidLine', args), (error) => error.needsReason === true);
  await rejects(t.as('biller').do('voidLine', { ...args, reason: 'x', approverPin: '9999' }), code('BAD_PIN'));
  await t.as('biller').do('voidLine', { ...args, reason: 'Not ordered', approverPin: MANAGER_PIN });
  const after = await t.order(orderId);
  equal(after.bill.total, 9500);
  deepEqual(after.order.kots[0].lines.map((l) => [l.qty, l.cancelled]), [[2000, 1000], [1000, 0]]);
  const [entry] = await auditOf(t, 'VOID');
  deepEqual([entry.by, entry.approvedBy, entry.reason, entry.paise], ['biller', 'manager', 'Not ordered', 7000]);
});

test('removing a payment needs a manager and a reason, and puts a due back', async () => {
  const t = await makeTill();
  const draft = { ...dine('t6', dish('rasmalai')), payMode: 'DUE', customer: { phone: '9000000001', name: 'Asha' } };
  const { orderId } = await t.as('owner').do('saveBill', { draft });
  const { order } = await t.order(orderId);
  const args = { orderId, paymentId: order.payments[0].id };
  await rejects(t.as('biller').do('removePayment', { ...args, reason: 'Mistake' }), code('NEEDS_APPROVAL'));
  await t.as('biller').do('removePayment', { ...args, reason: 'Mistake', approverPin: OWNER_PIN });
  equal((await t.order(orderId)).order.status, 'BILLED');
  equal((await t.as('biller').ask('customer', { id: 'cus-9000000001' })).customer.due, 0);
  const [entry] = await auditOf(t, 'PAYMENT_REMOVED');
  deepEqual([entry.paise, entry.reason, entry.approvedBy], [2500, 'Mistake', 'Admin']);
});

test('a bill with money on it cannot be split, repriced or lose a dish', async () => {
  const t = await makeTill();
  const biller = t.as('biller');
  const { orderId } = await biller.do('saveBill', { draft: dine('t16', dish('rasmalai'), dish('veg-burger')) });
  await t.as('owner').do('addPayment', { orderId, method: 'OTHER', other: 'Paytm', paise: 1000 });
  const { order } = await t.order(orderId);
  const owner = t.as('owner');
  await rejects(owner.do('splitBill', { orderId, mode: 'PORTION', ways: 2 }), /cannot be split/);
  await rejects(owner.do('voidLine', { orderId, lineId: order.lines[0].id, reason: 'x' }), /Remove the payment first/);
  await rejects(owner.do('updateOrder', {
    draft: { id: orderId, discounts: [{ scope: 'ALL', mode: 'PCT', value: 500, reason: 'x' }] }, reason: 'x',
  }), /Remove the payment first/);
});

test('an unknown payment name is refused, and so is paying too much', async () => {
  const t = await makeTill();
  const biller = t.as('biller');
  const { orderId } = await biller.do('saveBill', { draft: dine('t16', dish('special-shahi-paneer', 1000, { variationId: 'half' }), dish('green-salad'), { open: { name: 'Extra', paise: 4500 } }) });
  const pay = (args) => t.as('owner').do('addPayment', { orderId, ...args });
  await rejects(pay({ method: 'OTHER', other: 'My Pocket', paise: 100 }), /listed payment types/);
  await rejects(pay({ method: 'BITCOIN', paise: 100 }), /listed payment types/);
  await rejects(pay({ method: 'CARD', paise: 25501 }), /Only 255.00 is left/);
  await rejects(pay({ method: 'CARD', paise: -5 }), /Check the payment amount/);
  await pay({ method: 'OTHER', other: 'Paytm', paise: 15500 });
  equal((await t.order(orderId)).bill.balance, 10000);
  await t.as('owner').do('settle', { orderId, method: 'CASH' });
  deepEqual((await t.order(orderId)).order.payments.map((p) => [p.method, p.paise]), [['OTHER', 15500], ['CASH', 10000]]);
  equal((await auditOf(t, 'PAYMENT')).length, 2);
});

test('only the Admin takes payment: captain, biller and manager can raise a bill but not settle it', async () => {
  const t = await makeTill();
  for (const role of ['captain', 'biller', 'manager']) {
    const staff = t.as(role);
    const { orderId } = await staff.do('saveBill', { draft: dine('t5', dish('veg-burger')) });
    await rejects(staff.do('settle', { orderId, method: 'CASH' }), code('FORBIDDEN'));
    await rejects(staff.do('addPayment', { orderId, method: 'CARD', paise: 1000 }), code('FORBIDDEN'));
    await rejects(staff.do('saveBill', { draft: { type: 'PICKUP', lines: [dish('rasmalai')] }, paid: { method: 'CASH' } }), code('FORBIDDEN'));
    await rejects(staff.do('saveBill', {
      draft: { type: 'PICKUP', payMode: 'DUE', customer: { phone: '9000000007', name: 'Dev' }, lines: [dish('rasmalai')] },
    }), code('FORBIDDEN'));
    await t.as('owner').do('settle', { orderId, method: 'CASH' });
    equal((await t.order(orderId)).order.status, 'SETTLED');
  }
});

test('settling for less records the difference and who agreed to it', async () => {
  const t = await makeTill();
  const { orderId } = await t.as('biller').do('saveBill', { draft: dine('t5', dish('strawberry-mojito'), dish('veg-burger')) });
  const args = { orderId, method: 'CASH', settlement: 15000 };
  await rejects(t.as('biller').do('settle', args), code('FORBIDDEN'));
  await rejects(t.as('owner').do('settle', args), (error) => error.needsReason === true);
  await t.as('owner').do('settle', { ...args, reason: 'Regular guest' });
  const { order, bill } = await t.order(orderId);
  deepEqual([bill.total, bill.paid, bill.waived, bill.balance, order.status], [15500, 15000, 500, 0, 'SETTLED']);
  equal((await auditOf(t, 'WAIVER'))[0].paise, 500);
});

test('a tip is kept apart from the sale', async () => {
  const t = await makeTill();
  const { orderId } = await t.as('biller').do('saveBill', { draft: dine('t5', dish('veg-burger')) });
  await rejects(t.as('owner').do('settle', { orderId, method: 'CASH', customerPaid: 8500, tip: 1000 }), /5.00 to pay/);
  const { change } = await t.as('owner').do('settle', { orderId, method: 'CASH', customerPaid: 10000, tip: 1000 });
  equal(change, 1000);
  const { bill } = await t.order(orderId);
  deepEqual([bill.total, bill.paid, bill.balance], [8000, 8000, 0]);
  const { total } = await t.as('owner').ask('report', { name: 'sales' });
  deepEqual([total.total, total.paid, total.balance], [8000, 8000, 0]);
  equal((await t.as('owner').ask('dayPreview')).totals.expected, 9000);
});

test('a discount over the limit needs a manager, even one that grew over it later', async () => {
  const t = await makeTill();
  const off = (value, mode = 'FIXED') => [{ scope: 'ALL', mode, value, reason: 'Festival' }];
  const { orderId } = await t.as('biller').do('sendKot', {
    draft: { ...dine('t4', dish('paneer-wrap'), dish('chilli-mushroom')), discounts: off(2500) },
  });
  const lineId = (await t.order(orderId)).order.lines[1].id;
  await t.as('manager').do('voidLine', { orderId, lineId, reason: 'Not ordered' });
  equal((await auditOf(t, 'DISCOUNT')).length, 1);
  await rejects(
    t.as('biller').do('saveBill', { draft: { ...dine('t5', dish('rasmalai')), discounts: off(1500, 'PCT') } }),
    (error) => error.ability === 'discount',
  );
});

test('removing the service charge or making an order free needs a manager', async () => {
  const t = await makeTill();
  await t.as('owner').do('saveSettings', { changes: { tariff: { taxes: [], serviceBps: 1000, roundOff: true } } });
  const { orderId } = await t.as('biller').do('sendKot', { draft: dine('t4', dish('paneer-wrap')) });
  const change = (role, draft, more) => t.as(role).do('updateOrder', { draft: { id: orderId, ...draft }, ...more });
  await rejects(change('biller', { charges: { noService: true } }), code('NEEDS_APPROVAL'));
  await rejects(change('biller', { complimentary: true }), code('NEEDS_APPROVAL'));
  await change('manager', { charges: { noService: true } }, { reason: 'Slow service' });
  deepEqual([(await auditOf(t, 'SERVICE_CHARGE'))[0].paise, (await t.order(orderId)).bill.total], [1000, 10000]);
});

suite('customers');

test('a due needs a phone, and is never added twice', async () => {
  const t = await makeTill();
  const owner = t.as('owner');
  const due = (paise, customer) => ({
    type: 'PICKUP', payMode: 'DUE', customer, lines: [{ open: { name: 'Meal', paise } }],
  });
  await rejects(owner.do('saveBill', { draft: due(114100) }), /Customer phone is mandatory/);
  const guest = { phone: '90000 00002', name: 'Ravi' };
  await owner.do('saveBill', { draft: due(114100, guest) });
  const request = { user: t.people.owner, opId: opId() };
  const again = { draft: due(16200, guest) };
  await t.till.execute('saveBill', structuredClone(again), request);
  await t.till.execute('saveBill', structuredClone(again), request);
  const balance = async () => (await owner.ask('customer', { id: 'cus-9000000002' })).customer.due;
  equal(await balance(), 130300);
  await rejects(owner.do('collectDue', { customerId: 'cus-9000000002', paise: 130301, method: 'CASH' }), /only owes 1303.00/);
  await owner.do('collectDue', { customerId: 'cus-9000000002', paise: 30300, method: 'CASH' });
  equal(await balance(), 100000);
});

test('a tagged customer gets their discount, which replaces a manual one', async () => {
  const t = await makeTill();
  const owner = t.as('owner');
  await owner.do('saveDiscount', { discount: { name: 'School', kind: 'TAG', tag: 'School', mode: 'PCT', value: 2000 } });
  await owner.do('saveCustomer', { customer: { phone: '9000000003', name: 'Sunil', tags: ['School', 'Made up'] } });
  const { orderId } = await owner.do('sendKot', { draft: dine('t14', { open: { name: 'Meal', paise: 35250 } }) });
  const total = async (draft) => {
    await owner.do('updateOrder', { draft: { id: orderId, ...draft }, reason: 'Test' });
    return (await t.order(orderId)).bill.total;
  };
  equal(await total({ discounts: [{ scope: 'ALL', mode: 'PCT', value: 1500, reason: 'Friend' }] }), 30000);
  equal(await total({ customer: { phone: '9000000003' } }), 28200);
  equal(await total({ customer: null }), 35300);
  await rejects(total({ coupon: 'NOPE' }), /Relevant discount not found/);
});

suite('splitting a bill');

test('every part must be settled before the table is free, and is counted once', async () => {
  const t = await makeTill();
  const biller = t.as('biller');
  const { orderId } = await biller.do('sendKot', {
    draft: { ...dine('t14', dish('masala-dosa'), dish('manchow-soup', 7000), { open: { name: 'Party', paise: 286500 } }), covers: 4 },
  });
  const { childIds } = await biller.do('splitBill', { orderId, mode: 'PORTION', ways: 10 });
  const parts = await Promise.all(childIds.map((id) => t.order(id)));
  equal(sum(parts.map((part) => part.bill.total)), 352500);
  equal(new Set(parts.map((part) => part.order.bill.text)).size, 10);
  deepEqual(parts[0].order.lines.map((line) => line.qty), [100, 700, 100]);
  const onTable = async () => (await biller.ask('snapshot')).orders.filter((o) => o.tableId === 't14').length;
  for (const [i, id] of childIds.entries()) {
    equal(await onTable(), 10 - i);
    await t.as('owner').do('settle', { orderId: id, method: 'CASH' });
  }
  equal(await onTable(), 0);
  const report = async (name) => (await t.as('owner').ask('report', { name })).total;
  equal((await report('cover')).covers, 4);
  deepEqual([(await report('sales')).total, (await report('item')).gross], [352500, 352500]);
  equal((await t.as('owner').ask('dayPreview')).totals.expected, 352500);
});

test('percentages must make 100, and no dish may be lost or doubled', async () => {
  const t = await makeTill();
  const { orderId } = await t.as('biller').do('sendKot', { draft: dine('t14', dish('masala-dosa', 2000), dish('rasmalai')) });
  const split = (args) => t.as('biller').do('splitBill', { orderId, ...args });
  const [dosa, sweet] = (await t.order(orderId)).order.lines.map((line) => line.id);
  await rejects(split({ mode: 'PERCENT', percents: [8000, 1999] }), /add up to 100/);
  await rejects(split({ mode: 'ITEM', parts: [{ [dosa]: 2000 }, { [dosa]: 1000, [sweet]: 1000 }] }), /exactly one part/);
  await rejects(split({ mode: 'ITEM', parts: [{ [dosa]: 2000, [sweet]: 1000 }, {}] }), /needs at least one dish/);
  const { childIds } = await split({ mode: 'ITEM', parts: [{ [dosa]: 1000 }, { [dosa]: 1000, [sweet]: 1000 }] });
  deepEqual(await Promise.all(childIds.map(async (id) => (await t.order(id)).bill.total)), [10000, 12500]);
});

test('an approved discount that rounds awkwardly still splits without asking again', async () => {
  const t = await makeTill();
  await t.as('owner').do('saveSettings', { changes: { discountApprovalBps: 1000 } });
  const { orderId } = await t.as('biller').do('sendKot', {
    draft: {
      ...dine('t14', { open: { name: 'Meal', paise: 100 } }),
      discounts: [{ scope: 'ALL', mode: 'FIXED', value: 10, reason: 'Small' }],
    },
  });
  const { childIds } = await t.as('biller').do('splitBill', { orderId, mode: 'PORTION', ways: 3 });
  equal(childIds.length, 3);
});

suite('kitchen, moves and cancelling');

test('notes and the order comment reach the kitchen, which can mark food ready', async () => {
  const t = await makeTill();
  const { orderId, kotNo } = await t.as('waiter').do('sendKot', {
    draft: { ...dine('t14', dish('tandoori-pasta', 1000, { note: 'Spicy' })), comment: 'Serve\u001b@ together' },
  });
  const kitchen = t.as('kitchen');
  const [kot] = await kitchen.ask('kots');
  deepEqual([kot.lines[0].note, kot.comment, kot.no], ['Spicy', 'Serve @ together', kotNo]);
  t.clock.at += 21 * 60000;
  equal((await kitchen.ask('kots'))[0].late, true);
  await kitchen.do('setKotStatus', { orderId, kotId: kot.id, status: 'READY' });
  equal((await kitchen.ask('kots'))[0].status, 'READY');
  await rejects(kitchen.do('markReady', { number: kotNo, kind: 'KOT' }), /Nothing is being cooked/);
  equal((await kitchen.ask('snapshot')).menu, null);
  equal((await kitchen.ask('order', { id: orderId })).bill, null);
});

test('moving a dish moves its money but not its docket, and never onto a printed bill', async () => {
  const t = await makeTill();
  const manager = t.as('manager');
  const four = await manager.do('sendKot', { draft: dine('t4', dish('rasmalai'), dish('veg-burger')) });
  const six = await manager.do('sendKot', { draft: dine('t6', dish('green-salad')) });
  const burger = (await t.order(four.orderId)).order.lines[1].id;
  const move = (role, more) => t.as(role).do('moveItems', { orderId: four.orderId, lineIds: [burger], toTableId: 't6', ...more });
  await rejects(move('waiter', { reason: 'Wrong table' }), code('NEEDS_APPROVAL'));
  await move('manager', { reason: 'Wrong table' });
  deepEqual([(await t.order(four.orderId)).bill.total, (await t.order(six.orderId)).bill.total], [2500, 15000]);
  equal((await t.order(four.orderId)).order.kots[0].lines.length, 2);
  equal((await t.order(six.orderId)).order.lines[1].movedFrom.table, '4');
  await manager.do('saveBill', { draft: { id: six.orderId }, print: true });
  const sweet = (await t.order(four.orderId)).order.lines[0].id;
  await rejects(move('manager', { lineIds: [sweet], reason: 'x' }), /already been raised/);
});

test('cancelling needs a password and a reason, keeps the bill and reverses it once', async () => {
  const t = await makeTill();
  const owner = t.as('owner');
  const { id: materialId } = await owner.do('saveMaterial', { material: { name: 'Milk', unit: 'L' } });
  await owner.do('saveRecipe', { recipeId: 'rasmalai:', parts: [{ materialId, qty: 200 }] });
  const stock = async () => (await owner.ask('stock')).materials[0].qty;
  const customer = { phone: '9000000004', name: 'Meera' };
  await owner.do('saveCustomer', { customer });
  await owner.do('walletEntry', { customerId: 'cus-9000000004', type: 'TOPUP', paise: 50000, method: 'CASH' });
  const { orderId } = await owner.do('saveBill', {
    draft: { type: 'PICKUP', customer, lines: [dish('rasmalai', 8000)] }, paid: { method: 'WALLET' },
  });
  const card = async () => {
    const { customer: c } = await owner.ask('customer', { id: 'cus-9000000004' });
    return [c.wallet, c.points];
  };
  deepEqual([await card(), await stock()], [[30000, 2], -1600]);

  await rejects(owner.do('cancelOrder', { orderId, reason: 'Wrong bill' }), code('NEEDS_APPROVAL'));
  await rejects(owner.do('cancelOrder', { orderId, approverPin: OWNER_PIN }), /cancel reason/);
  await owner.do('cancelOrder', { orderId, reason: 'Wrong bill', approverPin: OWNER_PIN });
  deepEqual([await card(), await stock()], [[50000, 0], 0]);
  await rejects(owner.do('cancelOrder', { orderId, reason: 'Again', approverPin: OWNER_PIN }), /was cancelled/);

  const [row] = (await owner.ask('orders', { tab: 'CURRENT' })).rows;
  deepEqual([row.status, row.canCancel], ['CANCELLED', false]);
  equal((await owner.ask('report', { name: 'sales' })).rows.length, 0);
});

suite('closing the day');

test('expected cash counts every way cash moves, and a closed day is locked', async () => {
  const t = await makeTill();
  const biller = t.as('biller');
  const { orderId } = await t.as('owner').do('saveBill', {
    draft: { type: 'PICKUP', lines: [dish('veg-burger')] }, paid: { method: 'CASH', tip: 500 },
  });
  await t.as('owner').do('saveBill', { draft: { type: 'PICKUP', lines: [dish('rasmalai')] }, paid: { method: 'CARD' } });
  await biller.do('addCash', { type: 'TOPUP', paise: 10000, reason: 'Change' });
  await biller.do('addCash', { type: 'EXPENSE', category: 'Gas', paise: 3000, reason: 'Cylinder' });
  await biller.do('addCash', { type: 'WITHDRAWAL', paise: 2000, reason: 'Bank' });
  await rejects(t.as('manager').ask('dayPreview'), code('FORBIDDEN'));

  const open = await biller.do('sendKot', { draft: dine('t1', dish('rasmalai')) });
  const owner = t.as('owner');
  const close = (more) => owner.do('closeDay', { countedPaise: 113400, openingPaise: 100000, ...more });
  await rejects(close(), code('OPEN_BILLS'));
  const closed = await close({ confirmOpen: true });
  deepEqual([closed.expected, closed.difference], [113500, -100]);

  await rejects(owner.do('cancelOrder', { orderId, reason: 'Late', approverPin: OWNER_PIN }), /day has been closed/);
  equal((await t.as('owner').ask('dayPreview')).totals.opening, 113400);
  await owner.do('reopenDay', { dayId: closed.id, reason: 'Miscounted' });
  await owner.do('cancelOrder', { orderId, reason: 'Late', approverPin: OWNER_PIN });
  equal((await t.order(open.orderId)).order.status, 'OPEN');
});

test('a bill at 1am belongs to the evening before, whatever the computer’s time zone', () => {
  const india = { timeZone: 'Asia/Kolkata', dayStartsAt: 4 };
  equal(businessDay(Date.UTC(2025, 11, 31, 19, 30), india), '2025-12-31');
  equal(businessDay(Date.UTC(2025, 11, 31, 22, 29), india), '2025-12-31');
  equal(businessDay(Date.UTC(2025, 11, 31, 22, 30), india), '2026-01-01');
});

suite('people');

test('easy PINs are refused and no two people may share one', async () => {
  for (const pin of ['1234', '4321', '0000', '1212', '1975', '2026', '123', '12a4']) ok(weakPin(pin), pin);
  equal(weakPin('4826'), '');
  const t = await makeTill();
  const set = (user, pin) => t.till.setPin({ user, userId: t.people.waiter.id, pin });
  await rejects(set(t.people.owner, MANAGER_PIN), /already uses that PIN/);
  await rejects(set(t.people.manager, '5937'), /Only the Admin/);
  const saved = [...t.store.rows.values()].filter((row) => row.kind === 'secrets');
  ok(!JSON.stringify(saved).includes(MANAGER_PIN), 'the PIN itself must never be stored');
});

test('wrong PINs lock the account, even when guessed all at once', async () => {
  const t = await makeTill();
  const guess = (pin) => t.till.login({ userId: 'usr-owner', pin, address: '10.0.0.9' });
  const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => guess(String(5000 + i))));
  equal(results.filter((r) => r.reason.code === 'BAD_PIN').length, 5);
  await rejects(guess(OWNER_PIN), code('LOCKED'));
  t.clock.at += 61_000;
  equal((await guess(OWNER_PIN).catch((error) => error)).code, undefined);
});

test('switching off an account ends its session, and the last Admin cannot be removed', async () => {
  const t = await makeTill();
  const { token } = await t.till.login({ userId: t.people.manager.id, pin: MANAGER_PIN });
  equal((await t.till.userFor(token)).role, 'manager');
  await t.as('owner').do('saveUser', { user: { id: t.people.manager.id, active: false } });
  equal(await t.till.userFor(token), null);

  // The account itself is checked too, in case a session is ever left behind.
  await t.as('owner').do('saveUser', { user: { id: t.people.manager.id, active: true } });
  const again = await t.till.login({ userId: t.people.manager.id, pin: MANAGER_PIN });
  const unit = t.till.internal.unit();
  unit.put('users', { ...unit.get('users', t.people.manager.id), active: false });
  await t.till.internal.exclusive(() => t.till.internal.commit(unit));
  equal(await t.till.userFor(again.token), null);
  await rejects(t.as('owner').do('saveUser', { user: { id: 'usr-owner', role: 'waiter' } }), /At least one active Admin/);
});

test('hours come from the times, and a shift still open counts up to now', async () => {
  const t = await makeTill();
  await t.as('waiter').do('clock', { action: 'IN' });
  await rejects(t.as('waiter').do('clock', { action: 'IN' }), /already clocked in/);
  t.clock.at += 90 * 60000;
  equal((await t.as('waiter').ask('hours'))[0].minutes, 90);
  equal((await t.as('biller').ask('hours')).length, 0);
  equal((await t.as('owner').ask('hours')).length, 1);
});

suite('backups and imports');

test('a backup restores every record, leaves out PINs and refuses a bad file', async () => {
  const t = await makeTill();
  await t.as('biller').do('saveBill', { draft: { type: 'PICKUP', lines: [dish('rasmalai')] } });
  const file = JSON.parse(JSON.stringify(await t.till.backup()));
  ok(!JSON.stringify(file).includes('scrypt'), 'no PIN hash may be in a backup');
  const { orderId } = await t.as('biller').do('saveBill', { draft: { type: 'PICKUP', lines: [dish('veg-burger')] } });
  await rejects(t.till.restore({ app: 'something-else' }), /not a Saba backup/);
  await rejects(t.till.restore({ ...file, format: 99 }), /newer version/);
  await rejects(t.till.restore({ ...file, records: { ...file.records, orders: [{}] } }), /damaged/);
  equal((await t.order(orderId)).bill.total, 8000);
  delete file.records.feedback;
  await t.till.restore(file);
  deepEqual((await t.till.backup()).records.orders, file.records.orders);
  const next = await t.as('biller').do('saveBill', { draft: { type: 'PICKUP', lines: [dish('rasmalai')] } });
  ok(next.billNo.startsWith('3-'), `numbers must never go backwards: ${next.billNo}`);
});

test('a till that still holds anything is never set up again over the top', async () => {
  const t = await makeTill();
  for (const [key, row] of t.store.rows) if (['users', 'settings', 'device'].includes(row.kind)) t.store.rows.delete(key);
  const { createTill } = await import('../app/src/shared/till.js');
  const { crypto } = await import('../server/crypto.js');
  const again = await createTill({ store: t.store, crypto, uid: (p) => `${p}-again`, host: 'browser' });
  await rejects(again.install({ pin: OWNER_PIN }), /already holds/);
});

test('a menu import saves everything or nothing', async () => {
  const t = await makeTill();
  const row = (name, more) => ({ menu: 'Sweets', category: 'Cakes', name, pricePaise: 5000, ...more });
  const run = (rows, more) => t.as('manager').do('importMenu', { rows, ...more });
  const bad = await run([row('Truffle'), row('', {}), row('Gateau', { code: 'RM' })]);
  deepEqual([bad.saved, bad.errors.map((error) => error.row)], [false, [3, 4]]);
  const exists = async () => (await t.as('manager').ask('menuAdmin')).items.some((item) => item.name === 'Truffle');
  equal(await exists(), false);
  equal((await run([row('Truffle')], { preview: true })).added, 1);
  equal(await exists(), false);
  deepEqual((await run([row('Truffle')])).saved, true);
  deepEqual(await run([row('truffle')]), { added: 0, updated: 1, errors: [], saved: true });
});
