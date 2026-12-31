/** Starts the app: first-time setup, sign-in, then the frame around every screen. */
import { APP, ROLES } from './shared/config.js';
import { REPORT_NAMES } from './shared/reports.js';
import { createClient } from './net/client.js';
import { randomPin } from './net/crypto.js';
import { weakPin } from './shared/till.js';
import { app, ask, attempt, can, go, refresh, route, watch } from './core/app.js';
import { h, fill, add, icon, alertBox, button, confirmBox, dialog } from './core/ui.js';
import { tablesView } from './views/tables.js';
import { orderView } from './views/order.js';
import { partView } from './views/part.js';
import { liveView } from './views/kitchen.js';
import { ordersView, orderDetailView } from './views/orders.js';
import { configView, moduleView } from './views/manage.js';
import { reportView } from './views/reports.js';
import { dashboardView } from './views/dashboard.js';
import { offerPairing, openSharing, takePairingFromAddress } from './views/setup.js';

const root = document.getElementById('app');

/** path -> [view, ability]. The till checks every request again by itself. */
const VIEWS = {
  tables: [tablesView, 'floor'],
  order: [orderView, 'floor'],
  part: [partView, 'settle'],
  live: [liveView, 'kitchen|bill|delivery'],
  orders: [ordersView, 'orders'],
  bill: [orderDetailView, 'orders'],
  config: [configView, 'any'],
  module: [moduleView, 'any'],
  report: [reportView, 'takings'],
  dashboard: [dashboardView, 'takings'],
};

const home = () => (can('floor') ? '/tables' : '/live');

let leave = null;
let stopStatus = null;

/* ----------------------------------------------------------- first visit --- */

function door(...content) {
  leave?.();
  leave = null;
  fill(root, h('main.door',
    h('img', { src: 'assets/saba-logo.png', alt: 'Saba Fine Dine', width: 170, height: 170 }),
    h('div.card', content)));
}

function showInstall() {
  let pin = randomPin();
  while (weakPin(pin)) pin = randomPin();
  // Nothing is saved until the PIN has been written down, so closing this page
  // early can never lock anybody out.
  const practice = h('input', { type: 'checkbox' });
  door(
    h('h1', 'Set up this till'),
    h('p', 'This is the Admin PIN. Write it down now: it is shown only once and cannot be looked up later.'),
    h('p.pin-shown', pin),
    h('p.muted', 'Bills made here are stored in this browser. Clearing its site data deletes them, so save backups or turn on sharing in Configuration.'),
    h('label.row', practice, 'Start with the practice menu instead, for training staff'),
    button('I have written it down', async () => {
      if (await attempt(() => app.client.install(pin, practice.checked ? 'practice' : undefined))) showLogin();
    }),
  );
}

async function showLogin() {
  let staff;
  try {
    staff = await app.client.staff();
  } catch (error) {
    door(h('p', error.message), button('Try again', showLogin));
    return;
  }
  let chosen = staff.length === 1 ? staff[0].id : null;
  const pin = h('input.pin-input', {
    type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: 8, 'aria-label': 'PIN', placeholder: 'PIN',
  });
  const problem = h('p.problem', { role: 'alert' });
  const names = h('div.staff', staff.map((person) => h('button', {
    type: 'button', 'aria-pressed': String(person.id === chosen),
    onclick(event) {
      chosen = person.id;
      for (const other of names.children) other.setAttribute('aria-pressed', String(other === event.currentTarget));
      pin.focus();
    },
  }, person.name, h('small', ROLES[person.role].label))));
  const form = h('form.card', {
    async onsubmit(event) {
      event.preventDefault();
      if (!chosen) { problem.textContent = 'Choose your name first.'; return; }
      problem.textContent = '';
      submit.disabled = true;
      try {
        app.me = await app.client.login(chosen, pin.value);
        await enter();
      } catch (error) {
        console.error(error);
        problem.textContent = error.code ? error.message : 'Could not sign in. Please try again.';
        submit.disabled = false;
        pin.value = '';
        pin.focus();
      }
    },
  }, pin, problem);
  const submit = h('button.btn.red', { type: 'submit' }, 'Sign in');
  form.append(submit);
  door(h('h1', APP.name), names, form);
  if (chosen) pin.focus();
}

async function signOut() {
  if (await attempt(() => app.client.logout())) signedOut();
}

function signedOut() {
  for (const open of document.querySelectorAll('dialog')) open.close();
  stopStatus?.();
  app.me = null;
  app.snap = null;
  showLogin();
}

/* ----------------------------------------------------------------- frame --- */

function openDrawer() {
  const node = h('dialog.drawer', { 'aria-label': 'Menu' });
  const to = (path) => () => { node.close(); go(path); };
  const entry = (name, label, onclick) => h('button', { type: 'button', onclick }, icon(name, 20), label);
  node.append(
    h('header', 'Settings', h('button.plain', { type: 'button', 'aria-label': 'Close menu', onclick: () => node.close() }, icon('back'))),
    h('nav',
      can('floor') && entry('table', 'Billing', to('/tables')),
      entry('gear', 'Configuration', to('/config')),
      can('takings') && h('details', h('summary', icon('chart', 20), 'Reports'),
        Object.entries(REPORT_NAMES).map(([id, label]) =>
          h('button', { type: 'button', onclick: to(`/report/${id}`) }, label))),
      can('takings') && entry('home', 'Owner Dashboard', to('/dashboard')),
      can('kitchen|bill|delivery') && entry('grid', 'Live View', to('/live')),
      can('takings') && entry('day', 'Day End', to('/module/dayend')),
      entry('refresh', 'Check for Updates', () => { node.close(); checkUpdates(); }),
      entry('power', 'Logout', () => { node.close(); signOut(); })),
    h('footer', `Version: ${APP.version}`, h('br'), `${ROLES[app.me.role].label}: ${app.me.name}`),
  );
  node.addEventListener('close', () => node.remove());
  node.addEventListener('click', (event) => { if (event.target === node) node.close(); });
  document.body.append(node);
  node.showModal();
}

async function checkUpdates() {
  const yes = await confirmBox(
    `This screen is running version ${APP.version}. Reload to use the latest version ${app.client.mode === 'server' ? 'on the till computer' : 'on this site'}? Anything not yet sent or saved will be lost.`,
    { title: 'Check for Updates', yes: 'Reload' },
  );
  if (yes) location.reload();
}

async function showNotifications() {
  const list = await ask('notifications');
  if (!list) return;
  const all = [...(app.status.problems || []), ...list];
  dialog('Notifications', (close) => ({
    body: all.length ? h('ul', all.map((line) => h('li', line))) : h('p', 'There is nothing to show.'),
    actions: [button('Close', () => close(), 'line')],
  }));
}

async function findBill(event) {
  event.preventDefault();
  const input = event.target.elements.number;
  const found = await ask('findBill', { number: input.value });
  if (found) { input.value = ''; go(`/bill/${found.id}`); }
}

const SHARING = {
  off: ['This device only', ''],
  syncing: ['Connecting…', ''],
  shared: ['Shared', 'shared'],
  error: ['Not sharing', 'error'],
};

async function enter() {
  await refresh();
  if (!app.snap) {
    door(h('p', 'The till could not be reached. Check that the till computer is on, then try again.'), button('Try again', enter));
    return;
  }
  const view = h('main.view');
  const sharing = h('button.sharing', { type: 'button', onclick: openSharing });
  const notice = h('div.notice', { role: 'alert' });
  const badge = h('span.badge', { hidden: true });
  const shortcut = (name, title, onclick, keep, extra) => h('button', {
    type: 'button', title, 'aria-label': title, onclick, class: keep ? 'keep' : null,
  }, icon(name, 26), extra);
  const support = app.snap.settings.support;

  const bar = h('header.topbar',
    h('button.plain', { type: 'button', title: 'Menu', 'aria-label': 'Menu', onclick: openDrawer }, icon('menu', 26)),
    h('img.logo', { src: 'assets/saba-icon.png', alt: 'Saba' }),
    h('span.brand', APP.short),
    can('floor') && h('button.btn.red', { type: 'button', onclick: () => go('/order') }, 'New Order'),
    can('orders') && h('form.find', { onsubmit: findBill },
      icon('search', 18), h('input', { name: 'number', placeholder: 'Bill No', 'aria-label': 'Find a bill by number', autocomplete: 'off' })),
    h('span.grow'),
    sharing,
    support && h('span.support', icon('phone', 18), h('span', 'Call For Support', h('br'), support)),
    h('div.icons',
      can('orders') && shortcut('online', 'Online orders', () => go('/orders?tab=ONLINE')),
      can('menu') && shortcut('store', 'Dish availability', () => go('/module/menu')),
      can('cash') && shortcut('cash', 'Cash flow', () => go('/module/cash')),
      can('kitchen|bill|delivery') && shortcut('grid', 'Live View', () => go('/live')),
      can('kitchen') && shortcut('kitchen', 'Kitchen tickets', () => go('/live?tab=kot')),
      can('orders') && shortcut('orders', 'Orders', () => go('/orders')),
      can('orders') && shortcut('timer', 'Held orders', () => go('/orders?tab=HELD')),
      shortcut('bell', 'Notifications', showNotifications, true, badge),
      shortcut('person', 'My hours', () => go('/module/hours')),
      shortcut('power', 'Logout', signOut, true)));

  const bottom = h('nav.bottom-nav', { 'aria-label': 'Main' }, [
    can('floor') && ['/tables', 'table', 'Tables'],
    can('floor') && ['/order', 'plus', 'Order'],
    can('kitchen|bill|delivery') && ['/live', 'kitchen', 'Kitchen'],
    can('orders') && ['/orders', 'orders', 'Orders'],
    [null, 'menu', 'Menu'],
  ].filter(Boolean).map(([path, name, label]) => h('button', {
    type: 'button', 'data-path': path || '', onclick: path ? () => go(path) : openDrawer,
  }, icon(name, 22), label)));

  fill(root, h('div.shell', bar, notice, view, bottom));

  function show() {
    leave?.();
    leave = null;
    for (const open of document.querySelectorAll('dialog:not(.busy)')) open.close();
    const current = route();
    const [name] = current.parts;
    const found = Object.hasOwn(VIEWS, name || '') && VIEWS[name];
    if (!found || !can(found[1])) { location.replace(`#${home()}`); return; }
    for (const item of bottom.children) item.classList.toggle('on', item.dataset.path === `/${name}`);
    view.replaceChildren();
    view.scrollTop = 0;
    leave = found[0](view, current) || null;
  }

  async function showStatus() {
    if (!app.me) return;
    app.status = await app.client.status();
    const { cloud = {}, online, waiting, waitingFor, problems = [] } = app.status;
    const [label, style] = SHARING[cloud.state] || SHARING.off;
    sharing.className = `sharing ${style}`;
    sharing.textContent = cloud.queued ? `${label} (${cloud.queued} waiting)` : label;
    if (app.client.mode === 'server' && (cloud.state || 'off') === 'off') sharing.textContent = 'This till only';
    sharing.title = cloud.lastSync ? `Last shared at ${new Date(cloud.lastSync).toLocaleTimeString()}` : 'Sharing between tills';
    fill(notice);
    if (!online) {
      add(notice, [`The till cannot be reached. ${waiting ? `${waiting} kitchen order(s) are saved here and will be sent when it is back.` : 'New KOTs will be saved here and sent later. Payments cannot be taken.'}`]);
    } else if (waiting) {
      const other = waitingFor !== app.me.id;
      add(notice, [other
        ? `${waiting} kitchen order(s) made by somebody else are waiting on this screen. They must sign in here to send them.`
        : `Sending ${waiting} waiting kitchen order(s)…`]);
    } else if (problems.length) add(notice, [problems.join(' ')]);
    const alerts = await ask('notifications', {}, { quiet: true });
    badge.hidden = !alerts?.length;
    badge.textContent = alerts?.length || '';
  }

  window.addEventListener('hashchange', show);
  const stopWatching = watch(showStatus);
  const timer = setInterval(showStatus, 20_000);
  stopStatus = () => {
    window.removeEventListener('hashchange', show);
    stopWatching();
    clearInterval(timer);
    stopStatus = null;
  };
  app.showStatus = showStatus;
  showStatus();
  show();
  offerPairing();
}

/* ----------------------------------------------------------------- start --- */

async function main() {
  takePairingFromAddress();
  app.client = await createClient();
  let soon = null;
  app.client.onChange(({ signedOut: gone }) => {
    if (gone) { if (app.me) signedOut(); return; }
    clearTimeout(soon);
    soon = setTimeout(refresh, 60);
  });
  app.client.onStatus(() => app.showStatus?.());
  app.client.onRejected(({ entry, message }) => {
    const what = entry.name === 'sendKot' ? 'A kitchen order saved on this screen' : 'A kitchen update saved on this screen';
    alertBox(`${what} was refused by the till: ${message} Check the table and enter it again if it is still needed.`, 'Not sent');
  });

  if (!(await app.client.installed())) showInstall();
  else {
    app.me = await app.client.me();
    if (app.me) await enter(); else await showLogin();
  }
  window.sabaStarted = true;
  if (app.client.mode === 'browser' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch((error) => console.error('Offline loading is unavailable', error));
  }
}

main().catch((error) => {
  console.error(error);
  window.sabaStarted = true;
  const blocked = !window.isSecureContext || ['SecurityError', 'InvalidStateError', 'UnknownError'].includes(error.name);
  door(h('h1', 'Saba could not start'), h('p', blocked
    ? 'This browser will not let Saba save records here, so nothing would be kept. Leave private browsing, or open Saba over https or at http://localhost.'
    : error.message), button('Try again', () => location.reload()));
});
