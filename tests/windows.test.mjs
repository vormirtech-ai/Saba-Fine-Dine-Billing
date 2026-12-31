import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { suite, test, equal, deepEqual, ok } from './kit.mjs';
import { filesIn, makeShortcut, pngToIco, unblock } from '../tools/windows.mjs';

suite('starting on Windows');

test('the shortcut icon is a real icon file around the PNG', () => {
  const png = readFileSync(new URL('../app/assets/saba-icon.png', import.meta.url));
  const ico = pngToIco(png);
  deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)], [0, 1, 1]);
  deepEqual([ico[6], ico[7]], [192, 192]);
  equal(ico.readUInt32LE(14), png.length);
  equal(ico.subarray(ico.readUInt32LE(18)).equals(png), true);
});

test('downloaded files lose their internet mark, and records are left alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'saba-win-'));
  try {
    mkdirSync(join(dir, 'server'));
    mkdirSync(join(dir, 'data'));
    writeFileSync(join(dir, 'start.bat'), '@echo off');
    writeFileSync(join(dir, 'server', 'main.js'), '//');
    writeFileSync(join(dir, 'data', 'saba.db'), 'records');
    deepEqual(filesIn(dir).map((file) => file.slice(dir.length + 1).replace(/\\/g, '/')).sort(),
      ['server/main.js', 'start.bat']);
    // Only Windows (NTFS) keeps the mark, in a stream beside the file.
    if (process.platform !== 'win32') return;
    for (const file of ['start.bat', join('server', 'main.js')]) {
      writeFileSync(join(dir, `${file}:Zone.Identifier`), '[ZoneTransfer]\r\nZoneId=3\r\n');
      ok(existsSync(join(dir, `${file}:Zone.Identifier`)), 'the test could not mark the file');
    }
    equal(unblock(dir), 2);
    equal(existsSync(join(dir, 'start.bat:Zone.Identifier')), false);
    equal(readFileSync(join(dir, 'start.bat'), 'utf8'), '@echo off');
    equal(unblock(dir), 0);

    const link = join(dir, 'Saba.lnk');
    const icon = join(dir, 'saba.ico');
    writeFileSync(icon, pngToIco(readFileSync(new URL('../app/assets/saba-icon.png', import.meta.url))));
    makeShortcut({ link, dir, icon });
    ok(existsSync(link), 'no shortcut was made');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
