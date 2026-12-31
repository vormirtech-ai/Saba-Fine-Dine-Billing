/**
 * The order screen. It works in two ways:
 *  - `order` is null: a new order, or more dishes for a running table. Nothing
 *    is saved until an action button is pressed.
 *  - `order` is set: a running order or a bill. Details save straight away, and
 *    only newly added dishes wait in `draft.lines`.
 *
 * Invariant: totals come from previewOrder, the code that saves the order.
 */
import { ORDER_TYPES } from '../shared/config.js';
import { previewOrder } from '../shared/commands.js';
import { clockTime, stamp } from '../shared/day.js';
import { parseQty, qtyText, rupees, rupeesShort, sum } from '../shared/money.js';
import { costOrder, lineAmount, lineName, liveLines, unitPrice } from '../shared/pricing.js';
import { Records, Unit } from '../shared/unit.js';
import { uid } from '../net/crypto.js';
import { app, act, ask, can, go, now, watch } from '../core/app.js';
import { h, fill, icon, alertBox, button, confirmBox, dialog, emptyState, formDialog, toast } from '../core/ui.js';
import { configureItem, openItem } from './dish.js';
import { discountDialog, offerDialog, splitDialog } from './billing.js';
import { customerPanel } from './customer.js';
import { ebillDialog, otherPayment, readAmount, showChange } from './pay.js';

const FAVOURITES = 'favourites';

/** The till's records as this screen knows them, for working out totals. */
function previewUnit(order, card) {
  const { snap } = app;
  const records = new Records();
  const load = (kind, docs) => records.apply(docs.map((doc) => ({ kind, id: doc.id, doc })));
  load('settings', [{ ...snap.settings, id: 'main' }]);
  load('areas', snap.areas);
  load('tables', snap.tables);
  load('users', snap.staff.map((person) => ({ ...person, active: true })));
  for (const kind of ['groups', 'categories', 'items', 'addonGroups', 'offers', 'discounts']) load(kind, snap.menu[kind]);
  if (card) load('customers', [card]);
  if (order) load('orders', [order]);
  return new Unit(records);
}

/** A saved line, back in the form a screen sends. */
const toSpec = (line) => ({
  id: line.id, itemId: line.itemId, variationId: line.variationId, qty: line.qty, note: line.note,
  pricePaise: line.unitPaise, groupId: line.groupId,
  addons: line.addons.map((a) => ({ groupId: a.groupId, optionId: a.id, qty: a.qty })),
  ...(line.open ? { open: { name: line.name, paise: line.unitPaise } } : {}),
});

export function orderView(root, { params }) {
  let order = null;
  let adding = null; // the running order that new dishes are being added to
  let heldRev;
  let draft;
  let card = null;
  let pay;
  let panel = '';
  let showSummary = false;
  let group = app.snap.menu.groups[0]?.id;
  let category = FAVOURITES;
  let redrawLater = false;
  let closed = false;
  const typed = { customerPaid: '', tip: '', settlement: '' };

  const screen = h('section.order', { 'data-tab': 'menu' });
  const cart = h('div.cart');
  const cats = h('nav.cats', { 'aria-label': 'Categories' });
  const items = h('div.items');
  const search = h('input', { placeholder: 'Search Item', 'aria-label': 'Search Item', autocomplete: 'off' });
  const code = h('input', { placeholder: 'Short Code', 'aria-label': 'Short Code', autocomplete: 'off' });
  const carte = h('div.carte');
  const phoneTabs = h('div.phone-tabs', { role: 'tablist' });

  function blank(type, tableId = null) {
    order = null;
    adding = null;
    heldRev = undefined;
    card = null;
    pay = { method: 'CASH', other: '', ref: '', itsPaid: false };
    panel = type === 'DINE' && !tableId ? 'table' : '';
    for (const key of Object.keys(typed)) typed[key] = '';
    // The id is made here, so a KOT saved during a wi-fi fault and the one
    // after it still belong to the same order.
    draft = { id: uid('ord'), type, tableId, lines: [], loyalty: true, feedbackSms: true };
    screen.dataset.tab = 'menu';
  }

  function pickTable(tableId) {
    const here = app.snap.orders.filter((o) => o.tableId === tableId && o.status !== 'HELD');
    const bill = here.find((o) => o.status !== 'OPEN');
    if (bill) { go(`/order?id=${bill.id}`); return; }
    const lines = draft?.lines || [];
    if (!draft) blank('DINE', tableId);
    draft.tableId = tableId;
    draft.lines = lines;
    [adding] = here;
    panel = adding ? 'table' : '';
  }

  const details = () => {
    const { id, type, tableId, lines, ...rest } = draft;
    return rest;
  };

  function payload() {
    if (order) return { id: order.id, lines: draft.lines };
    // The table's running order already has its own customer and discounts.
    if (adding) return { id: adding.id, type: 'DINE', tableId: draft.tableId, lines: draft.lines };
    return { ...details(), id: draft.id, type: draft.type, tableId: draft.tableId, lines: draft.lines };
  }

  const rev = () => order?.rev ?? heldRev;

  function preview() {
    const ctx = {
      user: app.me, approver: null, now: now(), device: order?.origin || 'preview',
      uid: (prefix) => `${prefix}-preview-${Math.random()}`,
    };
    const run = (lines) => (order
      ? previewOrder(previewUnit(order, card), ctx, { id: order.id, lines })
      : previewOrder(previewUnit(null, card), ctx, {
        ...(adding ? {} : details()), type: draft.type, lines,
        // Before a table is chosen, any table gives the right total.
        tableId: draft.tableId || app.snap.tables[0]?.id,
        coupon: undefined,
      }));
    if (order && !['OPEN', 'BILLED'].includes(order.status)) {
      return { order, bill: costOrder(order, app.snap.settings.tariff) };
    }
    if (order && !draft.lines.length) return { order, bill: costOrder(order, app.snap.settings.tariff) };
    try {
      return run(draft.lines);
    } catch (error) {
      if (!error.code) throw error;
      // Something just changed, such as a dish being switched off.
      const good = draft.lines.filter((line) => {
        try { run([line]); return true; } catch { return false; }
      });
      if (good.length === draft.lines.length) {
        toast(error.message);
        return { order: order || { lines: [], kots: [], discounts: [], charges: {} }, bill: costOrder(order || { lines: [] }, app.snap.settings.tariff) };
      }
      draft.lines = good;
      toast(`${error.message} It was taken off this order.`);
      return preview();
    }
  }

  /** Change something about the order other than its dishes. */
  async function setDetail(changes) {
    if (order) {
      const done = await act('updateOrder', { draft: { id: order.id, ...changes }, rev: order.rev });
      await reload();
      return Boolean(done);
    }
    const before = { ...draft };
    Object.assign(draft, changes);
    try {
      previewOrder(previewUnit(null, card), {
        user: app.me, approver: null, now: now(), device: 'preview', uid: (p) => `${p}-${Math.random()}`,
      }, { ...payload(), tableId: draft.tableId || app.snap.tables[0]?.id });
    } catch (error) {
      draft = before;
      if (!error.code) throw error;
      drawCart();
      await alertBox(error.message);
      return false;
    }
    // The latest choice replaces the one before, as it will when saved.
    if (changes.customer && 'discounts' in draft && preview().order.discounts.some((d) => d.source === 'CUSTOMER')) {
      delete draft.discounts;
    }
    if (changes.coupon) delete draft.discounts;
    if (changes.discounts?.length) delete draft.coupon;
    drawCart();
    return true;
  }

  async function reload() {
    if (!order) return;
    const id = order.id;
    const found = app.snap.orders.find((o) => o.id === id) || (await ask('order', { id }, { quiet: true }))?.order;
    if (closed || order?.id !== id || !found) return;
    if (['SETTLED', 'CANCELLED', 'SPLIT', 'DISCARDED'].includes(found.status)) { afterwards(order.type); return; }
    order = found;
    drawCart();
  }

  async function loadCard(phone) {
    card = phone ? (await ask('customers', { find: phone }, { quiet: true }))?.find((c) => c.phone === phone) || null : null;
  }

  function afterwards(type) {
    if (closed) return;
    if (type === 'DINE') { go('/tables'); return; }
    // A counter sale clears at once for the next customer.
    blank(type);
    draw();
    if (window.matchMedia('(min-width: 701px)').matches) code.focus();
  }

  /* --------------------------------------------------------- adding dishes --- */

  async function addItem(item) {
    if (!item.available) { toast(`${item.name} is not available today.`); return; }
    if (order && !['OPEN', 'BILLED'].includes(order.status)) { toast('This bill is already paid.'); return; }
    const extra = await configureItem(item);
    if (!extra) return;
    const plain = !extra.variationId && !extra.addons?.length && !extra.pricePaise;
    const twin = plain && draft.lines.find((line) =>
      line.itemId === item.id && !line.note && !line.addons?.length && !line.variationId);
    if (twin) twin.qty += 1000;
    else draft.lines.push({ id: uid('ln'), itemId: item.id, qty: 1000, note: '', ...extra });
    drawCart();
  }

  async function addOpen() {
    const open = await openItem();
    if (!open) return;
    draft.lines.push({ id: uid('ln'), open, qty: 1000, note: '', groupId: group });
    drawCart();
  }

  function setQty(spec, qty) {
    if (qty <= 0) draft.lines = draft.lines.filter((line) => line !== spec);
    else spec.qty = Math.min(qty, 999000);
    drawCart();
  }

  async function takeOff(line, qty) {
    const reason = await formDialog(`Delete ${lineName(line)}`, [
      { key: 'reason', label: 'Reason', type: 'textarea', required: true },
    ], {}, { size: 'small' });
    if (!reason || !(await confirmBox('Are you sure you want to delete this?', { yes: 'OK', no: 'Cancel' }))) return;
    await act('voidLine', { orderId: order.id, rev: order.rev, lineId: line.id, qty, reason: reason.reason });
    reload();
  }

  async function addNote(spec, name) {
    const listId = 'special-notes';
    const input = h('input', { value: spec.note, list: listId, maxlength: 120, 'aria-label': 'Special Notes' });
    const done = await dialog(name, (close) => ({
      body: h('form', { onsubmit: (event) => { event.preventDefault(); close(true); } },
        h('label.field', h('span', 'Special Notes'), input),
        h('datalist', { id: listId }, app.snap.settings.specialNotes.map((note) => h('option', { value: note }))),
        h('div.row', app.snap.settings.specialNotes.map((note) =>
          button(note, () => { input.value = note; }, 'line')))),
      actions: [button('Cancel', () => close(), 'line'), button('Save', () => close(true))],
    }), { size: 'small' });
    if (done) { spec.note = input.value.trim(); drawCart(); }
  }

  /* --------------------------------------------------------------- saving --- */

  function ready() {
    if (!order && draft.type === 'DINE' && !draft.tableId) {
      panel = 'table';
      drawCart();
      alertBox('Please enter a table number.');
      return false;
    }
    return true;
  }

  async function sendKot(print) {
    if (!ready()) return;
    const type = order?.type || draft.type;
    const done = await act('sendKot', { draft: payload(), rev: adding ? undefined : rev(), print });
    if (!done) { reload(); return; }
    if (done.kotNo) toast(`KOT ${done.kotNo} sent`);
    afterwards(type);
  }

  async function hold() {
    if (!ready()) return;
    const type = draft.type;
    if (!(await act('holdOrder', { draft: payload(), rev: rev() }))) return;
    toast('Order held. Find it under Orders, Held.');
    afterwards(type);
  }

  async function save({ print, printKot, ebill } = {}) {
    if (!ready()) return;
    const type = order?.type || draft.type;
    const hasPhone = order ? order.customer?.id : draft.customer?.phone;
    if (pay.method === 'DUE' && !hasPhone) {
      panel = 'customer';
      drawCart();
      await alertBox('Customer phone is mandatory.');
      cart.querySelector('[data-phone]')?.focus();
      return;
    }
    const amounts = { customerPaid: readAmount({ value: typed.customerPaid }), tip: readAmount({ value: typed.tip }) };
    if (Object.values(amounts).includes(null)) { await alertBox('Check the amounts in the bill summary.'); return; }
    if (adding) {
      await alertBox(`Table ${adding.tableName} already has a running order. Send these dishes as a KOT, or choose View KOT to bill the whole table.`);
      return;
    }
    const part = pay.method === 'PART';
    const done = await act('saveBill', {
      draft: { ...payload(), payMode: part ? 'CASH' : pay.method },
      rev: rev(), print, printKot,
      paid: pay.itsPaid && !part ? { method: pay.method, other: pay.other, ref: pay.ref, ...amounts } : undefined,
    });
    if (!done) { reload(); return; }
    toast(`Bill ${done.billNo} saved`);
    if (ebill) await ebillDialog(done.orderId);
    await showChange(done.change);
    if (part) go(`/part/${done.orderId}`);
    else afterwards(type);
  }

  async function settle() {
    if (draft.lines.length) { await alertBox('Save the new dishes first, so they are on the bill.'); return; }
    const amounts = {
      customerPaid: readAmount({ value: typed.customerPaid }),
      tip: readAmount({ value: typed.tip }),
      settlement: readAmount({ value: typed.settlement }),
    };
    if (Object.values(amounts).includes(null)) { await alertBox('Check the amounts.'); return; }
    if (pay.method === 'PART') { go(`/part/${order.id}`); return; }
    const { type } = order;
    const done = await act('settle', {
      orderId: order.id, rev: order.rev, method: pay.method, other: pay.other, ref: pay.ref, ...amounts,
    });
    if (!done) { reload(); return; }
    toast(`Bill ${done.billNo} settled`);
    await showChange(done.change);
    afterwards(type);
  }

  async function cancelBill() {
    const answer = await formDialog('Cancel Order', [
      { key: 'approverPin', label: 'Password', type: 'pin', required: true },
      { key: 'reason', label: 'Cancel Reason', type: 'textarea', required: true },
    ], {}, { size: 'small', yes: 'Submit', no: 'Close' });
    if (!answer) return;
    const { type } = order;
    if (await act('cancelOrder', { orderId: order.id, rev: order.rev, ...answer })) afterwards(type);
    else reload();
  }

  async function advance() {
    const options = [{ id: 'CASH', name: 'Cash' }, { id: 'CARD', name: 'Card' }];
    const type = draft.type;
    const done = await formDialog('Advance Order', [
      { key: 'dueAt', label: 'Date and time', type: 'datetime', required: true },
      { key: 'paise', label: 'Deposit', type: 'money', hint: 'Leave empty if nothing is paid today.' },
      { key: 'method', label: 'Deposit paid by', type: 'select', options, required: true },
    ], {}, {
      size: 'small',
      save: ({ dueAt, paise, method }) => act('saveAdvance', { draft: payload(), dueAt, deposit: { paise, method } }),
    });
    if (done) { toast('Advance order saved'); afterwards(type); }
  }

  /* ----------------------------------------------------------------- menu --- */

  function drawMenu() {
    const { menu } = app.snap;
    const wanted = search.value.trim().toLowerCase();
    const inGroup = menu.items.filter((item) => item.groupId === group);
    // A search looks through every menu, as a short code does: a waiter on
    // Drinks who types "butter chicken" means the one on Chicken Main Course.
    const matches = wanted ? menu.items.filter((item) => item.name.toLowerCase().includes(wanted)) : inGroup;
    const categories = menu.categories.filter((c) => c.groupId === group
      && (!wanted || matches.some((item) => item.categoryId === c.id)));
    const byName = (a, b) => a.name.localeCompare(b.name);
    let shown;
    if (wanted) shown = [...matches].sort(byName);
    else if (category === FAVOURITES) {
      shown = [...matches.filter((item) => item.favourite), { openItem: true, name: 'Open Item', diet: 'VEG', available: true }].sort(byName);
    } else shown = matches.filter((item) => item.categoryId === category);

    const pick = (id) => () => { category = id; search.value = ''; drawMenu(); items.scrollTop = 0; };
    const scroll = cats.scrollTop;
    fill(cats,
      h('button.fav', { type: 'button', 'aria-pressed': String(!wanted && category === FAVOURITES), onclick: pick(FAVOURITES) }, 'Favorite Items'),
      categories.map((c) => h('button', {
        type: 'button', 'aria-pressed': String(!wanted && category === c.id), onclick: pick(c.id),
      }, c.name)));
    cats.scrollTop = scroll;
    const diets = { VEG: 'veg', NONVEG: 'non-veg', EGG: 'egg' };
    fill(items, shown.map((item) => h('button.item', {
      type: 'button',
      class: `${item.diet.toLowerCase()}${item.available ? '' : ' off'}`,
      'aria-label': item.openItem ? item.name : `${item.name}, ${diets[item.diet]}`,
      onclick: () => (item.openItem ? addOpen() : addItem(item)),
    }, item.name)), !shown.length && h('p.nothing', 'No dishes match.'));
  }

  search.addEventListener('input', drawMenu);
  code.addEventListener('keydown', async (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const wanted = code.value.trim().toLowerCase();
    if (!wanted) return;
    const item = app.snap.menu.items.find((i) => i.code === wanted);
    if (!item) { toast(`No dish has the short code "${wanted}".`); code.select(); return; }
    code.value = '';
    await addItem(item);
    code.focus();
  });

  function drawCarte() {
    const pickGroup = h('select', {
      'aria-label': 'Menu',
      onchange(event) { group = event.target.value; category = FAVOURITES; search.value = ''; drawMenu(); },
    }, app.snap.menu.groups.map((g) => h('option', { value: g.id, selected: g.id === group }, g.name)));
    const started = order && !order.bill;
    carte.classList.toggle('with-started', Boolean(started));
    fill(carte,
      started && h('div.started',
        h('span', 'Table Started By', h('br'), h('b', order.openedBy)),
        h('span', 'Date and Time', h('br'), h('b', stamp(order.openedAt, app.snap.settings)))),
      h('div.group-pick', pickGroup, icon('down', 18)),
      h('div.searches', h('div.find', icon('search', 20), search), code),
      cats, items);
  }

  /* ----------------------------------------------------------------- cart --- */

  const label = (line) => [
    ...line.addons.map((a) => `+ ${a.name}${a.qty > 1 ? ` x${a.qty}` : ''}`),
    ...(line.note ? [`[Note] ${line.note}`] : []),
    ...(line.movedFrom ? [`Moved from table ${line.movedFrom.table}`] : []),
  ];

  function lineRow(line, { onMinus, onPlus, onQty, onKill, onName }) {
    const name = lineName(line);
    return h('div.cart-line',
      h('div.name',
        h('button.kill', { type: 'button', 'aria-label': `Remove ${name}`, disabled: !onKill, onclick: onKill }, icon('close', 14)),
        h('div', onName
          ? h('button.link', { type: 'button', onclick: onName }, name)
          : h('span', name), label(line).map((text) => h('small', text)))),
      h('div.qty',
        h('button', { type: 'button', 'aria-label': `Less ${name}`, disabled: !onMinus, onclick: onMinus }, icon('minus', 16)),
        h('input', {
          value: qtyText(line.qty), inputmode: 'decimal', readonly: !onQty, 'aria-label': `Quantity of ${name}`,
          onchange(event) {
            const qty = parseQty(event.target.value);
            if (qty) onQty?.(qty); else drawCart();
          },
        }),
        h('button', { type: 'button', 'aria-label': `More ${name}`, disabled: !onPlus, onclick: onPlus }, icon('plus', 16))),
      h('div.price', rupees(lineAmount(line)), h('small', rupees(unitPrice(line)))));
  }

  function drawLines(shown) {
    const fresh = draft.lines.map((spec) => {
      const line = shown.lines.find((l) => l.id === spec.id);
      return line && lineRow(line, {
        onMinus: () => setQty(spec, spec.qty - 1000),
        onPlus: () => setQty(spec, spec.qty + 1000),
        onQty: (qty) => setQty(spec, qty),
        onKill: () => setQty(spec, 0),
        onName: () => addNote(spec, lineName(line)),
      });
    });
    if (!order) return fresh.length ? fresh : emptyState('No Item Selected', 'Please Select Item from Left Menu Item');

    const editable = ['OPEN', 'BILLED'].includes(order.status);
    const saved = liveLines(order).map((line) => ({
      line,
      row: lineRow(line, editable ? {
        onMinus: () => takeOff(line, Math.min(1000, line.qty)),
        // More of a dish already sent is a new line for the kitchen. A dish's
        // name opens notes only before it is sent, for the same reason.
        onPlus: () => {
          const spec = toSpec(line);
          draft.lines.push({ ...spec, id: uid('ln'), qty: 1000 });
          drawCart();
        },
        onKill: () => takeOff(line, line.qty),
      } : {}),
    }));
    if (order.bill) {
      return [saved.map((s) => s.row), fresh.length > 0 && h('div.kot-title', 'NEW ITEMS'), fresh];
    }
    const others = saved.filter((s) => !s.line.kotId);
    return [
      order.kots.map((kot) => {
        const rows = saved.filter((s) => s.line.kotId === kot.id);
        return rows.length > 0 && [
          h('div.kot-title', `KOT - ${kot.no} Time - ${clockTime(kot.at, app.snap.settings)}`),
          rows.map((s) => s.row),
        ];
      }),
      others.length > 0 && [h('div.kot-title', 'OTHER ITEMS'), others.map((s) => s.row)],
      h('div.kot-title', 'NEW KOT'), fresh,
    ];
  }

  function toggle(name) {
    panel = panel === name ? '' : name;
    drawCart();
    cart.querySelector('.panel input')?.focus();
  }

  async function editComment(shown) {
    const answer = await formDialog('Order Wise Comments', [
      { key: 'comment', label: 'Comment:', type: 'textarea' },
    ], { comment: shown.comment }, { size: 'small' });
    if (answer) setDetail({ comment: answer.comment });
  }

  async function assignStaff(shown) {
    let chosen = shown.staffId || '';
    const captains = app.snap.staff.filter((person) => !['kitchen', 'delivery'].includes(person.role));
    const done = await dialog('Assign to', (close) => ({
      body: h('div.field', [{ id: '', name: 'Nobody' }, ...captains].map((person) => h('label.row',
        h('span.grow', person.role === 'captain' ? `${person.name} (Captain)` : person.name),
        h('input', { type: 'radio', name: 'staff', checked: person.id === chosen, onchange: () => { chosen = person.id; } })))),
      actions: [button('Cancel', () => close(), 'line'), button('Done', () => close(true))],
    }), { size: 'small' });
    if (done) setDetail({ staffId: chosen || null });
  }

  function drawTools(shown) {
    const type = order?.type || draft.type;
    const table = app.snap.tables.find((t) => t.id === (order?.tableId || draft.tableId));
    const area = app.snap.areas.find((a) => a.id === table?.areaId);
    const done = (value) => value && h('small', '✓');
    const tool = (name, title, content, onclick, on) => h('button', {
      type: 'button', title, 'aria-label': title, 'aria-pressed': String(Boolean(on)), onclick, disabled: Boolean(adding) && title !== 'Table',
    }, icon(name, 24), content);
    const due = card?.due > 0 && `Due-${rupeesShort(card.due)}`;
    return h('div.cart-tools',
      type === 'DINE' && tool('table', 'Table', table && h('small', table.name), () => toggle('table'), panel === 'table'),
      tool('person', 'Customer', [due && h('span.due', due), done(shown.customer)], () => toggle('customer'), panel === 'customer'),
      type === 'DINE' && tool('people', 'Number of Persons', shown.covers > 0 && h('small', String(shown.covers)), () => toggle('covers'), panel === 'covers'),
      tool('note', 'Order Comment', done(shown.comment), () => editComment(shown)),
      tool('staff', 'Assign Staff', done(shown.staffId), () => assignStaff(shown)),
      h('div.space', order?.payments.length > 0 && h('button.plain', {
        type: 'button', title: 'Part Payment Details', 'aria-label': 'Part Payment Details', onclick: () => go(`/part/${order.id}`),
      }, icon('info'))),
      h('div.where',
        order?.bill && h('span.no', icon('edit', 14), order.bill.text),
        h('b', type === 'DINE' ? (area?.name || 'Table?') : ORDER_TYPES[type])));
  }

  function drawPanel(shown) {
    if (panel === 'table') {
      const current = app.snap.tables.find((t) => t.id === (order?.tableId || draft.tableId));
      return h('div.panel', h('div.inline',
        h('span', 'Please Enter Table No.'),
        h('input', {
          value: current?.name || '', disabled: Boolean(order), 'aria-label': 'Table number',
          onchange(event) {
            const wanted = event.target.value.trim().toLowerCase();
            const found = app.snap.tables.find((t) => t.name.toLowerCase() === wanted);
            if (found) { pickTable(found.id); drawCart(); } else if (wanted) {
              toast(`There is no table ${event.target.value}.`);
              event.target.value = current?.name || '';
            }
          },
        }),
        h('span.grow'),
        adding && h('button.link', { type: 'button', onclick: () => go(`/order?id=${adding.id}`) }, 'View Kot')));
    }
    if (panel === 'covers') {
      return h('div.panel', h('div.inline',
        h('label', { htmlFor: 'covers' }, 'Please Enter No. of Person'),
        h('input', {
          id: 'covers', value: shown.covers || '', inputmode: 'numeric',
          onchange(event) {
            const count = Number(event.target.value || 0);
            if (Number.isInteger(count) && count >= 0 && count <= 500) setDetail({ covers: count });
            else { event.target.value = shown.covers || ''; toast('Enter a whole number of people.'); }
          },
        })));
    }
    if (panel === 'customer') {
      return customerPanel({
        customer: shown.customer,
        card,
        async save(customer) {
          await loadCard(customer?.phone);
          const saved = await setDetail({ customer });
          if (order) { await loadCard(customer?.phone); drawCart(); }
          return saved;
        },
        async reload() { await loadCard(card?.phone); drawCart(); },
        offers: () => discountDialog({ shown, setDetail }),
        reorder(lines) {
          const onMenu = lines.filter((line) => app.snap.menu.items.some((i) => i.id === line.itemId && i.available));
          draft.lines.push(...onMenu.map((line) => ({ ...toSpec(line), id: uid('ln'), qty: Math.max(1000, line.qty) })));
          toast(onMenu.length === lines.length ? 'Added to this order' : 'Added the dishes that are available today');
          drawCart();
        },
      });
    }
    return null;
  }

  function drawSummary(shown, bill) {
    const charge = (key, title, extra) => h('div', h('span.row', extra, title), h('input', {
      value: bill[key] ? rupees(bill[key]) : '', placeholder: '0', inputmode: 'decimal', 'aria-label': title, disabled: Boolean(adding),
      onchange(event) {
        const paise = readAmount(event.target);
        if (paise === null) { toast('Check the amount.'); drawCart(); return; }
        setDetail({ charges: { ...shown.charges, [key]: paise || 0 } });
      },
    }));
    const row = (title, value) => h('div', h('span', title), h('span', value));
    const back = h('span');
    const work = () => {
      const handed = readAmount({ value: typed.customerPaid }) || 0;
      const due = (readAmount({ value: typed.settlement }) ?? bill.balance) + (readAmount({ value: typed.tip }) || 0);
      back.textContent = rupees(Math.max(0, handed - due));
    };
    const entry = (key, title) => h('div', h('span', title), h('input', {
      value: typed[key], placeholder: '0', inputmode: 'decimal', 'aria-label': title,
      oninput(event) { typed[key] = event.target.value; work(); },
    }));
    work();
    const plates = Math.ceil(sum(liveLines(shown).map((line) => line.qty)) / 1000);
    const { tariff } = app.snap.settings;
    return h('div.summary',
      h('div', h('span', 'Sub Total'), h('span', String(bill.itemCount)), h('span', rupees(bill.subtotal))),
      bill.offer > 0 && row(`Offer: ${shown.offer.name}`, `(${rupees(bill.offer)})`),
      h('div', h('span', 'Discount ', !adding && h('button.link', {
        type: 'button', onclick: () => discountDialog({ shown, setDetail }),
      }, 'More')), h('span', `(${rupees(bill.discount)})`)),
      charge('delivery', 'Delivery Charge'),
      charge('container', 'Container Charge', h('button.plain', {
        type: 'button', title: 'Work out from the number of plates', 'aria-label': 'Work out container charge', disabled: Boolean(adding),
        onclick: () => setDetail({ charges: { ...shown.charges, container: plates * app.snap.settings.containerPaise } }),
      }, icon('refresh', 16))),
      (shown.tariff || tariff).serviceBps > 0 && h('div',
        h('label', h('input', {
          type: 'checkbox', checked: !shown.charges.noService, disabled: Boolean(adding),
          onchange: (event) => setDetail({ charges: { ...shown.charges, noService: !event.target.checked } }),
        }), 'Service Charge'), h('span', rupees(bill.service))),
      row('Tax', rupees(bill.tax)),
      row('Round Off', `${bill.roundOff > 0 ? '+' : ''}${rupees(bill.roundOff)}`),
      entry('customerPaid', 'Customer Paid'),
      h('div', h('span', 'Return to Customer'), back),
      entry('tip', 'Tip'));
  }

  function drawActions() {
    if (order?.status === 'PAID') {
      return h('div.cart-actions',
        button('Print', () => act('markPrinted', { orderId: order.id }).then(reload)),
        button('eBill', () => ebillDialog(order.id)),
        can('bill') && button('Release Table', async () => {
          if (await act('releaseTable', { orderId: order.id, rev: order.rev })) afterwards('DINE');
        }, 'slate'),
        can('orders') && button('Cancel', cancelBill, 'danger'));
    }
    const bill = can('bill');
    if (order?.payments.length && order.bill) {
      return h('div.cart-actions',
        button('Print', () => act('markPrinted', { orderId: order.id }).then(reload)),
        button('eBill', () => ebillDialog(order.id)),
        can('orders') && button('Cancel', cancelBill, 'danger'));
    }
    return h('div.cart-actions',
      bill && button('Save', () => save()),
      bill && button('Save & Print', () => save({ print: true })),
      bill && button('Save & eBill', () => save({ ebill: true })),
      order?.bill && bill && button('Save & Kot Print', () => save({ printKot: true }), 'slate'),
      order?.bill && can('orders') && button('Cancel', cancelBill, 'danger'),
      !order?.bill && button('KOT', () => sendKot(false), 'slate'),
      !order?.bill && button('KOT & Print', () => sendKot(true), 'slate'),
      !order && !adding && button('Hold', hold, 'line'));
  }

  async function choosePay(method) {
    if (method === 'OTHER') {
      const other = await otherPayment(pay);
      if (!other) { drawCart(); return; }
      Object.assign(pay, other);
    } else Object.assign(pay, { other: '', ref: '' });
    if (method === 'PART' && order?.bill) {
      if (draft.lines.length) { drawCart(); alertBox('Save the new dishes first, so they are on the bill.'); return; }
      go(`/part/${order.id}`);
      return;
    }
    pay.method = method;
    if (method === 'PART') { pay.itsPaid = false; toast('Save the bill to enter the part payments.'); }
    drawCart();
  }

  function drawTotals(shown, bill) {
    const billable = can('bill');
    const settles = can('settle');
    const tick = (title, checked, onchange, disabled) => h('label', h('input', {
      type: 'checkbox', checked, disabled, onchange: (event) => onchange(event.target.checked),
    }), title);
    const type = order?.type || draft.type;
    const locked = order?.payments.length > 0;
    // Typing a customer's details needs the space, so payment folds away.
    const folded = panel === 'customer' || order?.status === 'PAID' || !settles;
    return h('div.totals',
      h('button.caret', {
        type: 'button', 'aria-expanded': String(showSummary), 'aria-label': 'Bill summary',
        onclick() { showSummary = !showSummary; drawCart(); },
      }, icon(showSummary ? 'down' : 'up', 14)),
      showSummary && drawSummary(shown, bill),
      h('div.main',
        !locked && !adding && button('Bogo Offer', () => offerDialog({ shown, setDetail })),
        !locked && billable && !adding && button('Split', async () => {
          if (!order) { alertBox('Send a KOT or save the bill first, then split it.'); return; }
          if (draft.lines.length) { alertBox('Save the new dishes first, then split the bill.'); return; }
          if (await splitDialog(order)) go('/tables');
        }),
        type !== 'DINE' && !order && button('Advance Order', advance),
        !order?.bill && !adding && tick('Complimentary', Boolean(shown.complimentary), (on) => setDetail({ complimentary: on })),
        h('span.sum', order?.payments.length ? 'Balance' : 'Total', h('b', rupeesShort(order?.payments.length ? bill.balance : bill.total)))),
      !folded && [
        h('div.pay-row', { role: 'radiogroup', 'aria-label': 'Payment type' },
          [['CASH', 'Cash'], ['CARD', 'Card'], ['DUE', 'Due'], ['OTHER', pay.method === 'OTHER' ? pay.other : 'Other'], ['PART', 'Part']]
            .map(([id, title]) => h('label', h('input', {
              type: 'radio', name: 'pay', checked: pay.method === id,
              onchange: () => choosePay(id), onclick: () => { if (id === 'OTHER' && pay.method === id) choosePay(id); },
            }), title))),
        order?.bill && h('div.settle-row',
          h('span', 'Settlement Amount'),
          h('input', {
            value: typed.settlement, inputmode: 'decimal', 'aria-label': 'Settlement Amount',
            oninput(event) { typed.settlement = event.target.value; },
          }),
          button('Settle & Save', settle)),
        h('div.ticks',
          !locked && tick("It's Paid", pay.itsPaid, (on) => { pay.itsPaid = on; }, pay.method === 'PART'),
          !order?.bill && !adding && tick('Loyalty', shown.loyalty !== false, (on) => setDetail({ loyalty: on })),
          !adding && h('span', { title: 'Saved with the bill. SMS sending is not set up.' },
            tick('Send Feedback SMS', shown.feedbackSms !== false, (on) => setDetail({ feedbackSms: on })))),
      ]);
  }

  function drawCart() {
    if (closed) return;
    const { order: shown, bill } = preview();
    const type = order?.type || draft.type;
    const lines = cart.querySelector('.cart-lines');
    const scroll = lines?.scrollTop || 0;
    const grew = draft.lines.length > Number(lines?.dataset.count || 0);
    const list = h('div.cart-lines', { 'data-count': String(draft.lines.length) }, drawLines(shown));
    fill(cart,
      h('div.types', { role: 'group', 'aria-label': 'Order type' }, Object.entries(ORDER_TYPES).map(([id, title]) => h('button', {
        type: 'button', 'aria-pressed': String(id === type), disabled: Boolean(order || adding || heldRev),
        onclick() {
          if (id === type) return;
          Object.assign(draft, { type: id, tableId: null });
          panel = id === 'DINE' ? 'table' : '';
          drawCart();
        },
      }, title))),
      drawTools(shown),
      drawPanel(shown),
      h('div.cart-head', h('u', 'ITEMS'), h('span.mid', h('span', 'CHECK ITEMS'), h('span', 'QTY.')), h('span.right', 'PRICE')),
      list,
      drawTotals(shown, bill),
      drawActions());
    list.scrollTop = grew ? list.scrollHeight : scroll;
    const count = draft.lines.length;
    fill(phoneTabs, [['menu', 'Menu'], ['bill', `Bill  ₹${rupeesShort(bill.total)}${count ? `  (${count} new)` : ''}`]].map(([id, title]) =>
      h('button', {
        type: 'button', role: 'tab', 'aria-selected': String(screen.dataset.tab === id),
        onclick() { screen.dataset.tab = id; drawCart(); },
      }, title)));
  }

  function draw() {
    drawCarte();
    drawMenu();
    drawCart();
  }

  /* ---------------------------------------------------------------- start --- */

  async function begin() {
    if (params.id) {
      const found = app.snap.orders.find((o) => o.id === params.id) || (await ask('order', { id: params.id }))?.order;
      if (closed) return;
      if (!found) { go('/tables'); return; }
      if (found.status === 'HELD') {
        blank(found.type, found.tableId);
        heldRev = found.rev;
        Object.assign(draft, {
          id: found.id, lines: found.lines.map(toSpec), covers: found.covers, comment: found.comment,
          staffId: found.staffId, customer: found.customer, loyalty: found.loyalty, feedbackSms: found.feedbackSms,
          charges: found.charges, offerId: found.offer?.id || null,
          coupon: found.discounts.find((d) => d.source === 'COUPON')?.code,
        });
        const manual = found.discounts.filter((d) => d.source === 'MANUAL');
        if (manual.length) draft.discounts = manual;
        if (!draft.coupon) delete draft.coupon;
      } else if (!['OPEN', 'BILLED', 'PAID'].includes(found.status)) {
        go(can('orders') ? `/bill/${found.id}` : '/tables');
        return;
      } else {
        blank(found.type, found.tableId);
        order = found;
        panel = '';
        pay.method = ['WALLET', 'OTHER', 'DUE'].includes(found.payMode) ? 'CASH' : found.payMode;
      }
      await loadCard(found.customer?.phone);
      if (closed) return;
    } else if (params.table) pickTable(params.table);
    else blank(ORDER_TYPES[params.type] ? params.type : 'DINE');
    if (closed || !draft) return;
    fill(root, fill(screen, phoneTabs, carte, cart));
    draw();
    if (window.matchMedia('(min-width: 701px)').matches && panel !== 'table') code.focus();
  }

  // Another screen's change must not wipe out what is being typed here.
  const typing = () => cart.contains(document.activeElement) && document.activeElement.matches('input:not([type=checkbox]):not([type=radio]), textarea');
  const stop = watch(() => {
    if (!draft || !screen.isConnected) return;
    if (adding) adding = app.snap.orders.find((o) => o.id === adding.id) || null;
    drawMenu();
    if (typing()) { redrawLater = true; return; }
    if (order) reload(); else drawCart();
  });
  cart.addEventListener('focusout', () => {
    if (!redrawLater) return;
    setTimeout(() => {
      if (typing()) return;
      redrawLater = false;
      if (order) reload(); else drawCart();
    }, 0);
  });

  begin();
  return () => { closed = true; stop(); };
}
