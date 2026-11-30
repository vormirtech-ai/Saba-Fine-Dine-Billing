/** The owner's day at a glance. */
import { ORDER_TYPES } from '../shared/config.js';
import { rupees, rupeesShort } from '../shared/money.js';
import { app, ask, can, go, watch } from '../core/app.js';
import { h, fill, icon, emptyState, page, tabs } from '../core/ui.js';

const PAYMENTS = [
  ['CASH', 'Cash'], ['CARD', 'Card'], ['WALLET', 'Wallet'], ['DUE', 'Due Payment'], ['OTHER', 'Other'],
];

function bars(entries, style) {
  const most = Math.max(1, ...entries.map(([, paise]) => paise));
  return h('div', { role: 'img', 'aria-label': entries.map(([name, paise]) => `${name} ${rupees(paise)}`).join(', ') },
    h('div.bars', { class: style }, entries.map(([, paise]) => h('div',
      h('span', `₹ ${rupeesShort(paise)}`), h('i', { style: { height: `${Math.max(0, (paise / most) * 80)}%` } })))),
    h('div.bar-names', entries.map(([name]) => h('span', name))));
}

export function dashboardView(root) {
  let day = app.snap.today;
  let tab = 'ALL';
  let data = null;
  let turn = 0;
  const body = page(root, 'Owner Dashboard', [
    h('label.row', 'Outlet', h('b', app.snap.settings.restaurant.name)),
  ]);

  async function load() {
    turn += 1;
    const mine = turn;
    const found = await ask('dashboard', { from: day }, { quiet: Boolean(data) });
    if (!found || mine !== turn || !body.isConnected) return;
    data = found;
    draw();
  }

  const figure = (label, value) => h('div', h('b', value), h('span', label));
  const card = (title, ...content) => h('div.card-box', h('h2', title), content);

  function draw() {
    const { types, total, stats } = data;
    const one = tab === 'ALL' ? null : types[tab];
    const mostPaid = Math.max(1, ...PAYMENTS.map(([id]) => data.methods[id] || 0));
    const paidTotal = Object.values(data.methods).reduce((a, b) => a + b, 0);
    fill(body,
      h('div.row',
        h('input', {
          type: 'date', value: day, 'aria-label': 'Day', style: { width: '170px' },
          onchange(event) { if (event.target.value) { day = event.target.value; load(); } },
        }),
        h('button.plain', { type: 'button', title: 'Refresh', 'aria-label': 'Refresh', onclick: load }, icon('refresh'))),
      h('div.cards',
        h('div.card-box',
          tabs([{ id: 'ALL', label: 'Total Sales' }, { id: 'DINE', label: 'Dine In' }, { id: 'PICKUP', label: 'Pick Up' }, { id: 'DELIVERY', label: 'Delivery' }],
            tab, (next) => { tab = next; draw(); }),
          one
            ? h('div.figures', figure(`${ORDER_TYPES[tab]} (${one.count})`, `₹ ${rupeesShort(one.total)}`))
            : h('div.figures',
              figure(`Total Sales - ${total.count} Orders`, `₹ ${rupeesShort(total.total)}`),
              Object.entries(types).map(([id, t]) => figure(`${ORDER_TYPES[id]} (${t.count})`, `₹ ${rupeesShort(t.total)}`))),
          bars(one ? [[ORDER_TYPES[tab], one.total]] : Object.entries(types).map(([id, t]) => [ORDER_TYPES[id], t.total]))),
        card('Online Orders',
          h('div.figures', figure('No. of Orders', String(data.online.count)), figure('Total Sales', `₹ ${rupeesShort(data.online.total)}`)),
          emptyState('There are no online orders.', 'No delivery platform is connected.')),
        card('Money received',
          h('b', `Total: ₹ ${rupeesShort(paidTotal)}`),
          h('small.muted', 'Counted on the day it was paid. Due is money still owed.'),
          PAYMENTS.map(([id, label]) => h('div.meter', h('span', label),
            h('i', h('span', { style: { width: `${Math.max(0, ((data.methods[id] || 0) / mostPaid) * 100)}%` } })),
            h('span', `₹ ${rupeesShort(data.methods[id] || 0)}`)))),
        card('Discount', data.discount
          ? [h('b', `Total Discount: ₹ ${rupeesShort(data.discount)}`), bars([['Discount', data.discount]], 'amber')]
          : emptyState('There are no discounts recorded')),
        card('Taxes', data.taxes.length
          ? data.taxes.map((tax) => h('div.row', h('span.grow', tax.label), `₹ ${rupees(tax.paise)}`))
          : emptyState('There are no taxes recorded')),
        card('Expenses', h('div.figures', figure('Paid out of the till', `₹ ${rupeesShort(data.expenses)}`))),
        card('Order Statistics', h('div.figures',
          figure('Success Orders', String(stats.success)), figure('Cancelled', String(stats.cancelled)),
          figure('Not paid in full', String(stats.unpaid)), figure('Average bill', `₹ ${rupeesShort(stats.average)}`),
          figure('Persons', String(stats.covers)))),
        card('Revenue Leakage',
          h('small.muted', 'Worth a look. These are not proof that money is missing.'),
          data.review.map((item) => h('div.row', h('span.grow', item.label), h('span', String(item.count)),
            h('b', item.label === 'Reprints' ? '' : `₹ ${rupeesShort(item.paise)}`))),
          can('takings') && h('button.link', { type: 'button', onclick: () => go('/module/audit') }, 'See who did what'))));
  }

  load();
  const stop = watch(load);
  return () => { turn += 1; stop(); };
}
