# How Saba is built

Plain JavaScript, HTML and CSS. No build step, framework or runtime packages.

```
app/                  the static app; GitHub Pages publishes this folder
  src/shared/         every rule: money, orders, reports, the till, sync
  src/views/          screens; they never touch storage
  src/core/           page helpers, dialogs, printing, CSV, QR codes
  src/net/client.js   one interface to either till, and the offline queue
  src/db/idb.js       the only file that uses IndexedDB
  src/mode.js         says "browser"; the server replaces it with "server"
  saba-setup.sql      also shown in the app, so there is only one copy
server/               SQLite, HTTP, live updates, printers, PIN recovery
tests/                npm test
tests/browser/        Playwright tests
tests/sql/            checks the setup SQL on a real PostgreSQL
tools/                static server, sabotage checks
```

## One till, two places to keep records

`shared/till.js` is the till. The server gives it SQLite and scrypt, and the
browser gives it IndexedDB and PBKDF2. Both use the same commands, so
`tests/parity.test.mjs` compares one whole service on both. Its second test
changes one service charge and checks that the comparison fails.

Each **command** is a pure function: `(unit, ctx, args)`. It reads and changes
copies through a `Unit`. `ctx` supplies the time, user, approver, ids and invoice
numbers. A command then runs in this order:

1. Check the role, then the approver's PIN.
2. If sharing is on, rehearse the command without saving it. This shows how many
   invoice numbers it needs, and a refused command uses none. Then reserve them.
3. Take the lock, run the command, and save the records, outbox entries and
   result together.
4. Update memory, tell the screens and start printing.

PIN hashing and network requests never happen inside a storage transaction. An
IndexedDB transaction ends if it waits for either, and loses the rest of the work.

The saved result makes retries safe: a request sent twice with the same `opId`
runs once. A revision number makes a save fail if another tab or process has
saved since this one last read.

## To change something

**Add a command or query.** Write it in `commands.js` or `queries.js`, then add it
to the permission table in `config.js`. The till will not start without it.

**Add a kind of record.** Add it to `SYNC` in `config.js` (`up` or `both`), or to
`DEVICE_ONLY`. The database does not need changing. If the record builds up over
time, add a merge rule to `sync.js`.

**Let money leave a bill in a new way.** It needs `approve()` and an `audit()`
entry with the amount, reason and approver. Add a test, then add a matching
break to `tools/sabotage.mjs`.

**Add a file to the app.** List it in `sw.js`, or offline loading will fail. A
test checks the list. Change `CACHE` in `sw.js` and the version in `config.js`
for each release.

**Change how records are stored.** Add a step to `UPGRADES` in `idb.js` and raise
`VERSION`. On the server, add a migration and raise `SCHEMA`. This is still the
first version, so there are no upgrades to test yet. Add a test that opens an
old database before you release the first one.

When you find a bug, write a test that fails because of it, then fix it.

## Colours

They come from the logo and are named at the top of `app.css`. Use those names,
not new colour values. Gold marks the main action and the current choice. Red is
only for warnings and for removing things. The `btn red` and `btn redline` class
names were kept when the buttons turned gold, so no working code had to change.
Veg, non-veg, egg and status colours carry meaning and are not brand colours.
`kitchen.js`, `orders.js` and `tables.js` also hold colours for tickets and
legends, so keep those in step. Put the logo on ivory: its lettering is navy.
Normal text needs a contrast of at least 4.5 to 1.

## Sharing

`SYNC` in `config.js` is the safety argument. Read it before changing sync.

- Push first, then pull. A till combines records that build up, such as hours,
  with the shared copy before sending, in case the other till never returns. Two
  tills sending at the same instant could still overwrite one. Each keeps its
  own copy and sends the combined record on its next sync.
- The cursor uses the database's clock. Each pull starts 10 seconds early to
  catch slow writes. A write that takes longer than that to appear could be missed.
- If a page is full, rows that share its last timestamp are left for the next
  page. If the whole page shares one timestamp, every row with it is read.
- Other changes are last write wins, in the order they reach the database. An
  old offline change that arrives late can replace a newer one.

## Deliberate shortcuts

Search the code for `shortcut:`.

- **All records are kept in memory.** Move closed orders out when start-up or
  reports become slow. This has not been measured with years of data.
- **Parts of a split bill do not change stock.** The original order already did.
  If you remove a dish from a part, or cancel one, adjust the stock by hand.

## Decisions worth knowing

- The screens follow a reference video, while money and security follow the Saba
  prompt. There are no courses, seat numbers or "86" board. Half plates are
  variations with their own prices, so they are never discounts.
- A settled bill can be cancelled until the day is closed. The Saba prompt said
  to reopen it instead, but the video cancels it in one step. It always needs a
  PIN and a reason, and everything is reversed in one save.
- The Saba prompt says bills are push-only. Here, other tills also keep a
  read-only copy so the owner can see every till. Those copies can never replace
  a till's own bills, but somebody with the anon key could add false bills that
  appear in reports as another till's.
- PINs are never shared, so joining a device does not let staff sign in there
  until its Admin sets their PINs.

## Browser storage is shared

Every GitHub Pages site on one account has the same address, so they all share
IndexedDB, localStorage, caches, locks and channels. Start every name with
`STORAGE` from `config.js`, and **never change `STORAGE`**. A copy of this app
published on the same account shares the same records, unless you give the copy
its own `STORAGE` before anyone uses it. Sites there can also read and change
each other's storage, so only publish code you trust. A custom domain gives a
site its own storage. Save a backup before moving, because records do not follow.

## Failures the first build found

- `.tile.kot` and `.kot` shared a class name, which cut off the eye icon.
- A hidden notice bar moved every row of the layout up by one, so a short menu
  shrank the order screen. Rows are now placed by number.
- The top bar was 49 px too wide at 360 px, because an automatic grid column does
  not shrink. Use `minmax(0, 1fr)`.
- The finger-sized eye button covered the amount on a table. Nothing overflowed,
  so only a screenshot showed it. There is now a test.
- **3.0.0 would not start on the owner's own browser.** It called its database
  `saba`. Another app on the same GitHub Pages address already had a `saba`
  database at version 2, and two others used version 1. The browser tests always
  began with empty storage, and so did the check of the live site. 3.0.1 uses its
  own name and moves 3.0.0's records. `tests/browser/idb-3.0.0.js` is the old
  code, kept so the tests can make a real old database.
- Four of the first 23 deliberate breaks were missed. Three showed missing tests:
  a second safeguard hid one, SQLite's own outbox was never tested, and tips were
  checked against the total but not the balance. The fourth break did no harm, so
  it was replaced with one that does.
