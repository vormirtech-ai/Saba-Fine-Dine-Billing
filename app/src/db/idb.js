/**
 * The only file that speaks IndexedDB.
 *
 * Invariant: no transaction here waits for anything but IndexedDB, and `commit`
 * resolves only once the transaction has completed. A request succeeding is not
 * enough: the whole transaction can still fail after it.
 */
const NAME = 'saba';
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
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Close the other Saba tabs, then reload this one.'));
  });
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
      if (navigator.locks) return navigator.locks.request('saba-till', work);
      const run = line.then(work);
      line = run.catch(() => {});
      return run;
    },
  };
}
