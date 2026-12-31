/**
 * One interface for both tills. Screens call this and cannot tell whether the
 * till is the computer in the back office or this browser.
 *
 * Invariant: with the server unreachable, only kitchen work is queued, in the
 * order it was done. Money is never queued: nobody may believe a payment was
 * taken when the till has not recorded it.
 */
import { MODE } from '../mode.js';
import { STORAGE } from '../shared/config.js';
import { Refusal } from '../shared/unit.js';
import { uid } from './crypto.js';

export const newOpId = () => uid('op');

/* ---------------------------------------------------------- server till --- */

const QUEUEABLE = ['sendKot', 'setKotStatus'];
// Only the server version uses this, at its own address. Renaming it would lose
// any kitchen orders still waiting to be sent.
const QUEUE_KEY = 'saba.waiting';

export function readQueue(storage) {
  try {
    const saved = JSON.parse(storage.getItem(QUEUE_KEY));
    return Array.isArray(saved) ? saved : [];
  } catch { return []; }
}

export function createServerClient({ fetch, storage, EventSource, base = '' }) {
  let user = null;
  let online = true;
  let waiting = readQueue(storage);
  let flushing = null;
  let live = null;
  let timer = null;
  const changes = new Set();
  const statuses = new Set();
  const rejected = new Set();
  const emit = (set, value) => { for (const listener of set) listener(value); };

  function setOnline(next) {
    if (online === next) return;
    online = next;
    emit(statuses);
  }

  function saveQueue(next) {
    // Saved first: if storage is full, staff must hear that it was not queued.
    storage.setItem(QUEUE_KEY, JSON.stringify(next));
    waiting = next;
    emit(statuses);
  }

  async function call(method, path, body, timeout = 20_000) {
    const stop = new AbortController();
    const alarm = setTimeout(() => stop.abort(), timeout);
    let response;
    let data;
    try {
      response = await fetch(`${base}/api/${path}`, {
        method,
        signal: stop.signal,
        credentials: 'same-origin',
        headers: body ? { 'content-type': 'application/json' } : {},
        body: body && JSON.stringify(body),
      });
      data = await response.json();
    } catch {
      setOnline(false);
      throw new Refusal('This screen has lost the till. Check the wi-fi and that the till computer is on. Nothing was saved.', { code: 'OFFLINE', status: 0 });
    } finally {
      clearTimeout(alarm);
    }
    setOnline(true);
    if (response.ok) return data.result;
    if (response.status === 401 && data.error?.code === 'SIGN_IN' && user) {
      user = null;
      emit(changes, { signedOut: true });
    }
    throw new Refusal(data.error?.message || 'The till could not do that. Please try again.', {
      ...data.error, status: response.status,
    });
  }

  const send = (entry) => call('POST', `command/${entry.name}`, { args: entry.args, opId: entry.opId });

  /** Replays waiting work in order. Stops at the first sign the line is still down. */
  function flush() {
    flushing ||= (async () => {
      while (waiting.length) {
        const [entry] = waiting;
        if (!user || entry.userId !== user.id) break; // it goes up as the person who did it
        try {
          await send(entry);
        } catch (error) {
          if (error.code === 'OFFLINE' || error.code === 'SIGN_IN' || error.status >= 500) break;
          emit(rejected, { entry, message: error.message });
        }
        saveQueue(waiting.filter((other) => other !== entry));
        emit(changes, {});
      }
      return waiting.length === 0;
    })().finally(() => { flushing = null; });
    return flushing;
  }

  function listen() {
    live?.close();
    if (!EventSource) return;
    live = new EventSource(`${base}/api/live`);
    live.addEventListener('change', () => { setOnline(true); emit(changes, {}); flush(); });
    live.addEventListener('cloud', () => emit(statuses));
    live.onerror = () => setOnline(false);
  }

  function signedIn(next) {
    user = next;
    listen();
    clearInterval(timer);
    timer = setInterval(() => { if (waiting.length) flush(); }, 3000);
    flush();
    return user;
  }

  return {
    mode: 'server',
    installed: async () => true,
    staff: async () => (await call('GET', 'staff')).staff,
    me: async () => {
      try { return signedIn((await call('GET', 'me')).user); } catch (error) {
        if (error.status === 401) return null;
        throw error;
      }
    },
    login: async (userId, pin) => signedIn((await call('POST', 'login', { userId, pin })).user),
    async logout() {
      if (waiting.length && !(await flush())) {
        throw new Refusal('Some kitchen orders are still waiting to be sent. Stay signed in until they have gone.');
      }
      await call('POST', 'logout', {});
      user = null;
      live?.close();
      clearInterval(timer);
    },
    async command(name, args, opId = newOpId()) {
      const entry = { name, args, opId, userId: user?.id };
      // A PIN must never be written to the device, so approvals cannot wait.
      const canWait = QUEUEABLE.includes(name) && !args?.approverPin;
      if (waiting.length && !(await flush())) {
        if (!canWait) {
          throw new Refusal('Earlier kitchen orders have not reached the till yet. Wait for them to go, then try again. Nothing was saved.', { code: 'OFFLINE' });
        }
        saveQueue([...waiting, entry]);
        return { queued: true };
      }
      try {
        return await send(entry);
      } catch (error) {
        if (error.code !== 'OFFLINE' || !canWait) throw error;
        saveQueue([...waiting, entry]);
        return { queued: true };
      }
    },
    query: (name, args) => call('POST', `query/${name}`, { args }),
    status: async () => ({
      ...(online ? await call('GET', 'status').catch(() => ({})) : {}),
      online,
      waiting: waiting.length,
      waitingFor: waiting[0]?.userId || null,
    }),
    setPin: (userId, pin) => call('POST', 'pin', { userId, pin }),
    backup: () => call('GET', 'backup', undefined, 120_000),
    restore: (data) => call('POST', 'restore', data, 120_000),
    cloud: {
      test: (input) => call('POST', 'cloud/test', input, 40_000),
      connect: (input) => call('POST', 'cloud/connect', input, 120_000),
      disconnect: () => call('POST', 'cloud/disconnect', {}),
      sync: () => call('POST', 'cloud/sync', {}, 120_000),
      pairing: async () => (await call('GET', 'cloud/pairing')).pairing,
    },
    onChange: (listener) => changes.add(listener),
    onStatus: (listener) => statuses.add(listener),
    onRejected: (listener) => rejected.add(listener),
  };
}

/* --------------------------------------------------------- browser till --- */

const TOKEN_KEY = `${STORAGE}.session`;

async function createBrowserClient() {
  const [{ openStore }, { createTill }, { createCloud }, { crypto }, { allowed }, { CLOUD }] = await Promise.all([
    import('../db/idb.js'), import('../shared/till.js'), import('../shared/sync.js'),
    import('./crypto.js'), import('../shared/config.js'), import('../cloud.js'),
  ]);
  const till = await createTill({ store: await openStore(), crypto, uid, host: 'browser' });
  const cloud = createCloud({ till, fetch: (...args) => globalThis.fetch(...args) });
  const changes = new Set();
  const channel = globalThis.BroadcastChannel && new BroadcastChannel(STORAGE);
  till.onChange(() => {
    channel?.postMessage('change');
    for (const listener of changes) listener({});
  });
  if (channel) channel.onmessage = () => { for (const listener of changes) listener({}); };
  cloud.start();
  // Ask the browser not to clear a restaurant's records to save space.
  navigator.storage?.persist?.().catch(() => {});

  // Kept on this device only, so a refresh does not sign the captain out. The
  // account is checked again every time it is used.
  const token = () => localStorage.getItem(TOKEN_KEY);
  async function current() {
    const user = await till.userFor(token());
    if (!user) {
      if (token()) {
        localStorage.removeItem(TOKEN_KEY);
        for (const listener of changes) listener({ signedOut: true });
      }
      throw new Refusal('Please sign in.', { code: 'SIGN_IN', status: 401 });
    }
    return user;
  }
  async function needs(ability) {
    const user = await current();
    if (!allowed(user, ability)) throw new Refusal('Only the Admin can do that.', { code: 'FORBIDDEN', status: 403 });
    return user;
  }

  const accounts = CLOUD.url && CLOUD.key ? await sharedLogins({
    till, cloud, url: CLOUD.url, key: CLOUD.key, needs,
    execute: async (name, args) => till.execute(name, args, { user: await current(), opId: newOpId() }),
  }) : null;
  const sharedOnly = async () => {
    if (accounts) throw new Refusal('This restaurant shares through staff logins, so this is not needed.', { code: 'CLOUD' });
  };

  return {
    mode: 'browser',
    accounts,
    installed: async () => till.installed(),
    install: (pin, menu) => till.install({ pin, menu }),
    staff: () => till.staff(),
    me: () => current().catch((error) => {
      if (error.code === 'SIGN_IN') return null;
      throw error;
    }),
    async login(userId, pin) {
      const result = await till.login({ userId, pin });
      localStorage.setItem(TOKEN_KEY, result.token);
      return result.user;
    },
    async logout() {
      await till.logout(token());
      localStorage.removeItem(TOKEN_KEY);
    },
    command: async (name, args, opId = newOpId()) => till.execute(name, args, { user: await current(), opId }),
    query: async (name, args) => till.query(name, args, { user: await current() }),
    status: async () => ({
      cloud: await cloud.status(), problems: [], prints: { BILL: false, KOT: false }, online: true, waiting: 0,
    }),
    setPin: async (userId, pin) => till.setPin({ user: await current(), userId, pin }),
    backup: async () => { await needs('setup'); return till.backup(); },
    restore: async (data) => { await needs('setup'); return till.restore(data); },
    cloud: {
      test: async (input) => { await needs('setup'); await sharedOnly(); return cloud.test(input); },
      connect: async (input) => { await needs('setup'); await sharedOnly(); return cloud.connect(input); },
      disconnect: async () => { await needs('setup'); await sharedOnly(); return cloud.disconnect(); },
      sync: async () => { await needs(accounts ? 'any' : 'bill|setup'); await cloud.syncNow(); return cloud.status(); },
      pairing: async () => { await needs('setup'); await sharedOnly(); return cloud.pairing(); },
    },
    onChange: (listener) => changes.add(listener),
    onStatus: (listener) => cloud.onStatus(() => listener()),
    onRejected: () => {},
  };
}

/**
 * Staff logins kept in Supabase (see shared/accounts.js). Every phone that
 * opens the site signs in to the same restaurant; nobody needs a PIN.
 */
export async function sharedLogins({ till, cloud, url, key, needs, execute }) {
  const { createAccounts, checkPassword, loginEmail, loginOf } = await import('../shared/accounts.js');
  const remote = createAccounts({ url: url.trim().replace(/\/+$/, ''), key: key.trim(), fetch: (...args) => globalThis.fetch(...args) });
  const toStaff = (row) => ({ id: row.saba_id, name: row.name, role: row.role, active: row.active });

  async function enter(session, row, { found = false } = {}) {
    if (!row) throw new Refusal('This login is not on the staff list, or has been switched off. Ask the Admin.', { code: 'BAD_LOGIN' });
    if (!till.installed()) await till.install({ accounts: true, sample: found });
    await cloud.useAccount({ url: remote.url, key: remote.key, session, staffId: row.saba_id, found });
    const result = await till.accountLogin(toStaff(row));
    localStorage.setItem(TOKEN_KEY, result.token);
    return result.user;
  }

  /** The Admin's own Supabase session, refreshed if it is about to run out. */
  async function admin() {
    await needs('setup');
    await cloud.syncNow();
    const session = till.internal.records.get('device', 'sync')?.session;
    if (!session?.access) throw new Refusal('Sign out and sign in again, then try once more.', { code: 'SIGN_IN' });
    return session;
  }

  /** Makes the login, or finds the one an earlier attempt left without a staff row. */
  async function makeLogin(login, password) {
    try {
      return (await remote.signUp(login, password)).id;
    } catch (error) {
      if (!/already taken/.test(error.message)) throw error;
      let leftover;
      try { leftover = await remote.signIn(login, password); } catch { throw error; }
      if (await remote.me(leftover).catch(() => null)) throw error;
      return leftover.userId;
    }
  }

  return {
    isStarted: () => remote.isStarted(),
    async signIn(login, password) {
      const session = await remote.signIn(login, password);
      return enter(session, await remote.me(session));
    },
    async setUp({ code, name, login, password }) {
      if (!String(code || '').trim()) throw new Refusal('Enter the setup code shown under the setup SQL.');
      const { session } = await remote.signUp(login, password);
      await remote.start(session, { login: loginOf(loginEmail(login)), name, code });
      return enter(session, await remote.me(session), { found: true });
    },
    logins: async () => (await remote.staff(await admin())).map((row) => ({ ...row, login: loginOf(row.login) })),
    async addLogin({ name, login, role, password }) {
      const session = await admin();
      const id = loginOf(loginEmail(login));
      checkPassword(password);
      const { id: sabaId } = await execute('saveUser', { user: { name, role, active: true } });
      const userId = await makeLogin(login, password);
      await remote.addStaff(session, { user_id: userId, login: id, saba_id: sabaId, name, role, active: true });
    },
    async updateLogin(row, changes) {
      const session = await admin();
      await remote.updateStaff(session, row.user_id, changes);
      await execute('saveUser', { user: { id: row.saba_id, ...changes } }).catch(() => {});
    },
    setPassword: async (row, password) => remote.setPassword(await admin(), row.user_id, password),
  };
}

export function createClient() {
  return MODE === 'server'
    ? createServerClient({
      fetch: (...args) => globalThis.fetch(...args),
      storage: localStorage,
      EventSource: globalThis.EventSource,
    })
    : createBrowserClient();
}
