/**
 * The server till: sessions, saving and telling every screen that something
 * changed. All the rules live in app/src/shared.
 */
import { createServer } from 'node:http';
import { createReadStream, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { extname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP, allowed } from '../app/src/shared/config.js';
import { createTill } from '../app/src/shared/till.js';
import { createCloud } from '../app/src/shared/sync.js';
import { settingsOf } from '../app/src/shared/orders.js';
import { refuse } from '../app/src/shared/unit.js';
import { crypto, uid, randomPin } from './crypto.js';
import { openStore } from './store.js';
import { createPrinters } from './printer.js';

const ROOT = fileURLToPath(new URL('../app/', import.meta.url));
const COOKIE = 'saba_session';
const BACKUPS_KEPT = 30;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json', '.sql': 'text/plain; charset=utf-8',
};
const HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-cache',
};

/**
 * A web page elsewhere can point its own domain name at this computer and then
 * talk to the till. Only names used on a local network are answered, plus any
 * listed in SABA_HOSTS.
 */
function knownHost(header, extra) {
  const name = String(header || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  return Boolean(name) && (isIP(name) !== 0 || !name.includes('.') || name.endsWith('.local') || extra.includes(name));
}

async function readJson(req, limit) {
  if (!/^application\/json\b/.test(req.headers['content-type'] || '')) {
    refuse('That request was not understood.', { status: 415 });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) refuse('That file is too large.', { status: 413 });
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* refused below */ }
  return refuse('That request was not understood.', { status: 400 });
}

function sendJson(res, status, body, headers = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    ...HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'content-length': Buffer.byteLength(data), ...headers,
  });
  res.end(data);
}

function serveFile(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: { message: 'Not allowed' } });
  if (pathname === '/src/mode.js') {
    // This one line is how the app knows there is a server. It never guesses:
    // a guess made during a network fault would start a second, empty till.
    res.writeHead(200, { ...HEADERS, 'content-type': TYPES['.js'] });
    return res.end("export const MODE = 'server';\n");
  }
  const file = resolve(ROOT, `.${pathname === '/' ? '/index.html' : pathname}`);
  const inside = relative(ROOT, file);
  let info = null;
  if (!inside.startsWith('..') && !isAbsolute(inside) && TYPES[extname(file)]) {
    try { info = statSync(file); } catch { /* not found */ }
  }
  if (!info?.isFile()) {
    res.writeHead(404, { ...HEADERS, 'content-type': 'text/plain' });
    return res.end('Not found');
  }
  res.writeHead(200, { ...HEADERS, 'content-type': TYPES[extname(file)], 'content-length': info.size });
  if (req.method === 'HEAD') return res.end();
  return createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

export async function start({
  port = Number(process.env.PORT || 8080),
  host = process.env.SABA_HOST || '0.0.0.0',
  dataDir = process.env.SABA_DATA || fileURLToPath(new URL('../data/', import.meta.url)),
  hosts = (process.env.SABA_HOSTS || '').toLowerCase().split(',').map((h) => h.trim()).filter(Boolean),
  menu = process.env.SABA_MENU || 'restaurant',
  log = console.log,
  fetch,
} = {}) {
  const store = openStore(dataDir);
  const till = await createTill({ store, crypto, uid, host: 'server' });
  const cloud = createCloud({ till, fetch });
  const printers = createPrinters({ log });
  const screens = new Set();

  let firstPin = null;
  if (!till.installed()) {
    const { records } = till.internal;
    if ([...records.kinds.values()].some((kind) => kind.size)) {
      store.close();
      throw new Error('This database is damaged: it has records but no identity. Restore a backup.');
    }
    for (;;) {
      firstPin = randomPin();
      try { await till.install({ pin: firstPin, menu }); break; } catch (error) {
        if (!/guess/.test(error.message)) throw error;
      }
    }
  }

  const settings = () => settingsOf(till.internal.unit());

  /** A dated copy of everything except PINs. */
  async function writeBackup(label) {
    const dir = join(dataDir, 'backups');
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = join(dir, `saba-${stamp}-${label}.json`);
    writeFileSync(file, JSON.stringify(await till.backup()), { flag: 'wx' });
    const daily = readdirSync(dir).filter((name) => name.endsWith('-daily.json')).sort();
    for (const old of daily.slice(0, -BACKUPS_KEPT)) rmSync(join(dir, old));
    return file;
  }
  const dailyBackup = () => writeBackup('daily').catch((error) => log(`Backup failed: ${error.message}`));
  await dailyBackup();
  const backupTimer = setInterval(dailyBackup, 86_400_000);
  backupTimer.unref();

  const tell = (event, data) => {
    for (const res of screens) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  till.onChange((revision) => tell('change', { revision }));
  cloud.onStatus(() => tell('cloud', {}));
  till.onPrint((jobs) => printers.print(jobs, (id) => till.internal.records.get('orders', id), settings()));
  const heartbeat = setInterval(() => { for (const res of screens) res.write(': still here\n\n'); }, 20_000);
  heartbeat.unref();
  cloud.start();

  /* ------------------------------------------------------------ routes --- */

  const tokenOf = (req) => new RegExp(`(?:^|; )${COOKIE}=([\\w-]+)`).exec(req.headers.cookie || '')?.[1];
  const cookie = (value, age) => `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}`;

  // needs: null = anyone on the network, 'any' = signed in, otherwise an ability.
  const routes = {
    'GET /api/health': { needs: null, run: () => ({ app: APP.id, version: APP.version }) },
    'GET /api/staff': { needs: null, run: async () => ({ staff: await till.staff() }) },
    'POST /api/login': {
      needs: null,
      async run({ body, req, res }) {
        const { token, user } = await till.login({ ...body, address: req.socket.remoteAddress });
        res.setHeader('set-cookie', cookie(token, 57_600));
        return { user };
      },
    },
    'POST /api/logout': {
      needs: null,
      async run({ req, res }) {
        await till.logout(tokenOf(req));
        res.setHeader('set-cookie', cookie('', 0));
        return {};
      },
    },
    'GET /api/me': { needs: 'any', run: ({ user }) => ({ user }) },
    'GET /api/status': {
      needs: 'any',
      run: async () => {
        const { printers: list } = settings();
        return {
          cloud: await cloud.status(),
          problems: printers.problems(),
          prints: { BILL: list.some((p) => p.role === 'BILL'), KOT: list.some((p) => p.role === 'KOT') },
        };
      },
    },
    'POST /api/pin': { needs: 'setup', run: async ({ user, body }) => { await till.setPin({ ...body, user }); return {}; } },
    'GET /api/backup': { needs: 'setup', run: () => till.backup() },
    'POST /api/restore': {
      needs: 'setup',
      limit: 500_000_000,
      async run({ body }) {
        const safety = await writeBackup('before-restore');
        await till.restore(body);
        log(`Backup restored. A copy of the earlier records is in ${safety}`);
        return {};
      },
    },
    'POST /api/cloud/test': { needs: 'setup', run: async ({ body }) => { const { key, ...rest } = await cloud.test(body); return rest; } },
    'POST /api/cloud/connect': {
      needs: 'setup',
      async run({ body }) {
        if (body.join) await writeBackup('before-sharing');
        return cloud.connect(body);
      },
    },
    'POST /api/cloud/disconnect': { needs: 'setup', run: async () => { await cloud.disconnect(); return {}; } },
    'POST /api/cloud/sync': { needs: 'bill|setup', run: async () => { await cloud.syncNow(); return cloud.status(); } },
    'GET /api/cloud/pairing': { needs: 'setup', run: () => ({ pairing: cloud.pairing() }) },
  };

  async function handle(req, res) {
    if (!knownHost(req.headers.host, hosts)) refuse('This address is not set up for the till.', { status: 421 });
    const { pathname } = new URL(req.url, 'http://till');
    if (!pathname.startsWith('/api/')) return serveFile(req, res, decodeURIComponent(pathname));

    if (req.method !== 'GET') {
      const { origin } = req.headers;
      if (origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) {
        refuse('That request came from another website.', { status: 403 });
      }
    }
    const user = await till.userFor(tokenOf(req));
    const signedIn = () => user || refuse('Please sign in.', { code: 'SIGN_IN', status: 401 });

    if (req.method === 'GET' && pathname === '/api/live') {
      signedIn();
      res.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(`retry: 2000\nevent: change\ndata: ${JSON.stringify({ revision: till.revision() })}\n\n`);
      screens.add(res);
      res.on('close', () => screens.delete(res));
      res.on('error', () => screens.delete(res));
      return undefined;
    }

    const action = /^\/api\/(command|query)\/(\w{1,40})$/.exec(pathname);
    if (action && req.method === 'POST') {
      signedIn();
      const { args, opId } = await readJson(req, 4_000_000);
      const result = action[1] === 'command'
        ? await till.execute(action[2], args, { user, opId })
        : await till.query(action[2], args, { user });
      return sendJson(res, 200, { result });
    }

    const route = Object.hasOwn(routes, `${req.method} ${pathname}`) && routes[`${req.method} ${pathname}`];
    if (!route) return refuse('There is nothing at that address.', { status: 404 });
    if (route.needs) {
      signedIn();
      if (!allowed(user, route.needs)) refuse('Only the Admin can do that.', { code: 'FORBIDDEN', status: 403 });
    }
    const body = req.method === 'POST' ? await readJson(req, route.limit || 100_000) : {};
    return sendJson(res, 200, { result: await route.run({ req, res, user, body }) });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      const known = error.name === 'Error' && error.code && error.status;
      if (!known) log(`Request failed: ${error.stack || error}`);
      if (res.headersSent) { res.destroy(); return; }
      const { message, code, status, ability, needsReason } = known ? error : {
        message: 'The till could not do that. Nothing was saved. Please try again.', code: 'ERROR', status: 500,
      };
      // Stop reading the rest of an upload that has already been refused.
      sendJson(res, status, { error: { message, code, ability, needsReason } }, req.complete ? {} : { connection: 'close' });
    });
  });

  try {
    await new Promise((done, fail) => {
      server.once('error', fail);
      server.listen(port, host, done);
    });
  } catch (error) {
    cloud.stop();
    clearInterval(heartbeat);
    clearInterval(backupTimer);
    store.close();
    throw error;
  }

  return {
    port: server.address().port,
    firstPin,
    till,
    cloud,
    printers,
    /** Quiet screens hold connections open, so close them instead of waiting them out. */
    async stop() {
      cloud.stop();
      clearInterval(heartbeat);
      clearInterval(backupTimer);
      for (const res of screens) res.end();
      const closed = new Promise((done) => { server.close(done); });
      server.closeIdleConnections();
      const force = setTimeout(() => server.closeAllConnections(), 1500);
      await closed;
      clearTimeout(force);
      await till.internal.exclusive(async () => {});
      store.close();
    },
  };
}
