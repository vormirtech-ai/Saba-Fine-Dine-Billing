/**
 * A small stand-in for Supabase: rows in memory, the parts of PostgREST that
 * Saba uses, and a clock of its own. It does not check the setup SQL.
 * Run it directly to try sharing by hand: node tests/mock-postgrest.mjs 54321
 */
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

export async function startMock({ port, key = 'anon-test-key' }) {
  const rows = new Map();
  const state = { rows, counter: 0, down: false, frozen: null, requests: 0, refuseWrites: false };
  let last = Date.now() * 1000;

  // Microseconds, always moving forward, like clock_timestamp().
  function stamp() {
    if (state.frozen) return state.frozen;
    last = Math.max(last + 1, Date.now() * 1000);
    const micros = String(last % 1000).padStart(3, '0');
    return new Date(Math.floor(last / 1000)).toISOString().replace('Z', `${micros}+00:00`);
  }

  // Sorts keys, as Postgres jsonb reorders them.
  const jsonb = (value) => {
    if (Array.isArray(value)) return value.map(jsonb);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort((a, b) => a.length - b.length || (a < b ? -1 : 1))
      .map((name) => [name, jsonb(value[name])]));
  };

  function put(row) {
    rows.set(`${row.kind}::${row.ref}`, {
      kind: row.kind, ref: row.ref, payload: jsonb(row.payload), deleted: Boolean(row.deleted), updated_at: stamp(),
    });
  }
  state.put = put;

  // Compares to the microsecond; Date.parse alone would drop the last three digits.
  const micros = (text) => Date.parse(text) * 1000
    + Number((/\.\d{3}(\d{1,3})/.exec(text)?.[1] || '0').padEnd(3, '0'));

  function select(params) {
    let found = [...rows.values()];
    for (const [name, value] of params) {
      if (['select', 'order', 'limit', 'offset'].includes(name)) continue;
      const [, op, wanted] = /^(eq|gt|in)\.(.*)$/s.exec(value);
      if (op === 'in') {
        const list = [...wanted.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(.)/g, '$1'));
        found = found.filter((row) => list.includes(row[name]));
      } else if (name === 'updated_at') {
        found = found.filter((row) => (op === 'gt'
          ? micros(row[name]) > micros(wanted) : micros(row[name]) === micros(wanted)));
      } else found = found.filter((row) => row[name] === wanted);
    }
    found.sort((a, b) => micros(a.updated_at) - micros(b.updated_at)
      || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) || (a.ref < b.ref ? -1 : 1));
    const offset = Number(params.get('offset') || 0);
    // Supabase never returns more than 1,000 rows, whatever is asked for.
    return found.slice(offset, offset + Math.min(1000, Number(params.get('limit') || 1000)));
  }

  const server = createServer(async (req, res) => {
    state.requests += 1;
    if (state.down) { req.destroy(); return; }
    const send = (status, body) => {
      res.writeHead(status, {
        'content-type': 'application/json', 'access-control-allow-origin': '*',
        'access-control-allow-headers': '*', 'access-control-allow-methods': '*',
      });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    if (req.method === 'OPTIONS') { send(200); return; }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url, 'http://mock');
    if (req.headers.apikey !== key) { send(401, { message: 'Invalid API key' }); return; }
    if (url.pathname === '/rest/v1/rpc/saba_next_no') {
      const { p_count: count, p_floor: floor } = JSON.parse(raw);
      state.counter = Math.max(state.counter, floor) + count;
      send(200, count ? state.counter - count + 1 : state.counter);
    } else if (url.pathname === '/rest/v1/saba_sync' && req.method === 'GET') {
      send(200, select(url.searchParams));
    } else if (url.pathname === '/rest/v1/saba_sync' && req.method === 'POST') {
      if (state.refuseWrites) { send(500, { message: 'unavailable' }); return; }
      for (const row of JSON.parse(raw)) put(row);
      send(201);
    } else send(404, { code: 'PGRST205', message: 'Could not find the table' });
  });
  await new Promise((done) => { server.listen(port, '127.0.0.1', done); });
  return {
    ...state,
    state,
    url: `http://127.0.0.1:${port}`,
    key,
    stop: () => new Promise((done) => { server.close(done); server.closeAllConnections(); }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mock = await startMock({ port: Number(process.argv[2] || 54321) });
  console.log(`Mock database at ${mock.url} with key ${mock.key}`);
}
