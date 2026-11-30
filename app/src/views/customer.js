/** The customer panel on the order screen, and the windows it opens. */
import { qtyText, rupees } from '../shared/money.js';
import { lineName } from '../shared/pricing.js';
import { stamp } from '../shared/day.js';
import { app, act, ask, can } from '../core/app.js';
import { h, fill, icon, alertBox, button, dialog, emptyState, formDialog } from '../core/ui.js';

export function customerPanel({ customer, card, save, reload, offers, reorder }) {
  const value = (key) => card?.[key] || customer?.[key] || '';
  const inputs = {};
  const suggest = h('div.suggest');
  let timer;

  const read = () => Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value.trim()]));
  async function commit() {
    const next = read();
    const empty = !Object.values(next).some(Boolean);
    const digits = next.phone.replace(/\D/g, '');
    if (digits && (digits.length < 6 || digits.length > 15)) return; // still being typed
    if (empty && !customer) return;
    await save(empty ? null : { ...next, phone: digits });
  }

  async function look() {
    const found = await ask('customers', { find: inputs.phone.value }, { quiet: true });
    fill(suggest, (found || []).filter((c) => c.phone !== customer?.phone).map((c) => h('button', {
      type: 'button',
      // pointerdown comes before the box loses focus, which would hide this list.
      onpointerdown(event) { event.preventDefault(); choose(c); },
      onclick: (event) => { if (event.detail === 0) choose(c); },
    }, [c.phone, c.name, c.address].filter(Boolean).join('-'))));
  }

  function choose(c) {
    fill(suggest);
    for (const key of Object.keys(inputs)) inputs[key].value = c[key] || '';
    save({ phone: c.phone, name: c.name, address: c.address, locality: c.locality });
  }

  const make = (key, label, more = {}) => {
    inputs[key] = h('input', { value: value(key), autocomplete: 'off', 'aria-label': label, onchange: commit, ...more });
    return inputs[key];
  };
  const tool = (name, title, onclick, { on, ability = 'customers', needsCard = true } = {}) => can(ability) && h('button.plain', {
    type: 'button', title, 'aria-label': title, class: on ? 'on' : null, disabled: needsCard && !card, onclick,
  }, icon(name, 20));
  const update = async (changes) => {
    const done = await act('saveCustomer', { customer: { phone: card.phone, ...changes } });
    if (done) await reload();
    return Boolean(done);
  };

  return h('div.panel.customer',
    h('div.line', h('span', 'Mobile:'),
      make('phone', 'Mobile', {
        inputmode: 'tel', 'data-phone': '',
        oninput() { clearTimeout(timer); timer = setTimeout(look, 250); },
        onblur: () => setTimeout(() => fill(suggest), 150),
      }),
      h('div.row', (card?.tags || []).map((tag) => h('span.chip', tag, can('customers') && h('button', {
        type: 'button', 'aria-label': `Remove tag ${tag}`,
        onclick: () => update({ tags: card.tags.filter((t) => t !== tag) }),
      }, '×')))),
      suggest),
    h('div.line', h('span', 'Name:'), make('name', 'Name'),
      h('div.icons',
        tool('offer', 'Offers for this customer', offers),
        tool('history', 'Customer History', () => historyDialog(card.id, reorder)),
        tool('gst', 'Customer GST Information', () => formDialog('Customer GST Information', [
          { key: 'gstin', label: 'GST No.', placeholder: 'GST NUMBER' },
        ], card, { size: 'small', save: async (values) => {
          if (!(await update(values))) return false;
          // Read again so this number is printed on this bill too.
          await save({ phone: card.phone, name: card.name });
          return true;
        } })),
        tool('star', card?.favourite ? 'Remove from favourites' : 'Mark as favourite', () => update({ favourite: !card.favourite }), { on: card?.favourite }),
        tool('details', 'Customer Details', () => detailsDialog(card, update)),
        tool('wallet', 'Wallet', () => walletDialog(card, reload), { ability: 'bill' }),
        tool('bin', 'Clear customer from this order', () => save(null), { ability: 'floor', needsCard: false }))),
    h('div.line', h('span', 'Add:'), make('address', 'Address')),
    h('div.line', h('span', 'Locality:'), make('locality', 'Locality')));
}

export const detailsDialog = (card, update) => formDialog('Customer Details', [
  { key: 'email', label: 'Email' },
  { key: 'dob', label: 'Date of Birth', type: 'date' },
  { key: 'anniversary', label: 'Date of Anniversary', type: 'date' },
  { key: 'noUpdates', label: 'Do not send any Update', type: 'check' },
  { key: 'favourite', label: 'Mark as Favorite', type: 'check' },
  { key: 'tags', label: 'Customer Tags', type: 'multi', options: app.snap.settings.customerTags },
], card, { intro: 'Enter below information:', save: update });

export async function walletDialog(card, reload) {
  const { otherPayments } = app.snap.settings;
  const done = await formDialog('Virtual Wallet', [
    { key: 'type', label: 'What to do', type: 'select', required: true, options: [{ id: 'TOPUP', name: 'Top up' }, { id: 'REFUND', name: 'Refund' }] },
    { key: 'paise', label: 'Amount', type: 'money', required: true },
    { key: 'pay', label: 'Paid by', type: 'select', required: true, options: ['Cash', 'Card', ...otherPayments] },
  ], {}, {
    size: 'small',
    intro: `${card.name || card.phone} has ₹${rupees(card.wallet)} in their wallet.`,
    save: ({ type, paise, pay }) => act('walletEntry', { customerId: card.id, type, paise, ...methodOf(pay) }),
  });
  if (done) reload();
}

export const methodOf = (name) => ({ Cash: { method: 'CASH' }, Card: { method: 'CARD' } }[name] || { method: 'OTHER', other: name });

export async function historyDialog(customerId, reorder) {
  const found = await ask('customer', { id: customerId });
  if (!found) return;
  const { customer, orders } = found;
  const day = (at) => stamp(at, app.snap.settings).slice(0, 10);
  await dialog('Customer History', (close) => ({
    body: h('div.field',
      h('div.facts', h('b', `Name: ${customer.name || '-'}`), h('b', `Mobile: ${customer.phone}`)),
      h('div.facts',
        h('div', h('small', 'Max ordered'), found.favourite || '-'),
        h('div', h('small', 'Average bill'), found.visits ? `₹${rupees(found.average)}` : '-'),
        h('div', h('small', 'Coming since'), found.since ? day(found.since) : '-'),
        h('div', h('small', 'Visits did'), `${found.visits} times`),
        h('div', h('small', 'Due'), `₹${rupees(customer.due)}`),
        h('div', h('small', 'Wallet'), `₹${rupees(customer.wallet)}`),
        h('div', h('small', 'Loyalty points'), String(customer.points))),
      h('p', 'Past orders from the last month (up to 25)'),
      reorder && h('small.muted', 'Reordering adds only dishes available today, at today’s prices.'),
      orders.length ? orders.map((order) => h('div.card-box',
        h('div.row', h('b.grow', `Bill ${order.no}, ${day(order.at)}`), `₹${rupees(order.total)}`,
          reorder && button('Reorder', () => {
            const lines = order.lines.filter((line) => line.itemId);
            if (lines.length) { reorder(lines); close(true); } else alertBox('None of these dishes are on the menu.');
          }, 'line')),
        h('span', order.lines.map((line) => `${qtyText(line.qty)} x ${lineName(line)}`).join(', ')))) : emptyState('Records not available')),
  }));
}
