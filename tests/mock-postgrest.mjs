/**
 * A small stand-in for Supabase: rows in memory, the parts of PostgREST that
 * Saba uses, and a clock of its own. It does not check the setup SQL.
 * With `auth`, it also signs people in, and behaves as the setup SQL's rules
 * say: only active staff reach the records, only the Admin manages staff.
 * Run it directly to try sharing by hand: node tests/mock-postgrest.mjs 54321
 */
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

export async function startMock({ port, key = 'anon-test-key', auth = false }) {
  const rows = new Map();
  const state = {
    rows, counter: 0, down: false, frozen: null, requests: 0, refuseWrites: false,
    // For `auth`: people by email, their tokens, and saba_staff rows by user id.
    people: new Map(), tokens: new Map(), refreshes: new Map(), staff: new Map(), code: 'C0DE1234', expiresIn: 3600,
  };
  let made = 0;
  const session = (userId) => {
    made += 1;
    const access = `access-${made}`;
    const refresh = `refresh-${made}`;
    state.tokens.set(access, userId);
    state.refreshes.set(refresh, userId);
    return { access_token: access, refresh_token: refresh, expires_in: state.expiresIn, user: { id: userId, identities: [{}] } };
  };
  const caller = (req) => state.tokens.get(String(req.headers.authorization || '').replace(/^Bearer /, ''));
  const roleOf = (userId) => { const row = state.staff.get(userId); return row?.active ? row.role : null; };
  const keepsAdmin = (userId, next) => [...state.staff.values()]
    .some((row) => row.role === 'owner' && row.active && row.user_id !== userId) || (next.role === 'owner' && next.active);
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
    const key = `${row.kind}::${row.ref}`;
    const old = rows.get(key);
    let payload = jsonb(row.payload);
    // As saba_touch: an order copy no newer than the saved one is turned away.
    if (auth && old && row.kind === 'orders' && !old.deleted && !row.deleted
      && (Number(payload.rev) || 0) <= (Number(old.payload.rev) || 0)) payload = old.payload;
    rows.set(key, {
      kind: row.kind, ref: row.ref, payload, deleted: Boolean(row.deleted), updated_at: stamp(),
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
    if (auth && handleAuth(req, url, raw ? JSON.parse(raw) : null, send)) return;
    if (url.pathname === '/rest/v1/rpc/saba_next_no' || url.pathname === '/rest/v1/rpc/saba_next_no_for_staff') {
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
  /** Returns true once it has answered. */
  function handleAuth(req, url, body, send) {
    const path = url.pathname;
    const me = caller(req);
    const role = me && roleOf(me);
    const params = url.searchParams;
    if (path === '/auth/v1/signup') {
      const email = String(body.email).toLowerCase();
      if (state.people.has(email)) { send(200, { id: 'fake', identities: [] }); return true; }
      if (String(body.password).length < 6) { send(422, { msg: 'Password should be at least 6 characters.' }); return true; }
      const id = `00000000-0000-0000-0000-${String(state.people.size + 1).padStart(12, '0')}`;
      state.people.set(email, { id, password: body.password, email });
      send(200, session(id));
      return true;
    }
    if (path === '/auth/v1/token' && params.get('grant_type') === 'password') {
      const person = state.people.get(String(body.email).toLowerCase());
      if (!person || person.password !== body.password) { send(400, { error_description: 'Invalid login credentials' }); return true; }
      send(200, session(person.id));
      return true;
    }
    if (path === '/auth/v1/token' && params.get('grant_type') === 'refresh_token') {
      const userId = state.refreshes.get(body.refresh_token);
      state.refreshes.delete(body.refresh_token); // used once, as in Supabase
      if (!userId) { send(400, { error_description: 'Invalid Refresh Token' }); return true; }
      send(200, session(userId));
      return true;
    }
    if (!path.startsWith('/rest/v1/')) return false;
    if (path === '/rest/v1/rpc/saba_is_started') { send(200, state.staff.size > 0); return true; }
    if (path === '/rest/v1/rpc/saba_next_no') { send(404, { code: 'PGRST202', message: 'not allowed' }); return true; }
    if (!me) { send(401, { message: 'JWT expired or missing' }); return true; }
    if (path === '/rest/v1/rpc/saba_start') {
      if (String(body.p_code).toUpperCase() !== state.code) { send(400, { message: 'the setup code is not right' }); return true; }
      if (state.staff.size) { send(400, { message: 'this restaurant is already set up' }); return true; }
      state.staff.set(me, { user_id: me, login: body.p_login, saba_id: 'usr-owner', name: body.p_name, role: 'owner', active: true });
      send(200, null);
      return true;
    }
    if (path === '/rest/v1/rpc/saba_set_password') {
      if (role !== 'owner') { send(400, { message: 'only the Admin can do that' }); return true; }
      const person = [...state.people.values()].find((p) => p.id === body.p_user);
      person.password = body.p_password;
      send(200, null);
      return true;
    }
    if (path === '/rest/v1/rpc/saba_next_no_for_staff') {
      if (!role) { send(400, { message: 'sign in first' }); return true; }
      return false; // counted like saba_next_no below
    }
    if (path === '/rest/v1/saba_staff') {
      const wanted = params.get('user_id')?.replace(/^eq\./, '');
      if (req.method === 'GET') {
        const all = [...state.staff.values()].filter((row) => (role === 'owner' || row.user_id === me) && (!wanted || row.user_id === wanted));
        send(200, all);
      } else if (role !== 'owner' || (req.method === 'POST' && body.saba_id === 'usr-owner')) {
        send(req.method === 'POST' ? 403 : 200, req.method === 'POST' ? { code: '42501', message: 'row-level security' } : []);
      } else if (req.method === 'POST') {
        state.staff.set(body.user_id, { active: true, ...body });
        send(201, [state.staff.get(body.user_id)]);
      } else if (req.method === 'PATCH') {
        const row = state.staff.get(wanted);
        const next = { ...row, ...body };
        if (row.role === 'owner' && !keepsAdmin(wanted, next)) { send(400, { message: 'at least one active Admin is needed' }); return true; }
        state.staff.set(wanted, next);
        send(200, [next]);
      }
      return true;
    }
    if (path === '/rest/v1/saba_sync' && !role) {
      if (req.method === 'GET') send(200, []);
      else send(403, { code: '42501', message: 'new row violates row-level security policy' });
      return true;
    }
    return false;
  }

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
