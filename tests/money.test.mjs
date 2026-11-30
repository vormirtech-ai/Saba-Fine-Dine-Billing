import { suite, test, equal, deepEqual, ok, throws } from './kit.mjs';
import {
  parseRupees, parseQty, parsePercent, rupees, qtyText, percentOf, priceFor, distribute, sum,
} from '../app/src/shared/money.js';
import { costOrder, cutBill, lineAmount } from '../app/src/shared/pricing.js';

const PLAIN = { taxes: [], serviceBps: 0, roundOff: true };
const line = (unitPaise, qty = 1000, more = {}) => ({
  id: `l${unitPaise}-${qty}`, itemId: 'x', name: 'Dish', groupId: 'g1', unitPaise, qty, addons: [], ...more,
});
const order = (lines, more = {}) => ({ lines, discounts: [], payments: [], ...more });

suite('money');

test('amounts are parsed exactly, and nonsense is refused', () => {
  equal(parseRupees('1,250.50'), 125050);
  equal(parseRupees('0.1'), 10);
  for (const bad of ['', '-5', '1.234', '1e3', 'abc', null]) equal(parseRupees(bad), null);
  equal(rupees(-105), '-1.05');
  equal(parseQty('0.1'), 100);
  equal(parseQty('0'), null);
  equal(qtyText(700), '0.7');
  equal(parsePercent('12.5'), 1250);
  equal(parsePercent('101'), null);
});

test('shares always add back, including one paisa and zero weights', () => {
  deepEqual(distribute(1, [1, 1, 1]), [1, 0, 0]);
  deepEqual(distribute(100, [0, 1, 0]), [0, 100, 0]);
  deepEqual(distribute(10, [0, 0, 0]), [4, 3, 3]);
  deepEqual(distribute(-10, [1, 1, 1]), [-4, -3, -3]);
  for (let total = 0; total <= 130; total += 1) {
    for (let a = 0; a <= 5; a += 1) {
      for (let b = 0; b <= 5; b += 1) {
        for (let c = 0; c <= 3; c += 1) {
          const shares = distribute(total, [a, b, c]);
          equal(sum(shares), total, `${total} over ${a},${b},${c}`);
          ok(shares.every((share) => share >= 0), 'no share may be negative');
        }
      }
    }
  }
  equal(sum(distribute(987654321099, [123456789, 987654321, 1])), 987654321099);
  throws(() => distribute(1.5, [1]));
  throws(() => distribute(5, [-1, 2]));
});

suite('pricing');

test('the discounts shown in the reference video come out to the rupee', () => {
  const bill = (value) => costOrder(order([line(35250)], {
    discounts: [{ scope: 'ALL', mode: 'PCT', value }],
  }), PLAIN);
  deepEqual([bill(1500).discount, bill(1500).total], [5288, 30000]);
  deepEqual([bill(2000).discount, bill(2000).total], [7050, 28200]);
  deepEqual([bill(1200).discount, bill(1200).total], [4230, 31000]);
});

test('add-ons are part of the plate price', () => {
  const large = line(64900, 1000, { addons: [{ paise: 8000, qty: 1 }, { paise: 6000, qty: 1 }] });
  equal(costOrder(order([large]), PLAIN).total, 78900);
  equal(priceFor(10000, 100), 1000);
});

test('a group discount leaves other groups alone and never goes below zero', () => {
  const mixed = order([line(10000), line(20000, 1000, { groupId: 'g2' })], {
    discounts: [{ scope: 'g2', mode: 'PCT', value: 5000 }, { scope: 'g1', mode: 'FIXED', value: 999999 }],
  });
  deepEqual(costOrder(mixed, PLAIN).applied.map((rule) => rule.amount), [10000, 10000]);
  equal(costOrder(mixed, PLAIN).total, 10000);
});

test('tax is added on top, or taken out of an inclusive price', () => {
  const taxes = [{ label: 'CGST', bps: 250 }, { label: 'SGST', bps: 250 }];
  const added = costOrder(order([line(10000)]), { taxes, serviceBps: 1000, roundOff: false });
  deepEqual([added.service, added.tax, added.total], [1000, 550, 11550]);
  const inside = costOrder(order([line(10500)]), { taxes, taxInclusive: true });
  deepEqual([inside.taxable, inside.tax, inside.total], [10000, 500, 10500]);
});

test('rates are frozen on a bill once it carries its own tariff', () => {
  const billed = order([line(10000)], { tariff: { taxes: [], roundOff: true } });
  equal(costOrder(billed, { taxes: [{ label: 'Tax', bps: 5000 }] }).total, 10000);
});

test('buy two get one frees the cheapest plate and nothing on a bill with no match', () => {
  const offer = { buyItemId: 'x', buyQty: 2, getItemId: 'x', getQty: 1 };
  equal(costOrder(order([line(10000, 2000), line(8000)], { offer }), PLAIN).offer, 8000);
  equal(costOrder(order([line(10000, 2000)], { offer }), PLAIN).offer, 0);
  equal(costOrder(order([], { offer }), PLAIN).total, 0);
});

test('complimentary keeps the value and charges nothing', () => {
  const bill = costOrder(order([line(12300)], { complimentary: { reason: 'Guest of the house' } }), PLAIN);
  deepEqual([bill.total, bill.complimentaryValue], [0, 12300]);
});

suite('splitting');

test('3,525 split ten ways collects 3,525 and not 3,530', () => {
  const whole = order([line(10000), line(8000, 7000), line(8900, 25000), line(64000)]);
  equal(costOrder(whole, PLAIN).total, 352500);
  const parts = cutBill(whole, PLAIN, Array.from({ length: 10 }, () => [100, 700, 2500, 100]), Array(10).fill(1));
  equal(sum(parts.map((part) => part.fixed.total)), 352500);
  ok(parts.every((part) => [35200, 35300].includes(part.fixed.total)));
});

test('awkward splits lose nothing: every figure on every part adds back', () => {
  const tariff = {
    taxes: [{ label: 'CGST', bps: 250 }, { label: 'SGST', bps: 250 }], serviceBps: 1000, roundOff: true,
  };
  const whole = order([line(33333, 1000), line(777, 3000), line(12345, 1000)], {
    discounts: [{ scope: 'ALL', mode: 'PCT', value: 733 }],
    charges: { delivery: 4999, container: 101 },
  });
  const before = costOrder(whole, tariff);
  const cases = [
    [[[334, 1000, 334], [333, 1000, 333], [333, 1000, 333]], [1, 1, 1]],
    [[[810, 2430, 810], [190, 570, 190]], [81, 19]],
    [[[1000, 1000, 0], [0, 2000, 1000]], null],
  ];
  for (const [quantities, weights] of cases) {
    const parts = cutBill(whole, tariff, quantities, weights);
    for (const key of ['subtotal', 'discount', 'service', 'delivery', 'container', 'taxable', 'tax', 'roundOff', 'total']) {
      equal(sum(parts.map((part) => part.fixed[key])), before[key], key);
    }
    equal(
      sum(parts.flatMap((part) => part.lines.map((entry) => entry.amountPaise))),
      sum(whole.lines.map(lineAmount)),
    );
  }
  equal(percentOf(1, 5000), 1);
});
