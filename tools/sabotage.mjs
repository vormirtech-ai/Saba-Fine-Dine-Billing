/**
 * `npm run sabotage`: breaks one rule at a time, in a temporary copy, and
 * checks that the tests notice. A safety test that cannot fail tests nothing.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

// [what is broken, file, the code to find, what replaces it, the suites that must notice]
const BREAKS = [
  ['Windows start-up check glues "file://" on', 'server/main.js', 'import.meta.url === pathToFileURL(process.argv[1]).href', 'import.meta.url === `file://${process.argv[1]}`', 'server'],
  ['removing a payment needs nobody', 'app/src/shared/commands.js', "approve(ctx, 'void', reason, 'Removing a payment needs a manager and a reason.')", 'ctx.user', 'service'],
  ['removing the service charge needs nobody', 'app/src/shared/orders.js', "approve(ctx, 'discount', reason, 'Removing the service charge needs a manager.')", 'ctx.user', 'service'],
  ['a paid bill can be split', 'app/src/shared/commands.js', "refuse('Money has already been taken for this bill, so it cannot be split.')", 'void 0', 'service'],
  ['any payment name is accepted', 'app/src/shared/orders.js', "method === 'OTHER' && !settings.otherPayments.includes(other)", 'false', 'service'],
  ['payments are not written to the audit trail', 'app/src/shared/orders.js', "audit(u, ctx, 'PAYMENT', `Took", "void (() => {})('PAYMENT', `Took", 'service'],
  ['dishes can move onto a printed bill', 'app/src/shared/commands.js', "there.some((o) => o.status !== 'OPEN')", 'false', 'service'],
  ['each split part is rounded by itself', 'app/src/shared/commands.js', 'child.fixed = cut.fixed;', '', 'service'],
  ['cancelling does not ask for a password', 'app/src/shared/commands.js', "const approver = ctx.approver || (ctx.shared && can(ctx.user, 'cancel') ? ctx.user : null);", 'const approver = ctx.approver || ctx.user;', 'service'],
  ['any phone signs in with any role', 'app/src/shared/sync.js', "if (kind === 'users') {", "if (kind === 'users' && false) {", 'accounts'],
  ['an older order copy replaces a newer one', 'app/src/shared/sync.js', 'if (local && (Number(incoming.rev) || 0) < (Number(local.rev) || 0)) return undefined;', '', 'accounts'],
  ['a switched-off login keeps working', 'app/src/shared/sync.js', 'else if (local?.active) await till.applyStaff({ ...local, active: false });', '', 'accounts'],
  ['a closed day is not locked', 'app/src/shared/orders.js', 'if (closed && at <= closed.closedAt)', 'if (false)', 'service'],
  ['a repeated request runs twice', 'app/src/shared/till.js', "unit.put('ops', { id: op, name, result, at: now() });", '', 'service'],
  ['wrong PINs are not counted', 'app/src/shared/till.js', 'entry.fails += 1;', '', 'service'],
  ['a switched-off account stays signed in', 'app/src/shared/till.js', 'return user?.active ? publicUser(user) : null;', 'return user ? publicUser(user) : null;', 'service'],
  ['the server does not check roles on its own routes', 'server/app.js', 'if (!allowed(user, route.needs))', 'if (false)', 'server'],
  ['requests from other websites are accepted', 'server/app.js', 'if (origin && origin !==', 'if (false && origin !==', 'server'],
  ['long lines run off the printer paper', 'server/printer.js', 'line.length + 1 + word.length > room', 'false', 'server'],
  ['the cloud can change this till’s bills', 'app/src/shared/sync.js', 'if (!incoming.origin || incoming.origin === device) return undefined;', '', 'sync'],
  ['the cloud can hand out roles', 'app/src/shared/sync.js', "if (kind === 'users') {", "if (kind === 'never') {", 'sync'],
  ['a full page of records is cut in half', 'app/src/shared/sync.js', 'if (full) {', 'if (false) {', 'sync'],
  ['records are replaced before they are merged', 'app/src/shared/sync.js', 'await apply(found.data);', '', 'sync'],
  ['work leaves the outbox without checking for newer edits', 'server/store.js', 'DELETE FROM outbox WHERE key = ? AND seq = ?', 'DELETE FROM outbox WHERE key = ? AND ? > 0', 'server'],
  ['payments wait in the offline queue', 'app/src/net/client.js', "const QUEUEABLE = ['sendKot', 'setKotStatus'];", "const QUEUEABLE = ['sendKot', 'setKotStatus', 'settle'];", 'sync'],
  ['a tip is counted as part of the bill', 'app/src/shared/pricing.js', 'balance: bill.total - paid - waived', 'balance: bill.total - paid - waived - (order.tips || []).reduce((n, t) => n + t.paise, 0)', 'service'],
];

let missed = 0;
const only = process.argv[2] || ''; // part of a name, to run just those
const chosen = BREAKS.filter(([what]) => what.includes(only));
for (const [what, file, find, replace, suite] of chosen) {
  const copy = mkdtempSync(join(tmpdir(), 'saba-sabotage-'));
  try {
    for (const part of ['app', 'server', 'tests', 'tools', 'package.json']) cpSync(join(root, part), join(copy, part), { recursive: true });
    const path = join(copy, file);
    const code = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
    if (code.split(find).length !== 2) {
      missed += 1;
      console.log(`  STALE   ${what}: the code to break was not found exactly once in ${file}`);
      continue;
    }
    writeFileSync(path, code.replace(find, () => replace));
    const run = spawnSync(process.execPath, ['tests/all.mjs', suite], { cwd: copy, encoding: 'utf8', timeout: 120_000 });
    const failure = /^ {2}FAIL {2}(.*)$/m.exec(run.stdout)?.[1];
    if (failure) console.log(`  caught  ${what}\n          by "${failure}"`);
    else {
      missed += 1;
      console.log(`  MISSED  ${what}${run.status ? ` (the tests stopped: ${run.stderr.slice(0, 200)})` : ''}`);
    }
  } finally {
    rmSync(copy, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
console.log(`\n${chosen.length - missed} of ${chosen.length} caught`);
process.exit(missed ? 1 : 0);
