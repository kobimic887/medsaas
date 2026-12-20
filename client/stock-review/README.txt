PYXIS DISCOVERY    /    INSTANT JCHEM STOCK REVIEW
For the inventory owner and IT team · Synthetic data only

START HERE
Open Pyxis.html in a browser after extracting the folder. This is a separate
build of the Pyxis dashboard. The stock screens are a proposal. Login, other
modules, checkout and live services are excluded. No credentials are needed.
The offline version replays reads from the supplied SQLite example.
Stock-review.pdf shows the same workflow in local database mode.

A TWO-MINUTE TEST
1. In Stock refresh, leave the first scenario selected and click Check stock.
   Vial 101 falls from 3 to 1 mg. Vial 102 remains at 2 mg. TST 000001 now
   totals 3 mg instead of 5. The current column stays at 5 until you apply.
2. Open Shop preview before applying. A 5 mg request still fits. Return to
   Stock refresh, click Apply to sandbox and open Shop preview again.
   The 5 mg pack is gone from available sizes. The request control deliberately
   lets you test unavailable sizes. Try one 2 mg pack, then two. Only one fits.
3. In Stock refresh select Duplicate vial ID and check again. The batch is
   refused. The shop keeps 3 mg. Try Missing vial for a second refusal.
4. Select Both vials run out, check and apply. The compound stays visible
   with 0 mg and no eligible packs. Reset demo restores the original stock.
   Reloading clears the tab's history. Each scenario starts from the original
   sample independently. No stock is reserved or written back.
5. Technical review shows the query, field definitions and reader source.

REPRODUCE THE READ
With Node.js 24 or later, open a terminal in the extracted folder and run

    node demo.mjs

Open http://127.0.0.1:4197/ on the same computer. The heading should read
"Local SQLite reader". Check stock runs the connector again on each click.
The terminal prints the time, scenario and outcome. Stop with Ctrl+C.
No npm install, external service, database credentials or network share needed.

demo.mjs creates a temporary SQLite file for each scenario, including an
extra private field deliberately excluded from the view. Its fixture writer
closes before connector.mjs opens the file read-only. The reader uses a fixed
SELECT. Only the five named scenarios are accepted. The process removes the
temporary sample after each check. The browser rejects responses that differ
from the samples verified at build time. The initial stock is always a fixture.

WHAT THE DEMO PROVES
The three valid sample totals were compared with the Pyxis stock importer.
Pack sizes were generated with the Pyxis shop offer logic. The displayed
quantity check runs locally. It does not issue an order, quote or reservation.
The database is SQLite. The proposed view and column names are illustrative.
No connection to an Instant JChem installation or automatic job has been tested.

PROPOSED PILOT
The data owner can run a scheduled export internally without giving Pyxis
a database login. Alternatively, IT could authorize a read-only account for
one view. Confirm the database product, supported access method, units,
stable vial identifiers, exclusion rules and refresh interval first.
A view limits returned columns. SQLite in this example does not demonstrate
database user permissions. IT should enforce and verify those on its system.

Agree on a source timestamp and independent expected counts. Reconcile a
sample with the inventory owner, then compare a full refresh with the current
feed. Define alerts for stale data, missing rows and unexpected changes.
Keep the previous accepted snapshot until the replacement is reviewed.
Switching the real shop or scheduling reads requires separate approval.
