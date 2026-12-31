/**
 * What is printed on a bill or a KOT, as plain rows. The kitchen printer and
 * the browser both print these, so they cannot say different things.
 *
 * A row is { text } or { left, right }, with optional `bold`, `big`, `center`,
 * `rule` (a line across the paper), or { logo: true } for the restaurant's logo.
 */
import { ORDER_TYPES } from './config.js';
import { stamp, clockTime } from './day.js';
import { mulDiv, qtyText, rupees } from './money.js';
import { costOrder, liveLines, lineAmount, lineName } from './pricing.js';
import { methodName } from './reports.js';

const WORDS = {
  en: {
    bill: 'Bill No', date: 'Date', table: 'Table', customer: 'Customer', phone: 'Phone', subtotal: 'Sub Total',
    offer: 'Offer', discount: 'Discount', service: 'Service Charge', delivery: 'Delivery Charge',
    container: 'Container Charge', roundOff: 'Round Off', total: 'Grand Total', copy: 'DUPLICATE',
    free: 'COMPLIMENTARY', cancelled: 'CANCELLED', paid: 'Paid', balance: 'Balance', part: 'Part',
  },
  hi: {
    bill: 'बिल नं', date: 'दिनांक', table: 'टेबल', customer: 'ग्राहक', phone: 'फ़ोन', subtotal: 'उप योग',
    offer: 'ऑफ़र', discount: 'छूट', service: 'सेवा शुल्क', delivery: 'डिलीवरी शुल्क',
    container: 'पैकिंग शुल्क', roundOff: 'राउंड ऑफ', total: 'कुल राशि', copy: 'डुप्लीकेट',
    free: 'निःशुल्क', cancelled: 'रद्द', paid: 'भुगतान', balance: 'बकाया', part: 'भाग',
  },
};

export function billRows(order, settings, { language = settings.billLanguage } = {}) {
  const w = WORDS[language] || WORDS.en;
  const bill = costOrder(order, settings.tariff);
  const { restaurant } = settings;
  const rows = [];
  const add = (row) => rows.push(row);
  const amount = (label, paise, always = false) => {
    if (paise || always) add({ left: label, right: rupees(paise) });
  };

  add({ logo: true });
  add({ text: restaurant.name, center: true, big: true });
  for (const line of [restaurant.address, restaurant.phone]) if (line) add({ text: line, center: true });
  if (restaurant.gstin) add({ text: `GSTIN: ${restaurant.gstin}`, center: true });
  if (order.status === 'CANCELLED') add({ text: w.cancelled, center: true, bold: true });
  else if (order.printCount > 1) add({ text: w.copy, center: true, bold: true });
  add({ rule: true });
  add({ left: `${w.bill}: ${order.bill?.text || '-'}`, right: ORDER_TYPES[order.type] });
  add({ text: `${w.date}: ${stamp(order.bill?.at || order.openedAt, settings)}` });
  if (order.tableName) {
    add({
      left: `${w.table}: ${order.tableName}`,
      right: order.parentId ? `${w.part} ${order.part}/${order.partOf}` : '',
    });
  }
  if (order.customer?.name) add({ text: `${w.customer}: ${order.customer.name}` });
  if (order.customer?.phone) add({ text: `${w.phone}: ${order.customer.phone}` });
  if (order.type === 'DELIVERY' && order.customer?.address) {
    add({ text: [order.customer.address, order.customer.locality].filter(Boolean).join(', ') });
  }
  if (order.customer?.gstin) add({ text: `GSTIN: ${order.customer.gstin}` });
  add({ rule: true });
  for (const line of liveLines(order)) {
    add({ left: `${qtyText(line.qty)} x ${lineName(line)}`, right: rupees(lineAmount(line)) });
    for (const addon of line.addons) add({ text: `   + ${addon.name}${addon.qty > 1 ? ` x${addon.qty}` : ''}` });
  }
  add({ rule: true });
  amount(w.subtotal, bill.subtotal, true);
  amount(w.offer, -bill.offer);
  amount(order.complimentary ? w.free : w.discount, -bill.discount);
  amount(w.service, bill.service);
  amount(w.delivery, bill.delivery);
  amount(w.container, bill.container);
  for (const tax of bill.taxes) amount(`${tax.label} ${qtyText(tax.bps * 10)}%`, tax.paise, true);
  amount(w.roundOff, bill.roundOff);
  add({ left: w.total, right: rupees(bill.total), bold: true, big: true });
  // Rates on the bill are the ones in force when it was raised.
  for (const currency of order.currencies || settings.currencies) {
    add({ left: currency.code, right: rupees(mulDiv(bill.total, 100, currency.perUnitPaise)) });
  }
  for (const payment of order.payments) amount(methodName(payment), payment.paise);
  if (order.payments.length) amount(w.balance, bill.balance);
  add({ rule: true });
  if (restaurant.footer) add({ text: restaurant.footer, center: true });
  return rows;
}

export function kotRows(order, kot, settings, { groupIds = [] } = {}) {
  const lines = kot.lines.filter((line) =>
    line.qty > line.cancelled && (!groupIds.length || groupIds.includes(line.groupId)));
  if (!lines.length) return [];
  return [
    { text: `KOT ${kot.no}`, center: true, big: true },
    ...(kot.printCount > 1 ? [{ text: 'DUPLICATE', center: true, bold: true }] : []),
    {
      left: order.tableName ? `Table ${order.tableName}` : ORDER_TYPES[order.type],
      right: clockTime(kot.at, settings),
      bold: true,
    },
    { text: kot.by },
    { rule: true },
    ...lines.flatMap((line) => [
      { text: `${qtyText(line.qty - line.cancelled)} x ${line.name}`, bold: true },
      ...line.addons.map((addon) => ({ text: `   + ${addon}` })),
      ...(line.note ? [{ text: `   [Note] ${line.note}` }] : []),
    ]),
    ...(kot.comment ? [{ rule: true }, { text: kot.comment, bold: true }] : []),
  ];
}
