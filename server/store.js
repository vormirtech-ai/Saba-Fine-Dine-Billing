/**
 * Records in SQLite, through Node's built-in driver: nothing to install.
 *
 * Invariant: `commit` is one transaction, and it fails if another process (such
 * as the recovery command) has written since this one last read.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const SCHEMA = 1;

export function openStore(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'saba.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS records (
      kind TEXT NOT NULL, id TEXT NOT NULL, doc TEXT NOT NULL, PRIMARY KEY (kind, id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS outbox (
      key TEXT PRIMARY KEY, kind TEXT NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
    INSERT OR IGNORE INTO meta VALUES ('revision', 0), ('schema', ${SCHEMA});
  `);
  const meta = db.prepare('SELECT value FROM meta WHERE name = ?');
  const found = meta.get('schema').value;
  if (found > SCHEMA) {
    db.close();
    throw new Error(`This database needs a newer version of Saba (it is version ${found}).`);
  }

  const put = db.prepare('INSERT INTO records VALUES (?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET doc = excluded.doc');
  const remove = db.prepare('DELETE FROM records WHERE kind = ? AND id = ?');
  const queue = db.prepare('INSERT INTO outbox VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET seq = excluded.seq');
  const unqueue = db.prepare('DELETE FROM outbox WHERE key = ? AND seq = ?');
  const setRevision = db.prepare("UPDATE meta SET value = ? WHERE name = 'revision' AND value = ?");

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  let line = Promise.resolve();
  return {
    revision: async () => meta.get('revision').value,

    load: async () => transaction(() => ({
      revision: meta.get('revision').value,
      records: db.prepare('SELECT kind, id, doc FROM records').all()
        .map((row) => ({ kind: row.kind, id: row.id, doc: JSON.parse(row.doc) })),
    })),

    commit: async ({ writes, outbox, revision }) => transaction(() => {
      if (setRevision.run(revision, revision - 1).changes !== 1) {
        throw new Error('The database changed while saving. Nothing was saved; please try again.');
      }
      for (const { kind, id, doc } of writes) {
        if (doc === null) remove.run(kind, id);
        else put.run(kind, id, JSON.stringify(doc));
      }
      for (const entry of outbox) queue.run(entry.key, entry.kind, entry.id, entry.seq);
    }),

    outbox: async () => db.prepare('SELECT key, kind, id, seq FROM outbox ORDER BY seq, key').all()
      .map((row) => ({ ...row })),

    clearOutbox: async (entries) => transaction(() => {
      for (const { key, seq } of entries) unqueue.run(key, seq);
    }),

    /** One at a time, in the order they arrived. */
    exclusive(work) {
      const run = line.then(work);
      line = run.catch(() => {});
      return run;
    },

    close() { db.close(); },
  };
}
