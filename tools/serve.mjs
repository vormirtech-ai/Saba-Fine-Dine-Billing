/**
 * `npm run browser`: serves the browser version of Saba on this computer.
 * Browsers will not run the app from a double-clicked file.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../app/', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.sql': 'text/plain; charset=utf-8',
};

export function serve(port) {
  const server = createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      const file = resolve(ROOT, `.${decodeURIComponent(pathname === '/' ? '/index.html' : pathname)}`);
      const inside = relative(ROOT, file);
      if (inside.startsWith('..') || isAbsolute(inside) || !TYPES[extname(file)]) throw new Error('not allowed');
      const data = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)], 'cache-control': 'no-cache' });
      res.end(data);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
    }
  });
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => done(server));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 8090);
  serve(port).then(
    () => console.log(`Saba (browser version) is at http://localhost:${port}`),
    (error) => { console.error(`Could not start: ${error.message}`); process.exit(1); },
  );
}
