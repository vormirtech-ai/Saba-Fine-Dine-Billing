import { suite, test, throws, equal, ok } from './kit.mjs';
import { COMMANDS } from '../app/src/shared/commands.js';
import { QUERIES } from '../app/src/shared/queries.js';
import { checkPermissions, can, allowed, COMMAND_PERMISSIONS, QUERY_PERMISSIONS } from '../app/src/shared/config.js';

suite('permissions');

test('every command and query is classified, and an unlisted one stops the till', () => {
  checkPermissions(COMMANDS, QUERIES);
  throws(() => checkPermissions({ ...COMMANDS, sneakIn() {} }, QUERIES), /sneakIn has no permission/);
  const { settle, ...missing } = COMMANDS;
  throws(() => checkPermissions(missing, QUERIES), /settle does not exist/);
  ok(settle);
});

test('each role reaches its own screens and nothing more', () => {
  const role = (name) => ({ id: name, role: name });
  equal(can(role('manager'), 'takings'), false);
  equal(can(role('waiter'), 'bill'), false);
  equal(can(role('captain'), 'menu'), false);
  equal(can(null, 'any'), false);
  equal(can(role('made-up'), 'floor'), false);
  equal(allowed(role('waiter'), QUERY_PERMISSIONS.report), false);
  equal(allowed(role('manager'), QUERY_PERMISSIONS.dayPreview), false);
  equal(allowed(role('kitchen'), COMMAND_PERMISSIONS.setKotStatus), true);
  equal(allowed(role('kitchen'), QUERY_PERMISSIONS.orders), false);
  equal(allowed(role('delivery'), COMMAND_PERMISSIONS.setFulfilment), true);
  equal(allowed(role('delivery'), QUERY_PERMISSIONS.kots), false);
});
