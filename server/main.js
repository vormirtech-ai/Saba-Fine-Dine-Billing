/**
 * `npm start`. Signal handlers live here, not in start(), so tests can run
 * many servers in one process.
 */
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';
import { start } from './app.js';

async function main() {
  const server = await start();
  console.log(`Saba is listening on port ${server.port}`);
  console.log(`  On this computer:  http://localhost:${server.port}`);
  for (const address of Object.values(networkInterfaces()).flat()) {
    if (address.family === 'IPv4' && !address.internal) {
      console.log(`  On other screens:  http://${address.address}:${server.port}`);
    }
  }
  if (server.firstPin) {
    console.log(`\n  Your Admin PIN is ${server.firstPin}. Write it down: it is not shown again.\n`);
  }
  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
      if (stopping) return;
      stopping = true;
      await server.stop();
      process.exit(0);
    });
  }
}

// pathToFileURL, because gluing "file://" onto a Windows path never matches:
// the till would start nothing and exit 0 without a word.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.code === 'EADDRINUSE'
      ? 'Saba could not start: that port is already in use. Is it already running?'
      : `Saba could not start: ${error.message}`);
    process.exit(1);
  });
}
