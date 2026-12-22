-- Postgres mirror of an Instant JChem vial table. Run as the database owner.
-- jchem_writer may only fill staging and call apply_sync(); jchem_viewer may only read.
\set ON_ERROR_STOP on
BEGIN;
-- Logins without a password cannot connect; set one with \password jchem_writer and \password jchem_viewer.
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['jchem_writer', 'jchem_viewer'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I LOGIN', r); END IF;
  END LOOP;
END $$;
CREATE SCHEMA jchem;

CREATE TABLE jchem.stock_vials (
  vial text PRIMARY KEY CHECK (vial ~ '^[0-9]{1,20}$'),
  main_bas text NOT NULL CHECK (main_bas ~ '^[A-Z]{3} [0-9]{6,9}$'),
  current_netto_mg numeric NOT NULL CHECK (current_netto_mg BETWEEN 0 AND 1e9),
  current_amount_um numeric NOT NULL CHECK (current_amount_um BETWEEN 0 AND 1e9),
  smiles text CHECK (smiles <> ''),
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_vials_main_bas ON jchem.stock_vials (main_bas);

-- Raw text on purpose: apply_sync() counts unusable vials instead of failing on the first.
CREATE TABLE jchem.staging (
  run uuid NOT NULL, vial text, main_bas text,
  current_netto_mg text, current_amount_um text, smiles text
);
CREATE INDEX staging_run ON jchem.staging (run);

CREATE TABLE jchem.sync_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  synced_at timestamptz NOT NULL DEFAULT now(),
  vials int NOT NULL, added int NOT NULL, changed int NOT NULL, removed int NOT NULL,
  rejected int NOT NULL, compounds int NOT NULL
);

CREATE VIEW jchem.stock_totals AS
  SELECT main_bas, sum(current_netto_mg) AS total_mg, sum(current_amount_um) AS total_um,
         count(*) AS vials, min(smiles) AS smiles, max(changed_at) AS changed_at
  FROM jchem.stock_vials GROUP BY main_bas;

-- Makes stock_vials equal to one complete staged export, or changes nothing.
-- Same rules as scripts/stock-availability-snapshot.mjs: a vial without a usable code, number or
-- amount is left out and counted, above 0.1% the export is refused, and so is losing over 5%.
CREATE FUNCTION jchem.apply_sync(p_run uuid, p_expected int, p_allow_large_removal boolean DEFAULT false)
RETURNS TABLE (vials int, added int, changed int, removed int, rejected int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE n int; before int; a int; c int; r int; bad int; lost int; was int; sample text;
  amount constant text := '^(0|[1-9][0-9]{0,8})([.][0-9]+)?$';
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('jchem.apply_sync'));
  SELECT count(*) INTO n FROM jchem.staging WHERE run = p_run;
  IF n = 0 OR n <> p_expected THEN
    RAISE EXCEPTION 'Incomplete export: received % of % vials. Nothing changed.', n, p_expected;
  END IF;

  DROP TABLE IF EXISTS pg_temp.incoming;
  CREATE TEMP TABLE incoming ON COMMIT DROP AS
    SELECT btrim(vial) AS vial, regexp_replace(upper(btrim(main_bas)), '\s+', ' ', 'g') AS main_bas,
           CASE WHEN btrim(current_netto_mg) ~ amount THEN btrim(current_netto_mg)::numeric END AS mg,
           CASE WHEN btrim(current_amount_um) ~ amount THEN btrim(current_amount_um)::numeric END AS um,
           nullif(btrim(smiles), '') AS smiles
    FROM jchem.staging WHERE run = p_run;
  SELECT vial INTO sample FROM pg_temp.incoming WHERE vial <> '' GROUP BY vial HAVING count(*) > 1 LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION 'Vial % appears twice. Nothing changed.', sample; END IF;
  DELETE FROM pg_temp.incoming WHERE (vial ~ '^[0-9]{1,20}$' AND main_bas ~ '^[A-Z]{3} [0-9]{6,9}$'
    AND mg IS NOT NULL AND um IS NOT NULL) IS NOT TRUE;
  GET DIAGNOSTICS bad = ROW_COUNT;
  IF bad > n * 0.001 THEN
    RAISE EXCEPTION '% of % vials have a missing or invalid VIAL, MAIN_BAS or amount. Nothing changed.', bad, n;
  END IF;
  CREATE UNIQUE INDEX ON pg_temp.incoming (vial);
  ANALYZE pg_temp.incoming;

  SELECT count(*), count(DISTINCT main_bas) INTO before, was FROM jchem.stock_vials;
  SELECT count(*) INTO r FROM jchem.stock_vials t
    WHERE NOT EXISTS (SELECT 1 FROM pg_temp.incoming s WHERE s.vial = t.vial);
  SELECT count(DISTINCT main_bas) INTO lost FROM jchem.stock_vials t
    WHERE NOT EXISTS (SELECT 1 FROM pg_temp.incoming s WHERE s.main_bas = t.main_bas);
  IF (r > greatest(3, before * 0.05) OR lost > greatest(3, was * 0.05)) AND NOT p_allow_large_removal THEN
    RAISE EXCEPTION '% of % vials (% of % compounds) are missing from this export. Nothing changed.', r, before, lost, was;
  END IF;

  DELETE FROM jchem.stock_vials t
    WHERE NOT EXISTS (SELECT 1 FROM pg_temp.incoming s WHERE s.vial = t.vial);
  UPDATE jchem.stock_vials t SET main_bas = s.main_bas, current_netto_mg = s.mg,
      current_amount_um = s.um, smiles = s.smiles, changed_at = now()
    FROM pg_temp.incoming s WHERE s.vial = t.vial
      AND (t.main_bas, t.current_netto_mg, t.current_amount_um, t.smiles)
          IS DISTINCT FROM (s.main_bas, s.mg, s.um, s.smiles);
  GET DIAGNOSTICS c = ROW_COUNT;
  INSERT INTO jchem.stock_vials (vial, main_bas, current_netto_mg, current_amount_um, smiles)
    SELECT s.vial, s.main_bas, s.mg, s.um, s.smiles FROM pg_temp.incoming s
    WHERE NOT EXISTS (SELECT 1 FROM jchem.stock_vials t WHERE t.vial = s.vial);
  GET DIAGNOSTICS a = ROW_COUNT;
  DELETE FROM jchem.staging WHERE run = p_run;
  INSERT INTO jchem.sync_log (vials, added, changed, removed, rejected, compounds)
    SELECT n - bad, a, c, r, bad, count(DISTINCT main_bas) FROM pg_temp.incoming;
  RETURN QUERY SELECT n - bad, a, c, r, bad;
END $$;

REVOKE ALL ON FUNCTION jchem.apply_sync(uuid, int, boolean) FROM PUBLIC;
GRANT USAGE ON SCHEMA jchem TO jchem_writer, jchem_viewer;
GRANT INSERT ON jchem.staging TO jchem_writer;
GRANT EXECUTE ON FUNCTION jchem.apply_sync(uuid, int, boolean) TO jchem_writer;
GRANT SELECT ON jchem.stock_vials, jchem.stock_totals, jchem.sync_log TO jchem_viewer;
COMMIT;
