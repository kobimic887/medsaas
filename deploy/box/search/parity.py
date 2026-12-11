"""Issue a fixed set of read-only search requests to a combined search service
and print one canonical line per request: name, HTTP status, sha256 of the
response with timing fields removed, and a short summary. Run on each host
against its own loopback service, then diff the outputs."""
import hashlib, json, sys, time, urllib.error, urllib.parse, urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8276"
TIMING = ("ms", "elapsed", "took", "duration", "time", "seconds", "uptime", "cache", "pid")

REAL = "CC1=NC=CC(=N1)N1CCCC2(CCN(CC2)C(=O)C2=NC=CN=C2C)COC2=CC=CC=C2C(=O)NCC1"
VIRT = "CN1CCOCCCCC2(CCN(CC2)C(=O)CN2C=CC(=O)NC2=O)C2=NC1=NC=C2"
SMALL = "CC(C(=O)N1CCC(C1)c2c3c(nccn3)n(n2)CCNC(=O)Cc4ccc(cc4Cl)Cl)Oc5ccccc5F"
INDOLE = "c1ccc2[nH]ccc2c1"
PYRAZINE_AMIDE = "O=C(N)c1nccnc1"


def strip(value):
    if isinstance(value, dict):
        return {k: strip(v) for k, v in value.items()
                if not any(t in k.lower() for t in TIMING)}
    if isinstance(value, list):
        return [strip(v) for v in value]
    return value


def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    start = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            status, raw = r.status, r.read()
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read()
    secs = time.monotonic() - start
    try:
        payload = strip(json.loads(raw))
    except ValueError:
        payload = raw.decode(errors="replace")
    return status, payload, secs


def sim(name, **params):
    params.setdefault("threshold", "0.5")
    params.setdefault("offset", "0")
    params.setdefault("limit", "50")
    return name, "GET", "/v1/search/similarity?" + urllib.parse.urlencode(params), None


STOCK = {"datasetName": "Stock compounds \u2014 2026-09-01", "datasetId": 4}


def graph(name, source, mode, query, cap=50):
    body = {"source": source, "mode": mode, "query": query, "cap": cap}
    if source == "stock":
        body.update(STOCK)
    return name, "POST", "/graph/search", body


CASES = [
    ("health", "GET", "/health", None),
    ("datasets", "GET", "/v1/datasets", None),
    ("graph-health", "GET", "/graph/health", None),
    sim("sim-real", dataset_id="1", smiles=REAL),
    sim("sim-virtual", dataset_id="2", smiles=VIRT),
    sim("sim-smallvirtual", dataset_id="3", smiles=SMALL),
    sim("sim-real+virtual", dataset_ids="1,2", smiles=REAL, threshold="0.4"),
    graph("id-stock", "stock", "id", "BAS05532194"),
    graph("id-real", "real", "id", "RPX 202406561"),
    graph("id-virtual", "virtual", "id", "VPX 900000001"),
    graph("id-smallvirtual", "smallvirtual", "id", "16749288-857950"),
    graph("id-both", "both", "id", "RPX 202406561"),
    graph("exact-real", "real", "exact", REAL),
    graph("exact-virtual", "virtual", "exact", VIRT),
    graph("exact-smallvirtual", "smallvirtual", "exact", SMALL),
    graph("exact-stock-indole", "stock", "exact", INDOLE),
    graph("sub-stock-indole", "stock", "substructure", INDOLE),
    graph("sub-real-pyrazineamide", "real", "substructure", PYRAZINE_AMIDE),
    graph("sub-smallvirtual-indole", "smallvirtual", "substructure", INDOLE),
]

for name, method, path, body in CASES:
    status, payload, secs = call(method, path, body)
    canon = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    digest = hashlib.sha256(canon.encode()).hexdigest()[:16]
    summary = ""
    if isinstance(payload, dict):
        for key in ("total", "count", "totalExact", "truncated", "status", "datasets", "available"):
            if key in payload and not isinstance(payload[key], (list, dict)):
                summary += f" {key}={payload[key]}"
        for key in ("results", "rows", "matches", "hits"):
            if isinstance(payload.get(key), list):
                summary += f" {key}={len(payload[key])}"
    print(f"{name}\t{status}\t{digest}\t{summary.strip()}\t[{secs:.2f}s]", flush=True)
    if "--dump" in sys.argv:
        print("   ", canon[:400])
