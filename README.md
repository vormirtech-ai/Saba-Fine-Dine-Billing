> **Moved.** This is an old copy. Saba now runs at https://vormirtech-ai.github.io/saba-pos/ (repository `saba-pos`), and this site's address sends visitors there.

<p align="center"><img src="app/assets/saba-logo.png" alt="Saba Fine Dine" width="160"></p>

# Saba Restaurant Suite

Table service, kitchen tickets (KOT), billing, customers, stock and reports for a
restaurant. It keeps working when the internet is down, and there is nothing to
install except Node.js for the server version.

![Table View](docs/images/tables.png)
![Order screen](docs/images/order.png)

## Two versions, one set of rules

| | Server version | Browser version |
|---|---|---|
| **Best for** | A restaurant with several screens | One till, or trying Saba out |
| **Where records are kept** | On the till computer (SQLite) | In one browser (IndexedDB) |
| **Other screens** | Phones, tablets and laptops on the same wi-fi, all live | Each browser is a separate till |
| **Printing** | Network and shared thermal printers, or the print window | The print window |
| **Start it with** | `npm start` | `npm run browser`, or GitHub Pages |

GitHub Pages can only host the **browser version**, because it serves files and
cannot run a server. Every visitor gets their own separate, empty till. Nobody
can see your records by visiting the page.

## Try it

You need [Node.js](https://nodejs.org) 22.13 or newer. There is no `npm install`.

On Windows, open the Saba folder, click the address bar, type `cmd` and press
Enter. In that window, run this once:

```
npm run windows
```

It puts a **Saba** shortcut on the Desktop: double-click it from then on. Windows'
Smart App Control blocks `start.bat` when it came from the internet, and the
shortcut starts the signed Node.js program instead, so nothing is blocked.

On a Mac, run `start.command`. Anywhere, you can also run:

```
npm start
```

Open the address it shows. The **Admin PIN is shown once**, the first time, so
write it down. If you lose it, run `npm run recover` on the till computer.

For the browser version, run `npm run browser` and open http://localhost:8090.
Do not open `index.html` by double-clicking it: browsers block apps started that
way. **A lost Admin PIN cannot be recovered in the browser version.**

Saba starts with the Saba Fine Dine menu and sample tables. Change them in
Configuration. To train staff, tick **practice menu** when setting up a till
(or start the server with `SABA_MENU=practice`); it is also the menu the tests use.

## Guides

- [Installing it](docs/INSTALL.md): till computer, other screens, printers, sharing and GitHub Pages
- [Using it](docs/USING.md): a day in the restaurant, for staff and the owner
- [How it is built](docs/DEVELOPER.md): for whoever maintains it next
- [Every feature, and what is not built](docs/FEATURES.md)

## Before using it with real customers

- **Set your taxes.** Saba charges no tax until you add it under Configuration,
  Tax and Charges. Check the rates and the bill format with your accountant.
- **Copy backups to another drive.** The server saves one when it starts and once
  a day, but to the same computer. In the browser version, clearing the site's
  data deletes everything, so save backups yourself.
- **Use a private staff wi-fi.** The server version uses plain http, so do not
  put guests on the same network or open it to the internet.
- **Try your printers.** They have been tested with a simulated printer, not a
  real one.

## Security, plainly

- The till checks every action against the person's role. Hiding a button is
  never the only protection.
- On the server version, staff screens cannot get around those checks. In the
  browser version, anyone who controls that browser can change its records, so
  treat it as you would an unlocked cash drawer.
- PINs are stored scrambled (scrypt on the server, PBKDF2 in the browser). They
  are never shared, and are not in backups.
- Removing money from a bill needs a reason and somebody allowed to approve it,
  and it is kept in an audit trail. [Who can do what](docs/USING.md#who-can-do-what)
- **Staff logins (optional)** put the website on Supabase so every phone signs in
  to one restaurant. Only active staff can read or change the records, and only
  the Admin manages logins and roles. The anon key in `app/src/cloud.js` opens
  nothing on its own. Never use the `service_role` or secret key.
  [Set it up](docs/INSTALL.md#one-link-for-every-phone-staff-logins)
- Records that arrive from the shared database cannot change this till's own
  bills, give anyone a role or set a PIN. They can change shared records such as
  the menu, prices, settings and customers.
- Nothing is open to the public, so guests cannot order from their own phones.

## Tests

```
npm test               94 tests: rules, server, printing, sharing, logins, both versions compared
npm run sabotage       breaks 26 rules one at a time and checks the tests notice
npm run test:browser   27 tests in real Chromium (needs Python and Playwright)
```

`npm test` uses real servers, real SQLite databases and real HTTP. Sharing is
tested against a small stand-in for Supabase. That stand-in does not run the
setup SQL, so GitHub Actions runs `app/saba-setup.sql` on a real PostgreSQL,
with a stand-in for Supabase's sign-in tables, and checks who can see and
change what. **It has not been tried on a live Supabase project.**

Not tested: real printers, Safari or Firefox, years of records, and a full
service in a working restaurant.

### Check by hand before going live

1. On two devices, open the same table and add dishes on both.
2. Print a KOT and a bill on the real printers, then try again with a printer off.
3. Turn the wi-fi off on a tablet, send a KOT, and turn it back on.
4. Settle one bill by each payment type, then compare Day End with the drawer.
5. Restore a backup on a spare computer.
6. Restart the till computer and check that Saba starts again.

## Licence

No licence has been chosen, so the usual copyright rules apply: other people may
not reuse this code. Add a `LICENSE` file if you want to allow that. The Saba
name and logo belong to their owner.
