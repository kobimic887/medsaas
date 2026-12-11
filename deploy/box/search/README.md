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
| Stock database | `/srv/pyxis/tonomitosql` (Compose project `tonomitosql`) | `compose.box.yml` publishes the API on `127.0.0.1:8100` only |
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
