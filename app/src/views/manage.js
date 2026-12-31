/** Configuration: the tiles, and the screen behind each one. */
import { APP, ORDER_TYPES, ROLES } from '../shared/config.js';
import { stamp } from '../shared/day.js';
import { parsePercent, parseQty, parseRupees, qtyText, rupees } from '../shared/money.js';
import { parseCsv, toCsv } from '../core/csv.js';
import { act, app, ask, attempt, can, download, go } from '../core/app.js';
import {
  h, fill, icon, alertBox, button, confirmBox, dataTable, emptyState, formDialog, page, tabs, toast,
} from '../core/ui.js';
import { detailsDialog, historyDialog, methodOf, walletDialog } from './customer.js';
import { backupModule, openSharing, pinDialog } from './setup.js';

const when = (at) => stamp(at, app.snap.settings);
const link = (label, onclick) => h('button.link', { type: 'button', onclick }, label);
const paidBy = () => ['Cash', 'Card', ...app.snap.settings.otherPayments];
const yesNo = (value) => (value ? 'Yes' : 'No');

/** Loads, draws, and gives each module a way to load again. */
function screen(body, query, draw, args = {}) {
  async function load() {
    const data = await ask(query, args);
    if (!body.isConnected) return;
    if (data) draw(data, load);
    else fill(body, emptyState('This could not be loaded.'));
  }
  load();
}

/** Save, say so, and reload. Returns whether it worked, so a form knows to close. */
const saver = (name, wrap, load) => async (values) => {
  const done = await act(name, wrap(values));
  if (done) { toast('Saved'); load(); }
  return Boolean(done);
};

async function archive(name, key, doc, load) {
  if (!(await confirmBox(`Remove ${doc.name}? Old bills and reports will still show it.`, { yes: 'Remove', no: 'Cancel' }))) return;
  if (await act(name, { [key]: { id: doc.id, archived: true } })) load();
}

/* ---------------------------------------------------------- reservations --- */

export function reservationForm(existing = {}, load = () => {}) {
  return formDialog('Table Reservation', [
    { key: 'name', label: 'Guest name', required: true },
    { key: 'phone', label: 'Phone' },
    { key: 'at', label: 'Date and time', type: 'datetime', required: true },
    { key: 'covers', label: 'Number of guests', type: 'number', required: true },
    { key: 'minutes', label: 'Length in minutes', type: 'number', required: true },
    { key: 'tableId', label: 'Table', type: 'select', options: app.snap.tables, required: true },
    { key: 'notes', label: 'Notes', type: 'textarea' },
  ], { minutes: 90, ...existing }, {
    save: saver('saveReservation', (v) => ({ reservation: { ...v, id: existing.id } }), load),
  });
}

const reservations = (body) => screen(body, 'reservations', (rows, load) => {
  const set = (r, status) => act('saveReservation', { reservation: { id: r.id, status } }).then(load);
  const names = { BOOKED: 'Booked', SEATED: 'Seated', CANCELLED: 'Cancelled', NO_SHOW: 'Did not come' };
  fill(body, h('div', button('+ Table Reservation', () => reservationForm({}, load))), dataTable([
    { label: 'Time', get: (r) => when(r.at).slice(0, 16) },
    { label: 'Guest', get: (r) => [r.name, r.phone && h('small', h('br'), r.phone)] },
    { label: 'Guests', get: (r) => String(r.covers) },
    { label: 'Table', get: (r) => app.snap.tables.find((t) => t.id === r.tableId)?.name || '-' },
    { label: 'Notes', get: (r) => r.notes },
    { label: 'Status', get: (r) => names[r.status] },
    { label: 'Action', get: (r) => r.status === 'BOOKED' && h('div.row',
      link('Edit', () => reservationForm(r, load)),
      link('Seat', async () => {
        const done = await act('saveReservation', { reservation: { id: r.id, status: 'SEATED' } });
        if (done) go(`/order?table=${r.tableId}`);
      }),
      link('Did not come', () => set(r, 'NO_SHOW')), link('Cancel', () => set(r, 'CANCELLED'))) },
  ], rows, { empty: 'There are no reservations.' }));
});

/* ------------------------------------------------------------- customers --- */

function customers(body) {
  const results = h('div');
  const input = h('input', { placeholder: 'Type 3 or more letters or numbers', 'aria-label': 'Find a customer', autocomplete: 'off' });
  async function load() {
    const rows = await ask('customers', { find: input.value }, { quiet: true });
    if (!rows || !body.isConnected) return;
    fill(results, input.value.trim().length < 3 ? h('p.muted', 'Search by name or mobile number.') : dataTable([
      { label: 'Name', get: (c) => c.name },
      { label: 'Mobile', get: (c) => c.phone },
      { label: 'Tags', get: (c) => c.tags.join(', ') },
      { label: 'Due', right: true, get: (c) => rupees(c.due) },
      { label: 'Wallet', right: true, get: (c) => rupees(c.wallet) },
      { label: 'Points', right: true, get: (c) => String(c.points) },
      { label: 'Action', get: (c) => h('div.row',
        link('History', () => historyDialog(c.id)),
        link('Edit', () => edit(c)),
        link('Details', () => detailsDialog(c, saver('saveCustomer', (v) => ({ customer: { phone: c.phone, ...v } }), load)))) },
    ], rows, { empty: 'No customers match.' }));
  }
  const edit = (c = {}) => formDialog('Customer', [
    ...(c.id ? [] : [{ key: 'phone', label: 'Mobile', required: true }]),
    { key: 'name', label: 'Name' }, { key: 'address', label: 'Address' }, { key: 'locality', label: 'Locality' },
    { key: 'gstin', label: 'GST No.' },
  ], c, { save: saver('saveCustomer', (v) => ({ customer: { phone: c.phone, ...v } }), load) });
  let timer;
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 250); });
  fill(body, h('div.row', h('div.grow', input), button('+ Add Customer', () => edit())), results);
  load();
}

function wallet(body) {
  const results = h('div');
  const input = h('input', { placeholder: 'Name or mobile number', 'aria-label': 'Find a customer', autocomplete: 'off' });
  async function load() {
    const rows = await ask('customers', { find: input.value }, { quiet: true });
    if (!rows || !body.isConnected) return;
    fill(results, rows.length > 0 && dataTable([
      { label: 'Customer', get: (c) => `${c.name || '-'} (${c.phone})` },
      { label: 'Wallet', right: true, get: (c) => rupees(c.wallet) },
      { label: 'Action', get: (c) => link('Top up or refund', () => walletDialog(c, load)) },
    ], rows));
  }
  input.addEventListener('change', load);
  fill(body, h('div.row', h('div.grow', input), button('Search', load)), results);
}

const dues = (body) => screen(body, 'dues', (rows, load) => fill(body, dataTable([
  { label: 'Customer', get: (c) => c.name || '-' },
  { label: 'Mobile', get: (c) => c.phone },
  { label: 'Due', right: true, get: (c) => rupees(c.due) },
  { label: 'Action', get: (c) => h('div.row',
    link('Collect', () => formDialog(`Collect from ${c.name || c.phone}`, [
      { key: 'paise', label: 'Amount', type: 'money', required: true },
      { key: 'pay', label: 'Paid by', type: 'select', options: paidBy(), required: true },
      { key: 'ref', label: 'Reference' },
    ], { paise: c.due }, {
      size: 'small',
      save: saver('collectDue', ({ pay, ...v }) => ({ customerId: c.id, ...v, ...methodOf(pay) }), load),
    })),
    can('customers') && link('Statement', () => statement(c))) },
], rows, { empty: 'Nobody owes anything.' })));

async function statement(customer) {
  const found = await ask('customer', { id: customer.id });
  if (!found) return;
  const rows = found.ledger.filter((entry) => entry.account === 'DUE');
  await alertBox(dataTable([
    { label: 'Date', get: (e) => when(e.at) },
    { label: 'What', get: (e) => ({ BILL: 'Bill', COLLECT: 'Collected', REVERSAL: 'Reversed' }[e.type]) },
    { label: 'Amount', right: true, get: (e) => rupees(e.paise) },
    { label: 'By', get: (e) => e.by },
  ], rows), `${customer.name || customer.phone}: ₹${rupees(found.customer.due)} due`);
}

const feedback = (body) => screen(body, 'feedback', (rows) => fill(body,
  h('p.muted', 'Add feedback from a bill’s Order Detail page. Asking guests by SMS is not set up.'),
  dataTable([
    { label: 'Bill', get: (f) => link(f.billText || '-', () => go(`/bill/${f.orderId}`)) },
    { label: 'Rating', get: (f) => `${f.rating} of 5` },
    { label: 'Comment', get: (f) => f.comment },
    { label: 'Date', get: (f) => when(f.at) },
  ], rows, { empty: 'There is no feedback yet.' })));

/* ------------------------------------------------------------------ cash --- */

const CASH = { EXPENSE: 'Expense', WITHDRAWAL: 'Withdrawal', TOPUP: 'Cash Top-Up' };

const cashModule = (only) => (body) => {
  let from = app.snap.today;
  const draw = () => screen(body, 'cash', (rows, load) => {
    const add = (type) => formDialog(CASH[type], [
      { key: 'paise', label: 'Amount', type: 'money', required: true },
      ...(type === 'EXPENSE' ? [{ key: 'category', label: 'Category', type: 'select', options: app.snap.settings.expenseCategories, required: true }] : []),
      { key: 'reason', label: 'Reason', required: true },
    ], {}, { size: 'small', save: saver('addCash', (v) => ({ type, ...v }), load) });
    const types = only ? [only] : Object.keys(CASH);
    fill(body,
      h('div.row',
        types.map((type) => button(`+ ${CASH[type]}`, () => add(type))), h('span.grow'),
        h('label.row', 'From', h('input', {
          type: 'date', value: from, style: { width: '160px' },
          onchange(event) { if (event.target.value) { from = event.target.value; draw(); } },
        }))),
      dataTable([
        { label: 'Date', get: (e) => when(e.at) },
        { label: 'Type', get: (e) => CASH[e.type] },
        { label: 'Category', get: (e) => e.category },
        { label: 'Reason', get: (e) => e.reason },
        { label: 'By', get: (e) => e.by },
        { label: 'Amount', right: true, get: (e) => rupees(e.paise) },
      ], rows.filter((e) => types.includes(e.type)), { empty: 'There are no entries for these dates.' }));
  }, { from, to: from > app.snap.today ? from : app.snap.today });
  draw();
};

const CASH_LINES = [
  ['opening', 'Opening cash'], ['cashSales', 'Cash taken for bills'], ['cashRefunds', 'Cash reversed on cancelled bills', -1],
  ['duesCollected', 'Dues collected in cash'], ['walletCash', 'Wallet top-ups less refunds, in cash'],
  ['cashTips', 'Cash tips in the drawer'], ['topUps', 'Cash top-ups'],
  ['expenses', 'Expenses', -1], ['withdrawals', 'Withdrawals', -1],
];

const cashTable = (totals) => dataTable([
  { label: 'Cash', get: ([, label]) => label },
  { label: 'Amount', right: true, get: ([key, , sign = 1]) => rupees(sign === -1 && totals[key] ? -totals[key] : totals[key]), total: (t) => rupees(t.expected) },
], CASH_LINES, { total: totals });

const dayEnd = (body) => screen(body, 'dayPreview', (data, load) => {
  async function close(values, confirmOpen = false) {
    const done = await act('closeDay', { ...values, confirmOpen });
    if (done?.confirm) {
      const yes = await confirmBox(done.confirm, { title: 'Open orders', yes: 'Carry them over', no: 'Go back' });
      return yes ? close(values, true) : false;
    }
    if (!done) return false;
    await alertBox(done.difference
      ? `The day is closed. Counted cash was ₹${rupees(Math.abs(done.difference))} ${done.difference < 0 ? 'less' : 'more'} than expected.`
      : 'The day is closed. The cash matches exactly.', 'Day End');
    go('/module/days');
    return true;
  }
  fill(body,
    data.openBills > 0 && h('p.problem', `${data.openBills} order(s) are still open.`),
    h('div.cards',
      h('div.card-box', h('h2', 'Expected cash'), cashTable(data.totals)),
      h('div.card-box', h('h2', 'Since the last Day End'),
        h('div.figures',
          h('div', h('b', String(data.totals.bills)), 'Bills'),
          h('div', h('b', `₹${rupees(data.totals.sales)}`), 'Sales'),
          h('div', h('b', String(data.totals.cancelled)), 'Cancelled')),
        Object.entries(data.totals.methods).map(([name, paise]) => h('div.row', h('span.grow', name), rupees(paise))))),
    h('div.row',
      button('Close the day', () => formDialog('Day End', [
        ...(data.first ? [{ key: 'openingPaise', label: 'Cash in the drawer when you started', type: 'money', required: true }] : []),
        { key: 'countedPaise', label: 'Cash counted now', type: 'money', required: true },
      ], {}, {
        size: 'small', yes: 'Close the day', save: close,
        intro: 'Bills settled before now can no longer be cancelled unless you reopen the day.',
      })),
      button('Refresh', load, 'line'), button('Day End History', () => go('/module/days'), 'line')));
});

const dayHistory = (body) => screen(body, 'days', (rows, load) => fill(body, dataTable([
  { label: 'Day', get: (d) => d.day },
  { label: 'Closed', get: (d) => `${when(d.closedAt)} by ${d.closedBy}` },
  { label: 'Sales', right: true, get: (d) => rupees(d.totals.sales) },
  { label: 'Expected', right: true, get: (d) => rupees(d.expected) },
  { label: 'Counted', right: true, get: (d) => rupees(d.counted) },
  { label: 'Difference', right: true, get: (d) => h('b', { class: d.difference < 0 ? 'star' : null }, rupees(d.difference)) },
  { label: 'Action', get: (d) => h('div.row',
    link('View', () => alertBox(cashTable(d.totals), `Day End ${d.day}`)),
    d.reopened && `Reopened by ${d.reopened.by}: ${d.reopened.reason}`,
    d.latest && link('Reopen', () => formDialog('Reopen the day', [
      { key: 'reason', label: 'Reason', type: 'textarea', required: true },
    ], {}, { size: 'small', yes: 'Reopen', save: saver('reopenDay', (v) => ({ dayId: d.id, ...v }), load) }))) },
], rows, { empty: 'No days have been closed yet.' })));

const auditLog = (body) => {
  let day = app.snap.today;
  const draw = () => screen(body, 'audit', (rows) => fill(body,
    h('label.row', 'Day', h('input', {
      type: 'date', value: day, style: { width: '160px' },
      onchange(event) { if (event.target.value) { day = event.target.value; draw(); } },
    })),
    dataTable([
      { label: 'Time', get: (e) => when(e.at) },
      { label: 'What happened', get: (e) => e.message },
      { label: 'By', get: (e) => e.by },
      { label: 'Approved by', get: (e) => e.approvedBy || '' },
      { label: 'Reason', get: (e) => e.reason || '' },
      { label: 'Amount', right: true, get: (e) => (e.paise === undefined ? '' : rupees(e.paise)) },
    ], rows, { empty: 'Nothing was recorded on this day.' })), { from: day });
  draw();
};

/* ------------------------------------------------------------------ menu --- */

const DIETS = [{ id: 'VEG', name: 'Veg' }, { id: 'NONVEG', name: 'Non-veg' }, { id: 'EGG', name: 'Egg' }];

/** "Name | price" on each line. Keeps the id of anything whose name is unchanged. */
function parsePriced(lines, before, key, keep = () => ({})) {
  return lines.map((line) => {
    const at = line.lastIndexOf('|');
    const name = (at < 0 ? line : line.slice(0, at)).trim();
    const price = at < 0 ? 0 : parseRupees(line.slice(at + 1));
    const old = before.find((b) => b.name.toLowerCase() === name.toLowerCase());
    return name && price !== null ? { id: old?.id, name, [key]: price, ...keep(old) } : null;
  });
}
const pricedText = (list, key) => list.map((entry) => `${entry.name} | ${rupees(entry[key])}`);

function menuModule(body) {
  let tab = 'items';
  let find = '';
  const draw = () => screen(body, 'menuAdmin', (data, load) => {
    const nameOf = (kind, id) => data[kind].find((doc) => doc.id === id)?.name || '-';
    const edit = { label: 'Action' };

    const itemForm = (item = {}) => formDialog(item.id ? 'Edit Dish' : 'Add Dish', [
      { key: 'name', label: 'Name', required: true },
      { key: 'categoryId', label: 'Category', type: 'select', required: true, options: data.categories.map((c) => ({ id: c.id, name: `${nameOf('groups', c.groupId)}: ${c.name}` })) },
      { key: 'pricePaise', label: 'Price', type: 'money' },
      { key: 'code', label: 'Short code' },
      { key: 'diet', label: 'Type', type: 'select', options: DIETS, required: true },
      { key: 'variationLines', label: 'Variations', type: 'lines', hint: 'One on each line, such as: Half | 140. Leave empty if there is only one size.' },
      { key: 'addonGroupIds', label: 'Add-on groups for every size', type: 'multi', options: data.addonGroups },
      { key: 'favourite', label: 'Show in Favorite Items', type: 'check' },
      { key: 'available', label: 'Available today', type: 'check' },
      { key: 'askPrice', label: 'Ask for the price when selling', type: 'check' },
    ], { available: true, ...item, variationLines: pricedText(item.variations || [], 'pricePaise') }, {
      async save({ variationLines, ...values }) {
        const variations = parsePriced(variationLines, item.variations || [], 'pricePaise',
          (old) => ({ addonGroupIds: old?.addonGroupIds || [] }));
        if (variations.includes(null)) { await alertBox('Write each variation as a name, then | and the price.'); return false; }
        return saver('saveItem', (v) => ({ item: { ...v, id: item.id, variations } }), load)(values);
      },
    });

    // Extra cheese on a large pizza costs more, so each size has its own groups.
    const sizeAddons = (item) => formDialog(`Add-ons by size: ${item.name}`,
      item.variations.map((v) => ({ key: v.id, label: v.name, type: 'multi', options: data.addonGroups })),
      Object.fromEntries(item.variations.map((v) => [v.id, v.addonGroupIds])), {
        save: saver('saveItem', (values) => ({
          item: { id: item.id, variations: item.variations.map((v) => ({ ...v, addonGroupIds: values[v.id] })) },
        }), load),
      });

    const addonForm = (group = {}) => formDialog('Add-on Group', [
      { key: 'name', label: 'Name', required: true },
      { key: 'min', label: 'Fewest to choose', type: 'number' },
      { key: 'max', label: 'Most to choose', type: 'number', hint: '0 means no limit.' },
      { key: 'lines', label: 'Add-ons', type: 'lines', required: true, hint: 'One on each line, such as: Extra Cheese | 30' },
    ], { ...group, lines: pricedText(group.options || [], 'paise') }, {
      async save({ lines, ...values }) {
        const options = parsePriced(lines, group.options || [], 'paise');
        if (options.includes(null)) { await alertBox('Write each add-on as a name, then | and the price.'); return false; }
        return saver('saveAddonGroup', (v) => ({ group: { ...v, id: group.id, options } }), load)(values);
      },
    });

    const simple = (title, command, key, extra = []) => (doc = {}) => formDialog(title, [
      { key: 'name', label: 'Name', required: true }, ...extra, { key: 'sort', label: 'Position in the list', type: 'number' },
    ], doc, { size: 'small', save: saver(command, (v) => ({ [key]: { ...v, id: doc.id } }), load) });
    const groupForm = simple('Menu', 'saveGroup', 'group');
    const categoryForm = simple('Category', 'saveCategory', 'category', [
      { key: 'groupId', label: 'Menu', type: 'select', options: data.groups, required: true },
    ]);
    const actions = (form, command, key) => ({
      ...edit, get: (doc) => h('div.row', link('Edit', () => form(doc)), link('Remove', () => archive(command, key, doc, load))),
    });
    const name = { label: 'Name', get: (doc) => doc.name };

    const results = h('div');
    const listItems = () => fill(results, dataTable([
      name,
      { label: 'Category', get: (i) => `${nameOf('groups', i.groupId)}: ${nameOf('categories', i.categoryId)}` },
      { label: 'Code', get: (i) => i.code },
      { label: 'Type', get: (i) => DIETS.find((d) => d.id === i.diet).name },
      { label: 'Price', right: true, get: (i) => {
        if (i.askPrice) return 'Asked';
        return i.variations.length ? i.variations.map((v) => `${v.name} ${rupees(v.pricePaise)}`).join(', ') : rupees(i.pricePaise);
      } },
      { label: 'Available', get: (i) => h('input', {
        type: 'checkbox', checked: i.available, 'aria-label': `${i.name} is available`,
        async onchange(event) {
          const done = await act('saveItem', { item: { id: i.id, available: event.target.checked } });
          if (done) i.available = event.target.checked; else event.target.checked = i.available;
        },
      }) },
      { ...edit, get: (i) => h('div.row', link('Edit', () => itemForm(i)),
        i.variations.length > 0 && link('Add-ons by size', () => sizeAddons(i)),
        link('Remove', () => archive('saveItem', 'item', i, load))) },
    ], data.items.filter((i) => `${i.name} ${i.code}`.toLowerCase().includes(find)), { empty: 'No dishes match.' }));

    const views = {
      items: () => {
        listItems();
        return [h('div.row',
          button('+ Add Dish', () => (data.categories.length ? itemForm() : alertBox('Add a menu and a category first.'))),
          h('div.grow', h('input', {
            value: find, placeholder: 'Search dishes', 'aria-label': 'Search dishes',
            oninput(event) { find = event.target.value.toLowerCase(); listItems(); },
          }))), results];
      },
      categories: () => [h('div', button('+ Add Category', () => categoryForm())), dataTable([
        name, { label: 'Menu', get: (c) => nameOf('groups', c.groupId) }, actions(categoryForm, 'saveCategory', 'category'),
      ], data.categories)],
      groups: () => [h('div', button('+ Add Menu', () => groupForm())), dataTable([name, actions(groupForm, 'saveGroup', 'group')], data.groups)],
      addons: () => [h('div', button('+ Add Group', () => addonForm())), dataTable([
        name, { label: 'Choose', get: (g) => `${g.min} to ${g.max || 'any number'}` },
        { label: 'Add-ons', get: (g) => g.options.map((o) => `${o.name} ${rupees(o.paise)}`).join(', ') },
        actions(addonForm, 'saveAddonGroup', 'group'),
      ], data.addonGroups)],
      upload: () => uploadView(),
    };
    fill(body, tabs([
      { id: 'items', label: 'Dishes' }, { id: 'categories', label: 'Categories' }, { id: 'groups', label: 'Menus' },
      { id: 'addons', label: 'Add-ons' }, { id: 'upload', label: 'Menu Uploading' },
    ], tab, (next) => { tab = next; draw(); }), views[tab]());
  });
  draw();
}

const UPLOAD = ['menu', 'category', 'name', 'price', 'code', 'type'];

function uploadView() {
  const file = h('input', { type: 'file', accept: '.csv,text/csv', 'aria-label': 'Menu file' });
  const result = h('div', { role: 'status' });

  async function upload() {
    const [picked] = file.files;
    if (!picked) { toast('Choose a file first.'); return; }
    const [head = [], ...lines] = parseCsv(await picked.text());
    const at = Object.fromEntries(UPLOAD.map((key) => [key, head.findIndex((cell) => cell.trim().toLowerCase() === key)]));
    const missing = ['menu', 'category', 'name', 'price'].filter((key) => at[key] < 0);
    if (missing.length) { await alertBox(`The first row needs these headings: ${missing.join(', ')}. Save the file as CSV, not .xlsx.`); return; }
    const cell = (line, key) => (at[key] < 0 ? '' : line[at[key]] || '').trim();
    const types = { '': undefined, veg: 'VEG', 'non-veg': 'NONVEG', nonveg: 'NONVEG', egg: 'EGG' };
    const errors = [];
    const rows = lines.map((line, i) => {
      const pricePaise = parseRupees(cell(line, 'price'));
      const type = cell(line, 'type').toLowerCase();
      if (pricePaise === null) errors.push({ row: i + 2, message: 'Check the price.' });
      if (!Object.hasOwn(types, type)) errors.push({ row: i + 2, message: 'Type must be veg, non-veg or egg.' });
      return {
        menu: cell(line, 'menu'), category: cell(line, 'category'), name: cell(line, 'name'),
        pricePaise, diet: types[type], code: cell(line, 'code') || undefined,
      };
    });
    const showErrors = (list) => fill(result, h('p.problem', 'Nothing was saved. Correct these rows and upload the file again.'),
      dataTable([{ label: 'Row', get: (e) => String(e.row) }, { label: 'Problem', get: (e) => e.message }], list));
    if (errors.length) { showErrors(errors); return; }
    const preview = await act('importMenu', { rows, preview: true });
    if (!preview) return;
    if (preview.errors.length) { showErrors(preview.errors); return; }
    const yes = await confirmBox(`${preview.added} dishes will be added and ${preview.updated} updated. Save them?`, { title: 'Menu Uploading', yes: 'Save' });
    if (!yes) return;
    const done = await act('importMenu', { rows });
    if (done?.saved) fill(result, h('p', `Saved: ${done.added} added, ${done.updated} updated.`));
    else if (done) showErrors(done.errors);
  }

  return h('div.card-box',
    h('p', 'Fill in the template in Excel and save it as CSV. Dishes already in the same menu are updated, not added twice. Sizes and add-ons are set up afterwards.'),
    h('div.row', button('Download template', () => download('saba-menu-template.csv', toCsv([
      UPLOAD, ['Fast Food', 'Beverages', 'Masala Chai', 30, 'mc', 'veg'],
    ]), 'text/csv;charset=utf-8'), 'line')),
    file, h('div', button('Upload', upload)), result);
}

const tableModule = (body) => screen(body, 'menuAdmin', (data, load) => {
  const areaForm = (area = {}) => formDialog('Area', [
    { key: 'name', label: 'Name', required: true }, { key: 'sort', label: 'Position in the list', type: 'number' },
  ], area, { size: 'small', save: saver('saveArea', (v) => ({ area: { ...v, id: area.id } }), load) });
  const tableForm = (table = {}) => formDialog('Table', [
    { key: 'name', label: 'Table number or name', required: true },
    { key: 'areaId', label: 'Area', type: 'select', options: data.areas, required: true },
    { key: 'sort', label: 'Position in the list', type: 'number' },
  ], table, { size: 'small', save: saver('saveTable', (v) => ({ table: { ...v, id: table.id } }), load) });
  const actions = (form, command, key) => ({
    label: 'Action', get: (doc) => h('div.row', link('Edit', () => form(doc)), link('Remove', () => archive(command, key, doc, load))),
  });
  fill(body,
    h('div.row', h('h2.grow', 'Areas'), button('+ Add Area', () => areaForm())),
    dataTable([{ label: 'Name', get: (a) => a.name }, actions(areaForm, 'saveArea', 'area')], data.areas),
    h('div.row', h('h2.grow', 'Tables'), button('+ Add Table', () => tableForm())),
    dataTable([
      { label: 'Table', get: (t) => t.name },
      { label: 'Area', get: (t) => data.areas.find((a) => a.id === t.areaId)?.name || '-' },
      actions(tableForm, 'saveTable', 'table'),
    ], data.tables));
});

/* ----------------------------------------------------------------- stock --- */

function stockModule(body) {
  let tab = 'stock';
  const draw = async () => {
    const menu = await ask('menuAdmin');
    if (!menu) return;
    screen(body, 'stock', (data, load) => {
      const unitOf = (id) => data.materials.find((m) => m.id === id)?.unit || '';
      const nameOf = (id) => data.materials.find((m) => m.id === id)?.name || 'Removed ingredient';
      const form = (m = {}) => formDialog('Ingredient', [
        { key: 'name', label: 'Name', required: true },
        { key: 'unit', label: 'Unit, such as kg or L', required: true },
        { key: 'lowQty', label: 'Warn when stock falls to', type: 'qty' },
      ], m, { size: 'small', save: saver('saveMaterial', (v) => ({ material: { ...v, id: m.id } }), load) });
      const move = (m, type, title) => formDialog(`${title}: ${m.name}`, [
        { key: 'qty', label: `Quantity (${m.unit})`, type: type === 'ADJUST' ? 'signedQty' : 'qty', required: true, hint: type === 'ADJUST' ? 'Use a minus sign to take stock off.' : '' },
        { key: 'note', label: type === 'PURCHASE' ? 'Note' : 'Reason', required: type !== 'PURCHASE' },
      ], {}, { size: 'small', save: saver('moveStock', (v) => ({ materialId: m.id, type, ...v }), load) });

      const dishes = [
        ...menu.items.flatMap((item) => (item.variations.length
          ? item.variations.map((v) => ({ id: `${item.id}:${v.id}`, name: `${item.name} (${v.name})` }))
          : [{ id: `${item.id}:`, name: item.name }])),
        ...menu.addonGroups.flatMap((g) => g.options.map((o) => ({ id: `addon:${g.id}:${o.id}`, name: `Add-on: ${o.name} (${g.name})` }))),
      ];
      const recipeForm = (dish) => {
        const parts = data.recipes.find((r) => r.id === dish.id)?.parts || [];
        return formDialog(`Recipe: ${dish.name}`, [{
          key: 'lines', label: 'Ingredients for one plate', type: 'lines',
          hint: `One on each line, such as: ${data.materials[0]?.name || 'Milk'} | 0.2`,
        }], { lines: parts.map((p) => `${nameOf(p.materialId)} | ${qtyText(p.qty)}`) }, {
          async save({ lines }) {
            const list = lines.map((line) => {
              const [name, qty] = line.split('|').map((s) => s.trim());
              const material = data.materials.find((m) => m.name.toLowerCase() === (name || '').toLowerCase());
              return material && parseQty(qty) ? { materialId: material.id, qty: parseQty(qty) } : null;
            });
            if (list.includes(null)) { await alertBox('Use the name of an ingredient already in stock, then | and the quantity.'); return false; }
            return saver('saveRecipe', () => ({ recipeId: dish.id, parts: list }), load)();
          },
        });
      };
      const types = { PURCHASE: 'Purchase', ADJUST: 'Adjustment', WASTE: 'Waste', SALE: 'Sold', SALE_RETURN: 'Sale reversed' };
      const signed = (value) => `${value < 0 ? '-' : ''}${qtyText(Math.abs(value))}`;
      const views = {
        stock: () => [h('div', button('+ Add Ingredient', () => form())), dataTable([
          { label: 'Ingredient', get: (m) => m.name },
          { label: 'In stock', right: true, get: (m) => h('b', { class: m.qty <= m.lowQty ? 'star' : null }, `${signed(m.qty)} ${m.unit}`) },
          { label: 'Warn at', right: true, get: (m) => `${qtyText(m.lowQty)} ${m.unit}` },
          { label: 'Action', get: (m) => h('div.row',
            link('Purchase', () => move(m, 'PURCHASE', 'Purchase')), link('Adjust', () => move(m, 'ADJUST', 'Adjustment')),
            link('Waste', () => move(m, 'WASTE', 'Waste')), link('Edit', () => form(m)),
            link('Remove', () => archive('saveMaterial', 'material', m, load))) },
        ], data.materials, { empty: 'There are no ingredients yet.' })],
        recipes: () => [h('p', 'Stock is taken off when a bill is raised, and put back if it is cancelled.'), dataTable([
          { label: 'Dish', get: (d) => d.name },
          { label: 'Uses', get: (d) => (data.recipes.find((r) => r.id === d.id)?.parts || [])
            .map((p) => `${nameOf(p.materialId)} ${qtyText(p.qty)} ${unitOf(p.materialId)}`).join(', ') },
          { label: 'Action', get: (d) => link('Edit recipe', () => recipeForm(d)) },
        ], dishes)],
        moves: () => dataTable([
          { label: 'Date', get: (m) => when(m.at) },
          { label: 'Ingredient', get: (m) => nameOf(m.materialId) },
          { label: 'Type', get: (m) => types[m.type] },
          { label: 'Change', right: true, get: (m) => `${signed(m.qty)} ${unitOf(m.materialId)}` },
          { label: 'Note', get: (m) => m.note },
          { label: 'By', get: (m) => m.by },
        ], data.moves),
      };
      fill(body, tabs([
        { id: 'stock', label: 'Stock' }, { id: 'recipes', label: 'Recipes' }, { id: 'moves', label: 'History' },
      ], tab, (next) => { tab = next; draw(); }), views[tab]());
    });
  };
  draw();
}

/* -------------------------------------------------------------- settings --- */

const settingsForm = (specs, read, write, intro) => (body) => screen(body, 'admin', ({ settings }, load) => {
  const values = read(settings);
  const show = (spec) => {
    const v = values[spec.key];
    if (spec.type === 'check') return yesNo(v);
    if (spec.type === 'money') return `₹${rupees(v || 0)}`;
    if (spec.type === 'percent') return `${qtyText((v || 0) * 10)}%`;
    if (spec.type === 'lines') return (v || []).join(', ');
    if (spec.options) return spec.options.find((o) => (o.id || o) === v)?.name || v;
    return String(v ?? '');
  };
  fill(body, intro && h('p', intro),
    h('div.card-box', h('div.facts', specs.map((spec) => h('div', h('small', spec.label), show(spec) || '-'))),
      h('div', button('Edit', () => formDialog('Settings', specs, values, {
        async save(next) {
          const changes = write(next, settings);
          if (typeof changes === 'string') { await alertBox(changes); return false; }
          return saver('saveSettings', (v) => ({ changes: v }), load)(changes);
        },
      })))));
});

const taxes = settingsForm([
  { key: 'taxLines', label: 'Taxes', type: 'lines', hint: 'One on each line, such as: CGST | 2.5' },
  { key: 'taxInclusive', label: 'Menu prices already include tax', type: 'check' },
  { key: 'taxCharges', label: 'Charge tax on delivery and container charges', type: 'check' },
  { key: 'serviceBps', label: 'Service charge %', type: 'percent' },
  { key: 'roundOff', label: 'Round bills to the nearest rupee', type: 'check' },
], ({ tariff }) => ({ ...tariff, taxLines: tariff.taxes.map((t) => `${t.label} | ${qtyText(t.bps * 10)}`) }),
({ taxLines, ...rest }) => {
  const list = taxLines.map((line) => {
    const [label, rate] = line.split('|').map((s) => s.trim());
    const bps = parsePercent(rate);
    return label && bps !== null ? { label, bps } : null;
  });
  return list.includes(null) ? 'Write each tax as a name, then | and the percentage.' : { tariff: { ...rest, taxes: list } };
}, 'No tax is charged until you add it here. Check the rates with your accountant. Bills already raised keep the rates they were charged.');

const billing = settingsForm([
  { key: 'otherPayments', label: 'Other payment types', type: 'lines' },
  { key: 'specialNotes', label: 'Special notes for dishes', type: 'lines' },
  { key: 'customerTags', label: 'Customer tags', type: 'lines' },
  { key: 'expenseCategories', label: 'Expense categories', type: 'lines' },
  { key: 'discountApprovalBps', label: 'Discounts above this % need a manager', type: 'percent' },
  { key: 'containerPaise', label: 'Container charge per plate', type: 'money' },
  { key: 'creditLimitPaise', label: 'Most a customer may owe (0 means no limit)', type: 'money' },
  { key: 'earnPerRupees', label: 'Rupees spent for each loyalty point (0 turns points off)', type: 'number' },
  { key: 'kotLimitMinutes', label: 'A KOT is late after this many minutes', type: 'number' },
  { key: 'kotOnBill', label: 'Send unsent dishes to the kitchen when a bill is saved', type: 'check' },
], (s) => ({ ...s, earnPerRupees: s.loyalty.earnPerRupees }),
({ earnPerRupees, ...rest }, s) => ({ ...rest, loyalty: { ...s.loyalty, earnPerRupees } }),
'Loyalty points are counted but cannot be spent on a bill yet.');

const general = settingsForm([
  { key: 'name', label: 'Restaurant name', required: true }, { key: 'address', label: 'Address' },
  { key: 'phone', label: 'Phone on the bill' }, { key: 'gstin', label: 'GSTIN' },
  { key: 'footer', label: 'Message at the end of the bill' },
  { key: 'support', label: 'Support number in the top bar' },
  { key: 'timeZone', label: 'Time zone', required: true, hint: 'For example, Asia/Kolkata' },
  { key: 'dayStartsAt', label: 'Hour the business day starts (0 to 12)', type: 'number' },
], (s) => ({ ...s, ...s.restaurant }),
({ name, address, phone, gstin, footer, ...rest }) => ({ ...rest, restaurant: { name, address, phone, gstin, footer } }));

const language = settingsForm([
  { key: 'billLanguage', label: 'Bill language', type: 'select', required: true, options: [{ id: 'en', name: 'English' }, { id: 'hi', name: 'Hindi' }] },
], (s) => s, (v) => v, 'This changes the headings on bills printed from a browser. Saba’s screens, and bills on thermal printers connected to the server, stay in English.');

const currency = settingsForm([
  { key: 'list', label: 'Currencies', type: 'lines', hint: 'The rupees one unit is worth, such as: USD | 83.50' },
], (s) => ({ list: s.currencies.map((c) => `${c.code} | ${rupees(c.perUnitPaise)}`) }),
({ list }) => {
  const currencies = list.map((line) => {
    const [code, rate] = line.split('|').map((s) => s.trim());
    const perUnitPaise = parseRupees(rate);
    return code && perUnitPaise ? { code: code.toUpperCase(), perUnitPaise } : null;
  });
  return currencies.includes(null) ? 'Write each currency as a code, then | and its value in rupees.' : { currencies };
}, 'Bills also show their total in these currencies, for information only. Rates are not updated automatically. A bill keeps the rate from when it was raised.');

const printers = (body) => screen(body, 'admin', ({ settings }, load) => {
  const list = settings.printers;
  const save = (next) => saver('saveSettings', () => ({ changes: { printers: next } }), load)();
  const form = (printer, at) => formDialog('Printer', [
    { key: 'name', label: 'Name', required: true },
    { key: 'role', label: 'Prints', type: 'select', required: true, options: [{ id: 'KOT', name: 'Kitchen tickets (KOT)' }, { id: 'BILL', name: 'Bills' }] },
    { key: 'target', label: 'Address', required: true, hint: 'Network printer: tcp://192.168.1.50:9100. Shared Windows printer: \\\\computer\\printer' },
    { key: 'width', label: 'Letters on one line', type: 'select', required: true, options: [{ id: '48', name: '48 (80 mm paper)' }, { id: '32', name: '32 (58 mm paper)' }] },
    { key: 'groupIds', label: 'Only these menus (KOT only; none ticked means all)', type: 'multi', options: app.snap.menu.groups },
  ], { ...printer, width: String(printer?.width || 48) }, {
    save: (v) => {
      const next = { ...v, width: Number(v.width) };
      return save(at === undefined ? [...list, next] : list.map((p, i) => (i === at ? next : p)));
    },
  });
  fill(body,
    h('p', app.client.mode === 'server'
      ? 'The till computer prints to these by itself. Anything with no printer here opens the print window on the screen that asked for it.'
      : 'A browser cannot reach printers directly, so this version always opens the print window. Printers listed here are only used by the server version.'),
    h('div', button('+ Add Printer', () => form())),
    dataTable([
      { label: 'Name', get: (p) => p.name },
      { label: 'Prints', get: (p) => (p.role === 'KOT' ? 'Kitchen tickets' : 'Bills') },
      { label: 'Address', get: (p) => p.target },
      { label: 'Width', get: (p) => String(p.width) },
      { label: 'Action', get: (p) => h('div.row', link('Edit', () => form(p, list.indexOf(p))),
        link('Remove', async () => { if (await confirmBox(`Remove ${p.name}?`)) save(list.filter((other) => other !== p)); })) },
    ], list, { empty: 'No printers are set up.' }));
});

const discounts = (body) => screen(body, 'admin', (data, load) => {
  const kinds = [{ id: 'TAG', name: 'Customers with a tag' }, { id: 'CUSTOMER', name: 'One customer' }, { id: 'COUPON', name: 'Coupon code' }];
  const form = (rule = {}) => formDialog('Discount', [
    { key: 'name', label: 'Name', required: true },
    { key: 'kind', label: 'For', type: 'select', options: kinds, required: true },
    { key: 'tag', label: 'Tag (for customers with a tag)', type: 'select', options: data.settings.customerTags },
    { key: 'customerId', label: 'Customer (for one customer)', type: 'select', options: data.customers.map((c) => ({ id: c.id, name: `${c.name || '-'} (${c.phone})` })) },
    { key: 'code', label: 'Code (for a coupon)' },
    { key: 'mode', label: 'Discount type', type: 'select', required: true, options: [{ id: 'PCT', name: 'Percentage' }, { id: 'FIXED', name: 'Fixed amount' }] },
    { key: 'amount', label: 'Percentage or amount', required: true },
    { key: 'scope', label: 'Applies to', type: 'select', required: true, options: [{ id: 'ALL', name: 'All' }, ...app.snap.menu.groups] },
    { key: 'maxPaise', label: 'Largest discount (0 means no limit)', type: 'money' },
    { key: 'minBillPaise', label: 'Smallest bill', type: 'money' },
    { key: 'usageLimit', label: 'Number of bills it can be used on (coupons only, 0 means no limit)', type: 'number' },
    { key: 'from', label: 'Starts', type: 'date' }, { key: 'to', label: 'Ends', type: 'date' },
    { key: 'stackable', label: 'Can be used with other discounts', type: 'check' },
    { key: 'active', label: 'Active', type: 'check' },
  ], { active: true, ...rule, amount: rule.value ? (rule.mode === 'PCT' ? qtyText(rule.value * 10) : rupees(rule.value)) : '' }, {
    async save({ amount, ...v }) {
      const value = v.mode === 'PCT' ? parsePercent(amount) : parseRupees(amount);
      if (!value) { await alertBox('Check the discount amount.'); return false; }
      return saver('saveDiscount', () => ({ discount: { ...v, value, id: rule.id } }), load)();
    },
  });
  fill(body, h('div', button('+ Add Discount', () => form())), dataTable([
    { label: 'Name', get: (r) => r.name },
    { label: 'For', get: (r) => [kinds.find((k) => k.id === r.kind).name, r.tag, r.code].filter(Boolean).join(': ') },
    { label: 'Discount', get: (r) => (r.mode === 'PCT' ? `${qtyText(r.value * 10)}%` : `₹${rupees(r.value)}`) },
    { label: 'Dates', get: (r) => [r.from || 'Any', r.to || 'any'].join(' to ') },
    { label: 'Active', get: (r) => yesNo(r.active) },
    { label: 'Action', get: (r) => h('div.row', link('Edit', () => form(r)), link('Remove', () => archive('saveDiscount', 'discount', r, load))) },
  ], data.discounts, { empty: 'There are no discounts yet.' }));
});

const offers = (body) => screen(body, 'admin', (data, load) => {
  const dishes = app.snap.menu.items;
  const dish = (id) => dishes.find((i) => i.id === id)?.name || '-';
  const form = (offer = {}) => formDialog('Bogo Offer', [
    { key: 'name', label: 'Name', required: true },
    { key: 'buyItemId', label: 'Dish to buy', type: 'select', options: dishes, required: true },
    { key: 'buyQty', label: 'How many to buy', type: 'number', required: true },
    { key: 'getItemId', label: 'Free dish', type: 'select', options: dishes, required: true },
    { key: 'getQty', label: 'How many are free', type: 'number', required: true },
    { key: 'types', label: 'Order types (none ticked means all)', type: 'multi', options: Object.entries(ORDER_TYPES).map(([id, name]) => ({ id, name })) },
    { key: 'from', label: 'Starts', type: 'date' }, { key: 'to', label: 'Ends', type: 'date' },
    { key: 'active', label: 'Active', type: 'check' },
  ], { buyQty: 1, getQty: 1, active: true, ...offer }, { save: saver('saveOffer', (v) => ({ offer: { ...v, id: offer.id } }), load) });
  fill(body, h('div', button('+ Add Offer', () => form())), dataTable([
    { label: 'Name', get: (o) => o.name },
    { label: 'Offer', get: (o) => `Buy ${o.buyQty} ${dish(o.buyItemId)}, get ${o.getQty} ${dish(o.getItemId)} free` },
    { label: 'Active', get: (o) => yesNo(o.active) },
    { label: 'Action', get: (o) => h('div.row', link('Edit', () => form(o)), link('Remove', () => archive('saveOffer', 'offer', o, load))) },
  ], data.offers, { empty: 'There are no offers yet.' }));
});

/** With shared logins: each person's login ID and password live in Supabase. */
async function logins(body) {
  const roles = Object.entries(ROLES).map(([id, r]) => ({ id, name: r.label }));
  const load = async () => {
    const rows = await attempt(() => app.client.accounts.logins());
    if (!body.isConnected || !rows) return;
    const form = (row) => formDialog(row ? `Edit ${row.name}` : 'Add Staff', [
      { key: 'name', label: 'Name', required: true },
      !row && { key: 'login', label: 'Login ID, such as ravi', required: true, hint: 'Letters and numbers. They type it to sign in.' },
      !row && { key: 'password', label: 'Password', type: 'password', required: true, hint: 'At least 6 characters. Tell them, and they can sign in on any phone.' },
      { key: 'role', label: 'Role', type: 'select', required: true, options: roles },
      row && { key: 'active', label: 'Can sign in', type: 'check' },
    ].filter(Boolean), row || { role: 'captain' }, {
      size: 'small',
      save: async (values) => {
        const done = await attempt(() => (row ? app.client.accounts.updateLogin(row, values) : app.client.accounts.addLogin(values)));
        if (done !== undefined && done !== false) { toast('Saved'); load(); return true; }
        return false;
      },
    });
    const password = (row) => formDialog(`New password for ${row.name}`, [
      { key: 'password', label: 'New password', type: 'password', required: true, hint: 'At least 6 characters.' },
    ], {}, {
      size: 'small',
      save: async ({ password: next }) => {
        const done = await attempt(() => app.client.accounts.setPassword(row, next));
        if (done !== undefined && done !== false) { toast(`${row.name} can now sign in with the new password`); return true; }
        return false;
      },
    });
    fill(body,
      h('p', 'Everybody signs in with their own login ID and password, on any phone, at this same link. Only the Admin can add staff or change roles.'),
      h('div', button('+ Add Staff', () => form())),
      dataTable([
        { label: 'Name', get: (r) => r.name },
        { label: 'Login ID', get: (r) => r.login },
        { label: 'Role', get: (r) => ROLES[r.role]?.label || r.role },
        { label: 'Can sign in', get: (r) => yesNo(r.active) },
        { label: 'Action', get: (r) => h('div.row', link('Edit', () => form(r)), link('New password', () => password(r))) },
      ], rows, { empty: 'No logins yet.' }));
  };
  fill(body, h('p.muted', 'Loading the logins…'));
  load();
}

const users = (body) => (app.client.accounts ? logins(body) : screen(body, 'admin', (data, load) => {
  const form = (user = {}) => formDialog('Staff', [
    { key: 'name', label: 'Name', required: true },
    { key: 'role', label: 'Role', type: 'select', required: true, options: Object.entries(ROLES).map(([id, r]) => ({ id, name: r.label })) },
    { key: 'active', label: 'Can sign in', type: 'check' },
  ], { active: true, role: 'waiter', ...user }, {
    size: 'small', save: saver('saveUser', (v) => ({ user: { ...v, id: user.id } }), load),
  });
  const about = {
    floor: 'Tables and orders', kitchen: 'Kitchen', bill: 'Billing and payments', orders: 'Bills list', customers: 'Customers',
    book: 'Reservations', cash: 'Cash entries', menu: 'Menu and tables', stock: 'Inventory',
    void: 'Approvals', takings: 'Reports and Day End', setup: 'Settings and staff', delivery: 'Deliveries',
  };
  fill(body,
    h('div', button('+ Add Staff', () => form())),
    dataTable([
      { label: 'Name', get: (u) => u.name },
      { label: 'Role', get: (u) => ROLES[u.role].label },
      { label: 'Can sign in', get: (u) => (u.active && !u.hasPin ? 'Needs a PIN' : yesNo(u.active)) },
      { label: 'Action', get: (u) => h('div.row', link('Edit', () => form(u)), link('Set PIN', () => pinDialog(u, load))) },
    ], data.users),
    h('h2', 'What each role can do'),
    dataTable([
      { label: 'Role', get: (r) => r.label },
      { label: 'Can use', get: (r) => r.can.map((a) => about[a]).filter(Boolean).join(', ') },
    ], Object.values(ROLES)),
    h('h2', 'What needs approval'),
    h('ul', [
      'Removing a dish already sent to the kitchen, cancelling a KOT or moving dishes to another table: a reason and a manager.',
      'Removing a payment: a reason and a manager.',
      'Removing the service charge, or a discount above the limit: a reason and a manager.',
      'Making an order complimentary, accepting less than the bill, or refunding a wallet: a reason and a manager.',
      'Cancelling a bill: always a manager or Admin PIN and a reason. Once the day is closed, the Admin must reopen it first.',
      'All of these are kept in the audit trail, which only the Admin can see. Cancelled bills are kept, not deleted.',
    ].map((line) => h('li', line))));
}));

/* ----------------------------------------------------------------- others --- */

const hours = (body) => screen(body, 'hours', (rows, load) => {
  const working = rows.some((r) => r.userId === app.me.id && r.spells.some((s) => !s.out));
  const time = (minutes) => `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  fill(body,
    h('div', working
      ? button('Clock out', () => act('clock', { action: 'OUT' }).then(load))
      : button('Clock in', () => act('clock', { action: 'IN' }).then(load), 'green')),
    dataTable([
      { label: 'Day', get: (r) => r.day },
      { label: 'Name', get: (r) => r.name },
      { label: 'Times', get: (r) => r.spells.map((s) => `${when(s.in).slice(11, 16)} to ${s.out ? when(s.out).slice(11, 16) : 'now'}`).join(', ') },
      { label: 'Worked', right: true, get: (r) => time(r.minutes) },
    ], rows, { empty: 'No hours have been recorded.' }));
});

const notifications = (body) => screen(body, 'notifications', (rows) =>
  fill(body, rows.length ? h('ul', rows.map((line) => h('li', line))) : emptyState('There is nothing to show.')));

function help(body) {
  const { support } = app.snap.settings;
  fill(body, h('div.card-box',
    h('p', support ? ['Support: ', h('a', { href: `tel:${support}` }, support)] : 'No support number has been added. The Admin can add one under General.'),
    h('ul', [
      'Click a blank table to start an order. Click a yellow table to add dishes, or its eye icon to see the whole order.',
      'Type a dish’s short code and press Enter to add it quickly.',
      'Click a new dish’s name to add a note for the kitchen.',
      'Click the small arrow above Total to see discounts, charges and tips.',
      'Forgot a PIN? The Admin can set a new one under Billing User Profile.',
      app.client.mode === 'server'
        ? 'If the Admin’s PIN is lost, run "npm run recover" on the till computer.'
        : 'In this version, a lost Admin PIN cannot be recovered. Keep it somewhere safe.',
    ].map((line) => h('li', line)))));
}

/* ----------------------------------------------------------------- tiles --- */

/** id: [label, icon, ability, screen, or a path or function to open instead] */
const MODULES = {
  orders: ['Orders', 'orders', 'orders', '/orders'],
  online: ['Online Orders', 'online', 'orders', '/orders?tab=ONLINE'],
  kots: ['KOTs', 'kitchen', 'kitchen', '/live?tab=kot'],
  customers: ['Customers', 'users', 'customers', customers],
  cash: ['Cash Flow', 'cash', 'cash', cashModule()],
  expense: ['Expense', 'wallet', 'cash', cashModule('EXPENSE')],
  withdrawal: ['Withdrawal', 'minus', 'cash', cashModule('WITHDRAWAL')],
  topup: ['Cash Top-Up', 'plus', 'cash', cashModule('TOPUP')],
  inventory: ['Inventory', 'box', 'stock&menu', stockModule],
  notifications: ['Notification', 'bell', 'any', notifications],
  tables: ['Table', 'table', 'menu', tableModule],
  wallet: ['Virtual Wallet', 'wallet', 'bill', wallet],
  sync: ['Manual Sync', 'refresh', 'bill', openSharing],
  help: ['Help', 'help', 'any', help],
  live: ['Live View', 'grid', 'kitchen|bill|delivery', '/live'],
  dues: ['Due Payment', 'cash', 'bill', dues],
  language: ['Language Profiles', 'language', 'setup', language],
  users: ['Billing User Profile', 'person', 'setup', users],
  currency: ['Currency Conversion', 'cash', 'setup', currency],
  reservations: ['Table Reservation', 'dine', 'book', reservations],
  dayend: ['Day End', 'day', 'takings', dayEnd],
  days: ['Day End History', 'history', 'takings', dayHistory],
  feedback: ['Feedback', 'feedback', 'customers', feedback],
  hours: ['My Hours', 'clock', 'hours', hours],
  audit: ['Audit Trail', 'list', 'takings', auditLog],
};

const SETTINGS = {
  menu: ['Menu', 'plate', 'menu', menuModule],
  printers: ['Printers', 'printer', 'setup', printers],
  taxes: ['Tax and Charges', 'percent', 'setup', taxes],
  discounts: ['Discounts', 'tag', 'setup', discounts],
  offers: ['Bogo Offers', 'offer', 'setup', offers],
  billing: ['Billing Screen', 'details', 'setup', billing],
  general: ['General', 'gear', 'setup', general],
  sharing: ['Sharing', 'cloud', 'setup', openSharing],
  backup: ['Backups', 'save', 'setup', backupModule],
};

const permitted = (ability) => ability.split('&').every(can);

export function configView(root) {
  const tiles = (modules) => h('div.modules', Object.entries(modules).filter(([, m]) => permitted(m[2]))
    .map(([id, [label, name, , target]]) => h('button', {
      type: 'button',
      onclick() {
        if (typeof target === 'string') go(target);
        else if (target === openSharing) openSharing();
        else go(`/module/${id}`);
      },
    }, icon(name, 32), label)));
  const { support } = app.snap.settings;
  const body = page(root, 'Configuration');
  fill(body,
    h('div.row',
      h('span.grow', `Version: ${APP.version}`),
      h('div', h('b', app.client.mode === 'server' ? 'Main Server' : 'Browser Till'), h('br'),
        app.client.mode === 'server' ? 'Every screen here uses this till' : 'Records are kept in this browser'),
      support && h('span', icon('phone', 16), ` ${support}`)),
    tiles(MODULES),
    Object.values(SETTINGS).some((m) => permitted(m[2])) && [h('h2', 'Set the configuration for your restaurant'), tiles(SETTINGS)]);
}

export function moduleView(root, { parts }) {
  const all = { ...MODULES, ...SETTINGS };
  const found = Object.hasOwn(all, parts[1] || '') ? all[parts[1]] : null;
  if (!found || !permitted(found[2]) || typeof found[3] !== 'function' || found[3] === openSharing) {
    go('/config');
    return;
  }
  found[3](page(root, found[0], [button('← Back', () => go('/config'), 'redline')]));
}
