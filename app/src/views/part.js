/** Part Payment: whatever is not entered here is collected as cash. */
import { PAYMENT_LABELS } from '../shared/config.js';
import { rupees } from '../shared/money.js';
import { methodName } from '../shared/reports.js';
import { act, app, ask, go } from '../core/app.js';
import { h, fill, button, page, tabs, toast } from '../core/ui.js';
import { ebillDialog, readAmount, showChange } from './pay.js';

const TABS = [
  { id: 'CARD', label: 'Card' }, { id: 'WALLET', label: 'Wallets' },
  { id: 'OTHER', label: 'Other' }, { id: 'DUE', label: 'Due Payment' },
];

export function partView(root, { parts }) {
  const id = parts[1];
  let tab = 'CARD';
  const body = page(root, 'Part Payment');

  async function draw() {
    const found = await ask('order', { id });
    if (!found || !body.isConnected) return;
    const { order, bill } = found;
    if (order.status !== 'BILLED') { go(`/bill/${id}`); return; }

    const amount = h('input', { inputmode: 'decimal', autocomplete: 'off' });
    const other = h('select', app.snap.settings.otherPayments.map((name) => h('option', { value: name }, name)));
    const ref = h('input', { autocomplete: 'off' });
    const problem = h('p.problem', { role: 'alert' });
    const wrap = (label, input) => h('label.field', h('span', label), input);

    async function save(event) {
      event.preventDefault();
      const paise = readAmount(amount);
      if (!paise) { problem.textContent = 'Enter the amount captured.'; amount.focus(); return; }
      if (await act('addPayment', {
        orderId: id, rev: order.rev, method: tab, other: tab === 'OTHER' ? other.value : '', ref: ref.value, paise,
      })) draw();
    }

    async function finish() {
      const done = await act('settle', { orderId: id, rev: order.rev, method: 'CASH' });
      if (!done) return;
      toast(`Bill ${done.billNo} settled`);
      await showChange(done.change);
      go(order.type === 'DINE' ? '/tables' : `/order?type=${order.type}`);
    }

    fill(body,
      h('div.cards',
        h('div.card-box',
          h('div.figures',
            h('div', h('small', 'Bill No'), h('b', order.bill.text)),
            h('div', h('small', 'Payable Amount'), h('b', `₹${rupees(bill.total)}`))),
          tabs(TABS, tab, (next) => { tab = next; draw(); }),
          h('form.field', { onsubmit: save },
            tab === 'OTHER' && wrap('Other Payment Type', other),
            wrap('Captured Amount', amount),
            wrap('Comments', ref),
            problem,
            h('button.btn.red', { type: 'submit', disabled: bill.balance <= 0 }, 'Save'))),
        h('div.card-box',
          h('h2', 'Part Payment Details'),
          order.payments.map((payment) => h('div.row',
            h('span.grow', methodName(payment), payment.ref && h('small.muted', ` ${payment.ref}`)),
            h('b', `₹${rupees(payment.paise)}`),
            button('Remove', async () => {
              if (await act('removePayment', { orderId: id, rev: order.rev, paymentId: payment.id })) draw();
            }, 'line', { 'aria-label': `Remove ${methodName(payment)} ${rupees(payment.paise)}` }))),
          h('div.row', h('span.grow', `${PAYMENT_LABELS.CASH} (what is left)`), h('b', `₹${rupees(bill.balance)}`)),
          button('Settle & Save', finish, 'red'))),
      h('div.row',
        button('Back To Order', () => go(`/order?id=${id}`), 'line'),
        button('New Order', () => go('/order'), 'line'),
        button('Print', async () => {
          const done = await act('markPrinted', { orderId: id });
          if (done) draw();
        }),
        button('EBill', () => ebillDialog(id))));
  }

  draw();
  return undefined;
}
