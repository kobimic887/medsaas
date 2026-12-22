# Protein folding

Read before changing OpenFold3 requests, polling, viewers or folding history.
Update it in the same change as the behavior. Index: [AGENTS.md](../../AGENTS.md).

- OpenFold3 request/result normalization lives in `client/src/utils/openfold.js`;
  folding previews use `ProteinFoldViewer.jsx`. Preserve the PDB default for docking
  when extending the shared Molstar message format to mmCIF.
- Normal/full-staging folding history uses Atlas `folding_history` through
  `server/routes/foldingHistory.js` and `server/utils/foldMongoStore.js`.
  Every operation requires both user and company ownership. Demo history remains
  ephemeral; never advertise it as durable storage. Failed saves retry existing
  coordinates without calling the prediction provider again.
  `/api/folding-history/status` advertises history independently of staging.
  Reuse fetches the full private run; list rows intentionally omit inputs.
  Large custom MSAs are trimmed only for history, never before prediction;
  reused omitted MSAs require re-entry. Save only finite confidence metrics.
- Hosted OpenFold3 `202` results use bounded same-origin status polling in
  `server/utils/nvidiaFoldResponse.js`, with the accepting key. Never resubmit
  an accepted prediction. Empty results and polling failures refund credits.
- Protein complex + glue setup uses hosted OpenFold3 with at least two protein
  chains and a ligand. It is not AlphaFold3 and does not establish glue efficacy.
  API output format `cif` is normalized to viewer/history `mmcif`; docking retains PDB.

- Only authenticated durable history POSTs parse up to 24 MiB JSON, allowing
  20 MiB of total UTF-8 text plus escaping and metadata. Demo keeps 3 MiB per
  structure and the general 8 MiB parser. Above 15 MiB BSON, store gzip bytes
  inside each blob in the same document. Reject with 413 if it still exceeds
  15 MiB. Ship the parser, validator and store together. Older readers cannot
  reopen compressed runs. Verify proxy body limits before release.
