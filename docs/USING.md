# Using Saba

## Table colours

| Colour | Meaning | Small button |
|---|---|---|
| White | Blank | |
| Yellow | The kitchen is still cooking | Eye: open the whole order |
| Blue | Running, with nothing left to cook, or a saved bill not yet printed | Open it, or settle the bill |
| Green | Bill printed, not settled | Settle it |
| Cream | Paid, guests still there | Free the table |

## Taking an order

1. Click a blank table and choose dishes. To go faster, type a short code and press Enter.
2. Click a new dish's name to add a note, such as Spicy.
3. Click **KOT** to send it to the kitchen, or **KOT & Print** to print it too.

To add more, click the table again. Only the new dishes are sent. Use **Open
Item** for something not on the menu. **Hold** keeps an order without sending it
or taking the table. Find it under Orders, Held.

The icons above the order are: table, customer, number of guests, comment for
the kitchen, and assigned staff. **Move KOT / Items** on Table View moves a whole
table or some of its dishes. The printed KOT keeps its original table number.

## Billing

- **Save** makes the bill. **Save & Print** also prints it. **Save & eBill**
  shows text you can copy or send yourself on WhatsApp.
- Click the **small arrow** above Total for discounts, charges, tax, change and tips.
- **Settle & Save** takes the payment. Leave the amount empty to take the full bill.
  Only the Admin sees the payment controls: other staff save and print the bill,
  and the Admin settles it.
- **It's Paid** takes the payment as the bill is saved. Without it, **pickup and
  delivery bills stay unpaid** until you choose Settle under Orders.
- **Due** adds the bill to a customer's account as soon as it is saved, and needs
  their phone number. Collect it later under Configuration, Due Payment.
- **Part** takes several payments. Cash covers whatever is left.
- **Split** divides a bill equally, by percentage or by dish. Every part is its
  own bill, and the table is free once they are all settled. It cannot be undone,
  and it must be done before any payment is taken.

Only one kind of discount applies at a time, and the latest one wins, unless the
Admin has allowed a discount to be combined with others.

## Kitchen

Live View, **Kot View** shows late tickets first. **Food Is Ready** marks a
ticket as done. **MFR** marks food ready by KOT or bill number. The **×** cancels
a KOT and needs approval. Once the bill is made, remove dishes from the bill
instead. Choose **Served** when the food has gone out.

## When something goes wrong

| What you see | What to do |
|---|---|
| **The till cannot be reached** | Keep taking orders. New KOTs wait on this screen and are sent in order later. **The kitchen has not seen them yet, so tell them.** Payments cannot be taken. Stay signed in and do not clear the browser's data. |
| **Not sent** | The till refused a waiting KOT. Check the table and enter it again. |
| **Somebody changed this order on another screen** | Check the updated order, then try again. |
| **Too many wrong PINs** | Wait a minute. The Admin can also set a new PIN. |
| **Printer is not working** | Check its power, paper and cable. Use Reprint for bills. For KOTs, use Live View. |
| **Not sharing** | Keep working. Changes are sent when the connection is back. |
| **This device only** | Records are only in this browser. Save backups. |

## Closing the day (Admin)

1. Settle the open bills, or choose to carry them over.
2. Open **Day End**, count the cash drawer and enter the amount.

Expected cash is opening cash, plus cash for bills, dues, wallet top-ups, cash
tips and cash top-ups, minus refunds, expenses and withdrawals. If you pay out
cash tips, record it as a withdrawal.

Bills settled before Day End can then be cancelled only if the Admin reopens that
day. Only the most recent day can be reopened. The next day opens with the cash
you counted, so record any cash you take out or add overnight.

## Who can do what

With staff logins (see [INSTALL.md](INSTALL.md#one-link-for-every-phone-staff-logins)),
everybody signs in with a login ID and password instead of a PIN, and the Admin
sets each person's role in Configuration, Billing User Profile.

| Role | Can use |
|---|---|
| Admin | Everything. **Only the Admin settles bills and takes payment.** |
| Manager | Tables, kitchen, raising bills, customers, reservations, cash entries, menu, stock and approvals. **Not settling bills, reports or Day End.** |
| Biller | Tables, kitchen, raising bills, customers, reservations and cash entries. Not settling bills. |
| Captain | Tables, kitchen, raising bills, customers and reservations. Not settling bills. |
| Waiter | Tables and orders |
| Kitchen | Kitchen tickets |
| Delivery | Delivery orders, with the customer's address and what is left to pay |

Everyone can clock in and out, and see their own hours. Only the Admin sees
everyone's.

**A manager or Admin must approve these, with a reason:**

- removing a dish already sent to the kitchen, cancelling a KOT, or moving dishes
  to another table
- removing a payment
- removing the service charge, or lowering a bill after it has been made
- a discount above the limit (10% unless the Admin changes it)
- making an order complimentary, accepting less than the bill, or refunding a wallet

If a manager or Admin is signed in, only the reason is needed. **Cancelling a bill
always needs a manager's or Admin's PIN, as well as a reason.** A cancelled bill
stays in the list. Its payments, dues, wallet money, points and stock are
reversed in Saba. **You must still return cash, or refund a card or UPI payment,
yourself.** Tips are not reversed.

Moving a whole table does not need approval. Every approval is kept in the Audit
Trail, which only the Admin can see. Never share PINs: the trail names the
person whose PIN was used.
