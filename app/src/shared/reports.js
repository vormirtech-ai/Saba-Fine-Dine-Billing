/**
 * Report figures. A sale belongs to the business day its bill was raised; a
 * payment, refund or tip belongs to the moment it happened.
 *
 * Invariant: a split bill is counted through its parts and never also through
 * the order they were cut from, and a cancelled bill is never a sale.
 */
import { DEFAULT_SETTINGS, ORDER_TYPES, PAYMENT_LABELS } from './config.js';
import { sum, distribute } from './money.js';
import { costOrder, liveLines, lineAmount, lineName } from './pricing.js';

const SALE = ['BILLED', 'PAID', 'SETTLED'];
export const isSale = (order) => Boolean(order.bill) && SALE.includes(order.status);

export const salesBetween = (u, from, to) =>
  u.all('orders').filter((order) => isSale(order) && order.bill.day >= from && order.bill.day <= to);

// A billed order always carries its own rates, so this fallback is never used for one.
export const billOf = (order) => costOrder(order, DEFAULT_SETTINGS.tariff);

export const methodName = (entry) => entry.other || PAYMENT_LABELS[entry.method];

/** Everything that moved between two moments on one till, and the cash it implies. */
export function dayTotals(u, { from, to, opening, origin }) {
  const inside = (entry) => entry.at > from && entry.at <= to;
  const mine = (doc) => !doc.origin || doc.origin === origin;
  const orders = u.all('orders').filter(mine);
  const payments = orders.flatMap((order) => order.payments || []).filter(inside);
  const refunds = orders.flatMap((order) => order.refunds || []).filter(inside);
  const tips = orders.flatMap((order) => order.tips || []).filter(inside);
  const accounts = u.all('ledger').filter((e) => mine(e) && e.method && inside(e));
  const cash = u.all('cash').filter((e) => mine(e) && inside(e));
  const paise = (entries) => sum(entries.map((entry) => entry.paise));
  const byCash = (entries) => entries.filter((entry) => entry.method === 'CASH');
  const ofType = (type) => paise(cash.filter((entry) => entry.type === type));

  const methods = {};
  for (const payment of payments) {
    methods[methodName(payment)] = (methods[methodName(payment)] || 0) + payment.paise;
  }
  for (const refund of refunds) {
    methods[methodName(refund)] = (methods[methodName(refund)] || 0) - refund.paise;
  }
  const lines = {
    opening,
    cashSales: paise(byCash(payments)),
    cashRefunds: paise(byCash(refunds)),
    // Collecting a due lowers the balance, so its ledger entry is negative.
    duesCollected: 0 - paise(byCash(accounts).filter((e) => e.account === 'DUE')),
    walletCash: paise(byCash(accounts).filter((e) => e.account === 'WALLET')),
    cashTips: paise(byCash(tips)),
    topUps: ofType('TOPUP'),
    expenses: ofType('EXPENSE'),
    withdrawals: ofType('WITHDRAWAL'),
  };
  const bills = orders.filter((order) => isSale(order) && inside(order.bill));
  return {
    ...lines,
    methods,
    expected: lines.opening + lines.cashSales - lines.cashRefunds + lines.duesCollected
      + lines.walletCash + lines.cashTips + lines.topUps - lines.expenses - lines.withdrawals,
    bills: bills.length,
    sales: sum(bills.map((order) => billOf(order).total)),
    cancelled: orders.filter((order) => order.cancelled && inside(order.cancelled)).length,
  };
}

/** Each line's share of what its bill actually earned, after offers and discounts. */
function netByLine(order) {
  const bill = billOf(order);
  const lines = liveLines(order);
  const shares = distribute(bill.subtotal - bill.offer - bill.discount, lines.map(lineAmount));
  return lines.map((line, i) => ({ line, gross: lineAmount(line), net: shares[i] }));
}

const COLUMNS = {
  qty: { label: 'Quantity', type: 'qty' },
  bills: { label: 'Orders', type: 'count' },
  gross: { label: 'My Amount', type: 'money' },
  net: { label: 'Net Sales', type: 'money' },
  discount: { label: 'Discount', type: 'money' },
  charges: { label: 'Charges', type: 'money' },
  tax: { label: 'Tax', type: 'money' },
  roundOff: { label: 'Round Off', type: 'money' },
  total: { label: 'Grand Total', type: 'money' },
  paid: { label: 'Paid', type: 'money' },
  waived: { label: 'Waived', type: 'money' },
  balance: { label: 'Not Paid', type: 'money' },
  covers: { label: 'No. of Persons (Success Orders)', type: 'count' },
  tip: { label: 'Tip', type: 'money' },
};

function table(title, firstColumns, valueKeys, rows) {
  const total = Object.fromEntries(valueKeys.map((key) => [key, sum(rows.map((row) => row[key]))]));
  return {
    title,
    columns: [...firstColumns, ...valueKeys.map((key) => ({ key, ...COLUMNS[key] }))],
    rows,
    total,
  };
}

function groupRows(entries, keyOf, values) {
  const rows = new Map();
  for (const entry of entries) {
    const name = keyOf(entry) || '-';
    const row = rows.get(name) || { name };
    for (const [key, value] of Object.entries(values(entry))) row[key] = (row[key] || 0) + value;
    rows.set(name, row);
  }
  return [...rows.values()];
}

const first = (label) => [{ key: 'name', label }];

function byLine(title, label, keyOf) {
  return (u, sales) => table(title, first(label), ['qty', 'gross', 'net'],
    groupRows(sales.flatMap(netByLine), (entry) => keyOf(u, entry.line),
      (entry) => ({ qty: entry.line.qty, gross: entry.gross, net: entry.net }))
      .sort((a, b) => b.net - a.net));
}

const billValues = (order) => {
  const bill = billOf(order);
  return {
    bills: 1,
    gross: bill.subtotal,
    discount: bill.discount + bill.offer,
    charges: bill.service + bill.delivery + bill.container,
    tax: bill.tax,
    roundOff: bill.roundOff,
    total: bill.total,
    paid: bill.paid,
    waived: bill.waived,
    balance: bill.balance,
  };
};
const BILL_KEYS = ['gross', 'discount', 'charges', 'tax', 'roundOff', 'total', 'paid', 'waived', 'balance'];

const byBill = (title, label, keyOf) => (u, sales) => table(title, first(label), ['bills', ...BILL_KEYS],
  groupRows(sales, keyOf, billValues).sort((a, b) => b.total - a.total));

const newestFirst = (rows) => rows.sort((a, b) => b.name.localeCompare(a.name));
const nameIn = (u, kind, id, fallback) => u.get(kind, id)?.name || fallback;

const REPORTS = {
  category: byLine('Category Summary', 'Category',
    (u, line) => nameIn(u, 'categories', line.categoryId, 'Open Item')),
  item: byLine('Item Summary', 'Item', (u, line) => line.name),
  sales: (u, sales) => table('Sales Summary', first('Date'), ['bills', ...BILL_KEYS],
    newestFirst(groupRows(sales, (order) => order.bill.day, billValues))),
  order: (u, sales) => table('Order Summary', [
    { key: 'name', label: 'Order No.' },
    { key: 'day', label: 'Date' },
    { key: 'type', label: 'Order Type' },
  ], BILL_KEYS, sales
    .sort((a, b) => b.bill.at - a.bill.at)
    .map((order) => ({
      name: order.bill.text, day: order.bill.day, type: ORDER_TYPES[order.type], ...billValues(order),
    }))),
  executive: byBill('Executive Sales Summary', 'Assigned To', (order) => order.staffName || 'Not assigned'),
  employee: byBill('Employee Summary', 'Billed By', (order) => order.bill.by),
  group: byLine('Group Summary', 'Menu', (u, line) => nameIn(u, 'groups', line.groupId, 'Open Item')),
  variation: byLine('Variation Summary', 'Item and Variation', (u, line) => lineName(line)),
  cover: (u, sales) => table('Cover Size Report', first('Date'), ['covers'],
    newestFirst(groupRows(sales, (order) => order.bill.day, (order) => ({ covers: order.covers || 0 })))),
  tip: (u, sales, { from, to }) => table('Tip Summary', first('Payment Type'), ['tip'],
    groupRows(
      u.all('orders').flatMap((order) => order.tips || []).filter((t) => t.day >= from && t.day <= to),
      methodName,
      (tip) => ({ tip: tip.paise }),
    )),
  counter: byBill('Counter Summary', 'Till', (order) => order.origin),
};

export const REPORT_NAMES = {
  category: 'Category Summary',
  item: 'Item Summary',
  sales: 'Sales Summary',
  order: 'Order Summary',
  executive: 'Executive Sales Summary',
  employee: 'Employee Summary',
  group: 'Group Summary',
  variation: 'Variation Summary',
  cover: 'Cover Size Summary',
  tip: 'Tip Summary',
  counter: 'Counter Summary',
};

export function buildReport(u, name, range) {
  if (!Object.hasOwn(REPORTS, name)) return null;
  return REPORTS[name](u, salesBetween(u, range.from, range.to), range);
}

export function buildDashboard(u, day) {
  const sales = salesBetween(u, day, day);
  const total = (orders) => sum(orders.map((order) => billOf(order).total));
  const ofType = (type) => {
    const orders = sales.filter((order) => order.type === type);
    return { count: orders.length, total: total(orders) };
  };
  const all = u.all('orders');
  const onDay = (entry) => entry.day === day;
  const methods = {};
  for (const payment of all.flatMap((order) => order.payments || []).filter(onDay)) {
    methods[payment.method] = (methods[payment.method] || 0) + payment.paise;
  }
  for (const refund of all.flatMap((order) => order.refunds || []).filter(onDay)) {
    methods[refund.method] = (methods[refund.method] || 0) - refund.paise;
  }
  const taxes = {};
  for (const tax of sales.flatMap((order) => billOf(order).taxes)) {
    taxes[tax.label] = (taxes[tax.label] || 0) + tax.paise;
  }
  const auditOf = (...kinds) => {
    const entries = u.all('audit').filter((entry) => entry.day === day && kinds.includes(entry.kind));
    return { count: entries.length, paise: sum(entries.map((entry) => Math.abs(entry.paise || 0))) };
  };
  const short = u.all('days').filter((d) => d.day === day && !d.reopened && d.difference < 0);
  return {
    day,
    total: { count: sales.length, total: total(sales) },
    types: { DINE: ofType('DINE'), PICKUP: ofType('PICKUP'), DELIVERY: ofType('DELIVERY') },
    online: { count: 0, total: 0 },
    methods,
    discount: sum(sales.map((order) => billOf(order).discount + billOf(order).offer)),
    taxes: Object.entries(taxes).map(([label, paise]) => ({ label, paise })),
    expenses: sum(u.all('cash').filter((e) => onDay(e) && e.type === 'EXPENSE').map((e) => e.paise)),
    stats: {
      success: sales.length,
      cancelled: all.filter((order) => order.cancelled?.day === day).length,
      unpaid: sales.filter((order) => billOf(order).balance > 0).length,
      average: sales.length ? Math.round(total(sales) / sales.length) : 0,
      covers: sum(sales.map((order) => order.covers || 0)),
    },
    // Things worth a look. None of these is proof that money went missing.
    review: [
      { label: 'Dishes removed after KOT', ...auditOf('VOID') },
      { label: 'Cancelled bills', ...auditOf('CANCEL') },
      { label: 'Payments removed', ...auditOf('PAYMENT_REMOVED') },
      { label: 'Accepted less than the bill', ...auditOf('WAIVER') },
      { label: 'Complimentary orders', ...auditOf('COMPLIMENTARY') },
      { label: 'Large discounts approved', ...auditOf('DISCOUNT') },
      { label: 'Service charge removed', ...auditOf('SERVICE_CHARGE') },
      { label: 'Reprints', ...auditOf('REPRINT') },
      { label: 'Cash short at day end', count: short.length, paise: 0 - sum(short.map((d) => d.difference)) },
    ],
  };
}
