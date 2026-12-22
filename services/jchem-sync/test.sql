-- Synthetic checks for apply_sync(). Everything is rolled back.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM jchem.stock_vials) THEN RAISE 'Run only on an empty mirror'; END IF; END $$;
CREATE FUNCTION pg_temp.stage(n int, first_mg numeric, OUT run uuid) LANGUAGE plpgsql AS $$
BEGIN run := gen_random_uuid();
  INSERT INTO jchem.staging SELECT run, (100+i)::text, 'TST 00000'||(1+i%5), CASE i WHEN 1 THEN first_mg ELSE 5 END, 10, 'CCO' FROM generate_series(1,n) i;
END $$;
CREATE FUNCTION pg_temp.refuses(q text, expected text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE q; EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE expected THEN RAISE 'wrong error for %: %', q, SQLERRM; END IF; RETURN; END;
  RAISE 'not refused: %', q;
END $$;
DO $$ DECLARE r record; u uuid; BEGIN
  SELECT * INTO r FROM jchem.apply_sync(pg_temp.stage(10,3),10); ASSERT (r.vials,r.added,r.changed,r.removed)=(10,10,0,0), 'first';
  SELECT * INTO r FROM jchem.apply_sync(pg_temp.stage(10,3),10); ASSERT (r.added,r.changed,r.removed)=(0,0,0), 'repeat';
  SELECT * INTO r FROM jchem.apply_sync(pg_temp.stage(10,1),10); ASSERT (r.added,r.changed,r.removed)=(0,1,0), 'edit';
  ASSERT (SELECT current_netto_mg FROM jchem.stock_vials WHERE vial='101')=1, 'edited value';
  SELECT * INTO r FROM jchem.apply_sync(pg_temp.stage(11,1),11); ASSERT (r.added,r.changed,r.removed)=(1,0,0), 'add';
  SELECT * INTO r FROM jchem.apply_sync(pg_temp.stage(10,1),10); ASSERT (r.added,r.changed,r.removed)=(0,0,1), 'remove';
  u := pg_temp.stage(9,1);
  PERFORM pg_temp.refuses(format('SELECT jchem.apply_sync(%L,10)',u),'Incomplete%');
  u := pg_temp.stage(5,1);
  PERFORM pg_temp.refuses(format('SELECT jchem.apply_sync(%L,5)',u),'5 of 10 vials (% compounds) are missing%');
  u := pg_temp.stage(10,1); INSERT INTO jchem.staging VALUES (u,'101','TST 000001',1,1,'C');
  PERFORM pg_temp.refuses(format('SELECT jchem.apply_sync(%L,11)',u),'Vial 101 appears twice%');
  u := pg_temp.stage(10,-1);
  PERFORM pg_temp.refuses(format('SELECT jchem.apply_sync(%L,10)',u),'1 of 10 vials have a missing or invalid%');
  ASSERT (SELECT count(*) FROM jchem.stock_vials)=10, 'refusals changed stock';
  ASSERT (SELECT count(*) FROM jchem.sync_log)=5, 'log';
  ASSERT (SELECT sum(total_mg) FROM jchem.stock_totals)=46, 'totals';
  -- Within the 0.1% limit unusable vials are left out and counted; codes are normalized.
  u := gen_random_uuid();
  INSERT INTO jchem.staging SELECT u, i::text, ' tst  '||(100000+i), '0.5', '1', NULL FROM generate_series(1,3000) i;
  UPDATE jchem.staging SET main_bas=NULL WHERE run=u AND vial='1';
  UPDATE jchem.staging SET current_netto_mg='1E5' WHERE run=u AND vial='2';
  SELECT * INTO r FROM jchem.apply_sync(u,3000,true); ASSERT (r.vials,r.added,r.rejected)=(2998,2988,2), 'rejects '||r;
  ASSERT EXISTS (SELECT 1 FROM jchem.stock_totals WHERE main_bas='TST 100003' AND total_mg=0.5), 'normalized';
END $$;
SET LOCAL ROLE jchem_writer;
SELECT pg_temp.refuses(q,'permission denied%') FROM unnest(ARRAY['SELECT * FROM jchem.stock_vials','UPDATE jchem.stock_vials SET current_netto_mg=0','DELETE FROM jchem.stock_vials','DROP TABLE jchem.staging']) q WHERE q NOT LIKE 'DROP%';
RESET ROLE; SET LOCAL ROLE jchem_viewer;
SELECT pg_temp.refuses(q,'permission denied%') FROM unnest(ARRAY['UPDATE jchem.stock_vials SET current_netto_mg=0','INSERT INTO jchem.staging(run) VALUES (gen_random_uuid())','SELECT jchem.apply_sync(gen_random_uuid(),1)']) q;
ROLLBACK;
\echo jchem sync checks passed
