-- Pyxis side of the mirror. Run after schema.sql in the Pyxis scientific database (tonomitosql).
-- Views only: public.molecules is never written. Any write there makes the identifier lookup
-- (services/owned-search/stock_ids.py) stale and ID searches slow. The shop does not read amounts
-- from that table either; publish-to-pyxis.mjs feeds what it reads.
\set ON_ERROR_STOP on
BEGIN;
-- The newest stock dataset is the one Pyxis searches (dates in the names sort correctly).
CREATE VIEW jchem.pyxis_stock AS
  SELECT m.id AS molecule_id, m.metadata ->> 'MAIN_BAS' AS main_bas, m.canonical_smiles,
         m.metadata ->> 'CURRENT_TOT_NETTO_MG' AS imported_mg,
         coalesce(t.total_mg, 0) AS current_tot_netto_mg, coalesce(t.total_um, 0) AS current_tot_amount_um,
         coalesce(t.vials, 0) AS vials, t.changed_at
  FROM public.molecules m
  LEFT JOIN jchem.stock_totals t ON t.main_bas = m.metadata ->> 'MAIN_BAS'
  WHERE m.dataset_id = (SELECT id FROM public.datasets WHERE name LIKE 'Stock compounds — ____-__-__' ORDER BY name DESC LIMIT 1);
COMMENT ON VIEW jchem.pyxis_stock IS 'Every stock compound Pyxis can search, with its current Instant JChem amount. imported_mg is the old import.';

CREATE VIEW jchem.not_in_pyxis AS
  SELECT t.* FROM jchem.stock_totals t
  WHERE NOT EXISTS (SELECT 1 FROM jchem.pyxis_stock p WHERE p.main_bas = t.main_bas);
COMMENT ON VIEW jchem.not_in_pyxis IS 'In Instant JChem but not searchable in Pyxis until the next structure import.';
GRANT SELECT ON jchem.pyxis_stock, jchem.not_in_pyxis TO jchem_viewer;
COMMIT;
