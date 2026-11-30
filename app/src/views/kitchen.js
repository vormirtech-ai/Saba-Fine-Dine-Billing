/** Live View: orders on their way out, and the kitchen's KOT board. */
import { ORDER_TYPES } from '../shared/config.js';
import { qtyText, rupees } from '../shared/money.js';
import { act, app, ask, can, go, now, watch } from '../core/app.js';
import { h, fill, icon, button, emptyState, formDialog, tabs, toast } from '../core/ui.js';

const COLORS = {
  DELIVERY: ['Delivery', '#0b7a1e', '#fff'],
  LATE: ['Limit Exceed', '#e8590c', '#111'],
  DINE: ['Dine In', '#fcb316', '#221a00'],
  PICKUP: ['Pick Up', '#1098ad', '#071f23'],
};
const STAGES = {
  PREPARING: 'Preparing', FOOD_READY: 'Food Ready', DISPATCHED: 'Dispatched', DELIVERED: 'Delivered', PICKED_UP: 'Picked Up',
};

const clock = (ms) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
};

export function liveView(root, { params }) {
  const kitchen = can('kitchen');
  const kitchenOnly = kitchen && !can('bill');
  let tab = params.tab === 'kot' || kitchenOnly ? 'kot' : 'order';
  let type = 'ALL';
  let stage = '';
  let details = true;
  let find = '';
  let kots = [];
  let orders = [];
  let closed = false;
  let loading = false;
  let again = false;

  const body = h('div.page-body');
  const head = h('div');

  async function load() {
    if (loading) { again = true; return; }
    loading = true;
    do {
      again = false;
      const [a, b] = await Promise.all([
        kitchen ? ask('kots', {}, { quiet: true }) : [],
        ask('fulfilment', {}, { quiet: true }),
      ]);
      // With the till out of reach, keep showing the last known tickets.
      kots = a || kots;
      orders = b || orders;
    } while (again);
    loading = false;
    if (!closed) draw();
  }

  const readyBox = (kind, placeholder) => kitchen && h('form.row', {
    async onsubmit(event) {
      event.preventDefault();
      const input = event.target.elements.number;
      if (!input.value.trim()) return;
      if (await act('markReady', { number: input.value, kind })) {
        toast(`${input.value} marked as food ready`);
        load();
      }
    },
  }, h('input', { name: 'number', placeholder, 'aria-label': placeholder, autocomplete: 'off', style: { width: '160px' } }),
  h('button.btn.red', { type: 'submit', title: 'Mark Food Ready' }, 'MFR'));

  async function setKot(kot, status) {
    if (await act('setKotStatus', { orderId: kot.orderId, kotId: kot.id, status })) load();
  }

  function kotCard(kot) {
    const [, color, ink] = kot.late ? COLORS.LATE : COLORS[kot.type];
    return h('article.kot', { style: { '--c': color } },
      h('div.kot-top', { style: { background: color, color: ink } },
        h('span', h('b', kot.tableName || kot.billNo || '-'), ORDER_TYPES[kot.type]),
        h('span', h('b', String(kot.no)), 'KOT No.'),
        h('span', kot.status === 'READY'
          ? [h('b', 'Ready'), 'to serve']
          : [h('b', { 'data-since': String(kot.at) }, clock(now() - kot.at)), kot.late ? 'Late' : 'MM : SS'])),
      h('div.kot-line', h('b', 'Item'), h('b', 'Qty.')),
      h('div.kot-line', h('span', kot.by)),
      kot.lines.map((line) => {
        const left = line.qty - line.cancelled;
        return h('div.kot-line', { class: left ? null : 'gone' },
          h('span', line.name, line.addons.map((a) => h('em', `+ ${a}`)), line.note && h('em', `[Note] ${line.note}`),
            line.cancelled > 0 && h('em', `${qtyText(line.cancelled)} cancelled`)),
          h('span', qtyText(left)));
      }),
      kot.comment && h('div.comment', kot.comment),
      h('footer',
        kot.canCancel ? h('button.round', {
          type: 'button', title: 'Cancel KOT', 'aria-label': `Cancel KOT ${kot.no}`,
          onclick: async () => { if (await act('cancelKot', { orderId: kot.orderId, kotId: kot.id })) load(); },
        }, icon('close', 18)) : h('span'),
        kot.status === 'NEW'
          ? button('Food Is Ready', () => setKot(kot, 'READY'))
          : h('div.row', button('Undo', () => setKot(kot, 'NEW'), 'line'), button('Served', () => setKot(kot, 'SERVED'), 'green'))));
  }

  async function move(order, status) {
    let riderId;
    if (status === 'DISPATCHED') {
      const riders = app.snap.staff.filter((person) => person.role === 'delivery');
      if (riders.length) {
        const answer = await formDialog('Dispatch', [
          { key: 'riderId', label: 'Delivered by', type: 'select', options: riders, placeholder: 'Not chosen' },
        ], {}, { size: 'small', yes: 'Dispatch' });
        if (!answer) return;
        riderId = answer.riderId;
      }
    }
    if (await act('setFulfilment', { orderId: order.id, status, riderId })) load();
  }

  function orderCard(order) {
    const [, color, ink] = COLORS[order.type];
    const next = {
      DELIVERY: { FOOD_READY: ['DISPATCHED', 'Dispatch'], DISPATCHED: ['DELIVERED', 'Delivered'] },
      PICKUP: { FOOD_READY: ['PICKED_UP', 'Picked Up'] },
    }[order.type]?.[order.stage];
    const { customer } = order;
    return h('article.kot',
      h('div.kot-top', { style: { background: color, color: ink } },
        h('span', h('b', order.tableName || order.no || '-'), ORDER_TYPES[order.type]),
        h('span', h('b', order.no || '-'), 'Bill No.'),
        h('span', h('b', { 'data-since': String(order.at) }, clock(now() - order.at)), 'MM : SS')),
      h('div.kot-line', h('b', STAGES[order.stage]), order.balance > 0 && h('b', `To pay ₹${rupees(order.balance)}`)),
      customer && h('div.kot-line', h('span', customer.name, h('br'),
        customer.phone && h('a', { href: `tel:${customer.phone}` }, customer.phone), h('br'),
        [customer.address, customer.locality].filter(Boolean).join(', '))),
      order.riderName && h('div.kot-line', h('span', `With ${order.riderName}`)),
      details && order.lines.map((line) => h('div.kot-line',
        h('span', line.name, line.note && h('em', `[Note] ${line.note}`)), h('span', qtyText(line.qty)))),
      h('footer',
        can('floor') && order.stage !== 'DISPATCHED' ? button('Open', () => go(`/order?id=${order.id}`), 'line') : h('span'),
        next && button(next[1], () => move(order, next[0]))));
  }

  const refreshButton = () => h('button.plain', { type: 'button', title: 'Refresh', 'aria-label': 'Refresh', onclick: load }, icon('refresh'));
  const backButton = () => can('floor') && button('← Back', () => go('/tables'), 'redline');

  function drawOrders() {
    const shown = orders.filter((o) => (type === 'ALL' || o.type === type || (type === 'ONLINE' && o.source !== 'POS'))
      && (!stage || o.stage === stage));
    const count = (name) => orders.filter((o) => o.stage === name).length;
    const filter = (name, label) => button([label, h('span.star', ` ${count(name)}`)], () => {
      stage = stage === name ? '' : name;
      draw();
    }, stage === name ? 'slate' : 'line', { 'aria-pressed': String(stage === name) });
    fill(body,
      h('div.row',
        h('label.row', 'View Details', h('input', { type: 'checkbox', checked: details, onchange: (e) => { details = e.target.checked; draw(); } })),
        h('span.grow'), icon('filter'),
        filter('FOOD_READY', 'Foodready'), filter('DISPATCHED', 'Dispatch'),
        refreshButton(), backButton()),
      h('div.row',
        h('div.grow', tabs([
          { id: 'ALL', label: 'All', icon: 'grid' }, { id: 'DINE', label: 'Dine In', icon: 'dine' },
          { id: 'DELIVERY', label: 'Delivery', icon: 'delivery' }, { id: 'PICKUP', label: 'Pick Up', icon: 'pickup' },
          { id: 'ONLINE', label: 'Online', icon: 'online' },
        ], type, (next) => { type = next; draw(); })),
        readyBox('ORDER', 'Enter order no.')),
      shown.length ? h('div.kots', shown.map(orderCard)) : emptyState('There are no orders available.'));
  }

  function drawKots() {
    const matches = (kot) => !find || [kot.no, kot.tableName, kot.billNo, ...kot.lines.map((l) => l.name)]
      .some((value) => String(value || '').toLowerCase().includes(find));
    const results = h('div.field');
    const list = () => {
      const shown = kots.filter(matches);
      const late = shown.filter((k) => k.late);
      const fresh = shown.filter((k) => !k.late && k.status === 'NEW');
      const ready = shown.filter((k) => k.status === 'READY');
      fill(results,
        // Late tickets come first; the rest are newest first.
        late.length + fresh.length > 0
          ? h('div.kots', [...late, ...fresh].map(kotCard))
          : emptyState('There are no KOTs waiting.'),
        ready.length > 0 && [h('h2', 'Ready to serve'), h('div.kots', ready.map(kotCard))]);
    };
    fill(body,
      h('div.row',
        h('input', {
          placeholder: 'Search', 'aria-label': 'Search KOTs', value: find, style: { width: '160px' },
          oninput(event) { find = event.target.value.trim().toLowerCase(); list(); },
        }),
        h('span.grow'),
        h('div.legend', Object.values(COLORS).map(([label, color]) => h('span', h('i', { style: { background: color } }), label)))),
      h('div.row', h('span.grow'), readyBox('KOT', 'Enter kot/Order no.'), refreshButton(), backButton()),
      results);
    list();
  }

  function draw() {
    // Do not replace a box somebody is typing in.
    if (body.contains(document.activeElement) && document.activeElement.matches('input:not([type=checkbox])')
      && document.activeElement.value) return;
    fill(head, tabs([
      { id: 'order', label: 'Order View' },
      ...(kitchen ? [{ id: 'kot', label: 'Kot View' }] : []),
    ], tab, (next) => { tab = next; find = ''; draw(); }));
    if (tab === 'kot') drawKots(); else drawOrders();
  }

  fill(root, h('section.page', head, body));
  draw();
  load();
  const stop = watch(load);
  let ticks = 0;
  const timer = setInterval(() => {
    for (const node of body.querySelectorAll('[data-since]')) node.textContent = clock(now() - Number(node.dataset.since));
    ticks += 1;
    if (ticks % 30 === 0) load(); // a ticket can become late without anything else changing
  }, 1000);
  return () => { closed = true; stop(); clearInterval(timer); };
}
