/** A till held in memory, with a clock the test controls. */
import { createTill } from '../app/src/shared/till.js';
import { crypto } from '../server/crypto.js';

export function memoryStore() {
  const rows = new Map();
  let revision = 0;
  let outbox = new Map();
  let queue = Promise.resolve();
  return {
    rows,
    failNext: false,
    load: async () => ({ records: [...rows.values()].map((row) => structuredClone(row)), revision }),
    revision: async () => revision,
    async commit(change) {
      if (this.failNext) { this.failNext = false; throw new Error('disk full'); }
      for (const write of change.writes) {
        const key = `${write.kind}::${write.id}`;
        if (write.doc === null) rows.delete(key);
        else rows.set(key, structuredClone(write));
      }
      for (const entry of change.outbox) outbox.set(entry.key, entry);
      revision = change.revision;
    },
    outbox: async () => [...outbox.values()],
    async clearOutbox(entries) {
      for (const { key, seq } of entries) if (outbox.get(key)?.seq === seq) outbox.delete(key);
    },
    exclusive(fn) {
      const run = queue.then(fn);
      queue = run.catch(() => {});
      return run;
    },
  };
}

let ids = 0;
export const uid = (prefix) => { ids += 1; return `${prefix}-${ids}-${process.pid}`; };
export const opId = () => uid('op-test');

export const OWNER_PIN = '4826';
export const MANAGER_PIN = '7391';

export async function makeTill({ host = 'browser', clock = { at: Date.UTC(2026, 0, 15, 8) }, menu = 'practice' } = {}) {
  const store = memoryStore();
  const till = await createTill({ store, crypto, uid, host, now: () => clock.at });
  await till.install({ pin: OWNER_PIN, menu });
  return wrap(till, store, clock);
}

export async function wrap(till, store, clock) {
  const owner = { id: 'usr-owner', name: 'Admin', role: 'owner' };
  const as = (user) => ({
    do: (name, args = {}) => {
      clock.at += 1000;
      return till.execute(name, args, { user, opId: opId() });
    },
    ask: (name, args = {}) => till.query(name, args, { user }),
  });
  const people = { owner };
  for (const role of ['manager', 'biller', 'captain', 'waiter', 'kitchen', 'delivery']) {
    const { id } = await as(owner).do('saveUser', { user: { name: role, role } });
    people[role] = { id, name: role, role };
  }
  await till.setPin({ user: owner, userId: people.manager.id, pin: MANAGER_PIN });
  const order = async (id) => (await as(owner).ask('order', { id }));
  return { till, store, clock, people, order, as: (role) => as(people[role]) };
}

export const dish = (itemId, qty = 1000, more = {}) => ({ itemId, qty, id: uid('ln'), ...more });
export const dine = (tableId, ...lines) => ({ type: 'DINE', tableId, lines });
