# Feature checklist

The numbers match the feature list made from the reference video.

- **Done**: built. "Tested" names the automated test. Otherwise the screen was
  opened without errors, but not every button on it was tried.
- **Part**: some of it is missing, as described.
- **Needs setup**: needs an outside account, and the connection is not built.
- **Not built**: not started, and waiting for your decision.

Anything the video only showed as a label uses our own suggested behaviour.
Please check that those match how your restaurant works.

| ID | Feature | Status |
|---|---|---|
| 1.1 | Top bar, New Order, Bill No search, shortcuts | Done. Most shortcuts were never opened in the video, so we chose what they do |
| 1.2 | Slide-out menu | Done. Check for Updates reloads the app. There is no installation reference ID |
| 1.3 | Loading cover, no double saving | Done. Tested: service |
| 2.1 | Areas and tables | Done |
| 2.2 | Table colours | Done. Tested: browser (blank, Running KOT, printed) |
| 2.3 | Time, amount and small button on each tile | Done. Tested: browser |
| 2.4 | Blank, KOT, printed, settled | Done. Tested: browser |
| 2.5 | Extra KOT for a running table | Done. Tested: service, browser |
| 2.6 | A tile for each part of a split bill | Done. Tested: browser |
| 2.7 | Add Table, reservations, Move KOT / Items | Done. Tested: moving dishes (service) |
| 2.7 | Contactless | Not built. Saba is kept private to staff, and the button explains this |
| 2.8 | Live updates and conflict checks | Done. Tested: server, browser |
| 3.1 | Menus, categories and favourites | Done |
| 3.2 | Veg, non-veg and egg colours | Done |
| 3.3 | Search Item | Done. Tested: browser. To clear it, delete the text or choose a category |
| 3.4 | Short codes | Done. Tested: browser |
| 3.5 | Dine In, Delivery, Pick Up | Done. Tested: Dine In and Pick Up (browser) |
| 3.6 | Order icons | Done |
| 3.7 | Cart | Part. "Check Items" is only a heading until you say what it should do |
| 3.8 | Running order grouped by KOT | Done. Tested: browser |
| 3.9 | Order buttons | Done. Tested: browser, except Save & eBill and Save & KOT Print |
| 3.10 | Hold | Done. Tested: browser |
| 3.11 | Complimentary | Done. Tested: service, both versions |
| 3.12 | Bogo offers | Done. Tested: money, both versions |
| 3.13 | It's Paid, Loyalty, Feedback SMS | Part. Points are earned but cannot be spent. SMS needs setup: the choice is saved, but nothing is sent |
| 4.1–4.3 | Sizes, add-ons, minimums and maximums | Done. Tested: service, browser |
| 4.4–4.5 | Open Item, ask for a price | Done. Tested: service, browser |
| 4.6–4.7 | Dish notes and order comments | Done. Tested: service, browser |
| 4.8 | Assign staff | Done |
| 4.9 | Number of persons | Done. Tested: service, browser |
| 5.1 | Numbered KOTs with only new dishes | Done. Tested: service |
| 5.2 | Removing a sent dish | Done. Tested: service, browser. Unlike the video, it also needs a manager |
| 5.3 | KOT printing | Part. Tested with a simulated printer. No Reprint button for a single KOT, and a failed slip is not retried |
| 6.1 | Order View | Part. No Home Website or Other tabs. Delivered orders leave the list |
| 6.2 | KOT View | Done. Tested: browser. Late tickets come first |
| 6.3 | MFR, × and Limit Exceed | Done. We assumed MFR means "mark food ready" and × means "cancel this KOT". Please confirm |
| 6.4 | Kitchen and delivery steps | Part. No sound for new KOTs |
| 7.1–7.2 | Payment types and bill summary | Done. Tested: service, browser |
| 7.3 | Settle from a table | Done. Tested: browser |
| 7.4 | Accepting less than the bill | Done. Tested: service |
| 7.5 | Other payment types | Done. Tested: service, browser |
| 7.6 | Due | Done. Tested: service, browser |
| 7.7 | Part payment | Done. Tested: service, browser (Other and cash) |
| 7.8 | Split by portion, percentage or dish | Done. Tested: money, service, both versions. Only portion was saved in the browser test |
| 7.9 | Exact money, tax and rounding | Done. Tested: money. One set of tax rates for the whole menu |
| 8.1–8.2 | Discounts | Done. Tested: money, browser |
| 8.3–8.5 | Automatic customer discounts | Done. Tested: service |
| 8.6 | Coupons | Done. Tested: only that an unknown code is refused. The same discount limit applies to every role |
| 9.1–9.3 | Customer panel, details and tags | Done |
| 9.4 | Do not send any Update | Done. Saved, but Saba sends no messages itself |
| 9.5 | Customer history and reorder | Done |
| 10.1–10.2 | Orders list | Done. Tested: browser. Online Order stays empty until a platform is connected |
| 10.3 | View, Reprint, Cancel | Done. Cancelling stays possible until Day End |
| 10.4 | Cancel with a password and reason | Done. Tested: service, browser |
| 10.5 | Order Detail | Done |
| 10.6 | Configuration tiles | Done. We chose the second group, because the video cut it off |
| 10.6 | Day End and cash entries | Done. Tested: service, browser |
| 10.6 | Inventory and recipes | Done. Tested: selling and cancelling (service) |
| 10.6 | Wallet | Done. Tested: service |
| 10.6 | Manual Sync | Done. Tested: sync |
| 10.6 | Language | Part. English or Hindi headings on bills printed from a browser. The screens are in English |
| 10.6 | Currency | Done. Rates are typed in by hand |
| 11.1 | 11 reports | Done. Every report opens. Tested: figures for Sales, Item and Cover Size (service); five more give the same figures in both versions |
| 11.2 | Columns, saved choices, Excel, print | Part. Export is a CSV file that opens in Excel. Reports filter by date only |
| 11.3 | Reports match the bills | Done. Tested: service |
| 12.1 | Quick pickup billing | Done. Tested: browser |
| 12.2 | Delivery | Part. Riders and delivery steps work. Address and phone are not required, and it has no automated test |
| 12.3 | Advance orders | Part. Deposit and Send to Kitchen work. Reminders show in notifications. No calendar |
| 12.4 | Zomato, Swiggy and website orders | Needs setup. Needs approved accounts with each platform |
| 13.1 | Owner dashboard | Part. For one outlet, without a separate sidebar. Marketplace, supplier and advert areas are left out on purpose |
| 13.2 | Sales card | Done. Opened in browser tests |
| 13.3 | Online orders card | Needs setup. Not Accounted Sales needs you to define it |
| 13.4 | Payments, discount and tax cards | Done. Payments count on the day they were received, so they can differ from sales |
| 13.5 | Expenses, statistics, Revenue Leakage | Done. These are items to check, not proof that money is missing |
| 13.6 | Menu upload | Done. Tested: service. CSV only, without sizes or add-ons |
| 13.6 | Several billing screens | Done. Tested: browser |
| 13.6 | Several outlets in one app | Not built. Use a separate installation and database for each outlet. **Sharing joins tills into one restaurant, so do not use it to link outlets** |
| 13.6 | Virtual outlets | Not built |
| 13.6 | 160+ integrations | Not built |
| 13.7 | Turning features off by business type | Not built |

Also built: sharing with pairing codes, backups, staff hours, an audit trail, PIN
recovery, and opening without internet (browser version).

## Questions for you

1. What should **Check Items**, **MFR**, the KOT **×** and **Not Accounted Sales** do?
2. Should pickup bills count as paid when printed? For now, they stay unpaid
   until you tick It's Paid or settle them, so Saba never records money nobody took.
3. Should loyalty points be spendable, and how much is each one worth?
4. Do you need several outlets, virtual outlets, SMS or delivery platforms?
