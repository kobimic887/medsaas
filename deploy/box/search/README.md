# Search on the workstation

Production and staging use the workstation's combined search and native stock
database through the [search and stock API tunnels](../tunnels/README.md).
The former search host is retained for rollback. Verify the current snapshot
and any database writes before returning traffic to an older copy.

## What is on the box

| Part | Location | Notes |
|---|---|---|
| Release | `/srv/pyxis/search/releases/<sha>`, `current` link | same immutable `git archive` as the source host |
| Similarity index | `/srv/pyxis/search/macrocycle-index` | RPX, VPX, smallvirtual (`*.fpb`, `*.rows.csv`, manifests) |
| Graph screens, stock IDs | `/srv/pyxis/search/owned-search-graph` | |
| Stock availability | `/srv/pyxis/search/stock-availability` | keep the dated symlink to the `.revision-*` directory |
| Graph Python | `/srv/pyxis/venvs/search` | Python 3.12 via `uv`, pip `rdkit==2023.9.3`, `numpy==1.26.4` |
| Stock database (Docker) | `/srv/pyxis/tonomitosql` (Compose project `tonomitosql`) | the verified first copy, kept stopped as a fallback; `compose.box.yml` publishes the API on `127.0.0.1:8100` only |
| Stock database (native) | `postgresql@18-main`, database `tonomitosql`, port `5432` (host and Docker bridge access governed by `pg_hba.conf`) | Ubuntu PostgreSQL 18 + `postgresql-18-rdkit`; sizing in `/etc/postgresql/18/main/conf.d/90-pyxis.conf` |
| Unit | [`pyxis-search.service`](pyxis-search.service) | enabled locally; loopback `8276` |

The graph screens were built with RDKit 2023.09.3. Canonical hashes from any other
RDKit can differ and silently miss exact matches, so never point
`OWNED_SEARCH_PYTHON` at the system Python. `serve.py` reaches the stock database
only through `docker exec tonomitosql-api-1`, so the Compose project name must
stay `tonomitosql`. The application's stock similarity search
(`TANIMOTO_API_BASE`) is a separate HTTP path to the stock API, not the combined
service.

## Copying the stock database

`pg_dump -Fc` streamed through `zstd` (about 15 minutes, limited by the source
host converting `mol` values to text), then `pg_restore -j 16` (about 17 minutes).
Roles are not in the dump: create every non-superuser owner first, as `NOLOGIN`, so
schema ownership and grants restore unchanged without copying passwords. Then
compare extensions, RDKit version, row counts, datasets and indexes with the source,
and rerun a fixed similarity and substructure query on both databases.

## Native PostgreSQL copy

The site asked for PostgreSQL with RDKit outside Docker. The same dump was restored
into Ubuntu's PostgreSQL 18 with its RDKit package (extension 4.7.0, newer than the
container's 4.6.1). Two grants failed because `mol_from_ctab` and `qmol_from_ctab`
changed signature; nothing else differed. [`stock-db-check.sql`](stock-db-check.sql)
gave identical output on both copies: table list, row counts, stored fingerprint
bytes, Morgan similarity and substructure results, and canonical SMILES output.

The `postgres` user cannot traverse `/srv/pyxis` (mode 0750). Put a dump under
`/var/lib/postgresql` before `pg_restore -j`, and delete it afterwards. The
stock API uses native PostgreSQL via the Docker host gateway. Install
[`tonomitosql.compose.box.yml`](tonomitosql.compose.box.yml) as `compose.box.yml`
beside the stock API's `docker-compose.yml`. Always use both files together.
The override removes the API's database dependency and keeps the old database
behind an inactive profile. Keep the fallback stopped. A profile change alone
does not redirect the API.

After a restore, check `/graph/health` for `stockIdLookup: ready`. Restored
write counters can invalidate the copied lookup. Rebuild it using the
[stock identifier procedure](../../../services/owned-search/README.md#stock-identifier-lookup)
and repeat parity. Keep the default PostgreSQL `random_page_cost` unless the
stock substructure query has been measured with the proposed setting.

## Parity check

Run [`parity.py`](parity.py) on each host against its own loopback service and diff
the first four columns. It covers ID, exact, substructure and similarity on stock,
RPX, VPX and smallvirtual. Stock requests need the configured dataset name and id,
as the application sends them. Every response must hash identically; the last
column is timing only.

## Moving traffic

This needs owner approval and follows [the cutover runbook](../../../docs/ARRIVAL-RUNBOOK.md):
check the native database, API and unit; add reverse tunnels from the box for the combined
service and the stock API; move only the matching application settings; verify
through staging, then production; keep the source host intact as rollback. Move the
weekly stock-availability refresh at the same time and disable it on the source, so
the two copies never diverge.
