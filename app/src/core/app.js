/**
 * What every screen shares: who is signed in, the latest snapshot, and the one
 * way to ask the till to do something.
 */
import { can as roleCan } from '../shared/config.js';
import { billRows, kotRows } from '../shared/receipt.js';
import { newOpId } from '../net/client.js';
import { alertBox, busy, formDialog, toast, h, fill } from './ui.js';

export const app = { client: null, me: null, snap: null, status: {}, serverSkew: 0 };

export const can = (ability) => ability.split('|').some((one) => roleCan(app.me, one));
/** The till's clock, so a tablet set to the wrong time still shows true waiting times. */
export const now = () => Date.now() + app.serverSkew;

export const go = (path) => {
  if (location.hash === `#${path}`) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = path;
};

export function route() {
  const [path, query = ''] = location.hash.slice(1).split('?');
  return { parts: path.split('/').filter(Boolean), params: Object.fromEntries(new URLSearchParams(query)) };
}

/* ------------------------------------------------------------- the till --- */

const describe = (error) => {
  if (error.code) return error.message;
  console.error(error);
  return 'Something went wrong on this screen. Nothing was saved. Please try again.';
};

export async function ask(name, args, { quiet = false } = {}) {
  try {
    return await app.client.query(name, args);
  } catch (error) {
    if (error.code !== 'SIGN_IN' && !quiet) await alertBox(describe(error));
    return null;
  }
}

/** Run something that may be refused. Returns undefined if it was. */
export async function attempt(work) {
  try {
    return (await busy(work)) ?? true;
  } catch (error) {
    if (error.code !== 'SIGN_IN') await alertBox(describe(error));
    return undefined;
  }
}

/**
 * Ask the till to do something. If it needs a manager or a reason, this asks
 * for them and tries again. Returns null if it did not happen.
 */
export async function act(name, args = {}, { quiet = false } = {}) {
  // One id for one intention: a retry after a lost reply cannot happen twice.
  const opId = newOpId();
  let extra = {};
  for (;;) {
    try {
      const result = await busy(() => app.client.command(name, { ...args, ...extra }, opId));
      if (result.queued) toast('The till cannot be reached. This is saved here and will be sent when it can.');
      await refresh();
      if (result.print?.length) await printJobs(result.print);
      return result;
    } catch (error) {
      const needsPin = error.ability || (error.code === 'BAD_PIN' && extra.approverPin);
      // Shared logins have no PINs: a manager does it on their own phone instead.
      if (needsPin && app.client.accounts) {
        if (!quiet) await alertBox(`${error.message} Ask a manager or the Admin to do this signed in on their own phone.`, 'Needs a manager');
        return null;
      }
      if (error.code === 'NEEDS_APPROVAL' || needsPin) {
        const answer = await formDialog('Approval needed', [
          ...(error.needsReason || (extra.reason && needsPin) ? [{ key: 'reason', label: 'Reason', type: 'textarea', required: true }] : []),
          ...(needsPin ? [{ key: 'approverPin', label: 'Manager PIN', type: 'pin', required: true }] : []),
        ], { reason: extra.reason || args.reason }, { intro: error.message, yes: 'Approve', size: 'small' });
        if (!answer) return null;
        extra = { ...extra, ...answer };
        continue;
      }
      if (error.code === 'STALE') await refresh();
      if (error.code === 'OPEN_BILLS') return { confirm: error.message };
      if (error.code !== 'SIGN_IN' && !quiet) await alertBox(describe(error));
      return null;
    }
  }
}

const watchers = new Set();
/** Screens call this to hear about changes; it returns the way to stop. */
export function watch(listener) {
  watchers.add(listener);
  return () => watchers.delete(listener);
}

let refreshing = null;
let again = false;
export function refresh() {
  if (refreshing) { again = true; return refreshing; }
  refreshing = (async () => {
    do {
      again = false;
      if (!app.me) return;
      try {
        app.snap = await app.client.query('snapshot', {});
        app.serverSkew = app.snap.now - Date.now();
      } catch (error) {
        if (!['OFFLINE', 'SIGN_IN'].includes(error.code)) console.error(error);
        return;
      }
      for (const listener of watchers) listener();
    } while (again);
  })().finally(() => { refreshing = null; });
  return refreshing;
}

/* -------------------------------------------------------------- printing --- */

const slip = (rows) => h('div.slip', rows.map((row) => {
  if (row.logo) return h('img.logo', { src: 'assets/saba-logo.png', alt: '' });
  const style = [row.bold && 'bold', row.big && 'big', row.center && 'center'].filter(Boolean).join(' ');
  if (row.rule) return h('hr');
  if (row.right === undefined) return h('div', { class: style }, row.text);
  return h('div.pair', { class: style }, h('span', row.left), h('span', row.right));
}));

export async function printNode(node) {
  const place = document.getElementById('print');
  fill(place, node);
  // The logo must be loaded first, or the bill prints with a gap at the top.
  await Promise.all([...place.querySelectorAll('img')].map((img) => img.decode().catch(() => {})));
  window.print();
}

/** Anything the server's own printers do not handle is printed by this browser. */
export async function printJobs(jobs) {
  const mine = jobs.filter((job) => !app.status.prints?.[job.type]);
  const slips = [];
  for (const job of mine) {
    const found = await ask('order', { id: job.orderId });
    const kot = found?.order.kots.find((k) => k.id === job.kotId);
    if (!found || (job.type === 'KOT' && !kot)) continue;
    slips.push(slip(job.type === 'KOT'
      ? kotRows(found.order, kot, app.snap.settings)
      : billRows(found.order, app.snap.settings)));
  }
  if (slips.length) await printNode(h('div', slips));
}

export function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = h('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
