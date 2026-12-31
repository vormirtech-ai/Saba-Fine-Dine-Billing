/** Dialogs, forms, tables and messages shared by every screen. */
import { h, fill, add } from './dom.js';
import { icon } from './icons.js';
import { parsePercent, parseQty, parseRupees, qtyText, rupees } from '../shared/money.js';

/* --------------------------------------------------------------- dialogs --- */

/**
 * Opens a dialog and resolves with whatever `close(value)` is given, or null
 * when dismissed. `build(close)` returns { body, actions }.
 */
export function dialog(title, build, { size = '', dismiss = true } = {}) {
  return new Promise((resolve) => {
    const node = h('dialog.dialog', { class: size, 'aria-label': title });
    let result = null;
    const close = (value = null) => { result = value; node.close(); };
    const { body, actions = [] } = build(close);
    node.append(h('div.dialog-box',
      h('header', h('h2', title), dismiss && h('button.plain', {
        type: 'button', title: 'Close', 'aria-label': 'Close', onclick: () => close(),
      }, icon('close', 20))),
      h('div.dialog-body', body),
      actions.length > 0 && h('footer', actions)));
    node.addEventListener('close', () => { node.remove(); resolve(result); });
    node.addEventListener('cancel', (event) => { if (!dismiss) event.preventDefault(); });
    document.body.append(node);
    node.showModal();
    const first = node.querySelector('[autofocus], .dialog-body input:not([type=checkbox]):not([type=radio]), .dialog-body textarea');
    (first || node.querySelector('footer button:last-child'))?.focus();
  });
}

export const button = (label, onclick, style = 'red', more = {}) =>
  h(`button.btn.${style}`, { type: 'button', onclick, ...more }, label);

export const alertBox = (message, title = 'Alert') => dialog(title, (close) => ({
  body: h('p', message),
  actions: [button('OK', () => close(true), 'line')],
}), { size: 'small' });

export const confirmBox = (message, { title = 'Confirm', yes = 'Yes', no = 'No' } = {}) =>
  dialog(title, (close) => ({
    body: h('p', message),
    actions: [button(no, () => close(false), 'line'), button(yes, () => close(true))],
  }), { size: 'small' });

let toastTimer;
export function toast(message) {
  document.querySelector('.toast')?.remove();
  clearTimeout(toastTimer);
  const node = h('div.toast', { role: 'status' }, message);
  document.body.append(node);
  toastTimer = setTimeout(() => node.remove(), 4000);
}

let busyCount = 0;
/** Covers the screen while something is saved, which also stops a second click. */
export async function busy(work) {
  busyCount += 1;
  let cover = document.querySelector('.busy');
  if (!cover) {
    cover = h('dialog.busy', { 'aria-label': 'Please wait' }, h('span.spinner'));
    cover.addEventListener('cancel', (event) => event.preventDefault());
    document.body.append(cover);
    cover.showModal();
  }
  try {
    return await work();
  } finally {
    busyCount -= 1;
    if (!busyCount) { cover.close(); cover.remove(); }
  }
}

/* ----------------------------------------------------------------- forms --- */

const asLocal = (at) => {
  if (!at) return '';
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

/** How each kind of field is shown and read. `read` returns undefined if it is wrong. */
const FIELDS = {
  money: {
    show: (v) => (v === undefined || v === null || v === '' ? '' : rupees(v)),
    read: (v) => (v.trim() === '' ? 0 : parseRupees(v) ?? undefined),
  },
  percent: {
    show: (v) => (v ? qtyText(v * 10) : ''),
    read: (v) => (v.trim() === '' ? 0 : parsePercent(v) ?? undefined),
  },
  qty: {
    show: (v) => (v ? qtyText(v) : ''),
    read: (v) => (v.trim() === '' ? 0 : parseQty(v) ?? undefined),
  },
  signedQty: {
    show: () => '',
    read: (v) => {
      const amount = parseQty(v.trim().replace(/^-/, ''));
      return amount === null ? undefined : (v.trim().startsWith('-') ? -amount : amount);
    },
  },
  number: {
    show: (v) => v ?? '',
    read: (v) => (v.trim() === '' ? 0 : (/^\d{1,9}$/.test(v.trim()) ? Number(v) : undefined)),
  },
  datetime: { show: asLocal, read: (v) => { const at = new Date(v).getTime(); return Number.isNaN(at) ? undefined : at; } },
  lines: { show: (v) => (v || []).join('\n'), read: (v) => v.split('\n').map((s) => s.trim()).filter(Boolean) },
  text: { show: (v) => v ?? '', read: (v) => v.trim() },
};
const readerFor = (type) => FIELDS[type] || FIELDS.text;
const NUMERIC = ['money', 'percent', 'qty', 'number'];

let ids = 0;

export function field(spec, value) {
  const { key, label, type = 'text', options = [], required, hint, placeholder } = spec;
  ids += 1;
  const id = `f${ids}`;
  const choices = options.map((option) => (typeof option === 'string' ? { id: option, name: option } : option));
  let input;
  let read;
  if (type === 'check') {
    input = h('input', { type: 'checkbox', id, checked: Boolean(value) });
    return {
      key, read: () => input.checked, input,
      node: h('div.field.check', input, h('label', { htmlFor: id }, label)),
    };
  }
  if (type === 'multi') {
    const picked = new Set(value || []);
    const node = h('fieldset.field', h('legend', label), h('div.choices', choices.map((option) => h('label',
      h('input', {
        type: 'checkbox', checked: picked.has(option.id),
        onchange: (event) => (event.target.checked ? picked.add(option.id) : picked.delete(option.id)),
      }), option.name))));
    return { key, node, read: () => [...picked] };
  }
  if (type === 'select') {
    input = h('select', { id }, !required && h('option', { value: '' }, placeholder || 'Choose…'),
      choices.map((option) => h('option', { value: option.id }, option.name)));
    input.value = value ?? (required ? choices[0]?.id : '') ?? '';
    read = () => input.value;
  } else {
    const reader = readerFor(type);
    input = type === 'textarea' || type === 'lines'
      ? h('textarea', { id, rows: type === 'lines' ? 5 : 3, placeholder })
      : h('input', {
        id, placeholder, autocomplete: 'off',
        type: { date: 'date', datetime: 'datetime-local', pin: 'password', password: 'password' }[type] || 'text',
        inputmode: type === 'pin' ? 'numeric' : (NUMERIC.includes(type) ? 'decimal' : null),
      });
    input.value = reader.show(value);
    read = () => reader.read(input.value);
  }
  return {
    key, read, input,
    node: h('div.field', h('label', { htmlFor: id }, label, required && h('span.star', ' *')), input, hint && h('small', hint)),
    empty: () => required && input.value.trim() === '',
  };
}

/**
 * Shows a form. `save(values)` returns true once saved, which closes it; if it
 * returns false the form stays open so nothing typed is lost.
 */
export function formDialog(title, specs, values = {}, { save = async () => true, yes = 'Save', no = 'Cancel', intro, size } = {}) {
  return dialog(title, (close) => {
    const fields = specs.map((spec) => field(spec, values[spec.key] ?? spec.value));
    const problem = h('p.problem', { role: 'alert' });
    async function submit(event) {
      event?.preventDefault();
      problem.textContent = '';
      const result = {};
      for (const [i, item] of fields.entries()) {
        const read = item.empty?.() ? undefined : item.read();
        if (read === undefined) {
          problem.textContent = item.empty?.() ? `Enter ${specs[i].label.toLowerCase()}.` : `Check ${specs[i].label.toLowerCase()}.`;
          item.input.focus();
          item.input.scrollIntoView({ block: 'center' });
          return;
        }
        result[item.key] = read;
      }
      if (await save(result)) close(result);
    }
    const form = h('form', { onsubmit: submit, novalidate: true },
      intro && h('p', intro), fields.map((item) => item.node), problem,
      h('button.hidden', { type: 'submit', tabindex: '-1', 'aria-hidden': 'true' }));
    return { body: form, actions: [button(no, () => close(), 'line'), button(yes, () => submit())] };
  }, { size });
}

/* ---------------------------------------------------------------- tables --- */

/** columns: [{ label, get(row) -> text or node, right }] */
export function dataTable(columns, rows, { empty = 'Records not available', total } = {}) {
  if (!rows.length) return emptyState(empty);
  const cell = (tag) => (column, content) => h(tag, { class: column.right ? 'right' : null }, content);
  return h('div.table-scroll', h('table',
    h('thead', h('tr', columns.map((column) => cell('th')(column, column.label)))),
    h('tbody',
      total && h('tr.total', columns.map((column, i) => cell('td')(column, i === 0 ? 'Total' : column.total?.(total) ?? ''))),
      rows.map((row) => h('tr', { class: row.rowClass }, columns.map((column) => cell('td')(column, column.get(row))))))));
}

export const emptyState = (message, detail) =>
  h('div.empty', h('p', message), detail && h('small', detail), icon('plate', 72));

export const tabs = (items, current, choose) => h('div.tabs', { role: 'tablist' }, items.map((item) => h('button', {
  type: 'button', role: 'tab', 'aria-selected': String(item.id === current), onclick: () => choose(item.id),
}, item.icon && icon(item.icon, 22), item.label, item.count !== undefined && h('b.count', String(item.count)))));

/** A page with a title, a Back button and a body that can be redrawn. */
export function page(root, title, actions = []) {
  const body = h('div.page-body');
  fill(root, h('section.page', h('header.page-head', h('h1', title), h('div.row', actions)), body));
  return body;
}

export { h, fill, add, icon };
