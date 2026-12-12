# Search on the workstation (prepared, not routed)

A verified copy of the combined owned/macrocycle search and its stock database
runs on the workstation, but nothing routes traffic to it. Production and staging
keep using the current scientific data host until an approved cutover.

## What is on the box

| Part | Location | Notes |
|---|---|---|
| Release | `/srv/pyxis/search/releases/<sha>`, `current` link | same immutable `git archive` as the source host |
| Similarity index | `/srv/pyxis/search/macrocycle-index` | RPX, VPX, smallvirtual (`*.fpb`, `*.rows.csv`, manifests) |
| Graph screens, stock IDs | `/srv/pyxis/search/owned-search-graph` | |
| Stock availability | `/srv/pyxis/search/stock-availability` | keep the dated symlink to the `.revision-*` directory |
| Graph Python | `/srv/pyxis/venvs/search` | Python 3.12 via `uv`, pip `rdkit==2023.9.3`, `numpy==1.26.4` |
| Stock database (Docker) | `/srv/pyxis/tonomitosql` (Compose project `tonomitosql`) | the verified first copy, kept stopped as a fallback; `compose.box.yml` publishes the API on `127.0.0.1:8100` only |
| Stock database (native) | `postgresql@18-main`, database `tonomitosql`, `127.0.0.1:5432` | Ubuntu PostgreSQL 18 + `postgresql-18-rdkit`; sizing in `/etc/postgresql/18/main/conf.d/90-pyxis.conf` |
| Unit | [`pyxis-search.service`](pyxis-search.service) | installed **disabled**; loopback `8276` |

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
combined service and stock API still reach the Docker copy through
`docker exec tonomitosql-api-1`. Pointing them at the native database is a
separate change: it needs the API container to reach the host, plus a rerun of
`parity.py`. Keep only one copy writable, so the two never drift apart.

## Parity check

Run [`parity.py`](parity.py) on each host against its own loopback service and diff
the first four columns. It covers ID, exact, substructure and similarity on stock,
RPX, VPX and smallvirtual. Stock requests need the configured dataset name and id,
as the application sends them. Every response must hash identically; the last
column is timing only.

## Before routing traffic

This needs owner approval and follows [the cutover runbook](../../../docs/ARRIVAL-RUNBOOK.md):
start the database, API and unit; add reverse tunnels from the box for the combined
service and the stock API; move only the matching application settings; verify
through staging, then production; keep the source host intact as rollback. Move the
weekly stock-availability refresh at the same time and disable it on the source, so
the two copies never diverge.
