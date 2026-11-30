/**
 * What each screen may read. Permissions are checked before any of these run;
 * a few also trim what they return to what the person's job needs.
 */
import { can, ORDER_TYPES } from './config.js';
import { isDay } from './day.js';
import { sum } from './money.js';
import { costOrder, liveLines } from './pricing.js';
import { buildDashboard, buildReport, dayTotals, isSale } from './reports.js';
import { refuse } from './unit.js';
import {
  ACTIVE, customerBalance, lastClose, ruleIsLive, settingsOf, tariffOf, text, today,
} from './orders.js';

const mine = (ctx) => (order) => !order.origin || order.origin === ctx.device;
const live = (u, kind) => u.all(kind).filter((doc) => !doc.archived)
  .sort((a, b) => (a.sort || 0) - (b.sort || 0) || String(a.name).localeCompare(String(b.name)));

function range(u, ctx, args) {
  const from = args.from || today(u, ctx);
  const to = args.to || from;
  if (!isDay(from) || !isDay(to) || from > to) refuse('Check the dates.');
  return { from, to };
}

function orderRow(u, ctx, order) {
  const bill = costOrder(order, tariffOf(u));
  const closedAt = lastClose(u, ctx.device)?.closedAt || 0;
  const paidWith = [...new Set(order.payments.map((p) => p.other || p.method))];
  return {
    id: order.id,
    rev: order.rev,
    no: order.bill?.text || '-',
    type: order.type,
    source: order.source,
    tableName: order.tableName,
    areaName: order.areaName,
    part: order.parentId ? `${order.part}/${order.partOf}` : '',
    phone: order.customer?.phone || '',
    customer: order.customer?.name || '',
    payment: paidWith.length ? paidWith : [order.payMode],
    subtotal: bill.subtotal,
    tax: bill.tax,
    discount: bill.discount + bill.offer,
    total: bill.total,
    balance: bill.balance,
    status: order.status,
    printCount: order.printCount,
    at: order.bill?.at || order.openedAt,
    dueAt: order.dueAt || null,
    mine: mine(ctx)(order),
    canCancel: mine(ctx)(order)
      && ['OPEN', 'BILLED', 'PAID', 'SETTLED', 'ADVANCE'].includes(order.status)
      && !(order.settledAt && order.settledAt <= closedAt),
  };
}

const customerCard = (u, customer) => ({
  ...customer,
  due: customerBalance(u, customer.id, 'DUE'),
  wallet: customerBalance(u, customer.id, 'WALLET'),
  points: customerBalance(u, customer.id, 'LOYALTY'),
});

export const QUERIES = {
  snapshot(u, ctx) {
    const { printers, ...settings } = settingsOf(u);
    const base = {
      now: ctx.now,
      today: today(u, ctx),
      settings,
      hasPrinters: printers.length > 0,
      areas: live(u, 'areas'),
      tables: live(u, 'tables'),
      staff: live(u, 'users').filter((user) => user.active).map(({ id, name, role }) => ({ id, name, role })),
    };
    // The kitchen and the riders have no business with prices or open bills.
    if (!can(ctx.user, 'floor')) return { ...base, orders: [], menu: null };
    return {
      ...base,
      menu: {
        groups: live(u, 'groups'),
        categories: live(u, 'categories'),
        items: live(u, 'items'),
        addonGroups: live(u, 'addonGroups'),
        offers: u.all('offers').filter((rule) => ruleIsLive(rule, base.today)),
        discounts: u.all('discounts').filter((rule) => ruleIsLive(rule, base.today)),
      },
      orders: u.all('orders')
        .filter((order) => mine(ctx)(order) && [...ACTIVE, 'HELD'].includes(order.status))
        .sort((a, b) => a.openedAt - b.openedAt),
    };
  },

  order(u, ctx, { id }) {
    const order = u.get('orders', id);
    if (!order) refuse('That order could not be found.', { status: 404 });
    if (can(ctx.user, 'floor')) return { order, bill: costOrder(order, tariffOf(u)) };
    return { order: { id, type: order.type, tableName: order.tableName, kots: order.kots }, bill: null };
  },

  kots(u, ctx) {
    const limit = settingsOf(u).kotLimitMinutes * 60000;
    return u.all('orders')
      .filter((order) => mine(ctx)(order) && !['CANCELLED', 'DISCARDED'].includes(order.status))
      .flatMap((order) => order.kots
        .filter((kot) => kot.status === 'NEW' || (kot.status === 'READY' && order.status !== 'SETTLED'))
        .map((kot) => ({
          ...kot,
          orderId: order.id,
          type: order.type,
          tableName: order.tableName,
          source: order.source,
          billNo: order.bill?.no ? order.bill.text : '',
          late: kot.status === 'NEW' && ctx.now - kot.at > limit,
          canCancel: order.status === 'OPEN',
        })))
      .sort((a, b) => b.at - a.at);
  },

  fulfilment(u, ctx) {
    const everything = can(ctx.user, 'kitchen') || can(ctx.user, 'bill');
    const seesMoney = can(ctx.user, 'bill') || can(ctx.user, 'delivery');
    const finished = (order) => (order.type === 'DINE'
      ? order.status === 'SETTLED'
      : ['DELIVERED', 'PICKED_UP'].includes(order.fulfilment));
    return u.all('orders')
      .filter((order) => mine(ctx)(order)
        && ['OPEN', 'BILLED', 'PAID', 'SETTLED'].includes(order.status)
        && order.kots.some((kot) => kot.status !== 'CANCELLED')
        && !finished(order)
        && (everything || order.type === 'DELIVERY'))
      .map((order) => ({
        id: order.id,
        rev: order.rev,
        type: order.type,
        source: order.source,
        tableName: order.tableName,
        no: order.bill?.no ? order.bill.text : '',
        at: order.openedAt,
        riderName: order.riderName || '',
        customer: order.type === 'DELIVERY' ? order.customer : null,
        balance: seesMoney ? costOrder(order, tariffOf(u)).balance : null,
        stage: order.fulfilment
          || (order.kots.some((kot) => kot.status === 'NEW') ? 'PREPARING' : 'FOOD_READY'),
        lines: order.kots.flatMap((kot) => kot.lines)
          .filter((line) => line.qty > line.cancelled)
          .map((line) => ({ name: line.name, qty: line.qty - line.cancelled, note: line.note })),
      }))
      .sort((a, b) => b.at - a.at);
  },

  orders(u, ctx, args) {
    const find = text(args.find, 40).toLowerCase();
    const dates = args.from ? range(u, ctx, args) : null;
    const onTab = (order) => {
      if (order.status === 'DISCARDED' || order.status === 'SPLIT') return false;
      if (args.tab === 'ADVANCE') return order.status === 'ADVANCE';
      if (args.tab === 'HELD') return order.status === 'HELD';
      if (args.tab === 'ONLINE') return order.source !== 'POS';
      if (['ADVANCE', 'HELD'].includes(order.status)) return false;
      // A table with no bill yet lives on Table View; counter orders have nowhere else.
      return Boolean(order.bill) || order.type !== 'DINE' || order.status === 'CANCELLED';
    };
    const rows = u.all('orders').filter((order) => onTab(order)
      && (!ORDER_TYPES[args.type] || order.type === args.type)
      && (!dates || (order.bill && order.bill.day >= dates.from && order.bill.day <= dates.to))
      && (!find || [order.bill?.text, order.customer?.phone, order.customer?.name, order.tableName]
        .some((value) => String(value || '').toLowerCase().includes(find))));
    rows.sort((a, b) => (b.bill?.at || b.openedAt) - (a.bill?.at || a.openedAt));
    return { rows: rows.slice(0, 300).map((order) => orderRow(u, ctx, order)), total: rows.length };
  },

  findBill(u, ctx, { number }) {
    const wanted = text(number, 20).toUpperCase();
    const order = wanted && u.all('orders').find((o) =>
      o.bill?.no && (o.bill.text === wanted || String(o.bill.no) === wanted));
    if (!order) refuse(`There is no bill numbered ${wanted || '(blank)'}.`, { status: 404 });
    return { id: order.id };
  },

  customers(u, ctx, { find }) {
    const wanted = text(find, 40).toLowerCase();
    if (wanted.length < 3) return [];
    return u.all('customers')
      .filter((c) => c.phone.includes(wanted) || c.name.toLowerCase().includes(wanted))
      .slice(0, 8)
      .map((customer) => customerCard(u, customer));
  },

  customer(u, ctx, { id }) {
    const customer = u.get('customers', id);
    if (!customer) refuse('That customer could not be found.', { status: 404 });
    const orders = u.all('orders').filter((order) => order.customer?.id === id && isSale(order));
    // Ten parts of one split bill are still one visit.
    const visits = new Set(orders.map((order) => order.parentId || order.id)).size;
    const counts = new Map();
    for (const line of orders.flatMap(liveLines)) {
      counts.set(line.name, (counts.get(line.name) || 0) + line.qty);
    }
    const spent = sum(orders.map((order) => costOrder(order, tariffOf(u)).total));
    return {
      customer: customerCard(u, customer),
      visits,
      favourite: [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || '',
      average: visits ? Math.round(spent / visits) : 0,
      since: orders.length ? orders.reduce((min, order) => Math.min(min, order.bill.at), Infinity) : null,
      orders: orders
        .filter((order) => order.bill.at > ctx.now - 31 * 86_400_000)
        .sort((a, b) => b.bill.at - a.bill.at)
        .slice(0, 25)
        .map((order) => ({
          id: order.id,
          no: order.bill.text,
          at: order.bill.at,
          lines: liveLines(order),
          total: costOrder(order, tariffOf(u)).total,
        })),
      ledger: u.all('ledger').filter((entry) => entry.customerId === id)
        .sort((a, b) => b.at - a.at).slice(0, 100),
    };
  },

  dues: (u) => u.all('customers').map((customer) => customerCard(u, customer))
    .filter((customer) => customer.due > 0)
    .sort((a, b) => b.due - a.due),

  reservations: (u, ctx) => u.all('reservations')
    .filter((r) => r.at > ctx.now - 86_400_000)
    .sort((a, b) => a.at - b.at),

  feedback: (u) => u.all('feedback').sort((a, b) => b.at - a.at).slice(0, 200),

  /** Entries only. The till's expected cash is for the owner to see. */
  cash(u, ctx, args) {
    const { from, to } = range(u, ctx, args);
    return u.all('cash')
      .filter((entry) => entry.day >= from && entry.day <= to)
      .sort((a, b) => b.at - a.at);
  },

  notifications(u, ctx) {
    const out = [];
    const { kotLimitMinutes } = settingsOf(u);
    if (can(ctx.user, 'kitchen')) {
      for (const kot of QUERIES.kots(u, ctx).filter((k) => k.late)) {
        out.push(`KOT ${kot.no} has passed ${kotLimitMinutes} minutes`);
      }
    }
    if (can(ctx.user, 'book')) {
      for (const r of u.all('reservations')) {
        if (r.status === 'BOOKED' && r.at > ctx.now - 900_000 && r.at < ctx.now + 3_600_000) {
          out.push(`Table for ${r.covers} under ${r.name} is due soon`);
        }
      }
    }
    if (can(ctx.user, 'bill')) {
      for (const order of u.all('orders')) {
        if (order.status === 'ADVANCE' && mine(ctx)(order) && order.dueAt < ctx.now + 3_600_000) {
          out.push(`Advance order for ${order.customer?.name || order.customer?.phone} is due soon`);
        }
      }
    }
    if (can(ctx.user, 'stock')) {
      for (const material of QUERIES.stock(u).materials) {
        if (material.qty <= material.lowQty) out.push(`${material.name} is running low`);
      }
    }
    return out;
  },

  stock(u) {
    const levels = new Map();
    const moves = u.all('stockMoves');
    for (const move of moves) levels.set(move.materialId, (levels.get(move.materialId) || 0) + move.qty);
    return {
      materials: live(u, 'materials').map((m) => ({ ...m, qty: levels.get(m.id) || 0 })),
      recipes: u.all('recipes'),
      moves: [...moves].sort((a, b) => b.at - a.at).slice(0, 100),
    };
  },

  menuAdmin: (u) => Object.fromEntries(
    ['areas', 'tables', 'groups', 'categories', 'items', 'addonGroups'].map((kind) => [kind, live(u, kind)]),
  ),

  /** Everyone sees their own hours; only the owner sees the roster. */
  hours: (u, ctx) => u.all('attendance')
    .filter((doc) => can(ctx.user, 'takings') || doc.userId === ctx.user.id)
    .sort((a, b) => b.day.localeCompare(a.day))
    .slice(0, 200)
    .map((doc) => ({
      ...doc,
      name: u.get('users', doc.userId)?.name || doc.name,
      minutes: Math.floor(sum(doc.spells.map((s) => (s.out || ctx.now) - s.in)) / 60000),
    })),

  report(u, ctx, args) {
    const report = buildReport(u, args.name, range(u, ctx, args));
    if (!report) refuse('That report does not exist.', { status: 404 });
    return report;
  },

  dashboard: (u, ctx, args) => buildDashboard(u, range(u, ctx, args).from),

  dayPreview(u, ctx) {
    const before = lastClose(u, ctx.device);
    return {
      first: !before,
      openBills: u.all('orders').filter((o) => mine(ctx)(o) && ACTIVE.includes(o.status)).length,
      totals: dayTotals(u, {
        from: before?.closedAt || 0, to: ctx.now, opening: before?.counted || 0, origin: ctx.device,
      }),
    };
  },

  days(u, ctx) {
    const latest = lastClose(u, ctx.device)?.id;
    return u.all('days')
      .sort((a, b) => b.closedAt - a.closedAt)
      .slice(0, 100)
      .map((day) => ({ ...day, latest: day.id === latest }));
  },

  audit(u, ctx, args) {
    const { from, to } = range(u, ctx, args);
    return u.all('audit')
      .filter((entry) => entry.day >= from && entry.day <= to)
      .sort((a, b) => b.at - a.at)
      .slice(0, 500);
  },

  admin: (u) => ({
    settings: settingsOf(u),
    users: live(u, 'users').map((user) => ({ ...user, hasPin: Boolean(u.get('secrets', user.id)) })),
    discounts: live(u, 'discounts'),
    offers: live(u, 'offers'),
    customers: u.all('customers').map(({ id, name, phone }) => ({ id, name, phone })),
  }),
};
