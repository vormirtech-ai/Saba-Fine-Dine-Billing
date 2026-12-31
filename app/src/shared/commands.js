/**
 * Everything staff can do. Each command is a pure function over a unit of work,
 * so the server and the browser till run exactly the same code.
 *
 * `ctx` supplies what a pure function may not fetch for itself: the time, the
 * person, the approver, new ids and the next invoice number.
 */
import { ROLES, can } from './config.js';
import { isDay, businessDay } from './day.js';
import { sum, distribute, rupees, qtyText } from './money.js';
import { costOrder, cutBill, liveLines, lineName } from './pricing.js';
import { dayTotals } from './reports.js';
import { refuse } from './unit.js';
import {
  ACTIVE, applyDetails, approve, assertDayOpen, audit, checkDiscount, cleanPhone, closeOrder, collect,
  customerBalance, lastClose, ledger, loadOrder, makeKot, newOrder, orderLabel, ordersOnTable, ours, pay,
  placeOnTable, raiseBill, settingsOf, storeOrder, tariffOf, text, today, undoLedger, unsentLines,
  upsertCustomer, voidFromLine, whole, writeDraft,
} from './orders.js';

const printJob = (order, kot) => (kot
  ? { type: 'KOT', orderId: order.id, kotId: kot.id }
  : { type: 'BILL', orderId: order.id });

const done = (order, more = {}) => ({ orderId: order.id, rev: order.rev, status: order.status, ...more });

function markBillPrinted(ctx, order) {
  order.printCount += 1;
  order.printedAt = ctx.now;
}

/** Keep a record's identity, take only the fields we know, and save it. */
function saveRecord(u, ctx, kind, input, prefix, build) {
  if (!input || typeof input !== 'object') refuse('There was nothing to save.');
  const before = input.id ? u.get(kind, input.id) : null;
  if (input.id && !before) refuse('That record no longer exists. Refresh and try again.');
  const doc = { ...(before || { id: ctx.uid(prefix) }), ...build(before) };
  if (has(input, 'archived')) doc.archived = Boolean(input.archived);
  u.put(kind, doc);
  return { id: doc.id };
}

const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function required(value, label, max = 80) {
  const clean = text(value, max);
  if (!clean) refuse(`Enter ${label}.`);
  return clean;
}

function mustExist(u, kind, id, label) {
  const doc = u.get(kind, id);
  if (!doc || doc.archived) refuse(`Choose ${label}.`);
  return doc;
}

function optionalDay(value, label) {
  if (!value) return '';
  if (!isDay(value)) refuse(`Check the ${label}.`);
  return value;
}

function moneyMethod(u, args) {
  if (!['CASH', 'CARD', 'OTHER'].includes(args.method)) refuse('Choose one of the listed payment types.');
  const other = args.method === 'OTHER' ? args.other : '';
  if (other !== '' && !settingsOf(u).otherPayments.includes(other)) {
    refuse('Choose one of the listed payment types.');
  }
  return { method: args.method, other };
}

/* ---------------------------------------------------------------- orders --- */

const orderCommands = {
  sendKot(u, ctx, { draft, rev, reason, print }) {
    const order = writeDraft(u, ctx, draft, { rev, reason, join: true });
    if (!unsentLines(order).length) refuse('Add a dish before sending it to the kitchen.');
    if (order.status === 'HELD') {
      if (order.type === 'DINE' && ordersOnTable(u, ctx, order.tableId).length) {
        refuse(`Table ${order.tableName} is now in use. Choose another table.`);
      }
      order.status = 'OPEN';
    }
    const kot = makeKot(u, ctx, order);
    if (print) kot.printCount = 1;
    storeOrder(u, ctx, order);
    return done(order, { kotNo: kot.no, print: print ? [printJob(order, kot)] : [] });
  },

  updateOrder(u, ctx, { draft, rev, reason }) {
    const order = loadOrder(u, ctx, draft?.id, { rev, statuses: ['HELD', 'OPEN', 'BILLED', 'ADVANCE'] });
    applyDetails(u, ctx, order, draft, reason);
    storeOrder(u, ctx, order);
    return done(order);
  },

  holdOrder(u, ctx, { draft, rev }) {
    const order = writeDraft(u, ctx, { ...draft, hold: true }, { rev, statuses: ['HELD'] });
    if (!order.lines.length) refuse('Add a dish before holding the order.');
    order.status = 'HELD';
    storeOrder(u, ctx, order);
    return done(order);
  },

  discardHold(u, ctx, { orderId, rev }) {
    const order = loadOrder(u, ctx, orderId, { rev, statuses: ['HELD'] });
    order.status = 'DISCARDED';
    storeOrder(u, ctx, order);
    return done(order);
  },

  /** Save, Save & Print, Save & eBill and Save & KOT Print. */
  saveBill(u, ctx, { draft, rev, reason, print, printKot, paid }) {
    const order = writeDraft(u, ctx, draft, { rev, reason });
    if (order.status === 'HELD' && order.type === 'DINE'
      && ordersOnTable(u, ctx, order.tableId).length) {
      refuse(`Table ${order.tableName} is now in use. Choose another table.`);
    }
    if (order.payMode === 'DUE' && !order.customer?.id) refuse('Customer phone is mandatory.');
    raiseBill(u, ctx, order);
    const jobs = [];
    if (settingsOf(u).kotOnBill || printKot) {
      const kot = makeKot(u, ctx, order);
      if (kot && printKot) kot.printCount = 1;
      const toPrint = kot || (printKot && order.kots.findLast((k) => k.status !== 'CANCELLED'));
      if (toPrint && (printKot || order.type !== 'DINE')) jobs.push(printJob(order, toPrint));
    }
    if (print) {
      markBillPrinted(ctx, order);
      jobs.push(printJob(order));
    }
    let change = 0;
    const onAccount = order.payMode === 'DUE' && !order.payments.length;
    if (paid || onAccount) {
      if (!can(ctx.user, 'settle')) refuse('Only the Admin can settle bills. Save the bill without payment.', { code: 'FORBIDDEN', status: 403 });
      const how = onAccount ? { method: 'DUE' } : paid;
      ({ change } = collect(u, ctx, order, { ...how, reason }));
      // The party may still be sitting there, so a paid table waits to be released.
      if (order.type === 'DINE') order.status = 'PAID';
      else closeOrder(u, ctx, order);
    }
    storeOrder(u, ctx, order);
    return done(order, { billNo: order.bill.text, change, print: jobs });
  },

  settle(u, ctx, args) {
    const order = loadOrder(u, ctx, args.orderId, { rev: args.rev, statuses: ['BILLED'] });
    const { change } = collect(u, ctx, order, args);
    closeOrder(u, ctx, order);
    storeOrder(u, ctx, order);
    return done(order, { change, billNo: order.bill.text });
  },

  addPayment(u, ctx, args) {
    const order = loadOrder(u, ctx, args.orderId, { rev: args.rev, statuses: ['BILLED'] });
    pay(u, ctx, order, args);
    storeOrder(u, ctx, order);
    return done(order);
  },

  removePayment(u, ctx, { orderId, rev, paymentId, reason }) {
    const order = loadOrder(u, ctx, orderId, { rev, statuses: ['OPEN', 'BILLED', 'PAID', 'ADVANCE'] });
    const payment = order.payments.find((p) => p.id === paymentId);
    if (!payment) refuse('That payment has already been removed.');
    assertDayOpen(u, ctx, payment.at);
    // Take the cash, delete the line, and the table just looks unpaid again.
    const who = approve(ctx, 'void', reason, 'Removing a payment needs a manager and a reason.');
    undoLedger(u, ctx, order, payment);
    order.payments = order.payments.filter((p) => p !== payment);
    if (order.status === 'PAID') order.status = 'BILLED';
    audit(u, ctx, 'PAYMENT_REMOVED',
      `Removed ${rupees(payment.paise)} by ${payment.other || payment.method} from ${orderLabel(order)}`,
      { orderId, paise: payment.paise, reason: text(reason), approvedBy: who.name });
    storeOrder(u, ctx, order);
    return done(order);
  },

  releaseTable(u, ctx, { orderId, rev }) {
    const order = loadOrder(u, ctx, orderId, { rev, statuses: ['PAID'] });
    if (costOrder(order, tariffOf(u)).balance !== 0) refuse('This bill has not been paid in full.');
    closeOrder(u, ctx, order);
    storeOrder(u, ctx, order);
    return done(order);
  },

  voidLine(u, ctx, { orderId, rev, lineId, qty, reason }) {
    const order = loadOrder(u, ctx, orderId, { rev, statuses: ['OPEN', 'BILLED'] });
    if (order.payments.length || order.waivers.length) {
      refuse('Money has already been taken for this bill. Remove the payment first.');
    }
    const line = liveLines(order).find((l) => l.id === lineId);
    if (!line) refuse('That dish has already been removed.');
    const take = whole(qty ?? line.qty, 'quantity', { min: 1, max: line.qty });
    const lastDish = liveLines(order).length === 1 && take === line.qty;
    if (order.bill && lastDish) refuse('This is the last dish on the bill. Cancel the bill instead.');
    const who = approve(ctx, 'void', reason, `Removing ${lineName(line)} needs a manager and a reason.`);
    const before = costOrder(order, tariffOf(u)).total;
    voidFromLine(u, ctx, order, line, take, { reason: text(reason), approvedBy: who.name });
    delete order.fixed;
    if (lastDish) order.status = 'CANCELLED';
    else checkDiscount(u, ctx, order, reason);
    audit(u, ctx, 'VOID', `Removed ${qtyText(take)} x ${lineName(line)} from ${orderLabel(order)}`, {
      orderId, reason: text(reason), approvedBy: who.name,
      paise: before - (lastDish ? 0 : costOrder(order, tariffOf(u)).total),
    });
    if (lastDish) {
      order.cancelled = { at: ctx.now, day: today(u, ctx), by: ctx.user.name, approvedBy: who.name, reason: text(reason) };
    }
    storeOrder(u, ctx, order);
    return done(order);
  },

  moveTable(u, ctx, { orderId, rev, toTableId }) {
    const order = loadOrder(u, ctx, orderId, { rev, statuses: ACTIVE });
    if (order.type !== 'DINE' || order.parentId) refuse('A split bill or counter order cannot be moved.');
    const from = order.tableName;
    if (ordersOnTable(u, ctx, toTableId).length) refuse('That table is in use. Choose a blank table.');
    placeOnTable(u, order, toTableId);
    audit(u, ctx, 'MOVE', `Moved table ${from} to table ${order.tableName}`, { orderId });
    storeOrder(u, ctx, order);
    return done(order);
  },

  /** The money follows the dish. The docket stays with the table it was sent for. */
  moveItems(u, ctx, { orderId, rev, lineIds, toTableId, reason }) {
    const source = loadOrder(u, ctx, orderId, { rev, statuses: ['OPEN'] });
    if (source.tableId === toTableId) refuse('Choose a different table.');
    const ids = Array.isArray(lineIds) ? lineIds : [];
    const lines = liveLines(source).filter((line) => ids.includes(line.id));
    if (!lines.length || lines.length !== new Set(ids).size) refuse('Choose the dishes to move.');
    const there = ordersOnTable(u, ctx, toTableId);
    if (there.some((o) => o.status !== 'OPEN')) {
      refuse('That table’s bill has already been raised, so its total cannot change.');
    }
    const who = approve(ctx, 'void', reason, 'Moving dishes to another table needs a manager and a reason.');
    const target = there.length
      ? loadOrder(u, ctx, there[0].id)
      : newOrder(u, ctx, { type: 'DINE', tableId: toTableId });
    for (const line of lines) {
      const kot = source.kots.find((k) => k.id === line.kotId);
      target.lines.push({
        ...line, kotId: null,
        movedFrom: {
          orderId, table: source.tableName, kotNo: kot?.no || null, at: ctx.now,
          by: ctx.user.name, approvedBy: who.name,
        },
      });
    }
    source.lines = source.lines.filter((line) => !lines.includes(line));
    checkDiscount(u, ctx, source, reason);
    if (!liveLines(source).length) {
      source.status = 'CANCELLED';
      source.cancelled = {
        at: ctx.now, day: today(u, ctx), by: ctx.user.name, approvedBy: who.name,
        reason: `All dishes moved to table ${target.tableName}`,
      };
    }
    audit(u, ctx, 'MOVE',
      `Moved ${lines.map(lineName).join(', ')} from table ${source.tableName} to table ${target.tableName}`,
      { orderId, reason: text(reason), approvedBy: who.name });
    storeOrder(u, ctx, source);
    storeOrder(u, ctx, target);
    return done(target);
  },

  splitBill(u, ctx, { orderId, rev, mode, ways, percents, parts }) {
    const order = loadOrder(u, ctx, orderId, { rev, statuses: ['OPEN', 'BILLED'] });
    if (order.parentId) refuse('This bill is already part of a split.');
    if (order.payments.length || order.waivers.length) {
      // Each payment belongs to one share; a new split would leave it pointing nowhere.
      refuse('Money has already been taken for this bill, so it cannot be split.');
    }
    const lines = liveLines(order);
    if (!lines.length) refuse('There is nothing on this bill to split.');

    let weights = null;
    let quantities;
    if (mode === 'PORTION') {
      weights = Array(whole(ways, 'number of portions', { min: 2, max: 50 })).fill(1);
    } else if (mode === 'PERCENT') {
      weights = (Array.isArray(percents) ? percents : [])
        .map((value) => whole(value, 'percentages', { min: 1, max: 10000 }));
      if (weights.length < 2 || weights.length > 50 || sum(weights) !== 10000) {
        refuse('The percentages must add up to 100.');
      }
    } else if (mode === 'ITEM') {
      const list = Array.isArray(parts) ? parts : [];
      if (list.length < 2 || list.length > 50) refuse('Put dishes in at least two parts.');
      quantities = list.map((part) => lines.map((line) =>
        whole(part?.[line.id] || 0, 'quantities', { max: line.qty })));
      if (quantities.some((part) => !sum(part))) refuse('Every part needs at least one dish.');
      if (lines.some((line, i) => sum(quantities.map((part) => part[i])) !== line.qty)) {
        refuse('Every dish must be placed in exactly one part.');
      }
    } else refuse('Choose how to split the bill.');

    if (weights) {
      const shares = lines.map((line) => distribute(line.qty, weights));
      quantities = weights.map((_, p) => shares.map((share) => share[p]));
    }
    checkDiscount(u, ctx, order);
    if (unsentLines(order).length) makeKot(u, ctx, order);
    order.tariff ||= structuredClone(tariffOf(u));

    const cuts = cutBill(order, tariffOf(u), quantities, weights);
    const children = cuts.map((cut, index) => {
      const child = structuredClone(order);
      Object.assign(child, {
        id: ctx.uid('ord'), rev: 0, parentId: order.id, part: index + 1, partOf: cuts.length,
        kots: [], payments: [], bill: null, stockUsed: {},
        // Already checked on the whole bill; rounding a share up must not ask again.
        approvedDiscountBps: 10000,
        // Guests are counted once, on the first part.
        covers: index === 0 ? order.covers : 0,
        offer: null,
        charges: { ...order.charges, delivery: cut.fixed.delivery, container: cut.fixed.container },
        // If somebody reprices this part later, it keeps its own share of any fixed amount.
        discounts: [
          ...order.discounts.map((rule, r) => (rule.mode === 'FIXED'
            ? { ...rule, value: cut.fixed.applied[r].amount, minBillPaise: 0 }
            : { ...rule, minBillPaise: 0 })),
          ...(cut.fixed.offer
            ? [{ source: 'OFFER', label: order.offer.name, scope: 'ALL', mode: 'FIXED', value: cut.fixed.offer, stackable: true }]
            : []),
        ].filter((rule) => rule.value > 0),
        lines: cut.lines.map(({ line, qty, amountPaise }) => ({
          ...structuredClone(line), id: ctx.uid('ln'), qty: Math.max(1, qty), amountPaise, kotId: null, sent: true,
        })),
      });
      raiseBill(u, ctx, child);
      child.fixed = cut.fixed;
      markBillPrinted(ctx, child);
      storeOrder(u, ctx, child);
      return child;
    });
    // Stock is used by the original order, so it needs the bill's date but no number of its own.
    order.bill ||= { no: null, text: 'SPLIT', source: 'SPLIT', at: ctx.now, day: today(u, ctx), by: ctx.user.name };
    order.status = 'SPLIT';
    order.childIds = children.map((child) => child.id);
    audit(u, ctx, 'SPLIT', `Split ${orderLabel(order)} into ${children.map((c) => c.bill.text).join(', ')}`, {
      orderId, paise: costOrder(order, tariffOf(u)).total,
    });
    storeOrder(u, ctx, order);
    return done(order, { childIds: order.childIds, print: children.map((child) => printJob(child)) });
  },

  cancelOrder(u, ctx, { orderId, rev, reason }) {
    const order = loadOrder(u, ctx, orderId, {
      rev, statuses: ['OPEN', 'BILLED', 'PAID', 'SETTLED', 'ADVANCE'],
    });
    const why = required(reason, 'a cancel reason');
    // The PIN is always asked for, even when a manager is signed in. With shared
    // logins there are no PINs: the person signed in by password must be allowed.
    const approver = ctx.approver || (ctx.shared && can(ctx.user, 'cancel') ? ctx.user : null);
    if (!can(approver, 'cancel')) {
      refuse('Enter the password of somebody who can cancel bills.', {
        code: 'NEEDS_APPROVAL', status: 403, ability: 'cancel',
      });
    }
    if (order.settledAt) assertDayOpen(u, ctx, order.settledAt);
    for (const payment of order.payments) {
      assertDayOpen(u, ctx, payment.at);
      undoLedger(u, ctx, order, payment);
      order.refunds.push({
        paymentId: payment.id, method: payment.method, other: payment.other, paise: payment.paise,
        at: ctx.now, day: today(u, ctx),
      });
    }
    const points = u.get('ledger', `${order.id}:points`);
    if (points) {
      ledger(u, ctx, {
        id: `${order.id}:points:undo`, customerId: points.customerId, account: 'LOYALTY',
        paise: -points.paise, type: 'REVERSAL', orderId,
      });
    }
    const { total } = costOrder(order, tariffOf(u));
    for (const kot of order.kots) if (kot.status === 'NEW') kot.status = 'CANCELLED';
    order.status = 'CANCELLED';
    order.cancelled = {
      at: ctx.now, day: today(u, ctx), by: ctx.user.name, approvedBy: approver.name, reason: why,
    };
    audit(u, ctx, 'CANCEL', `Cancelled ${orderLabel(order)}`, {
      orderId, paise: total, reason: why, approvedBy: approver.name,
    });
    storeOrder(u, ctx, order);
    return done(order, { refunded: sum(order.refunds.map((r) => r.paise)) });
  },

  markPrinted(u, ctx, { orderId, kotId }) {
    const order = loadOrder(u, ctx, orderId);
    if (kotId) {
      const kot = order.kots.find((k) => k.id === kotId);
      if (!kot) refuse('That KOT could not be found.');
      kot.printCount += 1;
      audit(u, ctx, 'REPRINT', `Printed KOT ${kot.no} again`, { orderId });
      storeOrder(u, ctx, order);
      return done(order, { print: [printJob(order, kot)] });
    }
    if (!order.bill?.no) refuse('This order does not have a bill yet.');
    markBillPrinted(ctx, order);
    if (order.printCount > 1) audit(u, ctx, 'REPRINT', `Printed ${orderLabel(order)} again`, { orderId });
    storeOrder(u, ctx, order);
    return done(order, { print: [printJob(order)] });
  },

  saveAdvance(u, ctx, { draft, dueAt, deposit, reason }) {
    if (draft?.type === 'DINE') refuse('Advance orders are for Pick Up or Delivery.');
    whole(dueAt, 'date and time', { max: 8_640_000_000_000_000 });
    if (dueAt <= ctx.now) refuse('Choose a date and time in the future.');
    const order = writeDraft(u, ctx, draft, { reason, statuses: ['HELD'] });
    if (!order.customer?.id) refuse('Customer phone is mandatory.');
    if (!order.lines.length) refuse('Add at least one dish first.');
    order.status = 'ADVANCE';
    order.dueAt = dueAt;
    if (deposit?.paise) pay(u, ctx, order, { ...deposit, advance: true });
    storeOrder(u, ctx, order);
    return done(order);
  },

  releaseAdvance(u, ctx, { orderId, rev }) {
    const order = loadOrder(u, ctx, orderId, { rev, statuses: ['ADVANCE'] });
    const kot = makeKot(u, ctx, order);
    if (!kot) refuse('There are no dishes on this order to send.');
    order.status = 'OPEN';
    kot.printCount = 1;
    storeOrder(u, ctx, order);
    return done(order, { kotNo: kot.no, print: [printJob(order, kot)] });
  },
};

/* --------------------------------------------------------------- kitchen --- */

const KOT_STEPS = { NEW: ['READY'], READY: ['SERVED', 'NEW'], SERVED: [], CANCELLED: [] };
const KITCHEN_STATUSES = ['OPEN', 'BILLED', 'PAID', 'SETTLED', 'SPLIT'];

const kitchenCommands = {
  setKotStatus(u, ctx, { orderId, kotId, status }) {
    const order = loadOrder(u, ctx, orderId, { statuses: KITCHEN_STATUSES });
    const kot = order.kots.find((k) => k.id === kotId);
    if (!kot) refuse('That KOT could not be found.');
    if (kot.status === status) return done(order); // a second tap on a slow screen
    if (!KOT_STEPS[kot.status].includes(status)) refuse('That KOT has already moved on.');
    kot.status = status;
    if (status === 'READY') kot.readyAt = ctx.now;
    if (status === 'SERVED') kot.servedAt = ctx.now;
    storeOrder(u, ctx, order);
    return done(order);
  },

  cancelKot(u, ctx, { orderId, kotId, reason }) {
    const order = loadOrder(u, ctx, orderId, { statuses: ['OPEN'] });
    const kot = order.kots.find((k) => k.id === kotId);
    if (!kot || kot.status === 'CANCELLED') refuse('That KOT has already been cancelled.');
    const who = approve(ctx, 'void', reason, `Cancelling KOT ${kot.no} needs a manager and a reason.`);
    const before = costOrder(order, tariffOf(u)).total;
    for (const line of liveLines(order).filter((l) => l.kotId === kotId)) {
      voidFromLine(u, ctx, order, line, line.qty, { reason: text(reason), approvedBy: who.name });
    }
    kot.status = 'CANCELLED';
    if (!liveLines(order).length) {
      order.status = 'CANCELLED';
      order.cancelled = {
        at: ctx.now, day: today(u, ctx), by: ctx.user.name, approvedBy: who.name, reason: text(reason),
      };
    } else checkDiscount(u, ctx, order, reason);
    audit(u, ctx, 'VOID', `Cancelled KOT ${kot.no} for ${orderLabel(order)}`, {
      orderId, reason: text(reason), approvedBy: who.name,
      paise: before - (liveLines(order).length ? costOrder(order, tariffOf(u)).total : 0),
    });
    storeOrder(u, ctx, order);
    return done(order);
  },

  /** The MFR box: type a number, mark the food ready. */
  markReady(u, ctx, { number, kind }) {
    const wanted = text(number, 20).toUpperCase();
    const mine = u.all('orders').filter((order) => ours(ctx, order) && KITCHEN_STATUSES.includes(order.status));
    let found = 0;
    for (const { id } of mine) {
      const order = u.get('orders', id);
      const hits = order.kots.filter((kot) => kot.status === 'NEW' && (
        (kind !== 'ORDER' && String(kot.no) === wanted && kot.day === today(u, ctx))
        || order.bill?.text === wanted || String(order.bill?.no) === wanted));
      if (!hits.length) continue;
      for (const kot of hits) Object.assign(kot, { status: 'READY', readyAt: ctx.now });
      found += hits.length;
      storeOrder(u, ctx, order);
    }
    if (!found) refuse(`Nothing is being cooked under number ${wanted || '(blank)'}.`);
    return { found };
  },

  setFulfilment(u, ctx, { orderId, status, riderId }) {
    const order = loadOrder(u, ctx, orderId, { statuses: KITCHEN_STATUSES });
    const steps = {
      DELIVERY: { '': 'DISPATCHED', DISPATCHED: 'DELIVERED' },
      PICKUP: { '': 'PICKED_UP' },
    }[order.type] || {};
    if (order.fulfilment === status) return done(order);
    if (!status || steps[order.fulfilment || ''] !== status) refuse('That order has already moved on.');
    if (order.kots.some((kot) => kot.status === 'NEW')) refuse('The kitchen has not finished this order yet.');
    if (riderId) {
      const rider = u.get('users', riderId);
      if (!rider?.active) refuse('That member of staff is no longer active.');
      Object.assign(order, { riderId, riderName: rider.name });
    }
    order.fulfilment = status;
    order.fulfilledAt = ctx.now;
    storeOrder(u, ctx, order);
    return done(order);
  },
};

/* ------------------------------------------------------------- customers --- */

const customerCommands = {
  saveCustomer(u, ctx, { customer }) {
    const doc = upsertCustomer(u, ctx, customer || {});
    for (const key of ['email', 'gstin']) if (has(customer, key)) doc[key] = text(customer[key], 80);
    for (const key of ['dob', 'anniversary']) if (has(customer, key)) doc[key] = optionalDay(customer[key], 'date');
    for (const key of ['noUpdates', 'favourite']) if (has(customer, key)) doc[key] = Boolean(customer[key]);
    if (has(customer, 'tags')) {
      const known = settingsOf(u).customerTags;
      doc.tags = [...new Set(customer.tags || [])].filter((tag) => known.includes(tag));
    }
    u.put('customers', doc);
    return { id: doc.id };
  },

  collectDue(u, ctx, args) {
    const customer = mustExist(u, 'customers', args.customerId, 'a customer');
    const due = customerBalance(u, customer.id, 'DUE');
    whole(args.paise, 'amount', { min: 1 });
    if (args.paise > due) refuse(`${customer.name || 'This customer'} only owes ${rupees(Math.max(0, due))}.`);
    ledger(u, ctx, {
      id: ctx.uid('led'), customerId: customer.id, account: 'DUE', paise: -args.paise, type: 'COLLECT',
      ...moneyMethod(u, args), ref: text(args.ref),
    });
    audit(u, ctx, 'DUE_COLLECTED', `Collected ${rupees(args.paise)} of dues from ${customer.phone}`, { paise: args.paise });
    return { due: due - args.paise };
  },

  walletEntry(u, ctx, args) {
    const customer = mustExist(u, 'customers', args.customerId, 'a customer');
    const balance = customerBalance(u, customer.id, 'WALLET');
    whole(args.paise, 'amount', { min: 1 });
    if (!['TOPUP', 'REFUND'].includes(args.type)) refuse('Choose a top-up or a refund.');
    const method = moneyMethod(u, args);
    let approvedBy;
    if (args.type === 'REFUND') {
      if (args.paise > balance) refuse('There is not enough money in this customer’s wallet.');
      approvedBy = approve(ctx, 'refund', args.reason, 'A wallet refund needs a manager and a reason.').name;
    }
    const paise = args.type === 'REFUND' ? -args.paise : args.paise;
    ledger(u, ctx, {
      id: ctx.uid('led'), customerId: customer.id, account: 'WALLET', paise, type: args.type, ...method,
    });
    audit(u, ctx, `WALLET_${args.type}`, `Wallet of ${customer.phone}: ${rupees(paise)}`, {
      paise: args.paise, reason: text(args.reason), approvedBy,
    });
    return { balance: balance + paise };
  },

  saveReservation(u, ctx, { reservation: r }) {
    return saveRecord(u, ctx, 'reservations', r, 'res', (before) => {
      const next = {
        name: required(r.name ?? before?.name, 'the guest’s name'),
        phone: cleanPhone(r.phone ?? before?.phone).slice(0, 15),
        at: whole(r.at ?? before?.at, 'date and time', { min: 1, max: 8_640_000_000_000_000 }),
        minutes: whole(r.minutes ?? before?.minutes ?? 90, 'length of the booking', { min: 15, max: 720 }),
        covers: whole(r.covers ?? before?.covers, 'number of guests', { min: 1, max: 500 }),
        tableId: mustExist(u, 'tables', r.tableId ?? before?.tableId, 'a table').id,
        notes: text(r.notes ?? before?.notes, 300),
        status: r.status ?? before?.status ?? 'BOOKED',
      };
      if (!['BOOKED', 'SEATED', 'CANCELLED', 'NO_SHOW'].includes(next.status)) refuse('Choose a status.');
      const clash = next.status === 'BOOKED' && u.all('reservations').find((other) =>
        other.id !== before?.id && other.status === 'BOOKED' && other.tableId === next.tableId
        && next.at < other.at + other.minutes * 60000 && other.at < next.at + next.minutes * 60000);
      if (clash) refuse(`That table is already booked for ${clash.name} at that time.`);
      return next;
    });
  },

  saveFeedback(u, ctx, { orderId, rating, comment }) {
    const order = u.get('orders', orderId);
    if (!order) refuse('Choose the bill this feedback is about.');
    const id = `fb-${orderId}`;
    u.put('feedback', {
      id, orderId, billText: order.bill?.text || '', at: ctx.now, day: today(u, ctx), by: ctx.user.name,
      rating: whole(rating, 'rating', { min: 1, max: 5 }), comment: text(comment, 500),
    });
    return { id };
  },
};

/* ------------------------------------------------------------------ cash --- */

const cashCommands = {
  addCash(u, ctx, args) {
    const names = { EXPENSE: 'Expense', WITHDRAWAL: 'Withdrawal', TOPUP: 'Cash top-up' };
    if (!names[args.type]) refuse('Choose an expense, withdrawal or top-up.');
    const entry = {
      id: ctx.uid('csh'), type: args.type, at: ctx.now, day: today(u, ctx), by: ctx.user.name,
      paise: whole(args.paise, 'amount', { min: 1 }),
      category: args.type === 'EXPENSE' ? required(args.category, 'a category') : '',
      reason: required(args.reason, 'a reason'),
    };
    u.put('cash', entry);
    audit(u, ctx, `CASH_${args.type}`, `${names[args.type]} of ${rupees(entry.paise)}`, {
      paise: entry.paise, reason: entry.reason,
    });
    return { id: entry.id };
  },

  closeDay(u, ctx, { countedPaise, openingPaise, confirmOpen }) {
    const counted = whole(countedPaise, 'counted cash');
    const before = lastClose(u, ctx.device);
    const openBills = u.all('orders').filter((order) => ours(ctx, order) && ACTIVE.includes(order.status)).length;
    if (openBills && !confirmOpen) {
      refuse(`${openBills} ${openBills === 1 ? 'order is' : 'orders are'} still open. Settle them, or confirm to carry them into the next day.`, {
        code: 'OPEN_BILLS',
      });
    }
    const opening = before ? before.counted : whole(openingPaise || 0, 'opening cash');
    const totals = dayTotals(u, { from: before?.closedAt || 0, to: ctx.now, opening, origin: ctx.device });
    const day = {
      id: ctx.uid('day'), day: today(u, ctx), from: before?.closedAt || 0, closedAt: ctx.now,
      closedBy: ctx.user.name, opening, counted, expected: totals.expected,
      difference: counted - totals.expected, totals, openBills, origin: ctx.device,
    };
    u.put('days', day);
    audit(u, ctx, 'DAY_END', `Closed the day with a difference of ${rupees(day.difference)}`, {
      paise: day.difference,
    });
    return { id: day.id, expected: day.expected, difference: day.difference };
  },

  reopenDay(u, ctx, { dayId, reason }) {
    const latest = lastClose(u, ctx.device);
    if (!latest || latest.id !== dayId) refuse('Only the most recent day can be reopened.');
    const why = required(reason, 'a reason');
    const day = u.get('days', dayId);
    day.reopened = { at: ctx.now, by: ctx.user.name, reason: why };
    u.put('days', day);
    audit(u, ctx, 'DAY_REOPENED', `Reopened the day closed on ${day.day}`, { reason: why, approvedBy: ctx.user.name });
    return { id: dayId };
  },
};

/* ------------------------------------------------------------------ menu --- */

const sortOf = (input, before) => whole(input.sort ?? before?.sort ?? 0, 'sort order', { max: 100000 });

function buildItem(u, input, before) {
  const category = mustExist(u, 'categories', input.categoryId ?? before?.categoryId, 'a category');
  const code = text(input.code ?? before?.code, 20).toLowerCase();
  const clash = code && u.all('items').find((item) =>
    item.id !== before?.id && !item.archived && item.code === code);
  if (clash) refuse(`Short code "${code}" is already used by ${clash.name}.`);
  const diet = input.diet ?? before?.diet ?? 'VEG';
  if (!['VEG', 'NONVEG', 'EGG'].includes(diet)) refuse('Choose veg, non-veg or egg.');
  const groupsExist = (ids = []) => {
    for (const id of ids) mustExist(u, 'addonGroups', id, 'an add-on group that exists');
    return [...new Set(ids)];
  };
  const variations = (input.variations ?? before?.variations ?? []).slice(0, 20).map((v, i) => ({
    id: text(v.id, 40) || `v${i + 1}-${required(v.name, 'a name for each variation').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    name: required(v.name, 'a name for each variation'),
    pricePaise: whole(v.pricePaise, 'variation price', { max: 100_000_000 }),
    addonGroupIds: groupsExist(v.addonGroupIds),
  }));
  if (new Set(variations.map((v) => v.id)).size !== variations.length) {
    refuse('Two variations have the same name.');
  }
  return {
    name: required(input.name ?? before?.name, 'the name of the dish'),
    categoryId: category.id, groupId: category.groupId, code, diet, variations,
    pricePaise: whole(input.pricePaise ?? before?.pricePaise ?? 0, 'price', { max: 100_000_000 }),
    addonGroupIds: groupsExist(input.addonGroupIds ?? before?.addonGroupIds),
    favourite: Boolean(input.favourite ?? before?.favourite),
    available: Boolean(input.available ?? before?.available ?? true),
    askPrice: Boolean(input.askPrice ?? before?.askPrice),
    sort: sortOf(input, before),
  };
}

const menuCommands = {
  saveArea: (u, ctx, { area }) => saveRecord(u, ctx, 'areas', area, 'area', (before) => {
    if (area.archived && u.all('tables').some((t) => t.areaId === area.id && !t.archived)) {
      refuse('Move or remove the tables in this area first.');
    }
    return { name: required(area.name ?? before?.name, 'a name for the area'), sort: sortOf(area, before) };
  }),

  saveTable: (u, ctx, { table }) => saveRecord(u, ctx, 'tables', table, 'tbl', (before) => {
    if (table.archived && ordersOnTable(u, ctx, table.id).length) refuse('That table is in use.');
    const name = required(table.name ?? before?.name, 'a table number or name', 20);
    const twin = u.all('tables').find((t) =>
      t.id !== before?.id && !t.archived && t.name.toLowerCase() === name.toLowerCase());
    if (twin && !table.archived) refuse(`There is already a table called ${name}.`);
    return {
      name, areaId: mustExist(u, 'areas', table.areaId ?? before?.areaId, 'an area').id,
      sort: sortOf(table, before),
    };
  }),

  saveGroup: (u, ctx, { group }) => saveRecord(u, ctx, 'groups', group, 'grp', (before) => {
    if (group.archived && u.all('categories').some((c) => c.groupId === group.id && !c.archived)) {
      refuse('Move or remove the categories in this menu first.');
    }
    return { name: required(group.name ?? before?.name, 'a name for the menu'), sort: sortOf(group, before) };
  }),

  saveCategory: (u, ctx, { category }) => saveRecord(u, ctx, 'categories', category, 'cat', (before) => {
    if (category.archived && u.all('items').some((i) => i.categoryId === category.id && !i.archived)) {
      refuse('Move or remove the dishes in this category first.');
    }
    const groupId = mustExist(u, 'groups', category.groupId ?? before?.groupId, 'a menu').id;
    if (before && before.groupId !== groupId) {
      for (const item of u.all('items').filter((i) => i.categoryId === before.id)) {
        u.put('items', { ...item, groupId });
      }
    }
    return {
      name: required(category.name ?? before?.name, 'a name for the category'),
      groupId, sort: sortOf(category, before),
    };
  }),

  saveItem(u, ctx, { item }) {
    const before = item?.id && u.get('items', item.id);
    const result = saveRecord(u, ctx, 'items', item, 'itm', (doc) => buildItem(u, item, doc));
    const after = u.get('items', result.id);
    if (before && JSON.stringify([before.pricePaise, before.variations])
      !== JSON.stringify([after.pricePaise, after.variations])) {
      audit(u, ctx, 'PRICE', `Changed the price of ${after.name}`, { paise: after.pricePaise });
    }
    return result;
  },

  saveAddonGroup: (u, ctx, { group }) => saveRecord(u, ctx, 'addonGroups', group, 'add', (before) => {
    const options = (group.options ?? before?.options ?? []).slice(0, 60).map((o) => ({
      id: text(o.id, 40) || ctx.uid('opt'),
      name: required(o.name, 'a name for each add-on'),
      paise: whole(o.paise, 'add-on price', { max: 100_000_000 }),
    }));
    if (!options.length) refuse('Add at least one add-on.');
    const min = whole(group.min ?? before?.min ?? 0, 'minimum', { max: 50 });
    const max = whole(group.max ?? before?.max ?? 0, 'maximum', { max: 50 });
    if (max && max < min) refuse('The maximum cannot be less than the minimum.');
    return { name: required(group.name ?? before?.name, 'a name for the group'), options, min, max };
  }),

  /** All rows or none, so a bad file can never leave half a menu behind. */
  importMenu(u, ctx, { rows, preview }) {
    if (!Array.isArray(rows) || !rows.length || rows.length > 5000) refuse('Choose a file with 1 to 5,000 dishes.');
    const errors = [];
    let added = 0;
    let updated = 0;
    const find = (kind, name, extra = () => true) => u.all(kind).find((doc) =>
      !doc.archived && doc.name.toLowerCase() === name.toLowerCase() && extra(doc));
    rows.forEach((row, index) => {
      try {
        const groupName = required(row.menu, 'the menu');
        const categoryName = required(row.category, 'the category');
        const name = required(row.name, 'the name of the dish');
        let group = find('groups', groupName);
        if (!group) group = u.put('groups', { id: ctx.uid('grp'), name: groupName, sort: 100 });
        let category = find('categories', categoryName, (c) => c.groupId === group.id);
        if (!category) {
          category = u.put('categories', { id: ctx.uid('cat'), groupId: group.id, name: categoryName, sort: 100 });
        }
        const before = find('items', name, (i) => i.groupId === group.id);
        const item = {
          ...(before || { id: ctx.uid('itm') }),
          ...buildItem(u, { ...row, categoryId: category.id }, before),
        };
        u.put('items', item);
        if (before) updated += 1; else added += 1;
      } catch (error) {
        if (error.name !== 'Error' || !error.code) throw error;
        errors.push({ row: index + 2, message: error.message });
      }
    });
    if (errors.length || preview) {
      // Nothing is kept: the caller sees the result and can correct the file.
      for (const write of u.writes()) u.changed.delete(`${write.kind}::${write.id}`);
      return { added, updated, errors, saved: false };
    }
    audit(u, ctx, 'MENU_IMPORT', `Imported a menu: ${added} added, ${updated} updated`);
    return { added, updated, errors, saved: true };
  },
};

/* ----------------------------------------------------------------- stock --- */

const stockCommands = {
  saveMaterial: (u, ctx, { material }) => saveRecord(u, ctx, 'materials', material, 'mat', (before) => ({
    name: required(material.name ?? before?.name, 'a name'),
    unit: required(material.unit ?? before?.unit, 'a unit, such as kg', 12),
    lowQty: whole(material.lowQty ?? before?.lowQty ?? 0, 'low-stock level'),
  })),

  moveStock(u, ctx, { materialId, type, qty, note }) {
    const material = mustExist(u, 'materials', materialId, 'an ingredient');
    if (!['PURCHASE', 'ADJUST', 'WASTE'].includes(type)) refuse('Choose purchase, adjustment or waste.');
    const amount = type === 'ADJUST'
      ? whole(qty, 'quantity', { min: -1_000_000_000 })
      : whole(qty, 'quantity', { min: 1 });
    if (!amount) refuse('Enter a quantity.');
    const reason = type === 'PURCHASE' ? text(note) : required(note, 'a reason');
    u.put('stockMoves', {
      id: ctx.uid('stk'), materialId, type, qty: type === 'WASTE' ? -amount : amount,
      note: reason, at: ctx.now, day: today(u, ctx), by: ctx.user.name,
    });
    if (type !== 'PURCHASE') audit(u, ctx, `STOCK_${type}`, `${material.name}: ${amount / 1000} ${material.unit}`, { reason });
    return {};
  },

  saveRecipe(u, ctx, { recipeId, parts }) {
    const id = required(recipeId, 'a dish', 200);
    const clean = (Array.isArray(parts) ? parts : []).map((part) => ({
      materialId: mustExist(u, 'materials', part.materialId, 'an ingredient').id,
      qty: whole(part.qty, 'recipe quantity', { min: 1 }),
    }));
    u.put('recipes', { id, parts: clean });
    return { id };
  },
};

/* ----------------------------------------------------------------- setup --- */

function checkRule(u, input, before) {
  const pick = (key, fallback) => input[key] ?? before?.[key] ?? fallback;
  const kind = pick('kind');
  const mode = pick('mode');
  if (!['TAG', 'CUSTOMER', 'COUPON'].includes(kind)) refuse('Choose who the discount is for.');
  if (!['PCT', 'FIXED'].includes(mode)) refuse('Choose a percentage or a fixed discount.');
  const scope = pick('scope', 'ALL');
  if (scope !== 'ALL') mustExist(u, 'groups', scope, 'what the discount applies to');
  const rule = {
    name: required(pick('name'), 'a name for the discount'), kind, mode, scope,
    value: whole(pick('value'), 'discount', { min: 1, max: mode === 'PCT' ? 10000 : 100_000_000 }),
    maxPaise: whole(pick('maxPaise', 0), 'maximum discount'),
    minBillPaise: whole(pick('minBillPaise', 0), 'minimum bill'),
    usageLimit: whole(pick('usageLimit', 0), 'usage limit'),
    from: optionalDay(pick('from'), 'start date'), to: optionalDay(pick('to'), 'end date'),
    stackable: Boolean(pick('stackable', false)), active: Boolean(pick('active', true)),
    tag: '', customerId: '', code: '',
  };
  if (kind === 'TAG') {
    rule.tag = pick('tag');
    if (!settingsOf(u).customerTags.includes(rule.tag)) refuse('Choose a customer tag.');
  } else if (kind === 'CUSTOMER') {
    rule.customerId = mustExist(u, 'customers', pick('customerId'), 'a customer').id;
  } else {
    rule.code = required(pick('code'), 'a coupon code', 30).toUpperCase();
    if (u.all('discounts').some((r) => r.id !== before?.id && !r.archived && r.code === rule.code)) {
      refuse('That coupon code is already in use.');
    }
  }
  return rule;
}

const list = (value, label, max = 60) => {
  if (!Array.isArray(value) || value.length > 100) refuse(`Check the ${label}.`);
  return [...new Set(value.map((entry) => text(entry, max)).filter(Boolean))];
};

/** One checker per setting: an unknown setting is refused, not stored. */
const SETTING_CHECKS = {
  restaurant: (v) => Object.fromEntries(['name', 'address', 'phone', 'gstin', 'footer']
    .map((key) => [key, key === 'name' ? required(v?.name, 'the restaurant’s name') : text(v?.[key], 200)])),
  support: (v) => text(v, 60),
  timeZone: (v) => {
    try { businessDay(0, { timeZone: v, dayStartsAt: 0 }); } catch { refuse('Choose a valid time zone.'); }
    return v;
  },
  dayStartsAt: (v) => whole(v, 'hour the day starts', { max: 12 }),
  tariff: (v) => ({
    taxes: (Array.isArray(v?.taxes) ? v.taxes : []).slice(0, 6).map((tax) => ({
      label: required(tax.label, 'a name for each tax', 20),
      bps: whole(tax.bps, 'tax rate', { max: 10000 }),
    })),
    taxInclusive: Boolean(v?.taxInclusive), taxCharges: Boolean(v?.taxCharges),
    serviceBps: whole(v?.serviceBps || 0, 'service charge', { max: 10000 }),
    roundOff: Boolean(v?.roundOff),
  }),
  containerPaise: (v) => whole(v, 'container charge', { max: 10_000_000 }),
  discountApprovalBps: (v) => whole(v, 'discount limit', { max: 10000 }),
  otherPayments: (v) => list(v, 'payment types', 40),
  specialNotes: (v) => list(v, 'special notes'),
  customerTags: (v) => list(v, 'customer tags', 40),
  expenseCategories: (v) => list(v, 'expense categories', 40),
  kotLimitMinutes: (v) => whole(v, 'kitchen time limit', { min: 1, max: 600 }),
  kotOnBill: Boolean,
  loyalty: (v) => ({
    earnPerRupees: whole(v?.earnPerRupees || 0, 'loyalty rule', { max: 1_000_000 }),
    pointPaise: whole(v?.pointPaise || 0, 'value of a point', { max: 1_000_000 }),
  }),
  creditLimitPaise: (v) => whole(v, 'credit limit'),
  billLanguage: (v) => (['en', 'hi'].includes(v) ? v : refuse('Choose a bill language.')),
  currencies: (v) => (Array.isArray(v) ? v : []).slice(0, 10).map((c) => ({
    code: /^[A-Z]{3}$/.test(c.code) ? c.code : refuse('Use a three-letter currency code, such as USD.'),
    perUnitPaise: whole(c.perUnitPaise, 'exchange rate', { min: 1 }),
  })),
  printers: (v) => (Array.isArray(v) ? v : []).slice(0, 20).map((p) => ({
    name: required(p.name, 'a name for each printer'),
    target: required(p.target, 'an address for each printer', 200),
    width: whole(p.width, 'paper width', { min: 24, max: 64 }),
    role: ['BILL', 'KOT'].includes(p.role) ? p.role : refuse('Choose what each printer is for.'),
    groupIds: list(p.groupIds || [], 'printer menus'),
  })),
};

const setupCommands = {
  saveDiscount: (u, ctx, { discount }) => {
    const result = saveRecord(u, ctx, 'discounts', discount, 'dis', (before) => checkRule(u, discount, before));
    audit(u, ctx, 'DISCOUNT_RULE', `Saved discount rule ${u.get('discounts', result.id).name}`);
    return result;
  },

  saveOffer: (u, ctx, { offer }) => saveRecord(u, ctx, 'offers', offer, 'off', (before) => {
    const pick = (key, fallback) => offer[key] ?? before?.[key] ?? fallback;
    return {
      name: required(pick('name'), 'a name for the offer'),
      buyItemId: mustExist(u, 'items', pick('buyItemId'), 'the dish to buy').id,
      getItemId: mustExist(u, 'items', pick('getItemId'), 'the free dish').id,
      buyQty: whole(pick('buyQty', 1), 'quantity to buy', { min: 1, max: 100 }),
      getQty: whole(pick('getQty', 1), 'free quantity', { min: 1, max: 100 }),
      types: list(pick('types', []), 'order types'),
      from: optionalDay(pick('from'), 'start date'), to: optionalDay(pick('to'), 'end date'),
      active: Boolean(pick('active', true)),
    };
  }),

  saveSettings(u, ctx, { changes }) {
    const settings = { ...(u.get('settings', 'main') || { id: 'main' }) };
    const keys = Object.keys(changes || {});
    for (const key of keys) {
      if (!has(SETTING_CHECKS, key)) refuse('That setting does not exist.');
      settings[key] = SETTING_CHECKS[key](changes[key]);
    }
    u.put('settings', settings);
    audit(u, ctx, 'SETTINGS', `Changed settings: ${keys.join(', ')}`);
    return {};
  },

  saveUser(u, ctx, { user }) {
    const result = saveRecord(u, ctx, 'users', user, 'usr', (before) => {
      const role = user.role ?? before?.role;
      if (!ROLES[role]) refuse('Choose a role.');
      return {
        name: required(user.name ?? before?.name, 'a name', 40), role,
        active: Boolean(user.active ?? before?.active ?? true),
      };
    });
    // With shared logins the database itself keeps an Admin (saba_keep_admin).
    if (!ctx.shared && !u.all('users').some((other) => other.role === 'owner' && other.active && u.get('secrets', other.id))) {
      refuse('At least one active Admin with a PIN is needed, or nobody could get back in.');
    }
    const saved = u.get('users', result.id);
    if (!saved.active) {
      for (const session of u.all('sessions').filter((s) => s.userId === saved.id)) u.remove('sessions', session.id);
    }
    audit(u, ctx, 'STAFF', `Saved ${saved.name} as ${ROLES[saved.role].label}${saved.active ? '' : ' (inactive)'}`);
    return result;
  },

  /** Hours are worked out from these two times and never stored. */
  clock(u, ctx, { action }) {
    const open = u.all('attendance')
      .filter((doc) => doc.userId === ctx.user.id)
      .flatMap((doc) => doc.spells.map((spell) => ({ doc, spell })))
      .find(({ spell }) => !spell.out);
    if (action === 'IN') {
      if (open) refuse('You are already clocked in.');
      const day = today(u, ctx);
      const id = `${ctx.user.id}:${day}`;
      const doc = u.get('attendance', id) || { id, userId: ctx.user.id, name: ctx.user.name, day, spells: [] };
      doc.spells.push({ id: ctx.uid('spl'), in: ctx.now, out: null });
      u.put('attendance', doc);
    } else if (action === 'OUT') {
      if (!open) refuse('You are not clocked in.');
      const doc = u.get('attendance', open.doc.id);
      doc.spells.find((spell) => spell.id === open.spell.id).out = ctx.now;
      u.put('attendance', doc);
    } else refuse('Choose clock in or clock out.');
    return {};
  },
};

export const COMMANDS = {
  ...orderCommands, ...kitchenCommands, ...customerCommands, ...cashCommands,
  ...menuCommands, ...stockCommands, ...setupCommands,
};

/** How an unsaved order would look, worked out by the same code that saves it. */
export function previewOrder(u, ctx, draft) {
  const order = writeDraft(u, { ...ctx, preview: true }, draft);
  return { order, bill: costOrder(order, tariffOf(u)) };
}
