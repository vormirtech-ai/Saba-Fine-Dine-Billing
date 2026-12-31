/**
 * The restaurant a brand-new till starts with: Saba Fine Dine's own menu and
 * floor, so the first order can be rung up straight away. Everything can be
 * edited under Configuration.
 *
 * The practice menu (pizzas, burgers, add-ons) is for training staff, and it is
 * the menu the tests are written against. Pick it with { menu: 'practice' }.
 */
import { DEFAULT_SETTINGS } from './config.js';

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/* ------------------------------------------------------ Saba Fine Dine --- */

// Page by page, as printed. Each dish is "name|price", and "name|price|E" for
// an egg dish on a non-veg list. A price of "349/449/799" gives one price per
// size, in the category's own sizes; "?" means the menu prints no price yet, so
// the price is asked when it is sold.
const PCS = ['4 Pcs', '6 Pcs', '12 Pcs'];
const BIG = ['6 Pcs', '12 Pcs'];
const HALF_FULL = ['Half', 'Full'];
const SABA = [
  ['Drinks, Soups & Sides', [
    ['Beverages', 'V', 'Water Bottle|20;Jeera Soda|30;Buttermilk|60;Fresh Lime Soda|50;Fresh Lime Water|50;Cold Drink|25;Lassi|80;Red Bull|190'],
    ['Shakes', 'V', 'Chocolate Milkshake|100;Vanilla Milkshake|100;Mango Milkshake|100;Orange Milkshake|100;Strawberry Milkshake|120'],
    ['Mocktails', 'V', 'Classic Mint Mojito|120;Strawberry Mojito|120;Kiwi Mojito|120;Blue Lagoon Mojito|120;Watermelon Mojito|120;Pineapple Mojito|120;Mango Mojito|120;Green Apple Mojito|120;Orange Mojito|120'],
    ['Raita, Papad & Fries', 'V', 'Boondi Raita|90;Mix Veg Raita|90;Pineapple Raita|110;Fry Papad|40;Roasted Papad|30;Masala Papad|50;French Fries|120;Peri Peri French Fries|140'],
    ['Salads', 'V', 'Fresh Green Salad|90;Curd Salad|100'],
    ['Vegetarian Soups', 'V', 'Cream of Tomato|130;Cream of Mushroom|130;Veg Hot & Sour Soup|130;Veg Manchow Soup|130;Veg Sweet Corn Soup|130;Veg Lemon Coriander Soup|130;Veg Noodles Soup|?'],
    ['Non-Vegetarian Soups', 'N', 'Cream of Chicken Soup|160;Chicken Hot & Sour Soup|160;Chicken Manchow Soup|160;Chicken Sweet Corn Soup|160;Chicken Lemon Coriander Soup|160;Chicken Noodles Soup|160'],
  ]],
  ['Vegetarian Starters', [
    ['Tandoori Veg Starters', 'V', 'Paneer Tikka|299;Paneer Malai Tikka|299;Paneer Parda|299;Paneer Pahadi Tikka|299;Paneer Hyderabadi Tikka|299;Paneer Lahori Tikka|299;Paneer Garlic Tikka|299;Paneer Seekh Kebab|309;Paneer Cheese Seekh Kebab|309;Methi Corn Kebab|259;Hara Bhara Kebab|259;Veg Seekh Kebab|259;Tandoori Mushroom|259;Tandoori Veg Platter|599'],
    ['Chinese Veg Starters', 'V', 'Crispy Corn|240;Black Pepper Corn|240;Hot Garlic Paneer|290;Chilli Paneer|290;Dragon Paneer|290;Paneer 65|290;Kung Pao Paneer|290;Lemon Butter Paneer|290;Crispy Veg|240;Veg 65|240;Chilli Mushroom|250;Mushroom Black Pepper|250;Veg Manchurian|240'],
    ['Chinese Veg Specials', 'V', 'Panko Paneer|340;Paneer Peri Peri|340;Paneer Majestic|340;Thai Green Pepper Paneer|340;Chinese Veg Sizzler|349;Chinese Paneer Sizzler|399;Chinese Veg Platter|599'],
  ]],
  ['Non-Vegetarian Starters', [
    ['Tandoori Non-Veg Starters', 'N', 'Chicken Tikka|349;Chicken Malai Tikka|349;Chicken Pahadi Tikka|349;Chicken Garlic Tikka|349;Chicken Lahori Tikka|349;Chicken Seekh Kebab|349;Chicken Cheese Kebab|349;Chicken Nurani Kebab|369;Chicken Gilafi Kebab|369;Tangdi Kebab (4 Pcs)|349;Stuffed Drum Leg (4 Pcs)|399;Mutton Seekh Kebab|399;Mutton Shami Kebab|399;Fish Tikka|449;Fish Garlic Tikka|449;Tandoori Prawns|499;Garlic Prawns Tikka|449'],
    ['Tandoori Specials', 'N', 'Zafrani Chicken Kebab|399;Makhmali Chicken Kebab|399;Gulzari Chicken Kebab|399;Chicken Palla Kebab|399;Chicken Baghdadi Kebab|399'],
    ['Chinese Non-Veg Starters', 'N', 'Chilli Chicken|349;Garlic Chicken|349;Chicken 65|349;Crispy Chicken|349;Black Pepper Chicken|349;Dragon Chicken|349;Schezwan Chicken|349;Kung Pao Chicken|349;Chicken Lollipop (8 Pcs)|349;Chicken Winglet|349;Chicken Manchurian|349;Lemon Butter Chicken|349'],
    ['Chinese Specials', 'N', 'Panko Chicken|369;Chicken Peri Peri|369;Chicken Majestic|369;Thai Green Pepper Chicken|369;Barbeque Chicken|369;Chinese Chicken Sizzler|369;Chinese Chicken Platter|699'],
    ['Seafood Starters', 'N', 'Fish Finger|449;Lemon Butter Fish|449;Fish Amritsari|449;Fish Fry|449;Black Pepper Fish|449;Chilli Prawns|499;Prawns Golden Fry|499;Prawns Koliwada|499;Seafood Platter (Chinese)|899'],
  ]],
  ['Vegetarian Main Course', [
    ['Paneer Delight', 'V', 'Paneer Butter Masala|329;Paneer Tikka Masala|329;Paneer Lachhedar|329;Paneer Takatak|329;Paneer Lababdar|329;Paneer Punjabi|329;Paneer Do Pyaza|329;Paneer Angara|329;Paneer Lajawab|329;Paneer Saoji|329;Paneer Kolhapuri|329;Veg Egg Curry|329;Malai Kofta|329'],
    ['Indian Veg Main Course', 'V', 'Mix Veg|269;Veg Keema Kasturi|269;Veg Khandala|269;Veg Kofta Curry|269;Veg Kolhapuri|269;Veg Angara|269;Veg Kadai|269;Veg Dilruba|269;Veg Diwani Handi|269;Corn Palak|269;Methi Mutter Malai|279;Veg Makhanwala|279'],
    ['Dal', 'V', 'Dal Fry|179;Dal Tadka|199;Dal Kolhapuri|199;Jeera Dal|169;Dal Mughlai|219'],
    ['Breads', 'V', 'Tawa Roti|19;Tandoori Roti|20;Tandoori Butter Roti|25;Tandoori Missi Roti|25;Tandoori Garlic Roti|29;Khasta Roti|39;Laccha Paratha|59;Stuffed Paratha|59;Plain Naan|50;Butter Naan|60;Butter Garlic Naan|70;Cheese Garlic Naan|80;Plain Kulcha|69;Stuffed Kulcha|79;Roti Basket|399'],
  ]],
  ['Chicken Main Course', [
    ['Indian Chicken Main Course', 'N', 'Butter Chicken|349/449/799;Chicken Tikka Masala|349/449/799;Chicken Lajawab|349/449/799;Chicken Rara Masala|349/449/799;Chicken Kadai|349/449/799;Chicken Kasturi|349/449/799;Chicken Rogan Josh|349/449/799;Chicken Saoji|349/449/799;Chicken Kolhapuri|349/449/799;Chicken Varhadi|349/449/799;Chicken Angara|349/449/799;Chicken Mughlai|349/449/799;Chicken Masala|349/449/799;Chicken Korma|349/449/799;Chicken Bhuna|349/449/799', PCS],
    ['Saba Special Chicken', 'N', 'Murg Mussallam|499/899;Chicken Koyla|499/899;Chicken Chakori|499/899;Chicken Takatak|499/899;Chicken Aftabi|499/899;Chicken Matka|499/899', BIG],
  ]],
  ['Mutton, Egg & Seafood', [
    ['Mutton Main Course', 'N', 'Mutton Rogan Josh|399/499/999;Mutton Rara Masala|399/499/999;Mutton Masala|399/499/999;Mutton Lajawab|399/499/999;Mutton Saoji|399/499/999;Mutton Kolhapuri|399/499/999;Mutton Varhadi|399/499/999;Mutton Dhaba|399/499/999;Mutton Korma|399/499/999;Mutton Lahori|399/499/999;Mutton Bhuna|399/499/999', PCS],
    ['Saba Special Mutton', 'N', 'Mutton Keema Masala|549/1099;Mutton Kasturi|549/1099', BIG],
    ['Saba Special Mutton', 'N', 'Mutton Matka (16 Pcs)|1599'],
    ['Seafood Main Course', 'N', 'Fish Curry|469;Fish Masala|469;Saoji Fish Curry|469;Fish Goan Curry|469;Prawns Curry|499;Prawns Masala|499;Saoji Prawns Curry|499'],
    ['Egg Specials', 'E', 'Egg Curry|219;Egg Masala|219;Egg Bhurji Curry|249'],
  ]],
  ['Rice, Noodles & Desserts', [
    ['Rice', 'V', 'Steam Rice|99/149;Jeera Rice|129/179;Jeera Garlic Rice|139/189', HALF_FULL],
    ['Rice', 'V', 'Veg Pulao|249;Veg Biryani|249;Dal Khichdi|249'],
    ['Chinese Veg Noodles', 'V', 'Veg Noodles|169;Veg Hakka Noodles|179;Veg Manchurian Noodles|199;Veg Chilli Garlic Noodles|209;Veg Schezwan Noodles|199;Veg Singapuri Noodles|209;Triple Schezwan Noodles|209'],
    ['Saba Special Biryani', 'N', 'Chicken Dum Biryani|?;Mutton Dum Biryani|?;Egg Biryani|?|E', HALF_FULL],
    ['Chinese Non-Veg Rice & Noodles', 'N', 'Chicken Fried Rice|209;Chicken Schezwan Fried Rice|219;Chicken Singapuri Fried Rice|219;Chicken Manchurian Rice|219;Chicken Chilli Garlic Rice|229;Chicken Hong Kong Rice|229;Chicken Schezwan Triple Fried Rice|269;Chicken Noodles|219;Chicken Hakka Noodles|229'],
    ['Desserts', 'V', 'Gulab Jamun (2 Pcs)|?;Gulab Jamun with Rabdi (2 Pcs)|?;Rabdi Rasmalai|?;Ice Cream (2 Scoops)|?'],
  ]],
];

// Asked when the dish is added, so the kitchen knows. They cost nothing extra.
const SABA_CHOICES = {
  'butter-chicken': { id: 'bone-or-boneless', name: 'Bone or Boneless', options: ['Bone', 'Boneless'] },
  'ice-cream-2-scoops': { id: 'ice-cream-flavour', name: 'Ice Cream Flavour', options: ['Vanilla', 'Butterscotch', 'Chocolate'] },
};
// The everyday dishes, shown under Favorite Items. Change them in Configuration.
const SABA_FAVOURITES = new Set(['water-bottle', 'tandoori-roti', 'butter-naan', 'jeera-rice', 'dal-tadka',
  'paneer-butter-masala', 'butter-chicken', 'chicken-dum-biryani']);

/** "Paneer Butter Masala" is "pbm"; a second "pbm" is "pbm2". */
function shortCodes() {
  const used = new Set();
  return (name) => {
    const base = name.toLowerCase().replace(/\(.*?\)/g, '').match(/[a-z0-9]+/g).map((w) => (/^\d/.test(w) ? w : w[0])).join('');
    let code = base;
    for (let n = 2; used.has(code); n += 1) code = `${base}${n}`;
    used.add(code);
    return code;
  };
}

function sabaMenu(put) {
  for (const { id, name, options: names } of Object.values(SABA_CHOICES)) {
    put('addonGroups', { id, name, min: 1, max: 1, options: free(...names) });
  }
  const codeFor = shortCodes();
  let sort = 0;
  SABA.forEach(([groupName, categories], groupSort) => {
    const groupId = slug(groupName);
    put('groups', { id: groupId, name: groupName, sort: groupSort });
    const seen = new Set();
    for (const [categoryName, diet, list, sizes = []] of categories) {
      const categoryId = `${groupId}-${slug(categoryName)}`;
      if (!seen.has(categoryId)) put('categories', { id: categoryId, groupId, name: categoryName, sort: seen.size });
      seen.add(categoryId);
      for (const row of list.split(';')) {
        const [name, price, own] = row.split('|');
        const id = slug(name);
        const asked = price === '?';
        const prices = asked ? sizes.map(() => 0) : price.split('/').map(Number);
        if (!asked && prices.length !== (sizes.length || 1)) throw new Error(`${name} needs ${sizes.length || 1} prices`);
        put('items', {
          id, groupId, categoryId, name, code: codeFor(name),
          pricePaise: sizes.length ? 0 : (prices[0] || 0) * 100,
          diet: { V: 'VEG', N: 'NONVEG', E: 'EGG' }[own || diet],
          favourite: SABA_FAVOURITES.has(id),
          available: true, askPrice: asked,
          variations: sizes.map((size, i) => ({ id: slug(size), name: size, pricePaise: prices[i] * 100, addonGroupIds: [] })),
          addonGroupIds: SABA_CHOICES[id] ? [SABA_CHOICES[id].id] : [],
          sort: sort += 1,
        });
      }
    }
  });
}

/* --------------------------------------------------------- practice menu --- */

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

export const MENUS = ['restaurant', 'practice'];

export function sampleRecords({ menu = 'restaurant' } = {}) {
  if (!MENUS.includes(menu)) throw new Error(`There is no "${menu}" menu.`);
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

  if (menu === 'restaurant') sabaMenu(put);
  else practiceMenu(put);
  return out;
}

function practiceMenu(put) {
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
}
