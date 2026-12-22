#!/usr/bin/env python3
"""Read-only stock graph/identifier query inside the existing scientific API runtime.
Invoked with fixed argv and JSON stdin, never credentials or SQL from the caller.
"""
import json, sys
try:
    import psycopg
    from app.config import settings
except ImportError:  # pure helpers (lookup_is_current) stay importable by test.py
    psycopg = settings = None

ID_CONDITION = "(m.metadata->>'ID' = %s OR m.metadata->>'MAIN_BAS' = %s OR m.metadata->>'compound_id' = %s)"

def counters(cur):
    cur.execute("SELECT n_tup_ins, n_tup_upd, n_tup_del FROM pg_stat_user_tables WHERE relid='public.molecules'::regclass")
    inserted, updated, deleted = cur.fetchone()
    return {'inserted': inserted, 'updated': updated, 'deleted': deleted}

def fingerprint(cur, dataset, write_counters=None):
    """Cheap change detector for the identifier lookup built by stock_ids.py.
    Row count/min/max catch inserts and deletes in this dataset; the table's
    cumulative write counters catch any update (or a stats reset) anywhere in it.
    Counters are flushed about a second after a commit, so an identifier renamed
    in place can be missed for that long; stock imports add new datasets instead."""
    cur.execute('SELECT count(*), min(id), max(id) FROM public.molecules WHERE dataset_id=%s', (dataset,))
    rows, low, high = cur.fetchone()
    return {'datasetId': dataset, 'rows': rows, 'minId': low, 'maxId': high, **(write_counters or counters(cur))}

COUNTERS = ('inserted', 'updated', 'deleted')

def lookup_is_current(current, stored):
    """Whether a lookup built with fingerprint `stored` still describes the dataset.
    Dataset identity, row count and min/max id must match exactly. The write
    counters only ever grow, except that Postgres zeroes them after an unclean
    restart (every host reboot here). A counter below its stored value is that
    reset, not a write; with every counter still zero no write has happened
    since the reset, so the lookup stays usable. Any write after a reset shows
    as a nonzero counter and is stale, as is any growth without a reset."""
    if not isinstance(stored, dict) or not isinstance(current, dict): return False
    if any(current.get(key) != stored.get(key) for key in ('datasetId', 'rows', 'minId', 'maxId')): return False
    now, then = [current.get(key) for key in COUNTERS], [stored.get(key) for key in COUNTERS]
    if any(not isinstance(value, int) for value in now + then): return False
    if now == then: return True
    reset = any(a < b for a, b in zip(now, then))
    return reset and not any(now)

def resolve_dataset(cur, body):
    cur.execute('SELECT id FROM public.datasets WHERE name=%s',(body['datasetName'],))
    datasets=cur.fetchall()
    if len(datasets)!=1: raise RuntimeError('Configured stock dataset is unavailable or ambiguous')
    dataset=datasets[0][0]
    if body.get('datasetId') is not None and dataset!=body['datasetId']:raise RuntimeError('Configured stock dataset identity differs')
    return dataset

def export_ids(body):
    """Stream every identifier of the configured dataset as JSON lines for the lookup build."""
    # Write counters are not covered by a snapshot, so read them BEFORE it: a
    # write between the two can then only make the stored counters too low,
    # which later reads as stale (safe), never as fresh with missing rows.
    with psycopg.connect(settings.database_url, client_encoding='utf8', autocommit=True) as side:
        with side.cursor() as cur: before=counters(cur)
    with psycopg.connect(settings.database_url, client_encoding='utf8') as conn:
        with conn.cursor() as cur:
            # One snapshot for count/min/max and the exported rows.
            cur.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
            dataset=resolve_dataset(cur, body)
            print(json.dumps({'fingerprint': fingerprint(cur, dataset, before)}))
            exported=0
            with conn.cursor(name='pyxis_stock_ids') as rows:
                rows.itersize=20000
                rows.execute("SELECT m.id, m.metadata->>'ID', m.metadata->>'MAIN_BAS', m.metadata->>'compound_id' FROM public.molecules m WHERE m.dataset_id=%s ORDER BY m.id",(dataset,))
                for row in rows:
                    sys.stdout.write(json.dumps(row, separators=(',',':'))+'\n');exported+=1
    with psycopg.connect(settings.database_url, client_encoding='utf8', autocommit=True) as side:
        with side.cursor() as cur: after=counters(cur)
    # The table changed during the export: refuse rather than ship a lookup
    # that would be stale from its first query.
    print(json.dumps({'complete': after==before, 'rows': exported}))

def substructure_rows(cur, dataset, condition, query, cap):
    # OFFSET 0 keeps the graph predicate outside the ordered primary-key
    # scan. min(id+0) aggregates the dataset index instead of walking past
    # millions of earlier, unrelated ids to find the first stock row.
    ordered = """
        SELECT m.id,m.canonical_smiles,m.metadata FROM (
            SELECT dataset_id,id,canonical_smiles,metadata,mol
            FROM public.molecules
            WHERE id >= (SELECT min(id+0) FROM public.molecules WHERE dataset_id=%s)
            ORDER BY id OFFSET 0
        ) m WHERE dataset_id=%s AND """ + condition + " ORDER BY m.id LIMIT %s"
    try:
        # Inside search's open transaction this is a savepoint. A cancelled
        # statement must roll back before the original GiST plan can run.
        with cur.connection.transaction():
            cur.execute("SET LOCAL statement_timeout = '1s'")
            cur.execute(ordered, [dataset, dataset, query, cap])
            return cur.fetchall()
    except psycopg.errors.QueryCanceled as error:
        if 'statement timeout' not in (error.diag.message_primary or ''):
            raise
        # At tiny caps ORDER BY id can choose an unbounded primary-key
        # walk from the first unrelated dataset. Sort the same integer key
        # as an expression so the selective predicate can use GiST instead.
        cur.execute("SET LOCAL statement_timeout = '18s'")
        cur.execute("SELECT m.id,m.canonical_smiles,m.metadata FROM public.molecules m "
                    "WHERE m.dataset_id=%s AND " + condition + " ORDER BY m.id+0 LIMIT %s",
                    [dataset, query, cap])
        return cur.fetchall()

def search(body):
    mode, query, cap = body['mode'], body['query'], int(body['cap'])
    if mode not in ('id','exact','substructure') or not 1 <= cap <= 1001 or len(query)>2000:
        raise ValueError('Invalid owned-stock query')
    with psycopg.connect(settings.database_url, client_encoding='utf8') as conn:
        with conn.cursor() as cur:
            cur.execute('SET TRANSACTION READ ONLY')
            cur.execute("SET LOCAL statement_timeout = '25s'")
            cur.execute('SET LOCAL rdkit.do_chiral_sss = true')
            dataset=resolve_dataset(cur, body)
            lookup=body.get('lookup')
            if mode=='id' and lookup is not None:
                # Candidates come from the identifier lookup; the predicate below is
                # the same text equality as the full scan, so a hash collision or a
                # stale candidate can never match. A changed dataset falls back.
                ids=lookup.get('ids')
                if not isinstance(ids,list) or len(ids)>10000 or any(not isinstance(i,int) for i in ids):raise ValueError('Invalid identifier lookup')
                if not lookup_is_current(fingerprint(cur, dataset), lookup.get('fingerprint')):return {'stale':True}
                cur.execute('SELECT m.id,m.canonical_smiles,m.metadata FROM public.molecules m WHERE m.id = ANY(%s) AND m.dataset_id=%s AND '+ID_CONDITION+' ORDER BY m.id LIMIT %s',[ids,dataset,query,query,query,cap])
                rows=cur.fetchall()
                return {'results':[{'molecule_id':r[0],'canonical_smiles':r[1],'metadata':r[2],'source':'stock'} for r in rows], 'truncated':len(rows)==cap}
            if mode=='id':
                condition=ID_CONDITION
                parameters=[query,query,query]
            elif mode=='exact':
                cur.execute('SELECT mol_to_smiles(mol_from_smiles(%s::cstring))',(query,))
                canonical=cur.fetchone()[0]
                if canonical is None: raise ValueError('Invalid SMILES')
                condition='m.canonical_smiles = %s AND m.mol @= mol_from_smiles(%s::cstring)'
                parameters=[canonical,query]
            else:
                # serve.py chooses the parse with substructure_query(); plain SMILES
                # must be a molecule so Kekule input matches aromatic stock rows.
                parse='mol_from_smiles' if body.get('queryFormat')=='smiles' else 'qmol_from_smarts'
                cur.execute(f'SELECT {parse}(%s::cstring) IS NOT NULL',(query,))
                if not cur.fetchone()[0]: raise ValueError('Invalid SMILES/SMARTS pattern')
                condition=f'm.mol @> {parse}(%s::cstring)'
                rows=substructure_rows(cur, dataset, condition, query, cap)
            if mode != "substructure":
                cur.execute('SELECT m.id,m.canonical_smiles,m.metadata FROM public.molecules m WHERE m.dataset_id=%s AND '+condition+' ORDER BY m.id LIMIT %s',[dataset,*parameters,cap])
                rows=cur.fetchall()
    return {'results':[{'molecule_id':r[0],'canonical_smiles':r[1],'metadata':r[2],'source':'stock'} for r in rows], 'truncated':len(rows)==cap}

if __name__=='__main__':
    try:
        body=json.load(sys.stdin)
        if body.get('mode')=='export_ids':export_ids(body)
        else:print(json.dumps(search(body)))
    except ValueError as error: print(json.dumps({'error':str(error),'status':400}))
    except psycopg.errors.QueryCanceled as error:
        message = ('Stock search timed out. Narrow the pattern or reduce the batch and try again.'
                   if 'statement timeout' in (error.diag.message_primary or '')
                   else 'Stock search was cancelled. Try again.')
        print(json.dumps({'error':message,'status':503}))
    except Exception: print(json.dumps({'error':'Owned stock query is unavailable','status':503}))
