# Instant JChem stock sync (demo)

Instant JChem stock table → `sync-to-postgres.groovy` → Postgres schema `jchem` → pgAdmin and a demo Pyxis Home.
One direction only: nothing is written back to Instant JChem. The live app does not read this;
it uses the weekly [availability snapshot](../../docs/STOCK-AVAILABILITY.md).

| File | Purpose |
| --- | --- |
| `schema.sql` | Tables, `jchem.apply_sync()` and the `jchem_writer` / `jchem_viewer` roles. Run once as the database owner. |
| `sync-to-postgres.groovy` | Data tree script for Instant JChem 25.3. |
| `test.sql` | Checks for `apply_sync`, all rolled back. Needs an empty mirror, so use a throwaway database. |
| `../../client/stock-review/home-postgres.mjs` | The real Home page searching the mirror, with a fake session. |

## Setup

1. Run `schema.sql`, then set a password for both roles.
2. On the Instant JChem computer create `%USERPROFILE%\pyxis-jchem-sync.properties` with `url`
   (`jdbc:postgresql://host:port/database`), `user=jchem_writer` and `password`. Restrict it to that user.
3. Add the Groovy file as a script on the stock data tree. It needs the fields `Structure`, `VIAL`, `MAIN_BAS`,
   `CURRENT_NETTO_MG` and `CURRENT_AMOUNT_UM`.
4. Save edits, choose Show All, run the script.

Each run replaces the mirror in one transaction. It is refused, keeping the previous stock, when rows are
hidden, a value is missing, a vial is duplicated, or more than 5% of vials (minimum 3) would disappear.

The script sends the whole table each time and has only been run with 10 vials. The full stock is over a
million vials: measure that, and probably send only changes, before real use. It has only been started by hand.

## Demo Home

From `client/`, with Bun, `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER=jchem_viewer` and
`PGPASSFILE_RAW` (a file holding only the password):

```bash
DEMO_HOST=127.0.0.1 DEMO_PORT=4219 bun stock-review/home-postgres.mjs
```

There is no login, so bind it only to localhost or a private network address. Only stock similarity
search works (Morgan with Tanimoto or Dice), and each search reads Postgres again.
