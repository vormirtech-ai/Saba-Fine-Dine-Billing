/**
 * ESC/POS thermal printing over the network or to a printer device.
 *
 * Invariant: nothing here is awaited by an order and nothing here rejects. A
 * printer that is off, jammed or unplugged costs one log line per outage.
 */
import { connect } from 'node:net';
import { open } from 'node:fs/promises';
import { billRows, kotRows } from '../app/src/shared/receipt.js';
import { LOGO } from './logo.js';

const ESC = '\x1b';
const GS = '\x1d';
const TIMEOUT = 8000;

/** Thermal printers speak ASCII. Accents are folded and the rest becomes "?". */
export function fold(value) {
  return String(value)
    .replace(/₹/g, 'Rs.').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    // Control characters in a dish name must never reach the printer as commands.
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/[^\x20-\x7e]+/g, '?');
}

/** Break at spaces where possible; a word longer than the paper is cut. */
export function wrap(value, width) {
  const out = [];
  let line = '';
  const indent = /^ */.exec(value)[0].slice(0, Math.max(0, width - 8));
  for (let word of value.trim().split(/ +/)) {
    const room = width - indent.length;
    while (word.length > room) {
      if (line) { out.push(indent + line); line = ''; }
      out.push(indent + word.slice(0, room));
      word = word.slice(room);
    }
    if (!word) continue;
    if (line && line.length + 1 + word.length > room) { out.push(indent + line); line = word; }
    else line = line ? `${line} ${word}` : word;
  }
  if (line || !out.length) out.push(indent + line);
  return out;
}

/** Plain lines of text, none wider than the paper. */
export function layout(row, width) {
  if (row.rule) return ['-'.repeat(width)];
  // Double-width letters take two columns each.
  const columns = row.big ? Math.floor(width / 2) : width;
  if (row.right === undefined) return wrap(fold(row.text), columns);
  const right = fold(row.right).slice(0, columns);
  const left = wrap(fold(row.left), Math.max(1, columns - right.length - (right ? 1 : 0)));
  return [
    ...left.slice(0, -1),
    left.at(-1) + ' '.repeat(Math.max(0, columns - left.at(-1).length - right.length)) + right,
  ];
}

/** GS v 0: a black-and-white picture, centred. */
function picture({ width, height, bits }) {
  const across = width / 8;
  return `${ESC}a\x01${GS}v0\x00${String.fromCharCode(across % 256, across >> 8, height % 256, height >> 8)}${bits.toString('latin1')}\n`;
}

export function encode(rows, width) {
  let out = `${ESC}@`;
  for (const row of rows) {
    if (row.logo) { out += picture(LOGO); continue; }
    out += `${ESC}a${row.center ? '\x01' : '\x00'}`;
    out += `${ESC}E${row.bold || row.big ? '\x01' : '\x00'}`;
    out += `${GS}!${row.big ? '\x11' : '\x00'}`;
    out += `${layout(row, width).join('\n')}\n`;
  }
  return Buffer.from(`${out}${GS}!\x00\n\n\n\n${GS}V\x00`, 'latin1');
}

/** Only a network printer or a printer device, so a setting cannot overwrite a file. */
export function parseTarget(target) {
  const net = /^tcp:\/\/([\w.-]+):(\d{1,5})$/.exec(target);
  if (net && Number(net[2]) > 0 && Number(net[2]) < 65536) return { host: net[1], port: Number(net[2]) };
  if (/^\/dev\/(usb\/)?lp\d+$/.test(target) || /^\\\\[\w.-]+\\[\w $.-]+$/.test(target)) return { path: target };
  return null;
}

function sendTcp({ host, port }, data) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    const fail = (error) => { socket.destroy(); reject(error); };
    socket.setTimeout(TIMEOUT, () => fail(new Error('the printer did not answer')));
    socket.once('error', fail);
    socket.once('connect', () => socket.end(data));
    socket.once('close', (hadError) => { if (!hadError) resolve(); });
    socket.resume();
  });
}

async function sendDevice({ path }, data) {
  const file = await open(path, 'r+').catch(() => open(path, 'w'));
  try { await file.writeFile(data); } finally { await file.close(); }
}

export function createPrinters({ log = console.error } = {}) {
  const lines = new Map();
  const down = new Map();

  function send(printer, data) {
    const before = lines.get(printer.target) || Promise.resolve();
    const job = before.then(async () => {
      try {
        const target = parseTarget(printer.target);
        if (!target) throw new Error('its address should look like tcp://192.168.1.50:9100');
        await (target.host ? sendTcp(target, data) : sendDevice(target, data));
        if (down.delete(printer.name)) log(`Printer ${printer.name} is working again`);
      } catch (error) {
        if (!down.has(printer.name)) log(`Printer ${printer.name} is not working: ${error.message}`);
        down.set(printer.name, error.message);
      }
    });
    lines.set(printer.target, job);
    return job;
  }

  return {
    /** Starts printing and returns straight away. */
    print(jobs, getOrder, settings) {
      for (const job of jobs) {
        const order = getOrder(job.orderId);
        if (!order) continue;
        for (const printer of settings.printers.filter((p) => p.role === job.type)) {
          const kot = order.kots.find((k) => k.id === job.kotId);
          if (job.type === 'KOT' && !kot) continue;
          const rows = job.type === 'KOT'
            ? kotRows(order, kot, settings, { groupIds: printer.groupIds })
            : billRows(order, settings, { language: 'en' }); // the printer has no Hindi letters
          if (rows.length) send(printer, encode(rows, printer.width));
        }
      }
    },
    problems: () => [...down].map(([name, message]) => `Printer ${name} is not working: ${message}`),
    idle: () => Promise.all(lines.values()),
  };
}
