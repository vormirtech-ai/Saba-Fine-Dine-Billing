/** The list of bills, and one bill in full. */
import { ORDER_TYPES, PAYMENT_LABELS } from '../shared/config.js';
import { stamp } from '../shared/day.js';
import { qtyText, rupees } from '../shared/money.js';
import { lineAmount, lineName, unitPrice } from '../shared/pricing.js';
import { methodName } from '../shared/reports.js';
import { act, app, ask, can, go, watch } from '../core/app.js';
import { h, fill, button, dataTable, emptyState, formDialog, page, tabs, toast } from '../core/ui.js';
import { settleDialog } from './pay.js';

const STATUS_STYLE = (row) => {
  if (row.status === 'CANCELLED') return 'cancelled';
  if (row.status === 'PAID') return 'paid';
  return row.printCount ? 'printed' : '';
};

export function ordersView(root, { params }) {
  let tab = ['ONLINE', 'ADVANCE', 'HELD'].includes(params.tab) ? params.tab : 'CURRENT';
  let type = 'ALL';
  let filter = { find: '', from: '', to: '' };
  let cancelling = null;
  let result = null;
  let turn = 0;
  const body = h('div.page-body');
  fill(root, h('section.page', body));

  async function load() {
    turn += 1;
    const mine = turn;
    const found = await ask('orders', {
      tab, type, find: filter.find, from: filter.from || undefined, to: filter.to || filter.from || undefined,
    }, { quiet: Boolean(result) });
    // Ignore a slow answer to an earlier question.
    if (mine !== turn || !body.isConnected || !found) return;
    result = found;
    draw();
  }

  const link = (label, onclick) => h('button.link', { type: 'button', onclick }, label);

  function actions(row) {
    const list = [];
    if (tab === 'HELD') {
      if (row.mine) {
        list.push(link('Resume', () => go(`/order?id=${row.id}`)));
        list.push(link('Discard', async () => {
          if (await act('discardHold', { orderId: row.id, rev: row.rev })) load();
        }));
      }
    } else if (tab === 'ADVANCE') {
      list.push(link('View', () => go(`/bill/${row.id}`)));
      if (row.mine && can('bill')) {
        list.push(link('Send to Kitchen', async () => {
          if (await act('releaseAdvance', { orderId: row.id, rev: row.rev })) { toast('Sent to the kitchen'); load(); }
        }));
      }
    } else {
      list.push(link('View', () => go(`/bill/${row.id}`)));
      if (row.status === 'OPEN' && row.mine) list.push(link('Open', () => go(`/order?id=${row.id}`)));
      if (row.status === 'BILLED' && row.mine && can('settle')) list.push(link('Settle', () => settleRow(row)));
      if (row.no !== '-' && row.mine) {
        list.push(link('Reprint', () => act('markPrinted', { orderId: row.id }).then(load)));
      }
    }
    if (row.canCancel && tab !== 'HELD') list.push(link('Cancel', () => { cancelling = row.id; draw(); }));
    return h('div.row', list);
  }

  async function settleRow(row) {
    const found = await ask('order', { id: row.id });
    if (found) { await settleDialog(found.order); load(); }
  }

  function cancelForm(row) {
    const pin = h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'off', required: true });
    const reason = h('textarea', { rows: 1, required: true, maxlength: 120 });
    return h('form.cancel-form', {
      async onsubmit(event) {
        event.preventDefault();
        const done = await act('cancelOrder', {
          orderId: row.id, rev: row.rev, approverPin: pin.value, reason: reason.value,
        });
        if (!done) return;
        cancelling = null;
        toast(done.refunded ? `Cancelled. ₹${rupees(done.refunded)} was reversed.` : 'Order cancelled');
        load();
      },
    },
    h('label.field', h('span', 'Password', h('span.star', '*')), pin),
    h('label.field', h('span', 'Cancel Reason', h('span.star', '*')), reason),
    h('div.row', h('button.btn.red', { type: 'submit' }, 'Submit'),
      button('Close', () => { cancelling = null; draw(); }, 'line')));
  }

  function draw() {
    const money = (key) => (row) => rupees(row[key]);
    const columns = [
      { label: 'Order No.', get: (row) => h('b.star', row.no, row.source !== 'POS' && ` [${row.source}]`) },
      { label: 'Order Type', get: (row) => [
        `${ORDER_TYPES[row.type]}${row.tableName ? ` (${row.tableName})` : ''}`,
        h('br'), h('i', `(${row.areaName || ORDER_TYPES[row.type]})`),
        row.part && ` Part ${row.part}`, !row.mine && ' Another till',
      ] },
      { label: 'Customer Phone', get: (row) => row.phone },
      { label: 'Customer Name', get: (row) => row.customer },
      { label: 'Payment Type', get: (row) => row.payment.map((p) => PAYMENT_LABELS[p] || p).join(', ') },
      { label: 'My Amount (₹)', right: true, get: money('subtotal') },
      { label: 'Tax (₹)', right: true, get: money('tax') },
      { label: 'Discount (₹)', right: true, get: (row) => `(${rupees(row.discount)})` },
      { label: 'Grand Total (₹)', right: true, get: (row) => [
        h('b', rupees(row.total)),
        row.balance > 0 && row.status === 'BILLED' && h('small', h('br'), `Not paid ${rupees(row.balance)}`),
      ] },
      tab === 'ADVANCE'
        ? { label: 'Due', get: (row) => stamp(row.dueAt, app.snap.settings) }
        : { label: 'Created', get: (row) => stamp(row.at, app.snap.settings) },
      { label: 'Action', get: actions },
    ];
    const rows = (result?.rows || []).map((row) => ({ ...row, rowClass: STATUS_STYLE(row) }));
    const table = dataTable(columns, rows, {
      empty: tab === 'ONLINE'
        ? 'There are no online orders. No delivery platform is connected.'
        : 'There are no orders to show.',
    });
    const at = rows.findIndex((row) => row.id === cancelling);
    if (at >= 0) {
      table.querySelectorAll('tbody tr')[at].after(h('tr.inline', h('td', { colspan: columns.length }, cancelForm(rows[at]))));
    }
    const choose = (set) => (next) => { set(next); cancelling = null; result = null; draw(); load(); };
    fill(body,
      h('div.row',
        h('div.grow', tabs([
          { id: 'CURRENT', label: 'Current Order' }, { id: 'ONLINE', label: 'Online Order' },
          { id: 'ADVANCE', label: 'Advance Order' }, { id: 'HELD', label: 'Held' },
        ], tab, choose((next) => { tab = next; }))),
        button('Get Past Orders', async () => {
          const answer = await formDialog('Get Past Orders', [
            { key: 'from', label: 'From', type: 'date', required: true },
            { key: 'to', label: 'To', type: 'date', required: true },
          ], { from: filter.from || app.snap.today, to: filter.to || app.snap.today }, { size: 'small', yes: 'Show' });
          if (answer) { filter = { ...filter, ...answer }; load(); }
        }, 'redline'),
        button('← Back', () => go('/config'), 'redline')),
      tabs([
        { id: 'ALL', label: 'All', icon: 'grid' }, { id: 'DINE', label: 'Dine In', icon: 'dine' },
        { id: 'DELIVERY', label: 'Delivery', icon: 'delivery' }, { id: 'PICKUP', label: 'Pick Up', icon: 'pickup' },
      ], type, choose((next) => { type = next; })),
      h('div.row',
        h('form.row', { onsubmit(event) { event.preventDefault(); filter.find = event.target.elements.find.value; load(); } },
          h('input', { name: 'find', value: filter.find, placeholder: 'Search', 'aria-label': 'Search orders', style: { width: '170px' } }),
          h('button.btn.line', { type: 'submit' }, 'Search')),
        (filter.from || filter.find) && button(`Clear${filter.from ? ` (${filter.from} to ${filter.to})` : ''}`, () => {
          filter = { find: '', from: '', to: '' };
          load();
        }, 'line'),
        h('span.grow'),
        h('div.legend', [['Saved Bill', '#fff'], ['Printed Bill', '#bfe6c5'], ['Cancelled Bill', '#f7cbbf'], ['Paid', '#faedc9']]
          .map(([label, color]) => h('span', h('i', { style: { background: color } }), label)))),
      result ? table : h('p', 'Loading…'),
      result?.total > rows.length && h('p', `Showing the latest ${rows.length} of ${result.total}. Use Search or Get Past Orders to find older ones.`));
  }

  draw();
  load();
  const stop = watch(() => {
    // Redrawing would erase a password or reason being typed.
    if (!cancelling && !body.contains(document.activeElement?.closest?.('form'))) load();
  });
  return () => { turn += 1; stop(); };
}

export function orderDetailView(root, { parts }) {
  const id = parts[1];
  const body = page(root, 'Order Detail', [button('← Back', () => history.back(), 'redline')]);

  async function load() {
    const found = await ask('order', { id });
    if (!body.isConnected) return;
    if (!found) { fill(body, emptyState('That order could not be found.')); return; }
    const { order, bill } = found;
    const { settings } = app.snap;
    const when = (at) => (at ? stamp(at, settings) : '-');
    const joined = (entries) => entries.map((e) => `${methodName(e)} ${rupees(e.paise)}`).join(', ') || '-';
    const sumOf = (entries) => entries.reduce((total, e) => total + e.paise, 0);
    const facts = [
      ['Order No.', order.bill?.text], ['Billing User', order.bill?.by || order.openedBy],
      ['Customer Name', order.customer?.name], ['Customer Phone', order.customer?.phone],
      ['Customer Address', order.customer?.address], ['Customer Locality', order.customer?.locality],
      ['No. of Persons', order.covers || ''], ['Order Type', `${ORDER_TYPES[order.type]}${order.tableName ? ` (${order.tableName})` : ''}`],
      ['Payment Type', order.payments.length ? joined(order.payments) : PAYMENT_LABELS[order.payMode]],
      ['Total Tax', rupees(bill.tax)], ['Total Discount', `(${rupees(bill.discount + bill.offer)})`],
      ['Grand Total', rupees(bill.total)], ['Settlement Amount', order.status === 'SETTLED' ? rupees(bill.paid) : ''],
      ['Order Status', order.status === 'BILLED' && order.printCount ? 'PRINTED' : order.status],
      ['Printed', order.printCount ? `Yes (${order.printCount} time(s))` : 'No'],
      ['Assign to', order.staffName], ['Coupon Code', order.discounts.find((d) => d.source === 'COUPON')?.code],
      ['Paid', rupees(bill.paid)], ['Waived', bill.waived ? rupees(bill.waived) : ''],
      ['Tip', order.tips.length ? rupees(sumOf(order.tips)) : ''],
      ['Sub Order Type', order.areaName || ORDER_TYPES[order.type]],
      ['Settlement', order.settledBy ? `${order.settledBy}, ${when(order.settledAt)}` : ''],
      ['Sequence Name', { SHARED: 'Shared', DEVICE: 'This till' }[order.bill?.source]],
      ['Created', when(order.bill?.at || order.openedAt)],
      ['Split', order.parentId ? `Part ${order.part} of ${order.partOf}` : ''],
      ['Refunded', order.refunds.length ? joined(order.refunds) : ''],
    ];
    const live = order.lines.filter((line) => !line.voided);
    const gone = order.lines.filter((line) => line.voided);
    fill(body,
      order.cancelled && h('div.card-box', h('b.star', 'Cancelled'),
        `${when(order.cancelled.at)} by ${order.cancelled.by}, approved by ${order.cancelled.approvedBy}. Reason: ${order.cancelled.reason}`),
      h('div.card-box', h('div.facts', facts.map(([label, value]) => h('div', h('small', label), value || '-')))),
      h('h2', 'Order Items'),
      dataTable([
        { label: 'Item Name', get: (line) => [lineName(line), line.addons.map((a) => h('small', h('br'), `+ ${a.name}`))] },
        { label: 'Special Note', get: (line) => line.note || '--' },
        { label: 'Quantity', right: true, get: (line) => qtyText(line.qty) },
        { label: 'Unit Price', right: true, get: (line) => rupees(unitPrice(line)) },
        { label: 'Total Price', right: true, get: (line) => rupees(lineAmount(line)) },
      ], live),
      h('div.row', h('span.grow'), `Round Off ${rupees(bill.roundOff)}`, h('b', `Grand Total (₹) ${rupees(bill.total)}`)),
      gone.length > 0 && [h('h2', 'Removed Items'), dataTable([
        { label: 'Item Name', get: lineName },
        { label: 'Quantity', right: true, get: (line) => qtyText(line.qty) },
        { label: 'Reason', get: (line) => line.voided.reason },
        { label: 'Removed by', get: (line) => line.voided.by },
        { label: 'Approved by', get: (line) => line.voided.approvedBy },
      ], gone)],
      h('div.row',
        order.status === 'OPEN' || order.status === 'BILLED' || order.status === 'PAID'
          ? button('Open Order', () => go(`/order?id=${id}`)) : null,
        order.bill?.no && button('Reprint', () => act('markPrinted', { orderId: id }).then(load), 'slate'),
        order.bill?.no && can('customers') && button('Add Feedback', async () => {
          const done = await formDialog('Feedback', [
            { key: 'rating', label: 'Rating (1 to 5)', type: 'select', required: true, options: ['5', '4', '3', '2', '1'] },
            { key: 'comment', label: 'Comment', type: 'textarea' },
          ], {}, { size: 'small', save: (v) => act('saveFeedback', { orderId: id, rating: Number(v.rating), comment: v.comment }) });
          if (done) toast('Feedback saved');
        }, 'line')));
  }

  load();
  return undefined;
}
