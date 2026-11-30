/**
 * What a bill comes to. Pure arithmetic: no clock, no database, no screen.
 *
 * Order of work: lines and add-ons, then the offer, then discounts, then
 * taxable charges, then tax, then untaxed charges, then round-off. A tip is
 * never part of the total, so it can never be mistaken for a sale.
 *
 * Invariant: a split bill that nobody has repriced uses the share it was given
 * (`order.fixed`), because recalculating each share separately would round
 * each one and collect more than the table was charged. Ten shares of ₹3,525
 * would come to ₹3,530.
 */
import { sum, percentOf, priceFor, toNearestRupee, distribute, mulDiv } from './money.js';

export const liveLines = (order) => order.lines.filter((line) => !line.voided);

export const unitPrice = (line) =>
  line.unitPaise + sum((line.addons || []).map((addon) => addon.paise * addon.qty));

/** A split line carries its own share of the money; otherwise price it. */
export const lineAmount = (line) => line.amountPaise ?? priceFor(unitPrice(line), line.qty);

/** One name for a dish, so the docket, bill and screen cannot disagree. */
export const lineName = (line) => (line.variation ? `${line.name} (${line.variation})` : line.name);

/** Money given away by a buy-X-get-Y offer, as an amount for each line. */
export function offerByLine(lines, offer) {
  const off = lines.map(() => 0);
  if (!offer) return off;
  const plates = (line) => Math.floor(line.qty / 1000);
  const same = offer.buyItemId === offer.getItemId;
  const count = (id) => sum(lines.filter((l) => l.itemId === id).map(plates));
  const sets = same
    ? Math.floor(count(offer.buyItemId) / (offer.buyQty + offer.getQty))
    : Math.min(
      Math.floor(count(offer.buyItemId) / offer.buyQty),
      Math.floor(count(offer.getItemId) / offer.getQty),
    );
  let free = sets * offer.getQty;
  const eligible = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => line.itemId === offer.getItemId)
    .sort((a, b) => unitPrice(a.line) - unitPrice(b.line));
  for (const { line, index } of eligible) {
    const take = Math.min(free, plates(line));
    off[index] = Math.min(lineAmount(line), mulDiv(lineAmount(line), take * 1000, line.qty));
    free -= take;
  }
  return off;
}

export function costOrder(order, currentTariff) {
  // Once a bill exists its rates are frozen; a new tax rate must not change it.
  const tariff = order.tariff || currentTariff;
  const lines = liveLines(order);
  const payments = order.payments || [];
  const paid = sum(payments.map((p) => p.paise));
  const waived = sum((order.waivers || []).map((w) => w.paise));
  const finish = (bill) => ({
    ...bill, itemCount: lines.length, paid, waived, balance: bill.total - paid - waived,
  });

  if (order.fixed) return finish(structuredClone(order.fixed));

  const amounts = lines.map(lineAmount);
  const subtotal = sum(amounts);
  const offers = offerByLine(lines, order.offer);
  const remaining = amounts.map((amount, i) => amount - offers[i]);
  const offerTotal = sum(offers);

  const applied = [];
  for (const rule of order.discounts || []) {
    const hit = lines.map((line) => rule.scope === 'ALL' || line.groupId === rule.scope);
    const base = sum(remaining.filter((_, i) => hit[i]));
    if (base <= 0 || (rule.minBillPaise && subtotal < rule.minBillPaise)) {
      applied.push({ ...rule, amount: 0 });
      continue;
    }
    const wanted = rule.mode === 'PCT' ? percentOf(base, rule.value) : rule.value;
    const amount = Math.min(base, wanted, rule.maxPaise || Infinity);
    distribute(amount, remaining.map((value, i) => (hit[i] ? value : 0)))
      .forEach((share, i) => { remaining[i] -= share; });
    applied.push({ ...rule, amount });
  }
  let discount = sum(applied.map((rule) => rule.amount));
  let net = subtotal - offerTotal - discount;

  if (order.complimentary) {
    // The value stays visible for the owner; only the amount payable is zero.
    discount += net;
    return finish({
      subtotal, offer: offerTotal, discount, applied, service: 0, delivery: 0, container: 0,
      taxable: 0, taxes: [], tax: 0, roundOff: 0, total: 0, complimentaryValue: net,
    });
  }

  const charges = order.charges || {};
  const service = charges.noService ? 0 : percentOf(net, tariff.serviceBps || 0);
  const delivery = charges.delivery || 0;
  const container = charges.container || 0;
  const extra = delivery + container;
  const taxableGross = net + service + (tariff.taxCharges ? extra : 0);
  const untaxed = tariff.taxCharges ? 0 : extra;
  const rates = tariff.taxes || [];
  const allBps = sum(rates.map((rate) => rate.bps));

  let taxAmounts;
  let taxable = taxableGross;
  if (tariff.taxInclusive) {
    taxable = mulDiv(taxableGross, 10000, 10000 + allBps);
    taxAmounts = rates.length ? distribute(taxableGross - taxable, rates.map((r) => r.bps)) : [];
  } else {
    taxAmounts = rates.map((rate) => percentOf(taxableGross, rate.bps));
  }
  const taxes = rates.map((rate, i) => ({ label: rate.label, bps: rate.bps, paise: taxAmounts[i] }));
  const tax = sum(taxAmounts);
  const exact = taxable + tax + untaxed;
  const total = tariff.roundOff ? toNearestRupee(exact) : exact;

  return finish({
    subtotal, offer: offerTotal, discount, applied, service, delivery, container,
    taxable, taxes, tax, roundOff: total - exact, total, complimentaryValue: 0,
  });
}

/**
 * Cut a bill into parts. `quantities[part][line]` is thousandths of a plate and
 * `weights[part]` is how much of the money that part takes; pass null for
 * weights to let each part follow the dishes placed on it.
 */
export function cutBill(order, tariff, quantities, weights) {
  const lines = liveLines(order);
  const whole = costOrder(order, tariff);
  const perLine = lines.map((line, l) =>
    distribute(lineAmount(line), weights || quantities.map((part) => part[l])));
  const subtotals = quantities.map((_, p) => sum(perLine.map((shares) => shares[p])));
  const by = weights || subtotals;
  const share = (amount) => distribute(amount, by);
  // Whole rupees stay whole when round-off is on, so nobody is asked for 50 paise.
  const step = whole.total % 100 === 0 && (order.tariff || tariff).roundOff ? 100 : 1;
  const totals = distribute(whole.total / step, by).map((units) => units * step);
  const fields = {};
  for (const key of ['offer', 'discount', 'service', 'delivery', 'container', 'taxable', 'complimentaryValue']) {
    fields[key] = share(whole[key]);
  }
  const taxShares = whole.taxes.map((tax) => share(tax.paise));
  const appliedShares = whole.applied.map((rule) => share(rule.amount));
  const untaxed = (order.tariff || tariff).taxCharges ? [] : ['delivery', 'container'];

  return quantities.map((part, p) => {
    const taxes = whole.taxes.map((tax, t) => ({ ...tax, paise: taxShares[t][p] }));
    const tax = sum(taxes.map((entry) => entry.paise));
    const exact = fields.taxable[p] + tax + sum(untaxed.map((key) => fields[key][p]));
    return {
      lines: lines
        .map((line, l) => ({ line, qty: part[l], amountPaise: perLine[l][p] }))
        .filter((entry) => entry.qty > 0 || entry.amountPaise > 0),
      fixed: {
        subtotal: subtotals[p],
        ...Object.fromEntries(Object.entries(fields).map(([key, shares]) => [key, shares[p]])),
        applied: whole.applied.map((rule, r) => ({ ...rule, amount: appliedShares[r][p] })),
        taxes,
        tax,
        roundOff: totals[p] - exact,
        total: totals[p],
      },
    };
  });
}
