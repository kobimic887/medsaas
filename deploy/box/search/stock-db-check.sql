-- Read-only fingerprint of the stock database. Run it on two copies and diff the output.
-- Covers tables, counts, stored fingerprint bytes, similarity, substructure and SMILES output.
\pset format unaligned
\pset tuples_only on
select 'tables', md5(string_agg(n.nspname||'.'||c.relname||':'||c.relkind::text, ',' order by n.nspname, c.relname)), count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','pricing','pyxis_catalog') and c.relkind in ('r','v','m','i');
select 'molecules', count(*), max(id) from molecules;
select 'fingerprints', count(*) from fingerprints;
select 'datasets', string_agg(id||'='||name, ' | ' order by id) from datasets;
select 'per_dataset', string_agg(dataset_id||':'||n, ' ' order by dataset_id) from (select dataset_id, count(*) n from molecules group by 1) s;
select 'fp_bytes_md5', md5(string_agg(md5(bfp_to_binary_text(mfp2)::text), '' order by molecule_id)) from fingerprints where molecule_id % 997 = 0;
select 'sim_stock', md5(string_agg(m.id||':'||round(tanimoto_sml(f.mfp2, morganbv_fp(mol_from_smiles('Cc1ccc2[nH]ccc2c1'::cstring)))::numeric,6), ',' order by m.id)), count(*) from fingerprints f join molecules m on m.id=f.molecule_id where m.dataset_id=4 and f.mfp2 % morganbv_fp(mol_from_smiles('Cc1ccc2[nH]ccc2c1'::cstring));
select 'sim_data', md5(string_agg(m.id||':'||round(tanimoto_sml(f.mfp2, morganbv_fp(mol_from_smiles('O=C(O)c1ccccc1O'::cstring)))::numeric,6), ',' order by m.id)), count(*) from fingerprints f join molecules m on m.id=f.molecule_id where m.dataset_id=3 and f.mfp2 % morganbv_fp(mol_from_smiles('O=C(O)c1ccccc1O'::cstring));
select 'sub_stock', md5(string_agg(m.id::text, ',' order by m.id)), count(*) from molecules m where m.dataset_id=4 and m.mol @> 'c1ccc2ncccc2c1'::mol;
select 'sub_data', md5(string_agg(m.id::text, ',' order by m.id)), count(*) from molecules m where m.dataset_id=3 and m.mol @> 'C1CCNCC1'::mol;
select 'smiles_sample', md5(string_agg(mol_to_smiles(mol)::text, ',' order by id)) from molecules where id % 4999 = 0;
select 'pricing_rows', (select count(*) from pricing.pack_prices);
select 'catalog_rows', (select count(*) from pyxis_catalog.macrocycle_records), (select count(*) from pyxis_catalog.imports), (select count(*) from pyxis_catalog.stock), (select count(*) from api_keys);
select 'indexes', count(*) from pg_indexes where schemaname in ('public','pricing','pyxis_catalog');
