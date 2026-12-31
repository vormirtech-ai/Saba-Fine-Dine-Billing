/**
 * The rules of an order: how dishes get on it, who may change the money, and
 * how it is paid. commands.js strings these together into what staff can do.
 *
 * Invariants:
 *  - Prices come from this till's own menu, never from the screen that asked.
 *  - Anything that makes a bill smaller names who did it, why, and who approved.
 *  - A kitchen docket is a copy taken when it was sent. It records what the
 *    kitchen was told, so later corrections never rewrite it.
 */
import { can, DEFAULT_SETTINGS, PAYMENT_METHODS, ORDER_TYPES } from './config.js';
import { businessDay } from './day.js';
import { sum, distribute, mulDiv, rupees, qtyText } from './money.js';
import { costOrder, liveLines, lineAmount, lineName } from './pricing.js';
import { refuse } from './unit.js';

/* ---------------------------------------------------------------- basics --- */

export const settingsOf = (u) => {
  const saved = u.get('settings', 'main') || {};
  return {
    ...structuredClone(DEFAULT_SETTINGS), ...saved,
    tariff: { ...DEFAULT_SETTINGS.tariff, ...(saved.tariff || {}) },
  };
};
export const tariffOf = (u) => settingsOf(u).tariff;
export const today = (u, ctx) => businessDay(ctx.now, settingsOf(u));

export function text(value, max = 120) {
  // Control characters could carry printer commands onto the paper.
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

export function whole(value, label, { min = 0, max = 1_000_000_000 } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) refuse(`Check the ${label}.`);
  return value;
}

export function audit(u, ctx, kind, message, more = {}) {
  const id = ctx.uid('aud');
  u.put('audit', {
    id, at: ctx.now, day: today(u, ctx), kind, message,
    by: ctx.user.name, byId: ctx.user.id, ...more,
  });
}

/** Returns who approved it, or tells the screen to ask for a PIN and a reason. */
export function approve(ctx, ability, reason, message) {
  if (ctx.preview) return ctx.user;
  const who = can(ctx.user, ability) ? ctx.user : (can(ctx.approver, ability) && ctx.approver);
  if (!who || !text(reason)) {
    refuse(message, {
      code: 'NEEDS_APPROVAL', status: 403, ability: who ? null : ability, needsReason: !text(reason),
    });
  }
  return who;
}

export function customerBalance(u, customerId, account) {
  return sum(u.all('ledger')
    .filter((entry) => entry.customerId === customerId && entry.account === account)
    .map((entry) => entry.paise));
}

export function ledger(u, ctx, entry) {
  u.put('ledger', { at: ctx.now, day: today(u, ctx), by: ctx.user.name, ...entry });
}

/* ----------------------------------------------------------- day locking --- */

export const lastClose = (u, origin) => u.all('days')
  .filter((day) => !day.reopened && (!day.origin || day.origin === origin))
  .reduce((latest, day) => (!latest || day.closedAt > latest.closedAt ? day : latest), null);

export function assertDayOpen(u, ctx, at) {
  const closed = lastClose(u, ctx.device);
  if (closed && at <= closed.closedAt) {
    refuse('That day has been closed. The owner must reopen it before this can change.');
  }
}

/* --------------------------------------------------------- load and save --- */

export const ACTIVE = ['OPEN', 'BILLED', 'PAID'];

/**
 * Whether this device may work on an order. With shared logins every phone
 * works on every table; otherwise an order belongs to the till that opened it.
 */
export const ours = (ctx, order) => Boolean(ctx.shared) || !order.origin || order.origin === ctx.device;

export function loadOrder(u, ctx, id, { rev, statuses } = {}) {
  const order = u.get('orders', id);
  if (!order) refuse('That order could not be found.', { status: 404 });
  if (!ours(ctx, order)) {
    refuse('This bill belongs to another till, so it can only be changed there.');
  }
  if (rev !== undefined && rev !== order.rev) {
    refuse('Somebody changed this order on another screen. Check it and try again.', { code: 'STALE' });
  }
  if (statuses && !statuses.includes(order.status)) {
    const why = {
      SETTLED: 'This bill is already settled.',
      CANCELLED: 'This order was cancelled.',
      SPLIT: 'This bill was split. Open one of its parts instead.',
      PAID: 'This bill is already paid.',
    };
    refuse(why[order.status] || 'That cannot be done at this stage of the order.');
  }
  return order;
}

export function storeOrder(u, ctx, order) {
  order.rev = (order.rev || 0) + 1;
  order.updatedAt = ctx.now;
  order.origin ||= ctx.device;
  if (!ctx.preview) useStock(u, ctx, order);
  u.put('orders', order);
  return order;
}

export const ordersOnTable = (u, ctx, tableId) => u.all('orders').filter((order) =>
  order.tableId === tableId && ACTIVE.includes(order.status) && ours(ctx, order));

export const unsentLines = (order) =>
  liveLines(order).filter((line) => !line.kotId && !line.movedFrom && !line.sent);

/** The figures on a bill may not move underneath money already taken for it. */
function assertUnpaid(order) {
  if (['BILLED', 'PAID'].includes(order.status) && (order.payments.length || order.waivers.length)) {
    refuse('Money has already been taken for this bill. Remove the payment first.');
  }
}

function reprice(order) {
  assertUnpaid(order);
  delete order.fixed;
}

/* ---------------------------------------------------------------- dishes --- */

function chosenAddons(u, item, variation, picks) {
  const groupIds = [...(variation?.addonGroupIds || []), ...(item.addonGroupIds || [])];
  const left = new Map();
  for (const pick of picks || []) {
    const key = `${pick.groupId}::${pick.optionId}`;
    left.set(key, (left.get(key) || 0) + whole(pick.qty, 'add-on quantity', { min: 1, max: 20 }));
  }
  const addons = [];
  for (const groupId of groupIds) {
    const group = u.get('addonGroups', groupId);
    if (!group) continue;
    let count = 0;
    for (const option of group.options) {
      const key = `${groupId}::${option.id}`;
      const qty = left.get(key) || 0;
      left.delete(key);
      if (!qty) continue;
      count += qty;
      addons.push({ groupId, id: option.id, name: option.name, paise: option.paise, qty });
    }
    if (count < group.min) refuse(`You have to select min ${group.min} addon(s) from group ${group.name}`);
    if (group.max && count > group.max) refuse(`You can select max ${group.max} addon(s).`);
  }
  if (left.size) refuse('One of those add-ons does not go with this dish. Choose them again.');
  return addons;
}

export function makeLine(u, ctx, spec) {
  const line = {
    id: text(spec.id, 60) || ctx.uid('ln'),
    qty: whole(spec.qty ?? 1000, 'quantity', { min: 1, max: 999000 }),
    note: text(spec.note),
    addons: [],
    addedAt: ctx.now,
  };
  if (spec.open) {
    const name = text(spec.open.name, 60);
    if (!name) refuse('Enter a name for the open item.');
    return {
      ...line, itemId: null, name, groupId: text(spec.groupId, 60), categoryId: null, open: true,
      unitPaise: whole(spec.open.paise, 'price', { min: 1, max: 100_000_000 }),
    };
  }
  const item = u.get('items', spec.itemId);
  if (!item || item.archived) refuse('That dish is no longer on the menu.');
  if (!item.available) refuse(`${item.name} is not available today.`);
  let variation = null;
  if (item.variations.length) {
    variation = item.variations.find((v) => v.id === spec.variationId);
    if (!variation) refuse(`Choose a variation of ${item.name}.`);
  }
  const unitPaise = item.askPrice
    ? whole(spec.pricePaise, 'price', { min: 1, max: 100_000_000 })
    : (variation?.pricePaise ?? item.pricePaise);
  return {
    ...line,
    itemId: item.id, name: item.name, groupId: item.groupId, categoryId: item.categoryId,
    diet: item.diet, variationId: variation?.id || null, variation: variation?.name || '',
    unitPaise,
    addons: chosenAddons(u, item, variation, spec.addons),
  };
}

/* ------------------------------------------------------------- discounts --- */

export function ruleIsLive(rule, day) {
  return Boolean(rule) && !rule.archived && rule.active !== false
    && (!rule.from || day >= rule.from) && (!rule.to || day <= rule.to);
}

const asDiscount = (rule, source) => ({
  source, ruleId: rule.id, label: rule.name, scope: rule.scope || 'ALL', mode: rule.mode,
  value: rule.value, maxPaise: rule.maxPaise || 0, minBillPaise: rule.minBillPaise || 0,
  stackable: Boolean(rule.stackable),
});

/** The best automatic discount this customer qualifies for, if any. */
export function customerRule(u, ctx, order) {
  const customer = order.customer?.id && u.get('customers', order.customer.id);
  if (!customer) return null;
  const day = today(u, ctx);
  const worth = (rule) => costOrder(
    { ...order, fixed: undefined, complimentary: null, discounts: [asDiscount(rule, 'CUSTOMER')] },
    tariffOf(u),
  ).discount;
  return u.all('discounts')
    .filter((rule) => ruleIsLive(rule, day) && (
      (rule.kind === 'CUSTOMER' && rule.customerId === customer.id)
      || (rule.kind === 'TAG' && (customer.tags || []).includes(rule.tag))))
    .sort((a, b) => worth(b) - worth(a))[0] || null;
}

/**
 * Discounts do not pile up unless the owner's rule says they may: the latest
 * choice replaces the one before, so a biller always sees one active discount.
 */
function setDiscount(order, source, entries) {
  reprice(order);
  const others = order.discounts.filter((d) => d.source !== source);
  const stacks = entries.every((entry) => entry.stackable);
  order.discounts = [
    ...(entries.length ? others.filter((d) => d.stackable || stacks) : others),
    ...entries,
  ];
}

function manualBps(u, order) {
  const bill = costOrder({ ...order, fixed: undefined, complimentary: null }, tariffOf(u));
  const given = sum(bill.applied.filter((rule) => rule.source === 'MANUAL').map((rule) => rule.amount));
  return bill.subtotal ? mulDiv(given, 10000, bill.subtotal) : 0;
}

/**
 * Checked whenever the order changes, not only when the discount is typed in:
 * ₹50 off a ₹500 bill is small until the other dishes have been taken off it.
 */
export function checkDiscount(u, ctx, order, reason) {
  const bps = manualBps(u, order);
  if (bps <= settingsOf(u).discountApprovalBps || bps <= (order.approvedDiscountBps || 0)) return;
  const who = approve(ctx, 'discount', reason, `A ${qtyText(bps * 10)}% discount needs a manager.`);
  order.approvedDiscountBps = bps;
  audit(u, ctx, 'DISCOUNT', `Approved a ${qtyText(bps * 10)}% discount on ${orderLabel(order)}`, {
    orderId: order.id, reason: text(reason), approvedBy: who.name,
    paise: mulDiv(costOrder({ ...order, fixed: undefined, discounts: [] }, tariffOf(u)).subtotal, bps, 10000),
  });
}

export const orderLabel = (order) => {
  if (order.bill) return `bill ${order.bill.text}`;
  return order.tableName ? `table ${order.tableName}` : `a ${ORDER_TYPES[order.type]} order`;
};

/* ------------------------------------------------- customer on the order --- */

export const cleanPhone = (value) => String(value ?? '').replace(/[^\d]/g, '');

export function upsertCustomer(u, ctx, fields) {
  const phone = cleanPhone(fields.phone);
  if (phone.length < 6 || phone.length > 15) refuse('Enter a valid mobile number.');
  // The id comes from the number, so two tills adding one guest agree on it.
  const id = `cus-${phone}`;
  const before = u.get('customers', id);
  const customer = before || { id, phone, name: '', address: '', locality: '', tags: [], firstSeen: ctx.now };
  for (const key of ['name', 'address', 'locality']) {
    if (text(fields[key])) customer[key] = text(fields[key], 200);
  }
  if (JSON.stringify(before) !== JSON.stringify(customer)) u.put('customers', customer);
  return customer;
}

/* ----------------------------------------------------------- order edits --- */

const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

/** Apply everything about an order except its dishes. */
export function applyDetails(u, ctx, order, draft, reason) {
  if (has(draft, 'covers')) order.covers = whole(draft.covers || 0, 'number of persons', { max: 500 });
  if (has(draft, 'comment')) order.comment = text(draft.comment, 300);
  if (has(draft, 'loyalty')) order.loyalty = Boolean(draft.loyalty);
  if (has(draft, 'feedbackSms')) order.feedbackSms = Boolean(draft.feedbackSms);
  if (has(draft, 'payMode')) {
    if (!PAYMENT_METHODS.includes(draft.payMode)) refuse('Choose how this bill will be paid.');
    order.payMode = draft.payMode;
  }
  if (has(draft, 'staffId')) {
    const staff = draft.staffId && u.get('users', draft.staffId);
    if (draft.staffId && !staff?.active) refuse('That member of staff is no longer active.');
    order.staffId = staff?.id || null;
    order.staffName = staff?.name || '';
  }

  if (has(draft, 'customer')) {
    const wanted = draft.customer;
    const before = order.customer?.id || null;
    if (!wanted) order.customer = null;
    else if (cleanPhone(wanted.phone)) {
      const c = upsertCustomer(u, ctx, wanted);
      order.customer = {
        id: c.id, phone: c.phone, name: c.name, address: c.address, locality: c.locality, gstin: c.gstin || '',
      };
    } else {
      order.customer = {
        id: null, phone: '', name: text(wanted.name), address: text(wanted.address, 200),
        locality: text(wanted.locality), gstin: '',
      };
    }
    if ((order.customer?.id || null) !== before) {
      assertUnpaid(order);
      const rule = customerRule(u, ctx, order);
      const had = order.discounts.some((d) => d.source === 'CUSTOMER');
      if (rule || had) setDiscount(order, 'CUSTOMER', rule ? [asDiscount(rule, 'CUSTOMER')] : []);
      if (order.bill && (rule || had)) {
        audit(u, ctx, 'DISCOUNT', `Customer discount changed on ${orderLabel(order)}`, {
          orderId: order.id, reason: rule?.name || 'Customer removed',
        });
      }
    }
  }

  let lowered = '';
  if (has(draft, 'discounts')) {
    const entries = (draft.discounts || []).slice(0, 10).map((d) => {
      if (!['PCT', 'FIXED'].includes(d.mode)) refuse('Choose a percentage or a fixed discount.');
      const why = text(d.reason);
      if (!why) refuse('Enter a reason for the discount.');
      if (d.scope !== 'ALL' && !u.get('groups', d.scope)) refuse('Choose what the discount applies to.');
      return {
        source: 'MANUAL', label: why, reason: why, scope: d.scope, mode: d.mode,
        value: whole(d.value, 'discount', { min: 1, max: d.mode === 'PCT' ? 10000 : 100_000_000 }),
      };
    });
    if (JSON.stringify(entries) !== JSON.stringify(order.discounts.filter((d) => d.source === 'MANUAL'))) {
      setDiscount(order, 'MANUAL', entries);
      if (entries.length) lowered = 'Changing the discount on a printed bill needs a manager.';
    }
  }
  if (has(draft, 'coupon')) {
    const code = text(draft.coupon, 30).toUpperCase();
    const before = order.discounts.find((d) => d.source === 'COUPON');
    if (code) {
      const rule = u.all('discounts').find((r) => r.kind === 'COUPON' && r.code === code);
      const used = rule ? u.all('orders').filter((o) => o.id !== order.id && !o.parentId
        && o.status !== 'CANCELLED' && o.discounts?.some((d) => d.ruleId === rule.id)).length : 0;
      const usable = ruleIsLive(rule, today(u, ctx)) && (!rule.usageLimit || used < rule.usageLimit);
      const subtotal = sum(liveLines(order).map(lineAmount));
      if (!usable || subtotal < (rule.minBillPaise || 0)) refuse('Relevant discount not found.');
      if (before?.ruleId !== rule.id) setDiscount(order, 'COUPON', [{ ...asDiscount(rule, 'COUPON'), code }]);
    } else if (before) setDiscount(order, 'COUPON', []);
  }
  if (has(draft, 'offerId') && (draft.offerId || null) !== (order.offer?.id || null)) {
    reprice(order);
    const offer = draft.offerId && u.get('offers', draft.offerId);
    if (draft.offerId && (!ruleIsLive(offer, today(u, ctx))
      || (offer.types?.length && !offer.types.includes(order.type)))) {
      refuse('That offer is not running for this order.');
    }
    order.offer = offer || null;
    if (offer) lowered = 'Adding an offer to a printed bill needs a manager.';
  }
  if (has(draft, 'charges')) {
    const next = {
      delivery: whole(draft.charges.delivery || 0, 'delivery charge', { max: 10_000_000 }),
      container: whole(draft.charges.container || 0, 'container charge', { max: 10_000_000 }),
      noService: Boolean(draft.charges.noService),
    };
    const now = order.charges;
    if (JSON.stringify(next) !== JSON.stringify(now)) {
      reprice(order);
      if (next.noService && !now.noService && (order.tariff || tariffOf(u)).serviceBps) {
        // On a large bill this gives away more than a discount that needs a manager.
        const who = approve(ctx, 'discount', reason, 'Removing the service charge needs a manager.');
        audit(u, ctx, 'SERVICE_CHARGE', `Service charge removed from ${orderLabel(order)}`, {
          orderId: order.id, reason: text(reason), approvedBy: who.name,
          paise: costOrder({ ...order, fixed: undefined }, tariffOf(u)).service,
        });
      }
      if (next.delivery < now.delivery || next.container < now.container) {
        lowered = 'Reducing a charge on a printed bill needs a manager.';
      }
      order.charges = next;
    }
  }
  if (has(draft, 'complimentary') && Boolean(draft.complimentary) !== Boolean(order.complimentary)) {
    reprice(order);
    if (draft.complimentary) {
      const who = approve(ctx, 'comp', reason, 'A complimentary order needs a manager.');
      order.complimentary = { reason: text(reason), approvedBy: who.name, at: ctx.now };
      audit(u, ctx, 'COMPLIMENTARY', `Made ${orderLabel(order)} complimentary`, {
        orderId: order.id, reason: text(reason), approvedBy: who.name,
        paise: costOrder({ ...order, complimentary: null }, tariffOf(u)).total,
      });
    } else order.complimentary = null;
  }

  if (lowered && order.bill) {
    // The guest has already been shown this total.
    const who = approve(ctx, 'discount', reason, lowered);
    audit(u, ctx, 'BILL_CHANGED', `Lowered ${orderLabel(order)} after it was raised`, {
      orderId: order.id, reason: text(reason), approvedBy: who.name,
      paise: costOrder(order, tariffOf(u)).total,
    });
    order.approvedDiscountBps = Math.max(order.approvedDiscountBps || 0, manualBps(u, order));
  }
  checkDiscount(u, ctx, order, reason);
}

export function newOrder(u, ctx, draft) {
  if (!ORDER_TYPES[draft.type]) refuse('Choose Dine In, Delivery or Pick Up.');
  const order = {
    id: text(draft.id, 60) || ctx.uid('ord'),
    type: draft.type, status: 'OPEN', origin: ctx.device, rev: 0,
    tableId: null, tableName: '', areaId: null, areaName: '',
    openedAt: ctx.now, openedBy: ctx.user.name, openedById: ctx.user.id,
    covers: 0, comment: '', staffId: null, staffName: '', customer: null,
    loyalty: true, feedbackSms: true, payMode: 'CASH', source: 'POS',
    lines: [], kots: [], discounts: [], offer: null, complimentary: null,
    charges: { delivery: 0, container: 0, noService: false },
    payments: [], waivers: [], tips: [], refunds: [], bill: null, printCount: 0,
  };
  if (draft.type === 'DINE') placeOnTable(u, order, draft.tableId);
  return order;
}

export function placeOnTable(u, order, tableId) {
  const table = u.get('tables', tableId);
  if (!table || table.archived) refuse('Choose a table first.');
  const area = u.get('areas', table.areaId);
  Object.assign(order, {
    tableId, tableName: table.name, areaId: table.areaId, areaName: area?.name || '',
  });
}

/** Turn what a screen sends into an order, whether new or already running. */
export function writeDraft(u, ctx, draft, { rev, reason, join = false, statuses } = {}) {
  if (!draft || typeof draft !== 'object') refuse('That order was empty. Please try again.');
  let order;
  if (draft.id && u.get('orders', draft.id)) {
    order = loadOrder(u, ctx, draft.id, { rev, statuses: statuses || ['HELD', 'OPEN', 'BILLED', 'ADVANCE'] });
    if (order.status === 'HELD') {
      order.lines = [];
      if (order.type === 'DINE') placeOnTable(u, order, draft.tableId || order.tableId);
    }
  } else {
    const there = draft.type === 'DINE' && draft.tableId && !ctx.preview
      ? ordersOnTable(u, ctx, draft.tableId) : [];
    if (there.length && join && there.length === 1 && there[0].status === 'OPEN') {
      // Two captains opened one blank table: the second docket joins the first.
      order = loadOrder(u, ctx, there[0].id);
    } else if (there.length && !draft.hold) {
      refuse(there[0].status === 'OPEN'
        ? `Table ${there[0].tableName} already has a running order. Open it from Table View.`
        : `Table ${there[0].tableName} still has a bill. Settle it first, or open it to add dishes.`);
    } else order = newOrder(u, ctx, draft);
  }

  const specs = Array.isArray(draft.lines) ? draft.lines : [];
  if (specs.length > 200) refuse('That is too many lines for one order.');
  if (specs.length) reprice(order);
  for (const spec of specs) {
    // A resend after a dropped connection must not ring the same dish twice.
    if (spec.id && order.lines.some((line) => line.id === spec.id)) continue;
    order.lines.push(makeLine(u, ctx, spec));
  }
  applyDetails(u, ctx, order, draft, reason);
  return order;
}

/* --------------------------------------------------------------- kitchen --- */

export function makeKot(u, ctx, order) {
  const lines = unsentLines(order);
  if (!lines.length) return null;
  const kot = {
    id: ctx.uid('kot'),
    no: u.next(`kot:${today(u, ctx)}`),
    at: ctx.now, day: today(u, ctx), by: ctx.user.name, status: 'NEW', printCount: 0,
    comment: order.comment,
    // Copied, not referenced: see the note at the top of this file.
    lines: lines.map((line) => ({
      id: line.id, name: lineName(line), qty: line.qty, note: line.note, groupId: line.groupId,
      addons: line.addons.map((a) => (a.qty > 1 ? `${a.name} x${a.qty}` : a.name)),
      cancelled: 0,
    })),
  };
  for (const line of lines) line.kotId = kot.id;
  order.kots.push(kot);
  return kot;
}

/** Take some or all of a line off. It stays on the order as a voided line. */
export function voidFromLine(u, ctx, order, line, qty, { reason, approvedBy }) {
  if (qty < line.qty) {
    const gone = { ...structuredClone(line), id: ctx.uid('ln'), qty, kotLineId: line.kotLineId || line.id };
    if (line.amountPaise !== undefined) {
      [gone.amountPaise, line.amountPaise] = distribute(line.amountPaise, [qty, line.qty - qty]);
    }
    line.qty -= qty;
    gone.voided = { at: ctx.now, by: ctx.user.name, reason, approvedBy };
    order.lines.push(gone);
  } else {
    line.voided = { at: ctx.now, by: ctx.user.name, reason, approvedBy };
  }
  const kot = order.kots.find((k) => k.id === line.kotId);
  const onKot = kot?.lines.find((l) => l.id === (line.kotLineId || line.id));
  if (onKot) {
    onKot.cancelled = Math.min(onKot.qty, onKot.cancelled + qty);
    if (kot.lines.every((l) => l.cancelled >= l.qty)) kot.status = 'CANCELLED';
  }
}

/* ----------------------------------------------------------------- stock --- */

/**
 * Stock leaves once, when a bill is raised, and comes back if the bill changes.
 * The order remembers what it used, so running this twice changes nothing.
 * shortcut: parts of a split bill do not move stock; the order they were cut
 * from already did. Voiding a dish on a part needs a manual stock adjustment.
 */
function useStock(u, ctx, order) {
  if (order.parentId) return;
  const used = order.stockUsed || {};
  if (!order.bill && !Object.keys(used).length) return;
  const want = {};
  if (order.bill && order.status !== 'CANCELLED') {
    for (const line of liveLines(order)) {
      const keys = [`${line.itemId}:${line.variationId || ''}`,
        ...line.addons.flatMap((a) => Array(a.qty).fill(`addon:${a.groupId}:${a.id}`))];
      for (const key of keys) {
        for (const part of u.get('recipes', key)?.parts || []) {
          want[part.materialId] = (want[part.materialId] || 0) + mulDiv(part.qty, line.qty, 1000);
        }
      }
    }
  }
  for (const materialId of new Set([...Object.keys(want), ...Object.keys(used)])) {
    const change = (used[materialId] || 0) - (want[materialId] || 0);
    if (change) {
      u.put('stockMoves', {
        id: ctx.uid('stk'), materialId, qty: change, type: change < 0 ? 'SALE' : 'SALE_RETURN',
        orderId: order.id, at: ctx.now, day: today(u, ctx), by: ctx.user.name, note: '',
      });
    }
  }
  order.stockUsed = want;
}

/* ----------------------------------------------------------------- money --- */

/** Give the order its invoice number and freeze the rates it was charged at. */
export function raiseBill(u, ctx, order) {
  if (!liveLines(order).length) refuse('Add at least one dish first.');
  checkDiscount(u, ctx, order);
  if (order.bill) return;
  order.bill = { ...ctx.takeNumber(u), at: ctx.now, day: today(u, ctx), by: ctx.user.name };
  order.tariff = order.tariff || structuredClone(tariffOf(u));
  order.currencies = structuredClone(settingsOf(u).currencies);
  order.status = 'BILLED';
}

export function pay(u, ctx, order, { method, other, ref, paise, advance = false }) {
  if (!PAYMENT_METHODS.includes(method)) refuse('Choose one of the listed payment types.');
  const settings = settingsOf(u);
  if (method === 'OTHER' && !settings.otherPayments.includes(other)) {
    // An unknown name would become its own column in the day's takings.
    refuse('Choose one of the listed payment types.');
  }
  whole(paise, 'payment amount', { min: 1 });
  const { balance } = costOrder(order, settings.tariff);
  if (paise > balance) refuse(`Only ${rupees(Math.max(0, balance))} is left to pay.`);

  const payment = {
    id: ctx.uid('pay'), method, other: method === 'OTHER' ? other : '', ref: text(ref),
    paise, at: ctx.now, day: today(u, ctx), by: ctx.user.name, advance,
  };
  if (method === 'DUE' || method === 'WALLET') {
    const customerId = order.customer?.id;
    if (!customerId) refuse('Customer phone is mandatory.');
    if (method === 'WALLET' && customerBalance(u, customerId, 'WALLET') < paise) {
      refuse('There is not enough money in this customer’s wallet.');
    }
    if (method === 'DUE' && settings.creditLimitPaise
      && customerBalance(u, customerId, 'DUE') + paise > settings.creditLimitPaise) {
      refuse('This would take the customer over their credit limit.');
    }
    ledger(u, ctx, {
      id: `${payment.id}:${method}`, customerId, account: method,
      paise: method === 'DUE' ? paise : -paise, type: 'BILL', orderId: order.id,
    });
  }
  order.payments.push(payment);
  audit(u, ctx, 'PAYMENT', `Took ${rupees(paise)} by ${payment.other || method} for ${orderLabel(order)}`, {
    orderId: order.id, paise,
  });
  return payment;
}

/** Put back whatever a payment did to the customer's due or wallet balance. */
export function undoLedger(u, ctx, order, payment) {
  if (payment.method !== 'DUE' && payment.method !== 'WALLET') return;
  const original = u.get('ledger', `${payment.id}:${payment.method}`);
  if (!original) return;
  ledger(u, ctx, {
    id: `${original.id}:undo`, customerId: original.customerId, account: original.account,
    paise: -original.paise, type: 'REVERSAL', orderId: order.id,
  });
}

export function closeOrder(u, ctx, order) {
  order.status = 'SETTLED';
  order.settledAt = ctx.now;
  order.settledDay = today(u, ctx);
  order.settledBy = ctx.user.name;
  const { earnPerRupees } = settingsOf(u).loyalty;
  const { total } = costOrder(order, tariffOf(u));
  const points = order.loyalty && order.customer?.id && earnPerRupees > 0
    ? Math.floor(total / (earnPerRupees * 100)) : 0;
  if (points && !u.get('ledger', `${order.id}:points`)) {
    ledger(u, ctx, {
      id: `${order.id}:points`, customerId: order.customer.id, account: 'LOYALTY',
      paise: points, type: 'EARNED', orderId: order.id,
    });
  }
}

/** Collect what is owed. `settlement` left empty means the whole balance. */
export function collect(u, ctx, order, args) {
  const { balance } = costOrder(order, tariffOf(u));
  if (balance < 0) refuse('More has been paid than this bill comes to. Remove a payment first.');
  const amount = args.settlement ?? balance;
  whole(amount, 'settlement amount');
  if (amount > balance) refuse(`Only ${rupees(balance)} is left to pay. Enter any extra as a tip.`);
  const tip = whole(args.tip || 0, 'tip', { max: 100_000_000 });
  const handed = whole(args.customerPaid || 0, 'customer paid amount');
  if (handed && handed < amount + tip) {
    refuse(`The customer still has ${rupees(amount + tip - handed)} to pay.`);
  }
  const short = balance - amount;
  if (short) {
    const who = approve(ctx, 'waive', args.reason,
      `The settlement is ${rupees(short)} less than the bill. A manager must approve the difference.`);
    order.waivers.push({
      id: ctx.uid('wav'), paise: short, reason: text(args.reason), approvedBy: who.name,
      at: ctx.now, day: today(u, ctx),
    });
    audit(u, ctx, 'WAIVER', `Accepted ${rupees(short)} less on ${orderLabel(order)}`, {
      orderId: order.id, paise: short, reason: text(args.reason), approvedBy: who.name,
    });
  }
  if (amount) pay(u, ctx, order, { ...args, paise: amount });
  if (tip) {
    if (!['CASH', 'CARD', 'OTHER'].includes(args.method)) refuse('Take the tip by cash, card or another payment type.');
    order.tips.push({
      paise: tip, method: args.method, other: args.method === 'OTHER' ? text(args.other, 40) : '',
      at: ctx.now, day: today(u, ctx), by: ctx.user.name,
    });
  }
  return { change: handed ? handed - amount - tip : 0 };
}
