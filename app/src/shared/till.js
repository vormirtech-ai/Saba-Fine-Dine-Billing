/**
 * The till. The server and the browser both run this; each only supplies
 * somewhere to keep records (`store`) and a way to hash PINs (`crypto`).
 *
 * Invariants:
 *  - The network and PIN hashing happen before anything is saved. An IndexedDB
 *    transaction ends the moment it waits for something else, silently losing
 *    whatever came after, so `store.commit` is handed finished records.
 *  - Records, their outbox entries and the answer to the request are saved in
 *    one commit, and memory changes only after that commit succeeds.
 *
 * shortcut: every record is held in memory. That suits years of one
 * restaurant's trade on an ordinary computer; move closed orders out of memory
 * when start-up or a report becomes slow.
 */
import { APP, COMMAND_PERMISSIONS, QUERY_PERMISSIONS, ROLES, SYNC, KINDS, allowed, can, checkPermissions } from './config.js';
import { COMMANDS } from './commands.js';
import { QUERIES } from './queries.js';
import { sampleRecords } from './sample.js';
import { Records, Unit, refuse } from './unit.js';
import { audit, text } from './orders.js';

const SESSION_MS = 16 * 3_600_000;
const OP_KEEP_MS = 3 * 86_400_000;
const LOCK_MS = 60_000;
const LIMITS = { user: 5, approve: 5, addr: 20 };
export const BACKUP_FORMAT = 1;

/** Returns why a PIN is too easy to guess, or an empty string if it is fine. */
export function weakPin(pin) {
  if (!/^\d{4,8}$/.test(pin)) return 'Use 4 to 8 digits.';
  const digits = [...pin].map(Number);
  const steps = digits.slice(1).map((digit, i) => digit - digits[i]);
  if (steps.every((s) => s === 0) || steps.every((s) => s === 1) || steps.every((s) => s === -1)
    || /^(\d+)\1+$/.test(pin) || /^(19|20)\d\d$/.test(pin)) {
    return 'That PIN is too easy to guess. Choose another.';
  }
  return '';
}

export async function createTill({ store, crypto, uid, now = Date.now, host }) {
  checkPermissions(COMMANDS, QUERIES);
  let records = new Records();
  let revision = -1;
  let cloud = null;
  const listeners = new Set();
  const printListeners = new Set();

  async function refresh() {
    if (revision !== -1 && (await store.revision()) === revision) return;
    const loaded = await store.load();
    const next = new Records();
    next.apply(loaded.records);
    records = next;
    revision = loaded.revision;
  }

  const exclusive = (fn) => store.exclusive(async () => {
    await refresh();
    return fn();
  });

  const identity = () => records.get('device', 'identity');

  /** Save a unit's changes. `remote` changes came from the cloud and do not go back up. */
  async function commit(unit, { remote = false, requeue = [] } = {}) {
    const writes = unit.writes();
    if (!writes.length) return;
    const device = (unit.get('device', 'identity') || identity())?.deviceId;
    for (const write of writes) {
      if (!remote && write.doc && SYNC[write.kind] === 'up') write.doc.origin ||= device;
    }
    const next = revision + 1;
    const outbox = remote ? requeue : writes.filter((write) => SYNC[write.kind]);
    await store.commit({
      writes,
      outbox: outbox.map(({ kind, id }) => ({ key: `${kind}::${id}`, kind, id, seq: next })),
      revision: next,
    });
    records.apply(writes);
    revision = next;
    for (const listener of listeners) listener(next);
  }

  /* -------------------------------------------------------- installing --- */

  const installed = () => records.all('device').length > 0;

  /** With `accounts`, nobody gets a PIN: people sign in with their shared login. */
  async function install({ pin, sample = true, menu = 'restaurant', accounts = false }) {
    const weak = accounts ? '' : weakPin(pin);
    if (weak) refuse(weak);
    const secret = accounts ? null : await crypto.hash(pin);
    return exclusive(async () => {
      // Anything at all in storage means this is not a new till. A browser that
      // has thrown away half its records must never be seeded over.
      if (KINDS.some((kind) => records.kind(kind).size)) {
        refuse('This device already holds a restaurant’s records.');
      }
      const unit = new Unit(records);
      if (sample) for (const { kind, doc } of sampleRecords({ menu })) unit.put(kind, doc);
      const deviceId = uid('dev');
      unit.put('device', { id: 'identity', deviceId, tag: crypto.tag(), installedAt: now() });
      if (!accounts) {
        unit.put('users', { id: 'usr-owner', name: 'Admin', role: 'owner', active: true });
        unit.put('secrets', { id: 'usr-owner', ...secret });
      }
      await commit(unit);
    });
  }

  /**
   * Signs in somebody whose shared login was checked a moment ago. Their name,
   * role and access come from the staff list only the Admin can change, never
   * from a record another device sent.
   */
  async function applyStaff({ id, name, role, active }) {
    if (typeof id !== 'string' || !/^[\w-]{3,60}$/.test(id) || !ROLES[role]) refuse('That login is not set up properly. Ask the Admin.');
    return exclusive(async () => {
      const unit = new Unit(records);
      const before = unit.get('users', id);
      const next = { ...before, id, name: text(name, 40) || before?.name || 'Staff', role, active: Boolean(active) };
      if (!before || before.name !== next.name || before.role !== next.role || before.active !== next.active) {
        unit.put('users', next);
      }
      if (!next.active) for (const s of unit.all('sessions')) if (s.userId === id) unit.remove('sessions', s.id);
      await commit(unit);
      return publicUser(next);
    });
  }

  async function accountLogin(staff) {
    const user = await applyStaff(staff);
    if (!staff.active) refuse('This login has been switched off. Ask the Admin.', { code: 'BAD_LOGIN', status: 401 });
    const token = crypto.token();
    const id = await crypto.digest(token);
    await exclusive(async () => {
      const unit = new Unit(records);
      for (const old of unit.all('sessions')) if (old.expires < now()) unit.remove('sessions', old.id);
      unit.put('sessions', { id, userId: user.id, at: now(), expires: now() + SESSION_MS });
      await commit(unit);
    });
    return { token, user };
  }

  /* ----------------------------------------------------------- sign-in --- */

  /**
   * Counts the attempt before the PIN is checked, so a burst of guesses sent
   * at the same moment cannot all slip through before the first is counted.
   */
  async function countAttempt(keys) {
    await exclusive(async () => {
      const unit = new Unit(records);
      for (const key of keys) {
        const kind = key.split(':')[0];
        const old = unit.get('attempts', key);
        const entry = old && now() - old.at < 15 * LOCK_MS ? old : { id: key, fails: 0, until: 0 };
        if (entry.until > now()) {
          refuse(`Too many wrong PINs. Try again in ${Math.ceil((entry.until - now()) / 1000)} seconds.`, {
            code: 'LOCKED', status: 429,
          });
        }
        entry.fails += 1;
        entry.at = now();
        if (entry.fails >= LIMITS[kind]) entry.until = now() + LOCK_MS;
        unit.put('attempts', entry);
      }
      await commit(unit);
    });
  }

  async function clearAttempt(keys) {
    await exclusive(async () => {
      const unit = new Unit(records);
      for (const key of keys) if (unit.get('attempts', key)) unit.remove('attempts', key);
      await commit(unit);
    });
  }

  async function login({ userId, pin, address = 'local' }) {
    await exclusive(async () => {});
    const keys = [`user:${text(userId, 60)}`, `addr:${text(address, 60)}`];
    await countAttempt(keys);
    const user = records.get('users', userId);
    const secret = records.get('secrets', userId);
    const matches = secret && await crypto.verify(String(pin ?? ''), secret);
    if (!matches || !user?.active) {
      refuse('That PIN is not right. Please try again.', { code: 'BAD_PIN', status: 401 });
    }
    await clearAttempt(keys);
    const token = crypto.token();
    const id = await crypto.digest(token);
    await exclusive(async () => {
      const unit = new Unit(records);
      for (const old of unit.all('sessions')) if (old.expires < now()) unit.remove('sessions', old.id);
      unit.put('sessions', { id, userId, at: now(), expires: now() + SESSION_MS });
      await commit(unit);
    });
    return { token, user: publicUser(user) };
  }

  const publicUser = ({ id, name, role }) => ({ id, name, role });

  /** Looked up every time, so an account switched off loses its access at once. */
  async function userFor(token) {
    if (!token) return null;
    await exclusive(async () => {});
    const session = records.get('sessions', await crypto.digest(token));
    if (!session || session.expires < now()) return null;
    const user = records.get('users', session.userId);
    return user?.active ? publicUser(user) : null;
  }

  async function logout(token) {
    if (!token) return;
    const id = await crypto.digest(token);
    await exclusive(async () => {
      const unit = new Unit(records);
      if (unit.get('sessions', id)) unit.remove('sessions', id);
      await commit(unit);
    });
  }

  async function ownerOfPin(pin, test = () => true) {
    for (const user of records.all('users')) {
      const secret = records.get('secrets', user.id);
      if (secret && test(user) && await crypto.verify(pin, secret)) return user;
    }
    return null;
  }

  async function findApprover(pin, user) {
    const keys = [`approve:${user.id}`];
    await countAttempt(keys);
    const found = await ownerOfPin(String(pin), (candidate) => candidate.active
      && ['void', 'discount', 'comp', 'waive', 'refund', 'cancel'].some((ability) => can(candidate, ability)));
    if (!found) {
      refuse('That PIN does not belong to anybody who can approve this.', { code: 'BAD_PIN', status: 403 });
    }
    await clearAttempt(keys);
    return publicUser(found);
  }

  /** Approvals are taken on the PIN alone, so no two people may share one. */
  async function setPin({ user, userId, pin }) {
    if (!allowed(user, 'setup')) refuse('Only the Admin can set PINs.', { status: 403 });
    return writePin({ userId, pin, by: user });
  }

  async function writePin({ userId, pin, by }) {
    const weak = weakPin(String(pin));
    if (weak) refuse(weak);
    const taken = await ownerOfPin(String(pin));
    if (taken && taken.id !== userId) refuse('Somebody else already uses that PIN. Choose another.');
    const secret = await crypto.hash(String(pin));
    await exclusive(async () => {
      const unit = new Unit(records);
      const target = unit.get('users', userId);
      if (!target) refuse('That member of staff no longer exists.');
      unit.put('secrets', { id: userId, ...secret });
      for (const s of unit.all('sessions')) {
        if (s.userId === userId && by?.id !== userId) unit.remove('sessions', s.id);
      }
      audit(unit, context(by || { id: 'recovery', name: 'Recovery command' }), 'PIN', `Set a new PIN for ${target.name}`);
      await commit(unit);
    });
  }

  /** For the recovery command only. It is never reachable over the network. */
  async function recoverOwner(pin) {
    await exclusive(async () => {
      const unit = new Unit(records);
      const owner = unit.get('users', 'usr-owner') || { id: 'usr-owner', name: 'Admin' };
      unit.put('users', { ...owner, role: 'owner', active: true });
      if (!identity()) {
        unit.put('device', { id: 'identity', deviceId: uid('dev'), tag: crypto.tag(), installedAt: now() });
      }
      await commit(unit);
    });
    await writePin({ userId: 'usr-owner', pin });
  }

  /* ---------------------------------------------------------- commands --- */

  function context(user, { approver = null, numbers = [] } = {}) {
    const me = identity();
    const ctx = {
      user, approver, uid, now: now(), device: me?.deviceId, taken: 0,
      shared: Boolean(records.get('device', 'sync')?.accounts),
      takeNumber(unit) {
        ctx.taken += 1;
        const shared = numbers.shift();
        if (shared) {
          // Never let the local counter fall behind a number already handed out.
          const local = unit.get('counters', 'invoice')?.value || 0;
          unit.put('counters', { id: 'invoice', value: Math.max(local, shared) });
          return { no: shared, text: String(shared), source: 'SHARED' };
        }
        const no = unit.next('invoice');
        // Only a server that has never shared its numbers can skip the tag.
        const alone = host === 'server' && !me.everShared;
        return { no, text: alone ? String(no) : `${no}-${me.tag}`, source: 'DEVICE' };
      },
    };
    return ctx;
  }

  async function execute(name, input, { user, opId }) {
    if (!Object.hasOwn(COMMANDS, name)) refuse('That action does not exist.', { status: 404 });
    if (!allowed(user, COMMAND_PERMISSIONS[name])) {
      refuse('Your role cannot do that. Ask a manager.', { code: 'FORBIDDEN', status: 403 });
    }
    if (!/^[\w-]{8,80}$/.test(opId || '')) refuse('That request was incomplete. Please try again.', { status: 400 });
    const op = `${user.id}:${opId}`;
    const repeat = () => {
      const before = records.get('ops', op);
      if (before && before.name !== name) refuse('That request was already used. Please try again.', { status: 400 });
      return before;
    };
    await exclusive(async () => {});
    if (repeat()) return structuredClone(repeat().result);
    // With shared logins another phone may have just changed this table.
    await cloud?.freshen?.();

    const { approverPin, ...args } = input && typeof input === 'object' ? input : {};
    const approver = approverPin ? await findApprover(approverPin, user) : null;
    const command = COMMANDS[name];

    // Try it without saving first: it shows how many invoice numbers are needed,
    // and a refused request never uses one up.
    let numbers = [];
    if (cloud?.ready()) {
      const rehearsal = context(user, { approver });
      command(new Unit(records), rehearsal, structuredClone(args));
      if (rehearsal.taken) {
        numbers = await cloud.takeNumbers(rehearsal.taken, records.get('counters', 'invoice')?.value || 0);
      }
    }

    return exclusive(async () => {
      if (repeat()) return structuredClone(repeat().result);
      const unit = new Unit(records);
      const result = command(unit, context(user, { approver, numbers }), args) || {};
      unit.put('ops', { id: op, name, result, at: now() });
      for (const old of records.all('ops')) if (old.at < now() - OP_KEEP_MS) unit.remove('ops', old.id);
      await commit(unit);
      // Started, not awaited, and only the first time: a resend must not print twice.
      if (result.print?.length) for (const listener of printListeners) listener(result.print);
      return structuredClone(result);
    });
  }

  async function query(name, args, { user }) {
    if (!Object.hasOwn(QUERIES, name)) refuse('That screen does not exist.', { status: 404 });
    if (!allowed(user, QUERY_PERMISSIONS[name])) {
      refuse('Your role cannot open that. Ask a manager.', { code: 'FORBIDDEN', status: 403 });
    }
    await exclusive(async () => {});
    return QUERIES[name](new Unit(records), context(user), args && typeof args === 'object' ? args : {});
  }

  /* ----------------------------------------------------------- backups --- */

  async function backup() {
    await exclusive(async () => {});
    const me = identity();
    return {
      app: APP.id, format: BACKUP_FORMAT, version: APP.version, at: now(), deviceId: me.deviceId,
      invoiceCounter: records.get('counters', 'invoice')?.value || 0,
      everShared: Boolean(me.everShared),
      // PINs are deliberately left out: a backup file gets copied around.
      records: Object.fromEntries(Object.keys(SYNC).map((kind) => [kind, records.all(kind)])),
    };
  }

  /** Replaces every record except PINs. The caller takes a safety copy first. */
  async function restore(data) {
    if (data?.app !== APP.id || !data.records || typeof data.records !== 'object') {
      refuse('That file is not a Saba backup.');
    }
    if (!(data.format <= BACKUP_FORMAT)) refuse('That backup was made by a newer version of Saba. Update first.');
    if (!Array.isArray(data.records.users) || !data.records.users.length) refuse('That backup is incomplete.');
    for (const kind of Object.keys(SYNC)) {
      const docs = data.records[kind] || []; // an older file may not have this section
      if (!Array.isArray(docs) || docs.some((doc) => typeof doc?.id !== 'string' || !doc.id)) {
        refuse('That backup is damaged, so nothing was changed.');
      }
    }
    if (!data.records.users.some((u) => u.role === 'owner' && u.active && records.get('secrets', u.id))) {
      refuse('No Admin in that backup has a PIN on this till, so nobody could sign in. Nothing was changed.');
    }
    return exclusive(async () => {
      const unit = new Unit(records);
      for (const kind of Object.keys(SYNC)) {
        for (const doc of records.all(kind)) unit.remove(kind, doc.id);
        for (const doc of data.records[kind] || []) unit.put(kind, doc);
      }
      for (const kind of ['ops', 'sessions']) for (const doc of records.all(kind)) unit.remove(kind, doc.id);
      const counter = Math.max(records.get('counters', 'invoice')?.value || 0, Number(data.invoiceCounter) || 0);
      unit.put('counters', { id: 'invoice', value: counter });
      const me = unit.get('device', 'identity');
      unit.put('device', {
        ...me,
        deviceId: text(data.deviceId, 60) || me.deviceId,
        // The old till may still be running, so this one needs a tag of its own.
        tag: crypto.tag(),
        everShared: Boolean(me.everShared || data.everShared),
      });
      // Otherwise old records would go straight up over newer shared ones.
      if (unit.get('device', 'sync')) unit.remove('device', 'sync');
      await commit(unit, { remote: true });
      await store.clearOutbox(await store.outbox());
    });
  }

  await store.exclusive(refresh);

  return {
    host, execute, query, login, logout, userFor, setPin, install, recoverOwner, backup, restore,
    installed, applyStaff, accountLogin,
    /** Whether this device signs people in with shared logins. */
    accounts: () => Boolean(records.get('device', 'sync')?.accounts),
    staff: async () => {
      await exclusive(async () => {});
      return records.all('users')
        .filter((user) => user.active && records.get('secrets', user.id))
        .map(publicUser)
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    revision: () => revision,
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    onPrint(listener) { printListeners.add(listener); },
    useCloud(next) { cloud = next; },
    // For the sync loop only.
    internal: { exclusive, commit, store, now, uid, get records() { return records; }, unit: () => new Unit(records) },
  };
}
