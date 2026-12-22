# Compound shop

## Buying compounds

1. Open Simulation and search **Pyxis stock** or **Macrocycles** (All/Real/Virtual).
2. Choose an available pack and **Add to cart**, or check rows and **Order selected**
   to add their displayed packs together and open review. Bulk additions are atomic:
   an unavailable pack or a fourth distinct compound leaves the basket unchanged.
   RPX and VPX offer 1, 2 and 5 mg
   where applicable; stock has the workbook's additional sizes, bounded by the
   source row's available mg. Virtual compounds are labelled made to order.
3. Open the cart and **Review order** to visit `/dashboard/review-order`. Adjust
   quantities there and check exact structure drawings, packs and the authoritative
   server quote. Basket changes invalidate the previous quote. **Download quote CSV**
   exports ID, SMILES, source, pack size, quantity, EUR and charged prices for approval
   before payment; signed offer tokens are excluded. Spreadsheet-sensitive values
   receive a leading apostrophe; raw chemical-file consumers must remove that guard.
4. Enter billing and shipping addresses, or edit the private defaults saved at
   signup. Choose **Submit order**. No card or payment is required. The app
   rechecks offers, availability and prices, and stores the addresses with the
   compound list, pack sizes and quantities. A confirmed submission clears only
   matching cart lines. Changing the order does not update the signup defaults.
5. Open **Compound orders** for saved orders and line-item CSV. The newest 50 load
   first; **Show older orders** loads the rest, 50 at a time.
   **Order again** looks each line up by code, checks that the structure is the
   same, and adds current offers to the cart for review. It never submits an order
   or reuses an old price. Lines that are gone, changed price or do not fit the
   cart are named. Submitted orders remain unpaid. Only verified card orders are marked paid.
   Open compounds/ChEMBL is discovery-only.

Staff can record an offline order in **Pyxis Admin → customer → Orders** with
compound codes, milligrams per pack, quantities and both addresses. These records
have no quoted price. An absent price must never be presented as zero.

In **Pyxis Admin**, select an active customer to add or change their contact
name, phone and default billing or shipping address. Either default can be
left blank. New orders can use these defaults. Existing orders stay unchanged.

To correct a submitted manual order or a paid order, edit the addresses on
that order and save both addresses. This changes only that order and preserves
its amounts, payment and fulfillment state. If someone else has edited the
addresses, reopen the record and review their changes before saving again.

The Stripe checkout API remains available to existing clients. Its payment and
webhook rules below apply only to card orders.

Old supplier basket entries cannot be purchased; remove them and search the owned
catalog again. Offers last 24 hours; expired offers require a new search. Orders
contain at most three distinct compounds (source plus row ID), up to ten packs per
line. Multiple pack sizes of one compound count as one distinct compound.

## Price and availability policy

`shared/compoundPriceBook.js` is the shared price book. Stock uses the December 2025 USD list’s
1–10 tier, with dedicated LAS and PRO columns. RPX and VPX use the Pyxis EUR
workbook’s 1–3 tier. Virtual small molecules use VPX prices. The order limit
is three distinct compounds. EU browser time zones pay EUR, all others USD.
The server keeps each source price exact in its listed currency and converts
the other at 1 EUR = 1.1367 USD, rounded to cents per pack. There is no customer currency switch and no live exchange
rate. Both are sale prices, not estimates. Changes
to the price book require a version change and an explicit review before payment.
No Asinex catalog or supplier repricing endpoint participates.

Stock and real-macrocycle quantities and lead times come from the imported files.
They are dated snapshots. Basket validation caps aggregate requested mg against
the snapshot; it does **not** reserve inventory across customers or decrement the
scientific source database. Virtual packs are made to order. Operational stock,
synthesis, delivery and refunds are handled by the merchant after payment.
See [prices and stock availability](STOCK-AVAILABILITY.md) for the field mapping
and the offline weekly availability snapshot.

## Orders and fulfillment

The application stores `compound_orders` in its existing Mongo database, separately
from credit purchases. Orders preserve codes, pack sizes, quantities and contacts.
Catalog orders also preserve the source, row, structure, price and exchange-rate
version. Stripe IDs and payment timestamps apply only to card orders. The browser only reads orders owned
by its username and company; tenant owner roles do not grant global shop access.

Verified Stripe Checkout events or an authenticated server-side Stripe retrieval
can mark an order paid. Return URL parameters never prove payment. Stripe session
creation is idempotent and persists its exact parameters before the API call. An
uncertain response reuses that request; old uncertain requests require support
review rather than risking a second charge. Paid state cannot regress to unpaid.

Payment leaves `fulfillmentStatus: pending`. Pyxis staff can mark paid, non-cancelled
orders completed or reopen them as pending in Pyxis Admin. The order records the
last staff ID and update time; this changes neither payment nor credits.
Fulfillment is arranged separately. There is no automated supplier
ordering, stock reservation, dispatch integration, or shipment tracking in this
slice. Refunds made in Stripe are not yet synchronized into the application order
status. These are operational limitations, not reasons to charge twice or grant
simulation credits for a compound purchase.

## Verification and release

`bun run test:compound-shop` covers signatures, workbook values, stock limits,
HTTP checkout concurrency/retries, ownership, webhook signatures/payment checks,
and client cart lifecycle. `bun run test:catalog-pricing` protects retired catalog
paths and existing one-time credit purchases. The full CI includes shop tests.

For browser testing, search → select pack → add → cart → review can be exercised
without payment. Completing checkout on full staging uses the configured real
Stripe account and real application records. Use the isolated fixture for automated
payment completion; never submit a real card merely to verify code.

Server deployments must include the repository's `shared/` directory. Existing JWT,
Stripe and Mongo configuration are reused; no new credentials are required. Normal
and staging frontends must be built separately, and `/staging/` return URLs must
stay under that prefix. Before accepting payments, verify the Stripe account's
registered `checkout.session.completed` endpoint runs the compound-order handler.
A staging return can reconcile payment, but a production webhook still running old
code cannot update compound orders when the buyer closes the browser. Do not call
that combination a fully released shop. The dataset files and indexes remain on the scientific
host; order snapshots in Mongo are ordinary application records.
