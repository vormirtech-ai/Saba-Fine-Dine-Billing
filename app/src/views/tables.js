/** Table View: the home screen during service. */
import { rupees, qtyText } from '../shared/money.js';
import { costOrder, liveLines, lineName } from '../shared/pricing.js';
import { app, act, can, go, now, refresh, watch } from '../core/app.js';
import { h, fill, icon, alertBox, button, dialog, formDialog, toast } from '../core/ui.js';
import { settleDialog } from './pay.js';
import { reservationForm } from './manage.js';

/** What a table looks like, worked out from its order so the two cannot differ. */
export function tableState(order) {
  if (!order) return { style: '', label: 'Blank' };
  if (order.status === 'PAID') return { style: 'paid', label: 'Paid' };
  if (order.status === 'BILLED') {
    return order.printCount ? { style: 'printed', label: 'Printed' } : { style: 'running', label: 'Running' };
  }
  return order.kots.some((kot) => kot.status === 'NEW')
    ? { style: 'running-kot', label: 'Running KOT' } : { style: 'running', label: 'Running' };
}

const LEGEND = [
  ['Blank Table', '#ffffff'], ['Running Table', '#8fc3e6'], ['Printed Table', '#86cc91'],
  ['Paid Table', '#f3e0ac'], ['Running KOT Table', '#f7cf3d'],
];

export function tablesView(root) {
  let moving = false;
  let picked = null;

  async function release(order) {
    if (await act('releaseTable', { orderId: order.id, rev: order.rev })) toast(`Table ${order.tableName} is free`);
  }

  function corner(order) {
    if (order.status === 'OPEN') return ['eye', 'Open order', () => go(`/order?id=${order.id}`)];
    if (!can('bill')) return ['eye', 'Open bill', () => go(`/order?id=${order.id}`)];
    if (order.status === 'PAID') return ['release', 'Release table', () => release(order)];
    if (!can('settle')) return ['eye', 'Open bill', () => go(`/order?id=${order.id}`)];
    return ['save', 'Settle bill', () => settleDialog(order)];
  }

  function open(table, order) {
    if (moving) { choose(table, order); return; }
    if (order && order.status !== 'OPEN') go(`/order?id=${order.id}`);
    else go(`/order?table=${table.id}`);
  }

  async function choose(table, order) {
    if (!picked) {
      if (!order) { toast('Choose the table to move from first.'); return; }
      picked = order;
      draw();
      return;
    }
    const from = picked;
    picked = null;
    if (from.tableId !== table.id) await move(from, table);
    moving = false;
    draw();
  }

  async function move(from, table) {
    const taken = app.snap.orders.some((o) => o.tableId === table.id && o.status !== 'HELD');
    const picks = new Set();
    const choice = await dialog(`Move from table ${from.tableName} to ${table.name}`, (close) => ({
      body: h('div.field',
        h('p', 'Choose the dishes to move, or move the whole table.'),
        liveLines(from).map((line) => h('label.row', h('input', {
          type: 'checkbox',
          onchange: (event) => (event.target.checked ? picks.add(line.id) : picks.delete(line.id)),
        }), `${qtyText(line.qty)} x ${lineName(line)}`))),
      actions: [
        button('Cancel', () => close(), 'line'),
        button('Move whole table', () => close('ALL'), 'slate', { disabled: taken }),
        button('Move dishes', () => (picks.size ? close('SOME') : toast('Choose at least one dish.'))),
      ],
    }));
    if (!choice) return;
    const done = choice === 'ALL'
      ? await act('moveTable', { orderId: from.id, rev: from.rev, toTableId: table.id })
      : await act('moveItems', { orderId: from.id, rev: from.rev, lineIds: [...picks], toTableId: table.id });
    if (done) toast(`Moved to table ${table.name}`);
  }

  function tile(table, order) {
    const state = tableState(order);
    const minutes = order && Math.max(0, Math.floor((now() - order.openedAt) / 60000));
    const total = order && costOrder(order, app.snap.settings.tariff).total;
    const label = order
      ? `Table ${table.name}, ${state.label}, ${minutes} minutes, ${rupees(total)} rupees`
      : `Table ${table.name}, blank`;
    const [name, title, action] = order ? corner(order) : [];
    return h('div.tile', { class: `${state.style}${picked && picked.id === order?.id ? ' picked' : ''}` },
      h('button.face', { type: 'button', 'aria-label': label, title: state.label, onclick: () => open(table, order) },
        order && h('span', `${minutes} Min`),
        h('span', table.name),
        order && h('b', `₹${rupees(total)}`)),
      order && !moving && h('button.corner', {
        type: 'button', title, 'aria-label': `${title}, table ${table.name}`, onclick: action,
      }, icon(name, 18)));
  }

  function addTable() {
    return formDialog('Add Table', [
      { key: 'name', label: 'Table number or name', required: true },
      { key: 'areaId', label: 'Area', type: 'select', options: app.snap.areas, required: true },
    ], {}, {
      size: 'small',
      save: (table) => act('saveTable', { table: { ...table, sort: app.snap.tables.length + 100 } }),
    });
  }

  function draw() {
    const { areas, tables, orders } = app.snap;
    const onFloor = orders.filter((order) => order.tableId && order.status !== 'HELD');
    fill(root, h('section.tables',
      h('div.head', h('h1', 'Table View'), h('div.row',
        h('button.plain', { type: 'button', title: 'Refresh', 'aria-label': 'Refresh', onclick: () => refresh() }, icon('refresh', 26)),
        button('Delivery', () => go('/order?type=DELIVERY')),
        button('Pick Up', () => go('/order?type=PICKUP')),
        can('menu') && button(['+ ', 'Add Table'], addTable))),
      h('div.tools',
        h('div.row',
          can('book') && button('+ Table Reservation', () => reservationForm()),
          button('+ Contactless', () => alertBox(
            'Contactless ordering is not set up. It would let guests reach this till from their own phones, and Saba is deliberately kept private to your staff.',
            'Contactless',
          ))),
        h('div.legend',
          h('button.move', {
            type: 'button', 'aria-pressed': String(moving),
            onclick() { moving = !moving; picked = null; draw(); },
          }, h('input', { type: 'checkbox', checked: moving, tabindex: '-1', 'aria-hidden': 'true', style: { pointerEvents: 'none' } }), 'Move KOT / Items'),
          LEGEND.map(([label, color]) => h('span', h('i', { style: { background: color } }), label)))),
      moving && h('p', { role: 'status' }, picked
        ? `Moving from table ${picked.tableName}. Now choose where to move to.`
        : 'Choose the table to move from.'),
      areas.map((area) => {
        const list = tables.filter((table) => table.areaId === area.id);
        return list.length > 0 && [h('h2', area.name), h('div.tiles', list.flatMap((table) => {
          // Every unpaid part of a split bill gets a tile of its own.
          const here = onFloor.filter((order) => order.tableId === table.id);
          return here.length ? here.map((order) => tile(table, order)) : [tile(table)];
        }))];
      }),
      !tables.length && h('p', 'There are no tables yet.')));
  }

  draw();
  const stop = watch(draw);
  const timer = setInterval(draw, 30_000);
  return () => { stop(); clearInterval(timer); };
}
