/**
 * The only file that speaks IndexedDB.
 *
 * Invariant: no transaction here waits for anything but IndexedDB, and `commit`
 * resolves only once the transaction has completed. A request succeeding is not
 * enough: the whole transaction can still fail after it.
 */
import { STORAGE } from '../shared/config.js';

const NAME = STORAGE;
const OLD_NAME = 'saba'; // version 3.0.0 used this, and so do other apps
const OLD_LOCK = 'saba-till';
const VERSION = 1;

/** Each step runs once. Add new ones; never edit a step that has shipped. */
const UPGRADES = [
  (db) => {
    db.createObjectStore('records', { keyPath: ['kind', 'id'] });
    db.createObjectStore('outbox', { keyPath: 'key' });
    db.createObjectStore('meta', { keyPath: 'name' });
  },
];

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, VERSION);
    request.onupgradeneeded = (event) => {
      for (const step of UPGRADES.slice(event.oldVersion)) step(request.result, request.transaction);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error?.name === 'VersionError'
      ? new Error('A newer version of Saba has been used in this browser. Reload this page to get it. Your records are safe.')
      : request.error);
    request.onblocked = () => reject(new Error('Close the other Saba tabs, then reload this one.'));
  });
}

const read = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/** Opens a database as it is, or returns null. Never creates or upgrades one. */
function openExisting(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    let missing = false;
    // Only runs if there is no such database, so undo the one being created.
    request.onupgradeneeded = () => { missing = true; request.transaction.abort(); };
    request.onerror = (event) => {
      if (!missing) { reject(request.error); return; }
      event.preventDefault();
      resolve(null);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close(); // never hold up the app it belongs to
      resolve(db);
    };
  });
}

/** Reads version 3.0.0's records from the old database, or returns null. */
async function readOld() {
  const db = await openExisting(OLD_NAME);
  if (!db) return null;
  try {
    const names = [...db.objectStoreNames];
    const ours = { records: ['kind', 'id'], outbox: 'key', meta: 'name' };
    if (!Object.keys(ours).every((name) => names.includes(name))) return null;
    const tx = db.transaction(Object.keys(ours), 'readonly');
    const store = (name) => tx.objectStore(name);
    if (Object.entries(ours).some(([name, key]) => JSON.stringify(store(name).keyPath) !== JSON.stringify(key))) return null;
    const [records, outbox, revision] = await Promise.all([
      read(store('records').getAll()), read(store('outbox').getAll()), read(store('meta').get('revision')),
    ]);
    const text = (...values) => values.every((value) => typeof value === 'string');
    return {
      records: records.filter((row) => text(row.kind, row.id) && row.doc && typeof row.doc === 'object'),
      outbox: outbox.filter((row) => text(row.key, row.kind, row.id) && Number.isInteger(row.seq)),
      revision: revision?.value || 0,
      // Another app may have added its own stores to the same database.
      onlyOurs: names.length === 3 && db.version === 1,
    };
  } finally {
    db.close();
  }
}

function deleteOld() {
  return new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(OLD_NAME);
    const done = () => resolve();
    request.onsuccess = done;
    request.onerror = done; // the records are already safe, so carry on
    setTimeout(done, 3000); // as above, if a tab is slow to let go
  });
}

/**
 * Moves what version 3.0.0 saved into this app's own database.
 *
 * Invariant: the records and the note that they were moved are saved together.
 * If that fails this throws, so the setup screen is never shown over them.
 */
async function moveOldRecords(transaction) {
  const old = await readOld();
  if (!old) return;
  const revision = await transaction(['records', 'outbox', 'meta'], 'readwrite', (tx) => {
    const meta = tx.objectStore('meta');
    const count = tx.objectStore('records').count();
    const current = meta.get('revision');
    const moved = meta.get('moved');
    let result;
    moved.onsuccess = () => {
      result = moved.result?.value;
      if (!old.records.length || count.result || current.result) return;
      try {
        for (const row of old.records) tx.objectStore('records').put(row);
        for (const row of old.outbox) tx.objectStore('outbox').put(row);
      } catch (error) {
        tx.failure = error;
        tx.abort(); // all of it or none of it
        return;
      }
      meta.put({ name: 'revision', value: old.revision });
      meta.put({ name: 'moved', value: old.revision });
      result = old.revision;
    };
    return () => result;
  });
  // Left behind, the old database would stop other apps that use its name. It
  // goes only if it holds nothing else and nothing was saved after the move.
  const empty = !old.records.length && !old.outbox.length && !old.revision;
  if (old.onlyOurs && (empty || revision === old.revision)) await deleteOld();
}

export async function openStore() {
  const db = await openDatabase();
  // Let a newer tab upgrade the database instead of blocking it.
  db.onversionchange = () => { db.close(); location.reload(); };

  /** `work` must start every request before it returns; its value is read at the end. */
  function transaction(stores, mode, work) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode, { durability: 'strict' });
      let read = () => undefined;
      tx.oncomplete = () => resolve(read());
      tx.onabort = () => reject(tx.failure || tx.error || new Error('The browser could not save. Nothing was changed.'));
      try { read = work(tx) || read; } catch (error) { tx.abort(); reject(error); }
    });
  }

  try {
    // Version 3.0.0 saves under this lock, so its open tabs cannot add a bill
    // between the copy and the delete. Deleting it makes those tabs reload.
    const move = () => moveOldRecords(transaction);
    await (navigator.locks ? navigator.locks.request(OLD_LOCK, move) : move());
  } catch (error) {
    console.warn('Moving the earlier records failed', error);
    db.close();
    throw new Error('Records saved by an earlier version could not be moved. They have not been changed. Do not clear this site’s data. Close other Saba tabs, make sure this device has free space, and try again.');
  }

  const revisionOf = (request) => request.result?.value || 0;
  let line = Promise.resolve();

  return {
    revision: () => transaction(['meta'], 'readonly', (tx) => {
      const request = tx.objectStore('meta').get('revision');
      return () => revisionOf(request);
    }),

    load: () => transaction(['records', 'meta'], 'readonly', (tx) => {
      const records = tx.objectStore('records').getAll();
      const revision = tx.objectStore('meta').get('revision');
      return () => ({ records: records.result, revision: revisionOf(revision) });
    }),

    commit: ({ writes, outbox, revision }) => transaction(['records', 'outbox', 'meta'], 'readwrite', (tx) => {
      const current = tx.objectStore('meta').get('revision');
      current.onsuccess = () => {
        if (revisionOf(current) !== revision - 1) {
          tx.failure = new Error('Another tab changed something while saving. Nothing was saved; please try again.');
          tx.abort();
          return;
        }
        tx.objectStore('meta').put({ name: 'revision', value: revision });
        const records = tx.objectStore('records');
        for (const { kind, id, doc } of writes) {
          if (doc === null) records.delete([kind, id]);
          else records.put({ kind, id, doc });
        }
        for (const entry of outbox) tx.objectStore('outbox').put(entry);
      };
    }),

    outbox: () => transaction(['outbox'], 'readonly', (tx) => {
      const request = tx.objectStore('outbox').getAll();
      return () => request.result.sort((a, b) => a.seq - b.seq || a.key.localeCompare(b.key));
    }),

    clearOutbox: (entries) => transaction(['outbox'], 'readwrite', (tx) => {
      const store = tx.objectStore('outbox');
      for (const { key, seq } of entries) {
        const request = store.get(key);
        // If it was edited again while being sent, keep it for the next push.
        request.onsuccess = () => { if (request.result?.seq === seq) store.delete(key); };
      }
    }),

    /** One at a time across every tab, where the browser supports it. */
    exclusive(work) {
      if (navigator.locks) return navigator.locks.request(STORAGE, work);
      const run = line.then(work);
      line = run.catch(() => {});
      return run;
    },
  };
}
