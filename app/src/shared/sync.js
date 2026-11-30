/**
 * Sharing through one Supabase (PostgREST) table: push this till's work, then
 * pull what changed. The SYNC table in config.js says which way records travel.
 *
 * Invariants:
 *  - Push comes first, and an entry leaves the outbox only once the database
 *    has accepted it and nothing newer was saved in the meantime.
 *  - The cursor is the database's clock. A till with the wrong date can neither
 *    skip work nor hide it.
 *  - Nothing pulled can change a bill made here, grant anyone a role, or carry
 *    a PIN. A compromised cloud project must not become a way into the till.
 */
import { SYNC } from './config.js';
import { Unit, refuse } from './unit.js';

const PAGE = 500;
const PUSH_SIZE = 100;
const TIMEOUT = 15_000;
const NUMBER_TIMEOUT = 4_000; // a guest is waiting for this one
// A slow write can be stamped before, but appear after, rows already read.
const OVERLAP_MS = 10_000;

const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!value || typeof value !== 'object') return value;
  // Postgres stores jsonb keys in its own order, so compare them sorted.
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
}

/** Records that build up over time are merged; the rest are replaced. */
const MERGE = {
  attendance(a, b) {
    const spells = new Map();
    for (const spell of [...a.spells, ...b.spells]) {
      const other = spells.get(spell.id);
      spells.set(spell.id, other
        ? { ...spell, in: Math.min(spell.in, other.in), out: Math.max(spell.out || 0, other.out || 0) || null }
        : spell);
    }
    return { ...b, spells: [...spells.values()].sort((x, y) => x.in - y.in || x.id.localeCompare(y.id)) };
  },
  customers(a, b) {
    const seen = [a.firstSeen, b.firstSeen].filter(Boolean);
    return seen.length ? { ...b, firstSeen: Math.min(...seen) } : b;
  },
};

/** What to store when `incoming` arrives, or undefined to ignore it. */
export function reconcile(kind, local, incoming, { device, pending }) {
  if (SYNC[kind] === 'up') {
    if (!incoming.origin || incoming.origin === device) return undefined;
    if (local && local.origin !== incoming.origin) return undefined;
    return incoming;
  }
  if (kind === 'users') {
    const { name } = incoming;
    if (typeof name !== 'string') return undefined;
    if (pending) return undefined;
    // Roles and access are decided on each till. A new name arrives switched
    // off, with no PIN, until this till's Admin turns it on.
    return local
      ? { ...local, name: name.slice(0, 40) }
      : { id: incoming.id, name: name.slice(0, 40), role: 'waiter', active: false };
  }
  if (local && MERGE[kind]) {
    try { return MERGE[kind](incoming, local.spells || pending ? local : incoming); } catch { return undefined; }
  }
  // A local edit still waiting to go up is the later write.
  return pending ? undefined : incoming;
}

export function createCloud({ till, fetch = globalThis.fetch }) {
  const { internal } = till;
  const { store } = internal;
  let status = { state: 'off', error: '', lastSync: null };
  let running = null;
  let timer = null;
  let failures = 0;
  const listeners = new Set();

  const config = () => internal.records.get('device', 'sync');
  const device = () => internal.records.get('device', 'identity')?.deviceId;
  const report = (next) => {
    status = { ...status, ...next };
    for (const listener of listeners) listener(status);
  };

  /** Never throws: callers get `{ ok, data }` or `{ ok: false, error }`. */
  async function request(settings, path, { method = 'GET', body, headers = {}, timeout = TIMEOUT } = {}) {
    const stop = new AbortController();
    const alarm = setTimeout(() => stop.abort(), timeout);
    try {
      const response = await fetch(`${settings.url}/rest/v1/${path}`, {
        method,
        signal: stop.signal,
        redirect: 'error',
        headers: {
          apikey: settings.key,
          authorization: `Bearer ${settings.key}`,
          'content-type': 'application/json',
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const raw = await response.text();
      let data = null;
      try { data = raw ? JSON.parse(raw) : null; } catch { /* an error page, not data */ }
      if (response.ok) return { ok: true, data };
      return { ok: false, status: response.status, error: explain(response.status, data) };
    } catch (error) {
      return {
        ok: false, status: 0,
        error: error.name === 'AbortError'
          ? 'The shared database took too long to answer.'
          : 'The shared database could not be reached. Check the address and the internet connection.',
      };
    } finally {
      clearTimeout(alarm);
    }
  }

  function explain(code, data) {
    if (code === 401 || code === 403) return 'The shared database refused the key. Copy the anon public key again.';
    if (data?.code === 'PGRST202') return 'A setup function is missing. Run the setup SQL again.';
    if (code === 404 || data?.code === 'PGRST205' || data?.code === '42P01') {
      return 'The setup table is missing. Run the setup SQL, wait a few seconds and try again.';
    }
    return `The shared database returned an error (${code}).`;
  }

  const numbers = (settings, count, floor, timeout) => request(settings, 'rpc/saba_next_no', {
    method: 'POST', body: { p_count: count, p_floor: floor }, timeout,
  });

  /* ------------------------------------------------------------- push --- */

  async function push(settings) {
    for (;;) {
      const entries = (await store.outbox()).slice(0, PUSH_SIZE);
      if (!entries.length) return null;

      // Merge before overwriting: if this till replaced the shared copy with its
      // own, another till's half would be lost should that till never return.
      for (const kind of Object.keys(MERGE)) {
        const refs = entries.filter((entry) => entry.kind === kind).map((entry) => entry.id);
        if (!refs.length) continue;
        const list = refs.map((ref) => `"${ref.replace(/["\\]/g, '\\$&')}"`).join(',');
        const found = await request(settings,
          `saba_sync?select=kind,ref,payload,deleted,updated_at&kind=eq.${kind}&ref=in.(${encodeURIComponent(list)})`);
        if (!found.ok) return found.error;
        await apply(found.data);
      }

      const current = (await store.outbox()).slice(0, PUSH_SIZE);
      const rows = current.map(({ kind, id }) => {
        const doc = internal.records.get(kind, id);
        return { kind, ref: id, payload: doc || {}, deleted: !doc };
      });
      const sent = await request(settings, 'saba_sync?on_conflict=kind,ref', {
        method: 'POST', body: rows, headers: { prefer: 'resolution=merge-duplicates,return=minimal' },
      });
      if (!sent.ok) return sent.error;
      await store.clearOutbox(current);
    }
  }

  /* ------------------------------------------------------------- pull --- */

  /** Save a page in one go. One save per record would freeze the screen on catch-up. */
  async function apply(rows) {
    if (!Array.isArray(rows) || !rows.length) return;
    await internal.exclusive(async () => {
      const waiting = new Set((await store.outbox()).map((entry) => entry.key));
      const unit = new Unit(internal.records);
      const requeue = [];
      for (const { kind, ref, payload, deleted } of rows) {
        if (!Object.hasOwn(SYNC, kind) || typeof ref !== 'string' || !ref) continue;
        const local = unit.get(kind, ref);
        const pending = waiting.has(`${kind}::${ref}`);
        if (deleted) {
          if (local && SYNC[kind] === 'both' && kind !== 'users' && !pending) unit.remove(kind, ref);
          continue;
        }
        if (!payload || typeof payload !== 'object' || payload.id !== ref) continue;
        const next = reconcile(kind, local, payload, { device: device(), pending });
        if (!next) continue;
        if (!local || !same(local, next)) unit.put(kind, next);
        // Send the fuller copy back so a till joining later gets all of it.
        // Queue nothing otherwise, or two tills would bounce it back and forth.
        if (MERGE[kind] && !same(next, payload)) requeue.push({ kind, id: ref });
      }
      if (requeue.length && !unit.writes().length) {
        for (const { kind, id } of requeue) unit.put(kind, unit.get(kind, id));
      }
      await internal.commit(unit, { remote: true, requeue });
    });
  }

  async function pull(settings) {
    const select = 'saba_sync?select=kind,ref,payload,deleted,updated_at';
    const saved = settings.cursor || '1970-01-01T00:00:00Z';
    let cursor = settings.cursor
      ? new Date(Date.parse(settings.cursor) - OVERLAP_MS).toISOString() : saved;
    for (;;) {
      const page = await request(settings,
        `${select}&updated_at=gt.${encodeURIComponent(cursor)}&order=updated_at.asc,kind.asc,ref.asc&limit=${PAGE}`);
      if (!page.ok) return page.error;
      if (!Array.isArray(page.data)) return 'The shared database sent something unexpected.';
      let rows = page.data;
      if (!rows.length) break;
      const full = rows.length >= PAGE;
      let last = rows[rows.length - 1].updated_at;
      if (full) {
        const kept = rows.filter((row) => row.updated_at !== last);
        if (kept.length) {
          // Rows saved in the same instant may continue on the next page, so
          // leave them all for it rather than cutting the batch in half.
          rows = kept;
          last = kept[kept.length - 1].updated_at;
        } else {
          // The whole page shares one instant. Read every row from that
          // instant, or the cursor would either stall or skip the rest.
          for (let offset = rows.length; ; offset += PAGE) {
            const more = await request(settings,
              `${select}&updated_at=eq.${encodeURIComponent(last)}&order=kind.asc,ref.asc&limit=${PAGE}&offset=${offset}`);
            if (!more.ok) return more.error;
            rows = rows.concat(more.data);
            if (more.data.length < PAGE) break;
          }
        }
      }
      await apply(rows);
      cursor = last;
      if (Date.parse(cursor) >= Date.parse(saved)) await saveDevice({ cursor });
      if (!full) break;
    }
    return null;
  }

  const saveDevice = (changes) => internal.exclusive(async () => {
    const unit = new Unit(internal.records);
    const current = unit.get('device', 'sync');
    if (!current) return;
    unit.put('device', { ...current, ...changes });
    await internal.commit(unit);
  });

  /* ------------------------------------------------------------- loop --- */

  /** One pass at a time. It records a failure and never throws at the screen. */
  function syncNow() {
    running ||= (async () => {
      const settings = config();
      if (!settings) {
        report({ state: 'off', error: '' });
        return status;
      }
      report({ state: status.lastSync ? status.state : 'syncing' });
      let error;
      try {
        error = await push(settings) || await pull(config()) || await push(settings);
      } catch (failure) {
        console.error('Sync failed', failure);
        error = 'Sharing stopped unexpectedly. It will try again.';
      }
      failures = error ? failures + 1 : 0;
      report(error ? { state: 'error', error } : { state: 'shared', error: '', lastSync: internal.now() });
      return status;
    })().finally(() => { running = null; });
    return running;
  }

  function start(every = 5000) {
    stop();
    const tick = async () => {
      await syncNow();
      if (timer) schedule();
    };
    const schedule = () => {
      timer = setTimeout(tick, Math.min(every * 2 ** Math.min(failures, 5), 120_000));
      timer.unref?.();
    };
    timer = setTimeout(tick, 0);
    timer.unref?.();
  }

  function stop() {
    clearTimeout(timer);
    timer = null;
  }

  /* ------------------------------------------------------- connecting --- */

  function clean({ url, key }) {
    let parsed;
    try { parsed = new URL(String(url).trim()); } catch { refuse('Enter the project URL, starting with https://'); }
    const local = ['localhost', '127.0.0.1'].includes(parsed.hostname);
    if (parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) {
      refuse('The project URL must start with https://');
    }
    const secret = String(key || '').trim();
    if (!secret) refuse('Enter the anon public key.');
    // This key bypasses every rule in the database and must never leave its dashboard.
    let role = '';
    try {
      const part = secret.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      role = JSON.parse(atob(part)).role;
    } catch { /* newer keys are not JWTs */ }
    if (role === 'service_role' || secret.startsWith('sb_secret_')) {
      refuse('That is the secret service key. Use the anon public key instead.');
    }
    return { url: parsed.origin, key: secret };
  }

  async function test(input) {
    const settings = clean(input);
    const rows = await request(settings, 'saba_sync?select=kind&limit=1');
    if (!rows.ok) refuse(rows.error, { code: 'CLOUD' });
    const next = await numbers(settings, 0, 0, TIMEOUT);
    if (!next.ok) refuse(next.error, { code: 'CLOUD' });
    return { ...settings, hasRecords: rows.data.length > 0, counter: Number(next.data) };
  }

  /**
   * An empty database is founded with this till's records. One that already
   * holds a restaurant is joined, replacing this till's menu and settings but
   * never its own bills, and only after somebody has agreed to that.
   */
  async function connect(input) {
    const { hasRecords, counter, ...settings } = await test(input);
    const me = internal.records.get('device', 'identity');
    const invoice = internal.records.get('counters', 'invoice')?.value || 0;
    if (hasRecords && counter > 0 && till.host === 'server' && !me.everShared && invoice > 0) {
      refuse('That database already numbers bills for other tills, and this till has used some of the same numbers. Connect it to a new, empty database instead.');
    }
    const shared = Object.keys(SYNC).filter((kind) => SYNC[kind] === 'both' && kind !== 'users');
    const replaced = shared.reduce((n, kind) => n + internal.records.kind(kind).size, 0);
    if (hasRecords && !input.join) return { needsJoin: true, replaced };

    // Reserve the numbers already used here before any other till can take one.
    const reserved = await numbers(settings, 0, invoice, TIMEOUT);
    if (!reserved.ok) refuse(reserved.error, { code: 'CLOUD' });

    await internal.exclusive(async () => {
      const unit = new Unit(internal.records);
      const requeue = [];
      for (const kind of Object.keys(SYNC)) {
        for (const doc of internal.records.all(kind)) {
          if (hasRecords && shared.includes(kind)) unit.remove(kind, doc.id);
          else if (SYNC[kind] === 'both' || doc.origin === device()) requeue.push({ kind, id: doc.id });
        }
      }
      unit.put('device', { ...me, everShared: true });
      unit.put('device', { id: 'sync', ...settings, cursor: null });
      await store.clearOutbox(await store.outbox());
      await internal.commit(unit, { remote: true, requeue });
    });
    await syncNow();
    return { needsJoin: false, joined: hasRecords, status };
  }

  const disconnect = () => internal.exclusive(async () => {
    const unit = new Unit(internal.records);
    if (unit.get('device', 'sync')) unit.remove('device', 'sync');
    await internal.commit(unit);
    report({ state: 'off', error: '', lastSync: null });
  });

  const api = {
    test, connect, disconnect, syncNow, start, stop,
    ready: () => Boolean(config()) && status.state !== 'error',
    /** Returns [] when offline; the till then uses its own tagged numbers. */
    async takeNumbers(count, floor) {
      const answer = await numbers(config(), count, floor, NUMBER_TIMEOUT);
      const start = Number(answer.data);
      if (!answer.ok || !Number.isSafeInteger(start) || start <= floor) {
        if (!answer.ok) report({ state: 'error', error: answer.error });
        return [];
      }
      return Array.from({ length: count }, (_, i) => start + i);
    },
    status: async () => ({
      ...status,
      state: config() ? status.state : 'off',
      url: config()?.url || '',
      queued: config() ? (await store.outbox()).length : 0,
    }),
    /** Carries the key, so only the Admin may see it. */
    pairing: () => (config() ? { url: config().url, key: config().key } : null),
    onStatus(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  till.useCloud(api);
  return api;
}
