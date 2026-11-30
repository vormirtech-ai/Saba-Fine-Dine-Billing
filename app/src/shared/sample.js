/**
 * The restaurant a brand-new till starts with: an editable sample menu and
 * floor, so the first order can be rung up straight away.
 */
import { DEFAULT_SETTINGS } from './config.js';

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// name | price in rupees | short code | V veg, N non-veg, E egg | * for a favourite
const FAST_FOOD = {
  Beverages: 'Cold Coffee|90|cc|V;Cold Drink|40|cd|V;Cold Drink (200ml)|20|cd2|V;Fresh Lime Soda Salted|70|fls|V;Fresh Lime Soda Sweet|70|flw|V;Fresh Lime Water Salted|70|fws|V;Hot Coffee|60|hc|V;Oreo Shake|90|os|V*;Salted Lassi|70|sl|V*;Strawberry Mojito|75|sm|V*;Sweet Lassi|70|swl|V;Water Bottle|0|wb|V*',
  Burgers: 'Aloo Tikki Burger|60|atb|V*;Cheese Burger|110|cb|V;Veg Burger|80|vb|V*',
  Egg: 'Boiled Egg|40|eb|E;Egg Curry|70|ec|E;Egg Masala Fry|110|emf|E;Half Fry (2 Eggs)|80|hf|E;Omelette (3 Eggs)|120|om|E*',
  Chicken: 'Chicken Angara (Boneless)|160|ca|N*;Chicken Lazeez (Boneless)|290|cl|N;Chicken Salli Boti (Boneless)|280|csb|N;Murg Musallam (Half)|420|mm|N',
  Chakhna: 'Chana Masala|80|cm|V;Crunchy Corn|120|crc|V;Fry Masala Papad|40|fmp|V*;Peanut Masala|90|pm|V;Raita|60|ra|V',
  'Chinese Snacks': 'Cheese Chilly|210|chc|V;Chilli Mushroom|200|chm|V*;Chilly Potato|150|chp|V;Hakka Noodles|130|hn|V*;Honey Chilli Cauliflower|180|hcc|V;Spring Roll|150|sr|V*;Tandoori Momos (8 Pcs)|190|tm|V*;Veg Manchurian Dry|170|vmd|V',
  'Chinese Soups': 'Hot and Sour Soup|80|hs|V;Lemon Coriander Soup|80|lc|V;Manchow Soup|80|ms|V;Mix Veg Soup|80|mv|V;Sweet Corn Soup|89|sc|V*;Tomato Soup|80|ts|V;Veg Clear Soup|80|vc|V',
  'Garlic Bread': 'Cheese Garlic Bread|99|cgb|V*;Paneer Garlic Bread|89|pgb|V;Plain Garlic Bread|80|plb|V;Stuffed Garlic Bread|129|sgb|V',
  'Gravy Items': 'Dahi Ke Sholay|160|dks|V*;Paneer Tikka Kebab|249|ptk|V;Special Shahi Paneer|240|ssp|V*',
  'Hawaiian Wraps': 'Paneer Wrap|100|pw|V*;Veg Wrap|80|vw|V',
  'Maggi Lover': 'Cheese Maggi|90|chmg|V;Masala Maggi|60|mmg|V',
  Pasta: 'Red Sauce Pasta|140|rsp|V;Tandoori Pasta|145|tp|V*;White Sauce Pasta|150|wsp|V',
  Salads: 'Green Salad|70|gs|V*;Kachumber Salad|60|ks|V;Onion Salad|60|ons|V',
  Sandwiches: 'Grilled Paneer Sandwich|80|gps|V*;Veg Sandwich|60|vs|V',
  'South Indian': 'Cheese Paneer Dosa|189|cpd|V;Masala Dosa|100|md|V*',
  Sweets: 'Raj Kachori|100|rk|V*;Rasmalai|25|rm|V*',
};
const PIZZA = {
  'Build Your Own Taste': 'Choose Four Toppings|0|c4|V*',
  'Farm House': 'Mexican Farm House|0|mfh|V*;Veg Farm House|0|vfh|V',
  'Paneer Lover': 'Peppy Paneer|0|pp|V',
  'Veggie Lover': 'Veggie Supreme|0|vsp|V',
};
const MAIN = {
  Breads: 'Butter Naan|45|bn|V*;Tandoori Roti|20|tr|V*',
  Rice: 'Jeera Rice|120|jr|V;Veg Biryani|180|vbr|V*',
  Curries: 'Dal Makhani|210|dm|V*;Kadhai Paneer|260|kp|V*',
};

const SIZES = ['Small', 'Medium', 'Large', 'Extra Large'];
const PIZZA_PRICES = {
  'choose-four-toppings': [149, 299, 449],
  'mexican-farm-house': [249, 449, 649, 849],
};
// Extra cheese on a large base costs more, so each size has its own price list.
const PIZZA_ADDONS = {
  small: { 'Extra Cheese': 30, 'Thin Crust': 20, 'Pan Base': 20, 'Extra Toppings': 20, 'Cheese Burst': 60 },
  medium: { 'Extra Cheese': 60, 'Thin Crust': 40, 'Pan Base': 30, 'Extra Toppings': 30, 'Cheese Burst': 120 },
  large: { 'Extra Cheese': 80, 'Thin Crust': 60, 'Pan Base': 60, 'Extra Toppings': 50, 'Cheese Burst': 160 },
  'extra-large': { 'Extra Cheese': 110, 'Thin Crust': 80, 'Pan Base': 80, 'Extra Toppings': 70, 'Cheese Burst': 200 },
};

const options = (map) =>
  Object.entries(map).map(([name, price]) => ({ id: slug(name), name, paise: price * 100 }));
const free = (...names) => options(Object.fromEntries(names.map((name) => [name, 0])));

export function sampleRecords() {
  const out = [];
  const put = (kind, doc) => out.push({ kind, doc });

  put('settings', structuredClone(DEFAULT_SETTINGS));

  const areas = [['ground', 'Ground Floor', 1, 10], ['basement', 'Basement', 11, 20]];
  areas.forEach(([id, name, from, to], sort) => {
    put('areas', { id, name, sort });
    for (let n = from; n <= to; n += 1) put('tables', { id: `t${n}`, areaId: id, name: String(n), sort: n });
  });
  put('areas', { id: 'party', name: 'Party Hall', sort: 2 });
  for (const n of [1, 2]) put('tables', { id: `hall${n}`, areaId: 'party', name: `Hall ${n}`, sort: 100 + n });

  for (const [size, prices] of Object.entries(PIZZA_ADDONS)) {
    put('addonGroups', {
      id: `pizza-${size}`,
      name: `Pizza Addons ${SIZES.find((s) => slug(s) === size)}`,
      min: 0, max: 5, options: options(prices),
    });
  }
  put('addonGroups', {
    id: 'pizza-choices', name: 'Choose Your Pizza Choices', min: 4, max: 4,
    options: free('Onion', 'Tomato', 'Capsicum', 'Mushroom', 'Jalapeno', 'Red Paprika',
      'Paneer', 'Sweet Corn', 'Soyabean', 'Pineapple', 'Green Beans'),
  });
  put('addonGroups', {
    id: 'pizza-cheese', name: 'Choose Your Pizza Cheese', min: 1, max: 1,
    options: free('Mozzarella', 'Cheddar', 'Parmesan'),
  });
  put('addonGroups', {
    id: 'shake-addon', name: 'Shake Addon', min: 0, max: 1, options: options({ 'Ice Cream': 20 }),
  });

  let sort = 0;
  [['fast-food', 'Fast Food', FAST_FOOD], ['pizza', 'Pizza', PIZZA], ['main-course', 'Main Course', MAIN]]
    .forEach(([groupId, groupName, categories], groupSort) => {
      put('groups', { id: groupId, name: groupName, sort: groupSort });
      Object.entries(categories).forEach(([categoryName, list], categorySort) => {
        const categoryId = `${groupId}-${slug(categoryName)}`;
        put('categories', { id: categoryId, groupId, name: categoryName, sort: categorySort });
        for (const row of list.split(';')) {
          const [name, price, code, flags] = row.split('|');
          const id = slug(name);
          const item = {
            id, groupId, categoryId, name, code,
            pricePaise: Number(price) * 100,
            diet: { V: 'VEG', N: 'NONVEG', E: 'EGG' }[flags[0]],
            favourite: flags.includes('*'),
            available: true, askPrice: false, variations: [], addonGroupIds: [],
            sort: sort += 1,
          };
          if (groupId === 'pizza') {
            const prices = PIZZA_PRICES[id] || [199, 349, 549, 749];
            item.variations = prices.map((value, i) => ({
              id: slug(SIZES[i]), name: SIZES[i], pricePaise: value * 100,
              addonGroupIds: [`pizza-${slug(SIZES[i])}`],
            }));
            if (id === 'choose-four-toppings') item.addonGroupIds = ['pizza-choices', 'pizza-cheese'];
          }
          if (id === 'special-shahi-paneer') {
            item.variations = [
              { id: 'half', name: 'Half', pricePaise: 14000, addonGroupIds: [] },
              { id: 'full', name: 'Full', pricePaise: 24000, addonGroupIds: [] },
            ];
          }
          if (id === 'oreo-shake') item.addonGroupIds = ['shake-addon'];
          if (id === 'water-bottle') item.askPrice = true;
          put('items', item);
        }
      });
    });

  return out;
}
