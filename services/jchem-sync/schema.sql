-- Postgres mirror of an Instant JChem vial table. Run as the database owner.
-- jchem_writer may only fill staging and call apply_sync(); jchem_viewer may only read.
\set ON_ERROR_STOP on
BEGIN;
CREATE SCHEMA jchem;

CREATE TABLE jchem.stock_vials (
  vial text PRIMARY KEY CHECK (vial ~ '^[0-9]{1,20}$'),
  main_bas text NOT NULL CHECK (main_bas ~ '^[A-Z]{3} [0-9]{6,9}$'),
  current_netto_mg numeric NOT NULL CHECK (current_netto_mg BETWEEN 0 AND 1e9),
  current_amount_um numeric NOT NULL CHECK (current_amount_um BETWEEN 0 AND 1e9),
  smiles text NOT NULL CHECK (smiles <> ''),
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_vials_main_bas ON jchem.stock_vials (main_bas);

-- No primary key on purpose: apply_sync() reports duplicates by name.
CREATE TABLE jchem.staging (
  run uuid NOT NULL, vial text, main_bas text,
  current_netto_mg numeric, current_amount_um numeric, smiles text
);
CREATE INDEX staging_run ON jchem.staging (run);

CREATE TABLE jchem.sync_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  synced_at timestamptz NOT NULL DEFAULT now(),
  vials int NOT NULL, added int NOT NULL, changed int NOT NULL, removed int NOT NULL
);

CREATE VIEW jchem.stock_totals AS
  SELECT main_bas, sum(current_netto_mg) AS total_mg, sum(current_amount_um) AS total_um,
         count(*) AS vials, min(smiles) AS smiles, max(changed_at) AS changed_at
  FROM jchem.stock_vials GROUP BY main_bas;

-- Makes stock_vials equal to one complete staged export, or changes nothing.
CREATE FUNCTION jchem.apply_sync(p_run uuid, p_expected int, p_allow_large_removal boolean DEFAULT false)
RETURNS TABLE (vials int, added int, changed int, removed int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE n int; before int; a int; c int; r int; bad text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('jchem.apply_sync'));
  SELECT count(*) INTO n FROM jchem.staging WHERE run = p_run;
  IF n = 0 OR n <> p_expected THEN
    RAISE EXCEPTION 'Incomplete export: received % of % vials. Nothing changed.', n, p_expected;
  END IF;
  SELECT s.vial INTO bad FROM jchem.staging s WHERE s.run = p_run GROUP BY s.vial HAVING count(*) > 1 LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION 'Vial % appears twice. Nothing changed.', bad; END IF;

  SELECT count(*) INTO before FROM jchem.stock_vials;
  SELECT count(*) INTO r FROM jchem.stock_vials t
    WHERE NOT EXISTS (SELECT 1 FROM jchem.staging s WHERE s.run = p_run AND s.vial = t.vial);
  IF r > greatest(3, before * 0.05) AND NOT p_allow_large_removal THEN
    RAISE EXCEPTION '% of % vials are missing from this export. Nothing changed.', r, before;
  END IF;

  DELETE FROM jchem.stock_vials t
    WHERE NOT EXISTS (SELECT 1 FROM jchem.staging s WHERE s.run = p_run AND s.vial = t.vial);
  UPDATE jchem.stock_vials t SET main_bas = s.main_bas, current_netto_mg = s.current_netto_mg,
      current_amount_um = s.current_amount_um, smiles = s.smiles, changed_at = now()
    FROM jchem.staging s WHERE s.run = p_run AND s.vial = t.vial
      AND (t.main_bas, t.current_netto_mg, t.current_amount_um, t.smiles)
          IS DISTINCT FROM (s.main_bas, s.current_netto_mg, s.current_amount_um, s.smiles);
  GET DIAGNOSTICS c = ROW_COUNT;
  INSERT INTO jchem.stock_vials (vial, main_bas, current_netto_mg, current_amount_um, smiles)
    SELECT s.vial, s.main_bas, s.current_netto_mg, s.current_amount_um, s.smiles
    FROM jchem.staging s WHERE s.run = p_run
      AND NOT EXISTS (SELECT 1 FROM jchem.stock_vials t WHERE t.vial = s.vial);
  GET DIAGNOSTICS a = ROW_COUNT;
  DELETE FROM jchem.staging WHERE run = p_run;
  INSERT INTO jchem.sync_log (vials, added, changed, removed) VALUES (n, a, c, r);
  RETURN QUERY SELECT n, a, c, r;
END $$;

REVOKE ALL ON FUNCTION jchem.apply_sync(uuid, int, boolean) FROM PUBLIC;
GRANT USAGE ON SCHEMA jchem TO jchem_writer, jchem_viewer;
GRANT INSERT ON jchem.staging TO jchem_writer;
GRANT EXECUTE ON FUNCTION jchem.apply_sync(uuid, int, boolean) TO jchem_writer;
GRANT SELECT ON jchem.stock_vials, jchem.stock_totals, jchem.sync_log TO jchem_viewer;
COMMIT;
