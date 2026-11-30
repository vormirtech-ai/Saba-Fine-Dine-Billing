/** Every report uses this one screen. */
import { STORAGE } from '../shared/config.js';
import { qtyText, rupees } from '../shared/money.js';
import { REPORT_NAMES } from '../shared/reports.js';
import { toCsv } from '../core/csv.js';
import { app, ask, download, printNode } from '../core/app.js';
import { h, fill, button, dataTable, dialog, emptyState, formDialog, page, toast } from '../core/ui.js';

const show = (type, value) => ({ money: rupees, qty: qtyText }[type]?.(value || 0) ?? String(value ?? 0));
// Numbers, not text, so a spreadsheet can add them up.
const exported = (type, value) => ({ money: (value || 0) / 100, qty: (value || 0) / 1000 }[type] ?? value ?? 0);

export function reportView(root, { parts }) {
  const name = Object.hasOwn(REPORT_NAMES, parts[1] || '') ? parts[1] : 'sales';
  const key = `${STORAGE}.report.${name}`;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(key)) || {}; } catch { /* use the defaults */ }
  let hidden = new Set(Array.isArray(saved.hidden) ? saved.hidden : []);
  let paper = saved.paper === 'A4' ? 'A4' : 'roll';
  let range = { from: app.snap.today, to: app.snap.today };
  let report = null;
  const body = page(root, REPORT_NAMES[name]);

  const columns = () => report.columns.filter((column, i) => i === 0 || !hidden.has(column.key));
  const title = () => `${report.title} - ${range.from}${range.to === range.from ? '' : ` to ${range.to}`}`;

  const table = () => dataTable(columns().map((column, i) => ({
    label: column.type === 'money' ? `${column.label} (₹)` : column.label,
    right: Boolean(column.type),
    get: (row) => (column.type ? show(column.type, row[column.key]) : row[column.key]),
    total: i > 0 && column.type ? (total) => show(column.type, total[column.key]) : undefined,
  })), report.rows, { total: report.total });

  async function load() {
    const found = await ask('report', { name, ...range });
    if (!body.isConnected) return;
    if (found) report = found;
    draw();
  }

  async function search() {
    const answer = await formDialog('Search', [
      { key: 'from', label: 'From', type: 'date', required: true },
      { key: 'to', label: 'To', type: 'date', required: true },
    ], range, { size: 'small', yes: 'Search' });
    if (answer) { range = answer; load(); }
  }

  async function chooseColumns() {
    const next = new Set(hidden);
    const done = await dialog('Columns', (close) => ({
      body: h('div.choices', report.columns.slice(1).map((column) => h('label', h('input', {
        type: 'checkbox', checked: !next.has(column.key),
        onchange: (event) => (event.target.checked ? next.delete(column.key) : next.add(column.key)),
      }), column.label))),
      actions: [button('Cancel', () => close(), 'line'), button('Save', () => close(true))],
    }), { size: 'small' });
    if (done) { hidden = next; draw(); }
  }

  async function configurePrint() {
    const answer = await formDialog('Print Configuration', [
      { key: 'paper', label: 'Paper', type: 'select', required: true, options: [{ id: 'roll', name: 'Receipt roll' }, { id: 'A4', name: 'A4 page' }] },
    ], { paper }, { size: 'small' });
    if (answer) paper = answer.paper;
  }

  function exportFile() {
    const shown = columns();
    const line = (row, first) => shown.map((column, i) =>
      (i === 0 && first) || (column.type ? exported(column.type, row[column.key]) : (first ? '' : row[column.key])));
    download(`saba-${name}-${range.from}-to-${range.to}.csv`, toCsv([
      shown.map((column) => column.label), line(report.total, 'Total'), ...report.rows.map((row) => line(row)),
    ]), 'text/csv;charset=utf-8');
  }

  function print() {
    printNode(h('div', { class: paper === 'A4' ? null : 'slip' }, h('h2', title()), table()));
  }

  function draw() {
    if (!report) { fill(body, emptyState('This report could not be loaded.')); return; }
    fill(body,
      h('div.row', button('Search', search, 'line'), button('Print Configuration', configurePrint, 'line')),
      h('div.row',
        button('Columns', chooseColumns),
        button('Save Preference', () => {
          localStorage.setItem(key, JSON.stringify({ hidden: [...hidden], paper }));
          toast('Saved on this device');
        }, 'line'),
        h('span.grow'),
        button('Export Excel', exportFile, 'line'),
        button('Print', print, 'line')),
      h('b', title()),
      table());
  }

  load();
  return undefined;
}
