/** Sharing between tills, pairing, backups and PINs. */
import { STORAGE } from '../shared/config.js';
import { app, attempt, can, download, refresh } from '../core/app.js';
import { qrCanvas } from '../core/qr.js';
import { h, fill, alertBox, button, confirmBox, dialog, formDialog, toast } from '../core/ui.js';

const PENDING = `${STORAGE}.pairing`;

/* --------------------------------------------------------------- pairing --- */

const encode = (value) => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Reads a pairing link, or the code from the end of one. */
export function readPairing(input) {
  try {
    const code = String(input).trim().split('/').pop().replace(/-/g, '+').replace(/_/g, '/');
    const { url, key } = JSON.parse(atob(code));
    return typeof url === 'string' && typeof key === 'string' ? { url, key } : null;
  } catch { return null; }
}

/** The key sits after the #, which browsers never send. Take it out of the address bar. */
export function takePairingFromAddress() {
  if (!location.hash.startsWith('#/pair/')) return;
  if (readPairing(location.hash)) sessionStorage.setItem(PENDING, location.hash);
  history.replaceState(null, '', `${location.pathname}${location.search}`);
}

export function offerPairing() {
  const waiting = sessionStorage.getItem(PENDING);
  if (!waiting) return;
  if (!can('setup')) { toast('Sign in as the Admin to finish pairing this device.'); return; }
  sessionStorage.removeItem(PENDING);
  connectDialog(readPairing(waiting));
}

async function pairingDialog() {
  const pairing = await attempt(() => app.client.cloud.pairing());
  if (!pairing?.key) return;
  const code = encode(pairing);
  const link = `${location.href.split('#')[0]}#/pair/${code}`;
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  await dialog('Pair another device', (close) => ({
    body: h('div.field',
      h('p', 'This code contains the key to your shared records. Show it only to people you trust, and do not print or post it.'),
      local
        ? h('p', 'This page’s address only works on this computer, so use the pairing code instead. On the other till, open Sharing, choose Connect, and paste it in.')
        : [h('p', 'Scan this on the other device and sign in there as the Admin. You can also paste the pairing code there under Sharing, Connect.'),
          qrCanvas(link) || h('p', 'The link is too long for a QR code. Use the pairing code.')],
      h('label.field', h('span', 'Pairing code'), h('textarea', { rows: 4, readonly: true, onfocus: (e) => e.target.select() }, code))),
    actions: [button('Close', () => close(), 'line')],
  }));
}

/* --------------------------------------------------------------- sharing --- */

async function saveBackupFile() {
  const data = await attempt(() => app.client.backup());
  if (!data?.records) return false;
  const day = new Date().toISOString().slice(0, 10);
  download(`saba-backup-${day}.json`, JSON.stringify(data), 'application/json');
  return true;
}

async function showSql() {
  let sql;
  try {
    const response = await fetch('saba-setup.sql');
    if (!response.ok) throw new Error(String(response.status));
    sql = await response.text();
  } catch {
    await alertBox('The setup file could not be loaded. Reload the page and try again.');
    return;
  }
  await dialog('Database setup', (close) => ({
    body: h('div.field',
      h('p', 'Create a Supabase project, open its SQL editor, paste all of this in and run it. It is safe to run again later.'),
      h('pre', sql)),
    actions: [
      button('Close', () => close(), 'line'),
      button('Copy', async () => {
        try { await navigator.clipboard.writeText(sql); toast('Copied'); } catch {
          toast('This browser did not allow copying. Select the text instead.');
        }
      }),
    ],
  }), { size: 'wide' });
}

async function connectDialog(values = {}) {
  await formDialog('Connect to the shared database', [
    { key: 'code', label: 'Pairing code from another till', placeholder: 'Paste it here, or fill in the two boxes below' },
    { key: 'url', label: 'Project URL', placeholder: 'https://your-project.supabase.co' },
    { key: 'key', label: 'Anon public key', hint: 'Never use the service_role or secret key.' },
  ], values || {}, {
    yes: 'Connect',
    async save({ code, url, key }) {
      const input = code ? readPairing(code) : { url, key };
      if (!input) { await alertBox('That pairing code is not complete. Copy all of it and try again.'); return false; }
      let answer = await attempt(() => app.client.cloud.connect(input));
      if (!answer) return false;
      if (answer.needsJoin) {
        const yes = await confirmBox(
          `This database already holds a restaurant. Joining will replace ${answer.replaced} records on this till: its menu, tables, settings, customers and other shared records. This till’s own bills and staff stay. A backup is saved first.`,
          { title: 'Join this restaurant?', yes: 'Back up and join', no: 'Cancel' },
        );
        if (!yes || !(await saveBackupFile())) return false;
        // The browser cannot tell us a download worked, so ask.
        const saved = await confirmBox('Check your downloads. Was the backup file saved?', {
          title: 'Backup', yes: 'Yes, join now', no: 'No, stop',
        });
        if (!saved) return false;
        answer = await attempt(() => app.client.cloud.connect({ ...input, join: true }));
        if (!answer) return false;
      }
      await refresh();
      app.showStatus?.();
      toast(answer.joined ? 'Joined the shared restaurant' : 'Sharing is on');
      return true;
    },
  });
}

export async function openSharing() {
  const { cloud = {} } = await app.client.status();
  const admin = can('setup');
  const on = cloud.state && cloud.state !== 'off';
  // With shared logins, signing in is what connects; there is nothing to change.
  const logins = Boolean(app.client.accounts);
  const alone = app.client.mode === 'server'
    ? 'Every screen on this restaurant’s network uses this till computer. Nothing is shared with other tills or kept online.'
    : 'Bills made here are stored only in this browser. Clearing its site data deletes them. Save backups, or connect a shared database.';
  const facts = {
    off: alone,
    syncing: 'Connecting to the shared database…',
    shared: logins ? 'Every phone that signs in shares this restaurant’s records.' : 'This till is sharing its records.',
    error: `${cloud.error} Work continues here and will be sent when the connection is back.`,
  };
  const choice = await dialog('Sharing', (close) => ({
    body: h('div.field',
      h('p', { role: 'status' }, facts[cloud.state] || alone),
      on && h('div.facts',
        h('div', h('small', 'Database'), cloud.url),
        h('div', h('small', 'Last shared'), cloud.lastSync ? new Date(cloud.lastSync).toLocaleString() : 'Not since this till started'),
        h('div', h('small', 'Waiting to be sent'), String(cloud.queued || 0))),
      !admin && !logins && h('p.muted', 'Only the Admin can change sharing.')),
    actions: [
      admin && button('Database setup', () => close('sql'), 'line'),
      admin && !on && !logins && button('Connect', () => close('connect')),
      on && (logins || can('bill|setup')) && button('Sync now', () => close('sync')),
      admin && on && !logins && button('Pair a device', () => close('pair'), 'slate'),
      admin && on && !logins && button('Turn off', () => close('off'), 'danger'),
    ].filter(Boolean),
  }));
  if (choice === 'sql') { await showSql(); openSharing(); }
  if (choice === 'connect') connectDialog();
  if (choice === 'pair') pairingDialog();
  if (choice === 'sync') {
    const result = await attempt(() => app.client.cloud.sync());
    if (result) { app.showStatus?.(); toast(result.error || 'Everything is up to date'); }
  }
  if (choice === 'off') {
    const yes = await confirmBox('Stop sharing? Records already shared stay in the database, and this till keeps its own copy. New changes will stay on this till only.', { yes: 'Turn off' });
    if (yes && await attempt(() => app.client.cloud.disconnect())) app.showStatus?.();
  }
}

/* --------------------------------------------------------------- backups --- */

export function backupModule(body) {
  const file = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'Backup file' });

  async function restore() {
    const [picked] = file.files;
    if (!picked) { toast('Choose a backup file first.'); return; }
    let data;
    try { data = JSON.parse(await picked.text()); } catch {
      await alertBox('That file is not a Saba backup.');
      return;
    }
    const when = data.at ? new Date(data.at).toLocaleString() : 'an unknown date';
    const yes = await confirmBox(
      `Replace everything on this till with the backup from ${when}? Anything recorded since then will be gone from this till. PINs stay as they are, sharing is turned off, and everybody is signed out. A copy of today’s records is saved first.`,
      { title: 'Restore a backup', yes: 'Restore', no: 'Cancel' },
    );
    if (!yes || !(await saveBackupFile())) return;
    if (app.client.mode === 'browser' && !(await confirmBox('Check your downloads. Was the copy of today’s records saved?', {
      title: 'Safety copy', yes: 'Yes, restore now', no: 'No, stop',
    }))) return;
    if (await attempt(() => app.client.restore(data))) location.reload();
  }

  fill(body,
    h('div.cards',
      h('div.card-box', h('h2', 'Save a backup'),
        h('p', 'One file with the menu, bills, customers and reports. It does not include PINs. It does include customer details, so keep it somewhere private.'),
        app.client.mode === 'server' && h('p', 'The till computer also saves a backup when it starts and once a day, in data/backups. Copy those to another drive too.'),
        button('Save backup file', async () => { if (await saveBackupFile()) toast('Check your downloads for the backup.'); })),
      h('div.card-box', h('h2', 'Restore a backup'), h('p', 'This replaces the records on this till.'), file,
        button('Restore', restore, 'danger'))));
}

export const pinDialog = (user, done) => formDialog(`PIN for ${user.name}`, [
  { key: 'pin', label: 'New PIN', type: 'pin', required: true, hint: '4 to 8 digits. Nobody can look it up later.' },
  { key: 'again', label: 'Type it again', type: 'pin', required: true },
], {}, {
  size: 'small',
  async save({ pin, again }) {
    if (pin !== again) { await alertBox('The two PINs are different.'); return false; }
    const saved = await attempt(() => app.client.setPin(user.id, pin));
    if (saved) { toast('PIN saved'); done(); }
    return Boolean(saved);
  },
});
