/** Discounts, offers and splitting a bill. */
import { parsePercent, parseRupees, qtyText, rupees, sum } from '../shared/money.js';
import { lineName, liveLines } from '../shared/pricing.js';
import { app, act } from '../core/app.js';
import { h, fill, icon, alertBox, button, dialog, tabs, toast } from '../core/ui.js';

export function discountDialog({ shown, setDetail }) {
  const manual = shown.discounts.filter((d) => d.source === 'MANUAL');
  const automatic = shown.discounts.filter((d) => ['CUSTOMER', 'OFFER'].includes(d.source));
  const amountText = (d) => (d.mode === 'PCT' ? `${qtyText(d.value * 10)}%` : `₹${rupees(d.value)}`);
  let rows = manual.length
    ? manual.map((d) => ({ ...d, text: d.mode === 'PCT' ? qtyText(d.value * 10) : rupees(d.value) }))
    : [{ scope: 'ALL', mode: 'PCT', reason: '', text: '' }];

  return dialog('Applied Discount', (close) => {
    const list = h('div.field');
    const coupon = h('input', {
      placeholder: 'Enter coupon code', 'aria-label': 'Coupon Code', autocomplete: 'off',
      value: shown.discounts.find((d) => d.source === 'COUPON')?.code || '',
    });

    function draw() {
      fill(list, rows.map((row, i) => h('fieldset.field',
        h('select', { 'aria-label': 'Discount applies to', onchange: (e) => { row.scope = e.target.value; } },
          h('option', { value: 'ALL', selected: row.scope === 'ALL' }, 'All'),
          app.snap.menu.groups.map((g) => h('option', { value: g.id, selected: row.scope === g.id }, g.name))),
        h('input', { value: row.reason, placeholder: 'Reason', 'aria-label': 'Reason', oninput: (e) => { row.reason = e.target.value; } }),
        h('div.choices',
          [['PCT', 'Percentage'], ['FIXED', 'Fixed']].map(([id, label]) => h('label', h('input', {
            type: 'radio', name: `mode-${i}`, checked: row.mode === id, onchange: () => { row.mode = id; },
          }), label)),
          h('input', {
            value: row.text, inputmode: 'decimal', 'aria-label': 'Discount', placeholder: '0',
            style: { width: '110px' }, oninput: (e) => { row.text = e.target.value; },
          }),
          rows.length > 1 && button('Remove', () => { rows = rows.filter((r) => r !== row); draw(); }, 'line')))));
    }
    draw();

    async function applyCoupon() {
      if (!coupon.value.trim()) { toast('Enter a coupon code.'); return; }
      if (await setDetail({ coupon: coupon.value.trim() })) { toast('Coupon applied'); close(true); }
    }

    async function save() {
      const used = rows.filter((row) => row.text.trim());
      const discounts = used.map((row) => ({
        scope: row.scope, mode: row.mode, reason: row.reason.trim(),
        value: row.mode === 'PCT' ? parsePercent(row.text) : parseRupees(row.text),
      }));
      if (discounts.some((d) => !d.value)) { alertBox('Check the discount amount.'); return; }
      if (discounts.some((d) => !d.reason)) { alertBox('Enter a reason for the discount.'); return; }
      if (!discounts.length && !manual.length) { close(); return; }
      if (await setDetail({ discounts })) close(true);
    }

    return {
      body: h('form', { onsubmit: (event) => { event.preventDefault(); save(); } },
        h('div.row', h('b', 'Custom Discount'), h('button.link', {
          type: 'button', onclick() { rows.push({ scope: 'ALL', mode: 'PCT', reason: '', text: '' }); draw(); },
        }, 'Add More')),
        list,
        h('b', 'Coupon Code'),
        h('div.row', h('div.grow', coupon),
          h('button.link', {
            type: 'button',
            async onclick() {
              coupon.value = '';
              if (shown.discounts.some((d) => d.source === 'COUPON')) await setDetail({ coupon: '' });
            },
          }, 'Clear'),
          button('Apply', applyCoupon, 'green')),
        automatic.map((d) => h('div.row',
          h('b.grow', d.source === 'CUSTOMER' ? 'Customer Discount' : d.label), amountText(d))),
        shown.customer?.id && !automatic.length && h('p.problem', 'Relevant discount not found.'),
        h('button.hidden', { type: 'submit', tabindex: '-1', 'aria-hidden': 'true' })),
      actions: [button('Cancel', () => close(), 'line'), button('Save', save)],
    };
  }, { size: 'small' });
}

export async function offerDialog({ shown, setDetail }) {
  const offers = app.snap.menu.offers.filter((o) => !o.types.length || o.types.includes(shown.type));
  if (!offers.length && !shown.offer) {
    await alertBox('No offers are running for this order. The Admin can add them in Configuration.');
    return;
  }
  let chosen = shown.offer?.id || '';
  const done = await dialog('Bogo Offer', (close) => ({
    body: h('div.field', [{ id: '', name: 'No offer' }, ...offers].map((offer) => h('label.row',
      h('input', { type: 'radio', name: 'offer', checked: offer.id === chosen, onchange: () => { chosen = offer.id; } }),
      offer.name))),
    actions: [button('Cancel', () => close(), 'line'), button('Save', () => close(true))],
  }), { size: 'small' });
  if (!done || !(await setDetail({ offerId: chosen || null }))) return;
  const offer = offers.find((o) => o.id === chosen);
  if (offer) toast(`${offer.name} comes off once the right dishes are on the order.`);
}

/** Resolves true once the bill has been split. */
export function splitDialog(order) {
  const lines = liveLines(order);
  let mode = 'PORTION';
  const ways = h('input', { inputmode: 'numeric', placeholder: 'Enter portion here', 'aria-label': 'Number of portions', autocomplete: 'off' });
  let percents = ['', ''];
  let parts = [{}, {}];
  const ticked = new Set();
  const leftOf = (line) => line.qty - sum(parts.map((part) => part[line.id] || 0));

  return dialog('Split Bill', (close) => {
    const body = h('div.field');

    const views = {
      PORTION: () => [
        h('b', 'Please enter number in which bill can be split:'),
        h('div.row', '1/', h('div.grow', ways)),
      ],
      PERCENT: () => [
        h('p', 'The percentages must add up to 100.'),
        percents.map((value, i) => h('label.field', h('span', 'Percentage Number:'), h('input', {
          value, inputmode: 'decimal', placeholder: `For example ${i ? 20 : 80}`,
          oninput: (event) => { percents[i] = event.target.value; },
        }))),
        h('div', button('Add More', () => { percents = [...percents, '']; draw(); })),
      ],
      ITEM: () => {
        const free = lines.filter((line) => leftOf(line) > 0);
        const put = (part) => {
          for (const line of free.filter((l) => ticked.has(l.id))) part[line.id] = (part[line.id] || 0) + leftOf(line);
          ticked.clear();
          draw();
        };
        return h('div.parts',
          h('div.part',
            h('h3', h('input', {
              type: 'checkbox', 'aria-label': 'All Items', checked: free.length > 0 && free.every((l) => ticked.has(l.id)),
              onchange(event) {
                for (const line of free) { if (event.target.checked) ticked.add(line.id); else ticked.delete(line.id); }
                draw();
              },
            }), 'All Items'),
            free.map((line) => h('label', h('input', {
              type: 'checkbox', checked: ticked.has(line.id),
              onchange: (event) => (event.target.checked ? ticked.add(line.id) : ticked.delete(line.id)),
            }), `${qtyText(leftOf(line))} x ${lineName(line)}`)),
            !free.length && h('p', 'Every dish has been placed.')),
          parts.map((part, i) => h('div.part',
            h('h3', button('Add', () => put(part), 'line'), `Part ${i + 1}`),
            lines.filter((line) => part[line.id]).map((line) => h('p',
              h('span.grow', `${qtyText(part[line.id])} x ${lineName(line)}`),
              h('button.plain', {
                type: 'button', 'aria-label': `Take one ${lineName(line)} out of part ${i + 1}`, title: 'Take one out',
                // One at a time, so an order for two can go to two people.
                onclick() { part[line.id] -= Math.min(1000, part[line.id]); draw(); },
              }, icon('minus', 16)))))),
          h('div', button('Add More', () => { parts = [...parts, {}]; draw(); })));
      },
    };

    function draw() {
      fill(body,
        tabs([
          { id: 'PORTION', label: 'Portion Wise', icon: 'portion' },
          { id: 'PERCENT', label: 'Percentage Wise', icon: 'split' },
          { id: 'ITEM', label: 'Item wise', icon: 'list' },
        ], mode, (next) => { mode = next; draw(); }),
        views[mode]());
    }

    async function save() {
      const args = { orderId: order.id, rev: order.rev, mode };
      if (mode === 'PORTION') {
        args.ways = Number(ways.value);
        if (!Number.isInteger(args.ways) || args.ways < 2 || args.ways > 50) { alertBox('Enter a number from 2 to 50.'); return; }
      } else if (mode === 'PERCENT') {
        args.percents = percents.filter((p) => p.trim()).map(parsePercent);
        if (args.percents.length < 2 || args.percents.includes(null) || sum(args.percents) !== 10000) {
          alertBox('The percentages must add up to 100.');
          return;
        }
      } else {
        if (lines.some((line) => leftOf(line) > 0)) { alertBox('Place every dish in a part first.'); return; }
        args.parts = parts.filter((part) => sum(Object.values(part)) > 0);
      }
      if (await act('splitBill', args)) close(true);
    }

    draw();
    return { body, actions: [button('Cancel', () => close(), 'line'), button('Save', save)] };
  }, { size: 'wide' });
}
