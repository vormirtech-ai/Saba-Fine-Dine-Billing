/**
 * `npm run windows`: run once on a Windows till computer, from the Saba folder.
 *
 * Windows' Smart App Control blocks scripts such as start.bat when they came
 * from the internet, even inside a ZIP. Nothing can talk it out of that, and
 * nothing should. So this does two things instead:
 *
 *  1. Takes the "downloaded from the internet" mark (the Zone.Identifier
 *     stream) off Saba's own files, the same as ticking Unblock in Properties.
 *  2. Puts a Saba shortcut on the Desktop that starts Node.js itself, which is
 *     signed, so no downloaded script is ever run. With --startup it also adds
 *     one to the Startup folder, so Saba starts when Windows signs in.
 */
import { readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SKIP = new Set(['.git', 'node_modules', 'data']);

/** Every file under `dir`, leaving out records, git and installed packages. */
export function filesIn(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesIn(path));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

/** Removes the internet mark from each file. Returns how many had one. */
export function unblock(dir) {
  let marked = 0;
  for (const file of filesIn(dir)) {
    const mark = `${file}:Zone.Identifier`;
    if (!existsSync(mark)) continue;
    rmSync(mark, { force: true });
    marked += 1;
  }
  return marked;
}

/** A Windows icon file holding one PNG, which Windows Vista and later accept. */
export function pngToIco(png) {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const head = Buffer.alloc(22);
  head.writeUInt16LE(0, 0); // reserved
  head.writeUInt16LE(1, 2); // an icon
  head.writeUInt16LE(1, 4); // one picture
  head.writeUInt8(width >= 256 ? 0 : width, 6);
  head.writeUInt8(height >= 256 ? 0 : height, 7);
  head.writeUInt16LE(1, 10); // colour planes
  head.writeUInt16LE(32, 12); // bits per pixel
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(22, 18); // where the picture starts
  return Buffer.concat([head, png]);
}

/**
 * The PowerShell that saves one shortcut. Paths travel in environment
 * variables, never inside the script, so no folder name can break it.
 */
export const SHORTCUT_SCRIPT = [
  '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:SABA_LINK)',
  '$s.TargetPath = $env:ComSpec',
  // cmd /k keeps the window open, so the Admin PIN and any problem stay on screen.
  '$s.Arguments = \'/k title Saba && "\' + $env:SABA_NODE + \'" server\\main.js\'',
  '$s.WorkingDirectory = $env:SABA_DIR',
  '$s.IconLocation = $env:SABA_ICON',
  '$s.Description = "Saba Restaurant Suite"',
  '$s.Save()',
].join('; ');

export function makeShortcut({ link, node = process.execPath, dir = ROOT, icon }) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SHORTCUT_SCRIPT], {
    env: { ...process.env, SABA_LINK: link, SABA_NODE: node, SABA_DIR: dir, SABA_ICON: icon },
    encoding: 'utf8',
  });
  if (result.status !== 0 || !existsSync(link)) {
    throw new Error(`Windows did not make the shortcut ${link}: ${(result.stderr || result.error?.message || '').trim()}`);
  }
}

function folder(name) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `[Environment]::GetFolderPath('${name}')`], { encoding: 'utf8' });
  const path = result.stdout.trim();
  if (result.status !== 0 || !path) throw new Error(`Could not find the ${name} folder.`);
  return path;
}

function main() {
  if (process.platform !== 'win32') {
    console.log('This is only needed on Windows. Start Saba with: npm start');
    return;
  }
  const marked = unblock(ROOT);
  console.log(marked
    ? `Took the internet mark off ${marked} files.`
    : 'No files were marked as downloaded.');

  const dataDir = join(ROOT, 'data');
  mkdirSync(dataDir, { recursive: true });
  const icon = join(dataDir, 'saba.ico');
  writeFileSync(icon, pngToIco(readFileSync(join(ROOT, 'app', 'assets', 'saba-icon.png'))));

  const links = [join(folder('Desktop'), 'Saba.lnk')];
  if (process.argv.includes('--startup')) links.push(join(folder('Startup'), 'Saba.lnk'));
  for (const link of links) {
    makeShortcut({ link, icon });
    console.log(`Made ${link}`);
  }
  console.log('\nDouble-click Saba on the Desktop to start it. Keep its window open while you use Saba.');
  if (!process.argv.includes('--startup')) {
    console.log('To start Saba every time Windows signs in, run: npm run windows -- --startup');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch (error) {
    console.error(`Saba could not finish setting up Windows: ${error.message}`);
    process.exit(1);
  }
}
