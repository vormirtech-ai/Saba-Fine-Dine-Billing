/**
 * A unit of work: commands read and write through it, and nothing is real until
 * the till saves `writes()` in one storage transaction.
 *
 * Invariant: `get` hands out copies. A command that fails halfway therefore
 * cannot leave a half-changed bill behind in memory.
 */
export class Refusal extends Error {
  /** `message` is read by staff mid-service, so it says what to do next. */
  constructor(message, { code = 'REFUSED', status = 409, ability = null, needsReason = false } = {}) {
    super(message);
    Object.assign(this, { code, status, ability, needsReason });
  }
}

export const refuse = (message, options) => { throw new Refusal(message, options); };

export class Records {
  constructor() { this.kinds = new Map(); }

  kind(name) {
    if (!this.kinds.has(name)) this.kinds.set(name, new Map());
    return this.kinds.get(name);
  }

  get(kind, id) { return this.kind(kind).get(id); }

  all(kind) { return [...this.kind(kind).values()]; }

  apply(writes) {
    for (const { kind, id, doc } of writes) {
      if (doc === null) this.kind(kind).delete(id);
      else this.kind(kind).set(id, doc);
    }
  }
}

export class Unit {
  constructor(records) {
    this.records = records;
    this.changed = new Map();
  }

  get(kind, id) {
    const key = `${kind}::${id}`;
    if (this.changed.has(key)) return structuredClone(this.changed.get(key).doc) ?? undefined;
    const doc = this.records.get(kind, id);
    return doc && structuredClone(doc);
  }

  /** Read-only view of a kind with this unit's own changes applied. */
  all(kind) {
    const merged = new Map(this.records.kind(kind));
    for (const write of this.changed.values()) {
      if (write.kind !== kind) continue;
      if (write.doc === null) merged.delete(write.id);
      else merged.set(write.id, write.doc);
    }
    return [...merged.values()];
  }

  put(kind, doc) {
    if (!doc.id) throw new Error(`A ${kind} record needs an id`);
    this.changed.set(`${kind}::${doc.id}`, { kind, id: doc.id, doc: structuredClone(doc) });
    return doc;
  }

  remove(kind, id) { this.changed.set(`${kind}::${id}`, { kind, id, doc: null }); }

  next(counter) {
    const value = (this.get('counters', counter)?.value || 0) + 1;
    this.put('counters', { id: counter, value });
    return value;
  }

  writes() { return [...this.changed.values()]; }
}
