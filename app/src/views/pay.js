/** Payment pieces used by more than one screen. */
import { parseRupees, rupees } from '../shared/money.js';
import { costOrder } from '../shared/pricing.js';
import { billRows } from '../shared/receipt.js';
import { app, act, ask } from '../core/app.js';
import { h, alertBox, button, dialog, formDialog, toast } from '../core/ui.js';

/** Empty means "not entered". Returns null if what was typed is not an amount. */
export function readAmount(input) {
  if (!input.value.trim()) return undefined;
  return parseRupees(input.value);
}

/** Which other payment it was, such as Google Pay. */
export async function otherPayment(current = {}) {
  const options = app.snap.settings.otherPayments;
  if (!options.length) {
    await alertBox('No other payment types are set up. The Admin can add them in Configuration.');
    return null;
  }
  return formDialog('Other Payment Type', [
    { key: 'other', label: 'Other Payment Type', type: 'select', options, required: true },
    { key: 'ref', label: 'Reference or comment', type: 'textarea' },
  ], current, { yes: 'Yes', no: 'No', size: 'small' });
}

export async function showChange(change) {
  if (change > 0) await alertBox(`Return ₹${rupees(change)} to the customer.`, 'Return to Customer');
}

/** Settle & Save from a table's own tile. */
export function settleDialog(order) {
  const { balance } = costOrder(order, app.snap.settings.tariff);
  const pay = { method: 'CASH' };
  return dialog(`Settle & Save For - ${order.tableName || order.bill.text} [₹${rupees(balance)}]`, (close) => {
    const amount = (label) => h('input', { inputmode: 'decimal', autocomplete: 'off', placeholder: '0', 'aria-label': label });
    const handed = amount('Customer Paid');
    const tip = amount('Tip');
    const settlement = amount('Settlement Amount');
    const change = h('b.star', '0');
    const problem = h('p.problem', { role: 'alert' });
    const work = () => {
      const due = (readAmount(settlement) ?? balance) + (readAmount(tip) || 0);
      change.textContent = rupees(Math.max(0, (readAmount(handed) || 0) - due));
    };
    for (const input of [handed, tip, settlement]) input.addEventListener('input', work);
    const methods = [['CASH', 'Cash'], ['CARD', 'Card'], ['DUE', 'Due'], ['OTHER', 'Other'], ['PART', 'Part']];
    const radios = methods.map(([id, label]) => h('label', h('input', {
      type: 'radio', name: 'settle-method', checked: id === 'CASH',
      async onchange() {
        if (id === 'PART') { close(); location.hash = `/part/${order.id}`; return; }
        if (id === 'OTHER') {
          const other = await otherPayment();
          if (!other) { radios[0].firstChild.checked = true; Object.assign(pay, { method: 'CASH', other: '', ref: '' }); return; }
          Object.assign(pay, other);
        }
        pay.method = id;
      },
    }), label));
    async function save() {
      const values = [handed, tip, settlement].map(readAmount);
      if (values.includes(null)) { problem.textContent = 'Check the amounts.'; return; }
      const [customerPaid, tipPaise, settled] = values;
      const done = await act('settle', {
        orderId: order.id, rev: order.rev, ...pay, customerPaid, tip: tipPaise, settlement: settled,
      });
      if (!done) return;
      close(true);
      toast(`Bill ${done.billNo} settled`);
      showChange(done.change);
    }
    const line = (label, input) => h('label.field', h('span', label), input);
    return {
      body: h('form', { onsubmit: (event) => { event.preventDefault(); save(); } },
        h('b', 'Payment Type'), h('div.choices', radios),
        line('Customer Paid', handed),
        h('div', 'Return to Customer ', change),
        line('Tip', tip),
        line('Settlement Amount', settlement), problem,
        h('button.hidden', { type: 'submit', tabindex: '-1', 'aria-hidden': 'true' })),
      actions: [button('Cancel', () => close(), 'line'), button('Settle & Save', save, 'slate')],
    };
  }, { size: 'small' });
}

/** The bill as text. Nothing is sent until a member of staff sends it. */
export async function ebillDialog(orderId) {
  const found = await ask('order', { id: orderId });
  if (!found) return;
  const text = billRows(found.order, app.snap.settings)
    .filter((row) => !row.logo)
    .map((row) => (row.rule ? '----------------' : (row.right === undefined ? row.text : `${row.left}  ${row.right}`)))
    .join('\n');
  const phone = found.order.customer?.phone || '';
  // A ten-digit number is an Indian mobile number without its country code.
  const whatsapp = phone.length === 10 ? `91${phone}` : phone;
  await dialog('eBill', (close) => ({
    body: h('div.field',
      h('p', 'Automatic sending is not set up. Copy this bill, or open it in WhatsApp and send it yourself. Opening WhatsApp shares the bill and the customer’s number with it.'),
      h('pre', text)),
    actions: [
      button('Close', () => close(), 'line'),
      button('Copy', async () => {
        try { await navigator.clipboard.writeText(text); toast('Bill copied'); } catch {
          toast('This browser did not allow copying. Select the text instead.');
        }
      }, 'slate'),
      button('Open WhatsApp', () => {
        window.open(`https://wa.me/${whatsapp}?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
      }, 'red', { disabled: !phone }),
    ],
  }));
}
