/** Choosing a dish's size, add-ons or price before it goes on the order. */
import { rupees, rupeesShort, sum } from '../shared/money.js';
import { app } from '../core/app.js';
import { h, fill, icon, alertBox, button, dialog, formDialog } from '../core/ui.js';

/** Resolves with what was chosen, {} if there is nothing to choose, or null if cancelled. */
export async function configureItem(item) {
  let pricePaise;
  if (item.askPrice) {
    const answer = await formDialog(item.name, [{ key: 'price', label: 'Price', type: 'money', required: true }], {}, {
      size: 'small',
      async save({ price }) {
        if (!price) await alertBox('Enter a price above 0.');
        return price > 0;
      },
    });
    if (!answer) return null;
    pricePaise = answer.price;
  }
  const hasGroups = item.addonGroupIds.length || item.variations.some((v) => v.addonGroupIds.length);
  if (!item.variations.length && !hasGroups) return pricePaise ? { pricePaise } : {};

  let variation = item.variations[0] || null;
  let picks = new Map();
  const groups = () => [...(variation?.addonGroupIds || []), ...item.addonGroupIds]
    .map((id) => app.snap.menu.addonGroups.find((group) => group.id === id)).filter(Boolean);
  const keyOf = (group, option) => `${group.id}::${option.id}`;
  const countIn = (group) => sum(group.options.map((option) => picks.get(keyOf(group, option)) || 0));

  return dialog(item.name, (close) => {
    const body = h('div');
    const total = h('span');

    function change(group, option, by) {
      const key = keyOf(group, option);
      if (by > 0 && group.max && countIn(group) >= group.max) {
        alertBox(`You can select max ${group.max} addon(s).`);
        return;
      }
      const next = (picks.get(key) || 0) + by;
      if (next > 0) picks.set(key, next); else picks.delete(key);
      draw(key);
    }

    function draw(focusKey) {
      const addons = groups().flatMap((group) => group.options.map((option) => option.paise * (picks.get(keyOf(group, option)) || 0)));
      const unit = pricePaise ?? variation?.pricePaise ?? item.pricePaise;
      total.textContent = `₹ ${rupees(unit + sum(addons))}`;
      fill(body,
        item.variations.length > 0 && [h('b', 'Variation'), h('div.sizes', item.variations.map((v) => h('button', {
          type: 'button', 'aria-pressed': String(v === variation),
          onclick() {
            variation = v;
            // Add-ons that belong only to the old size have the wrong price for this one.
            const allowed = new Set(groups().flatMap((group) => group.options.map((option) => keyOf(group, option))));
            picks = new Map([...picks].filter(([key]) => allowed.has(key)));
            draw();
          },
        }, v.name, h('small', `₹${rupeesShort(v.pricePaise)}`))))],
        groups().map((group) => [h('b', group.name), h('div.options', group.options.map((option) => {
          const key = keyOf(group, option);
          const count = picks.get(key) || 0;
          return h('div.option', { class: count ? 'on' : null },
            h('button', { type: 'button', 'data-key': key, onclick: () => change(group, option, 1) },
              option.name, h('br'), `₹${rupeesShort(option.paise)}`),
            count > 0 && h('span.count', String(count)),
            count > 0 && h('button.less', { type: 'button', 'aria-label': `Less ${option.name}`, onclick: () => change(group, option, -1) }, icon('minus', 16)));
        }))]));
      if (focusKey) body.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus();
    }

    function save() {
      const short = groups().find((group) => countIn(group) < group.min);
      if (short) { alertBox(`You have to select min ${short.min} addon(s) from group ${short.name}`); return; }
      close({
        pricePaise,
        variationId: variation?.id || null,
        addons: [...picks].map(([key, qty]) => {
          const [groupId, optionId] = key.split('::');
          return { groupId, optionId, qty };
        }),
      });
    }

    draw();
    return { body, actions: [total, button('Cancel', () => close(), 'line'), button('Save', save)] };
  }, { size: hasGroups ? 'wide' : '' });
}

export async function openItem() {
  const answer = await formDialog('Open Item', [
    { key: 'name', label: 'Item Name', required: true },
    { key: 'paise', label: 'Price', type: 'money', required: true },
  ], {}, {
    size: 'small',
    async save({ paise }) {
      if (!paise) await alertBox('Enter a price above 0.');
      return paise > 0;
    },
  });
  return answer;
}
