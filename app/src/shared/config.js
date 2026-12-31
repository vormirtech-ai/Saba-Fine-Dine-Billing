/**
 * Every default an operator might want to change, and the one table that says
 * who may do what. Settings saved in the app override DEFAULT_SETTINGS.
 */
export const APP = { id: 'saba-pos', name: 'Saba Restaurant Suite', short: 'Saba', version: '3.2.0' };

/**
 * Starts the name of everything this app keeps in a browser. Never change it:
 * saved bills would seem to vanish. It is unusual on purpose. Every GitHub Pages
 * site on one account shares one set of browser storage, and version 3.0.0's
 * plain "saba" was already taken by other apps there, so it could not start.
 */
export const STORAGE = 'saba-billing-3e7a';

export const DEFAULT_SETTINGS = {
  id: 'main',
  restaurant: { name: 'Saba Fine Dine', address: '', phone: '', gstin: '', footer: 'Thank you. Please visit again.' },
  support: '',
  timeZone: 'Asia/Kolkata',
  dayStartsAt: 4, // a bill at 1am belongs to the evening before
  // No tax is assumed. GST differs by restaurant; set it with your accountant.
  tariff: { taxes: [], taxInclusive: false, taxCharges: false, serviceBps: 0, roundOff: true },
  containerPaise: 0, // per plate, used by the container charge refresh button
  discountApprovalBps: 1000,
  otherPayments: ['Google Pay', 'Paytm', 'PhonePe', 'UPI'],
  specialNotes: ['Extra Sugar', 'Non Spicy', 'Spicy', 'Strong'],
  customerTags: ['Membership', 'College', 'School', 'Regular Customer', 'Friends', 'Relative'],
  expenseCategories: ['Groceries', 'Gas', 'Salary', 'Repairs', 'Other'],
  kotLimitMinutes: 20,
  kotOnBill: true, // a counter sale billed in one step must still reach the kitchen
  loyalty: { earnPerRupees: 100, pointPaise: 100 },
  creditLimitPaise: 0, // 0 means no limit
  billLanguage: 'en',
  currencies: [], // [{ code: 'USD', perUnitPaise: 8350 }]
  printers: [], // [{ name, target: 'tcp://192.168.1.50:9100', width: 48, role: 'BILL' | 'KOT', groupIds: [] }]
};

export const PAYMENT_METHODS = ['CASH', 'CARD', 'WALLET', 'DUE', 'OTHER'];
export const PAYMENT_LABELS = { CASH: 'Cash', CARD: 'Card', WALLET: 'Wallet', DUE: 'Due', OTHER: 'Other' };
export const ORDER_TYPES = { DINE: 'Dine In', DELIVERY: 'Delivery', PICKUP: 'Pick Up' };

/* ----------------------------------------------------------------- roles --- */

const FLOOR = ['floor', 'hours'];
const TILL = [...FLOOR, 'kitchen', 'bill', 'orders', 'customers', 'book', 'cash'];
const APPROVE = ['void', 'discount', 'comp', 'waive', 'refund', 'cancel'];

/**
 * Screens and abilities. A manager runs the room but never sees the takings.
 * Only the Admin settles bills: everyone else can raise a bill but not take the money for it.
 */
export const ROLES = {
  owner: { label: 'Admin', can: [...TILL, ...APPROVE, 'settle', 'menu', 'stock', 'takings', 'setup'] },
  manager: { label: 'Manager', can: [...TILL, ...APPROVE, 'menu', 'stock'] },
  biller: { label: 'Biller', can: TILL },
  captain: { label: 'Captain', can: [...FLOOR, 'kitchen', 'bill', 'orders', 'customers', 'book'] },
  waiter: { label: 'Waiter', can: FLOOR },
  kitchen: { label: 'Kitchen', can: ['kitchen', 'hours'] },
  delivery: { label: 'Delivery', can: ['delivery', 'hours'] },
};

export const can = (user, ability) =>
  Boolean(user) && (ability === 'any' || (ROLES[user.role]?.can || []).includes(ability));

/**
 * Every command and query, and the ability it needs. The till refuses to start
 * if one is missing here: a route nobody classified is a route nobody protected.
 * Approvals (voids, discounts, refunds…) are checked inside the commands.
 */
export const COMMAND_PERMISSIONS = {
  sendKot: 'floor',
  updateOrder: 'floor',
  holdOrder: 'floor',
  discardHold: 'floor',
  voidLine: 'floor',
  moveTable: 'floor',
  moveItems: 'floor',
  saveBill: 'bill',
  splitBill: 'bill',
  settle: 'settle',
  addPayment: 'settle',
  removePayment: 'bill',
  releaseTable: 'bill',
  cancelOrder: 'orders',
  markPrinted: 'orders',
  saveAdvance: 'bill',
  releaseAdvance: 'bill',
  setKotStatus: 'kitchen',
  cancelKot: 'kitchen',
  markReady: 'kitchen',
  setFulfilment: 'delivery|bill|kitchen',
  saveCustomer: 'customers',
  collectDue: 'bill',
  walletEntry: 'bill',
  saveReservation: 'book',
  saveFeedback: 'customers',
  addCash: 'cash',
  closeDay: 'takings',
  reopenDay: 'takings',
  saveTable: 'menu',
  saveArea: 'menu',
  saveGroup: 'menu',
  saveCategory: 'menu',
  saveItem: 'menu',
  saveAddonGroup: 'menu',
  importMenu: 'menu',
  saveDiscount: 'setup',
  saveOffer: 'setup',
  saveMaterial: 'stock',
  moveStock: 'stock',
  saveRecipe: 'stock',
  saveSettings: 'setup',
  saveUser: 'setup',
  clock: 'hours',
};

export const QUERY_PERMISSIONS = {
  snapshot: 'any',
  order: 'floor|orders|kitchen',
  kots: 'kitchen',
  fulfilment: 'delivery|bill|kitchen',
  orders: 'orders',
  findBill: 'orders',
  customers: 'floor|customers',
  customer: 'customers',
  dues: 'bill',
  reservations: 'book',
  feedback: 'customers',
  cash: 'cash',
  notifications: 'any',
  stock: 'stock',
  menuAdmin: 'menu',
  hours: 'hours',
  report: 'takings',
  dashboard: 'takings',
  dayPreview: 'takings',
  days: 'takings',
  audit: 'takings',
  admin: 'setup',
};

export const allowed = (user, needs) => needs.split('|').some((ability) => can(user, ability));

/** Throws unless the tables above name exactly the operations that exist. */
export function checkPermissions(commands, queries) {
  const gaps = [];
  for (const [label, real, listed] of [
    ['command', commands, COMMAND_PERMISSIONS], ['query', queries, QUERY_PERMISSIONS],
  ]) {
    for (const name of Object.keys(real)) if (!listed[name]) gaps.push(`${label} ${name} has no permission`);
    for (const name of Object.keys(listed)) if (!real[name]) gaps.push(`${label} ${name} does not exist`);
  }
  const known = new Set(['any', ...Object.values(ROLES).flatMap((role) => role.can)]);
  for (const needs of [...Object.values(COMMAND_PERMISSIONS), ...Object.values(QUERY_PERMISSIONS)]) {
    for (const ability of needs.split('|')) if (!known.has(ability)) gaps.push(`nobody can hold "${ability}"`);
  }
  if (gaps.length) throw new Error(`Refusing to start: ${gaps.join('; ')}`);
}

/* ------------------------------------------------------------------ sync --- */

/**
 * Which way each kind of record travels. This is the whole safety argument.
 *
 *  up   - written only by the till that made it. Other tills may keep a
 *         read-only copy, but nothing in the cloud can alter this till's bills.
 *  both - the later change wins, by the database's clock.
 *
 * Any kind not listed never leaves the device: PIN hashes, sessions, lockouts,
 * the sync cursor, connection settings, counters and the outbox.
 */
export const SYNC = {
  orders: 'up', ledger: 'up', cash: 'up', days: 'up', audit: 'up', stockMoves: 'up', feedback: 'up',
  settings: 'both', areas: 'both', tables: 'both', groups: 'both', categories: 'both', items: 'both',
  addonGroups: 'both', discounts: 'both', offers: 'both', customers: 'both', reservations: 'both',
  materials: 'both', recipes: 'both', attendance: 'both', users: 'both',
};

export const DEVICE_ONLY = ['secrets', 'sessions', 'attempts', 'device', 'counters', 'ops'];
export const KINDS = [...Object.keys(SYNC), ...DEVICE_ONLY];
