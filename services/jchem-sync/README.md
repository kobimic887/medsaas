# Instant JChem stock sync

Keeps the Pyxis stock equal to the vial table in Instant JChem. One direction: nothing is written back.

```
Instant JChem → sync-to-postgres.groovy → jchem.stock_vials → publish-to-pyxis.mjs → live shop amounts
                                          (tonomitosql on the scientific host)
```

**State:** not installed on the scientific host. An earlier revision of the script ran inside Instant JChem
against the demo database (10 vials). Installing or publishing to live stock needs the owner's approval.

| File | Purpose |
| --- | --- |
| `sync-to-postgres.groovy` | Data tree script for Instant JChem 25.3. Sends every vial of the open table. |
| `schema.sql` | `jchem` schema, `apply_sync()` and the `jchem_writer` / `jchem_viewer` roles. |
| `pyxis.sql` | Views beside the real tables: `jchem.pyxis_stock` (each searchable compound with its current amount) and `jchem.not_in_pyxis`. |
| `publish-to-pyxis.mjs` | Publishes the totals as the active availability snapshot the shop already uses. |
| `test.sql` | Checks for `apply_sync`, rolled back. Needs an empty mirror: use a throwaway database. |

`public.molecules` is deliberately not updated. Any write there makes the identifier lookup stale (slow ID
searches until rebuilt), and once a snapshot is active the shop takes amounts only from the snapshot.
A compound that is new in Instant JChem gets an amount at once but is searchable only after a
[stock structure import](../../docs/DATA-STOCK-COMPOUNDS.md); `jchem.not_in_pyxis` lists those.

## Setup

1. As the database owner run `schema.sql`, then `pyxis.sql`, and set both passwords with `\password`.
2. On the Instant JChem computer create `%USERPROFILE%\pyxis-jchem-sync.properties`, readable only by that user:

   ```
   url=jdbc:postgresql://HOST:5432/tonomitosql?sslmode=require
   user=jchem_writer
   password=...
   ```

   The host accepts database logins over Tailscale, not from the local network. Check `pg_hba.conf` first.
3. Add the Groovy file as a script on the stock data tree. It needs the fields `Structure`, `VIAL`, `MAIN_BAS`,
   `CURRENT_NETTO_MG` and `CURRENT_AMOUNT_UM`. Save edits, choose Show All, run it.
4. On the scientific host, from a release holding this directory, `services/owned-search`, `scripts`, `shared` and `server/utils`:

   ```bash
   PGHOST=127.0.0.1 PGDATABASE=tonomitosql PGUSER=jchem_viewer PGPASSWORD_FILE=<file> \
     bun services/jchem-sync/publish-to-pyxis.mjs --dir /srv/pyxis/search/stock-availability --dry-run
   ```

   Compare the counts, then run without `--dry-run`. When this feed takes over, stop
   `pyxis-stock-availability-refresh.timer`, so a CompChem dump cannot replace it.
   Roll back with `stockAvailability.mjs activate <older date>`.

## Guards

One run is one transaction. It is refused, keeping the previous stock, when rows are hidden, a vial appears
twice, over 0.1% of vials have an unusable code or amount, or over 5% of vials or compounds would disappear.
Publishing has the same 5% guard, and restores the previous snapshot if the search service does not confirm.

Measured with 1,150,000 synthetic vials: first `apply_sync` 48 s, a repeat with one change 20 s, publishing 8 s.
Reading that many rows out of Instant JChem has not been measured, and starting it on a timer is untested.

## Demo Home

`client/stock-review/home-postgres.mjs` is the real Home page over the mirror with a fake session. From `client/`,
with Bun, `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER=jchem_viewer` and `PGPASSFILE_RAW` (a file holding only the password):

```bash
DEMO_HOST=127.0.0.1 DEMO_PORT=4219 bun stock-review/home-postgres.mjs
```

There is no login, so bind it only to localhost or a private network address. Only stock similarity
search works (Morgan with Tanimoto or Dice), and each search reads Postgres again.
