import hashlib
import os
from pathlib import Path
import stat
import sys
import time

from fastapi.testclient import TestClient
import pytest

import app as gromacs_app


SECRET = "test-service-secret-xyz"
OWNER_ALICE = hashlib.sha256(b"gromacs\x00company-a\x00alice").hexdigest()
OWNER_BOB = hashlib.sha256(b"gromacs\x00company-a\x00bob").hexdigest()
OWNER_ALICE_OTHER_CO = hashlib.sha256(b"gromacs\x00company-b\x00alice").hexdigest()


def auth_headers(owner: str = OWNER_ALICE, secret: str = SECRET) -> dict[str, str]:
    headers = {}
    if secret is not None:
        headers["X-Gromacs-Secret"] = secret
    if owner is not None:
        headers["X-Pyxis-Owner"] = owner
    return headers


def wait_for_terminal(client: TestClient, job_id: str, owner: str = OWNER_ALICE, timeout: float = 5.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        resp = client.get(f"/jobs/{job_id}", headers=auth_headers(owner))
        assert resp.status_code == 200
        body = resp.json()
        if body["status"] in ("completed", "failed", "cancelled"):
            return body
        time.sleep(0.05)
    raise AssertionError(f"Job {job_id} did not reach terminal state within {timeout}s")


@pytest.fixture()
def env_setup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    work_dir = tmp_path / "work"
    work_dir.mkdir()
    templates_dir = work_dir / ".templates"
    templates_dir.mkdir()
    (templates_dir / "em.mdp").write_text("integrator = steep\nnsteps = 50\n", encoding="utf-8")

    # Fake gmx executable for deterministic end-to-end tests without CUDA GROMACS.
    fake_gmx = tmp_path / "fake_gmx.py"
    fake_gmx.write_text(
        f"""#!{sys.executable}
import os
import sys
import time
from pathlib import Path

args = sys.argv[1:]
if not args or args[0] == "--version":
    print("GROMACS mock 2026.3")
    sys.exit(0)

cmd = args[0]
if cmd == "mdrun" and os.getenv("FAKE_GMX_SLEEP"):
    time.sleep(float(os.getenv("FAKE_GMX_SLEEP")))

if cmd == "pdb2gmx":
    out_idx = args.index("-o") + 1
    top_idx = args.index("-p") + 1
    itp_idx = args.index("-i") + 1
    Path(args[out_idx]).write_text("MOCK GRO OUTPUT\\n", encoding="utf-8")
    Path(args[top_idx]).write_text("MOCK TOP OUTPUT\\n", encoding="utf-8")
    Path(args[itp_idx]).write_text("MOCK ITP OUTPUT\\n", encoding="utf-8")
    print("pdb2gmx completed ok")
    sys.exit(0)

if "-o" in args:
    out_path = Path(args[args.index("-o") + 1])
    out_path.write_text(f"MOCK {{cmd}} OUTPUT\\n", encoding="utf-8")
elif "-deffnm" in args:
    prefix = args[args.index("-deffnm") + 1]
    Path(f"{{prefix}}.gro").write_text("MOCK MDRUN GRO\\n", encoding="utf-8")

print(f"{{cmd}} completed ok")
""",
        encoding="utf-8",
    )
    fake_gmx.chmod(fake_gmx.stat().st_mode | stat.S_IEXEC)

    monkeypatch.setenv("WORK_DIR", str(work_dir))
    monkeypatch.setenv("GROMACS_API_SECRET", SECRET)
    monkeypatch.setenv("GMX_BIN", str(fake_gmx))
    monkeypatch.setenv("MAX_UPLOAD_SIZE", "2048")
    monkeypatch.setenv("JOB_TIMEOUT", "30")
    monkeypatch.delenv("FAKE_GMX_SLEEP", raising=False)
    gromacs_app.reset_state_for_tests()

    client = TestClient(gromacs_app.app)
    return client, work_dir, tmp_path


def test_auth_cors_and_disabled_generic_execute(env_setup, monkeypatch: pytest.MonkeyPatch):
    client, _, _ = env_setup

    # Health is reachable without secret and does not emit open CORS headers.
    health = client.get("/health", headers={"Origin": "https://evil.example"})
    assert health.status_code == 200
    assert health.json()["status"] == "healthy"
    assert "access-control-allow-origin" not in {k.lower() for k in health.headers}

    # Protected routes require the shared service secret.
    assert client.get("/info").status_code == 401
    assert client.get("/info", headers={"X-Gromacs-Secret": "wrong"}).status_code == 401
    assert client.get("/info", headers={"X-Gromacs-Secret": SECRET}).status_code == 200

    # Generic execute endpoints are removed.
    assert client.post(
        "/gromacs/execute",
        headers=auth_headers(),
        json={"command": "pdb2gmx", "args": []},
    ).status_code == 404
    assert client.post(
        "/gromacs/execute/sync",
        headers=auth_headers(),
        json={"command": "pdb2gmx", "args": []},
    ).status_code == 404

    # Missing service secret fails closed with 503.
    monkeypatch.delenv("GROMACS_API_SECRET", raising=False)
    assert client.get("/info", headers={"X-Gromacs-Secret": SECRET}).status_code == 503


def test_workflow_json_body_422_fix_and_validation(env_setup):
    client, _, _ = env_setup

    # Upload protein.pdb into Alice's workspace.
    up = client.post(
        "/files/upload",
        headers=auth_headers(OWNER_ALICE),
        files={"file": ("protein.pdb", b"ATOM      1  CA  ALA A   1\n", "text/plain")},
    )
    assert up.status_code == 200

    # Old query-param style without JSON body must be rejected with 422.
    old_style = client.post(
        "/workflows/pdb2gmx?pdb_file=protein.pdb&force_field=oplsaa&water=spce&output_prefix=processed",
        headers=auth_headers(OWNER_ALICE),
    )
    assert old_style.status_code == 422

    # Extra unknown fields and invalid flags must be rejected with 422.
    extra_field = client.post(
        "/workflows/pdb2gmx",
        headers=auth_headers(OWNER_ALICE),
        json={"pdb_file": "protein.pdb", "unexpected": "boom"},
    )
    assert extra_field.status_code == 422

    bad_flag = client.post(
        "/workflows/pdb2gmx",
        headers=auth_headers(OWNER_ALICE),
        json={"pdb_file": "protein.pdb", "force_field": "-evil"},
    )
    assert bad_flag.status_code == 422

    # Valid JSON body succeeds and produces outputs in Alice's workspace.
    submit = client.post(
        "/workflows/pdb2gmx",
        headers=auth_headers(OWNER_ALICE),
        json={
            "pdb_file": "protein.pdb",
            "force_field": "oplsaa",
            "water": "spce",
            "output_prefix": "processed",
            "ignh": True,
        },
    )
    assert submit.status_code == 200, submit.text
    job_id = submit.json()["job_id"]
    final_job = wait_for_terminal(client, job_id, OWNER_ALICE)
    assert final_job["status"] == "completed"
    assert "owner_id" not in final_job

    dl = client.get("/files/download/processed.gro", headers=auth_headers(OWNER_ALICE))
    assert dl.status_code == 200
    assert "MOCK GRO OUTPUT" in dl.text

    logs = client.get(f"/jobs/{job_id}/logs", headers=auth_headers(OWNER_ALICE))
    assert logs.status_code == 200
    assert "pdb2gmx completed ok" in logs.json()["logs"]


def test_path_escapes_and_symlink_escapes_rejected(env_setup):
    client, work_dir, tmp_path = env_setup

    outside_secret = tmp_path / "outside_secret.txt"
    outside_secret.write_text("TOP SECRET OUTSIDE WORKSPACE", encoding="utf-8")

    # Ensure Alice's workspace exists and plant both file & dir symlinks pointing outside.
    alice_ws = gromacs_app.get_owner_workspace(OWNER_ALICE)
    symlink_file = alice_ws / "evil.pdb"
    os.symlink(outside_secret, symlink_file)
    symlink_dir = alice_ws / "evil_dir"
    os.symlink(tmp_path, symlink_dir)

    # Reject .., absolute paths, backslashes, hidden files on upload/download/list/delete.
    assert client.post(
        "/files/upload",
        headers=auth_headers(OWNER_ALICE),
        files={"file": ("../escape.pdb", b"ATOM", "text/plain")},
    ).status_code == 400
    assert client.post(
        "/files/upload?subdir=../escape",
        headers=auth_headers(OWNER_ALICE),
        files={"file": ("ok.pdb", b"ATOM", "text/plain")},
    ).status_code == 400
    assert client.post(
        "/files/upload?subdir=/etc",
        headers=auth_headers(OWNER_ALICE),
        files={"file": ("ok.pdb", b"ATOM", "text/plain")},
    ).status_code == 400
    assert client.get(
        "/files/download/%2e%2e/outside_secret.txt",
        headers=auth_headers(OWNER_ALICE),
    ).status_code == 400
    assert client.get(
        "/files/download//etc/passwd",
        headers=auth_headers(OWNER_ALICE),
    ).status_code == 400
    assert client.get(
        "/files/list?subdir=../workspaces",
        headers=auth_headers(OWNER_ALICE),
    ).status_code == 400
    assert client.delete(
        "/files/delete/%2e%2e/.jobs.json",
        headers=auth_headers(OWNER_ALICE),
    ).status_code == 400

    # Symlink file and symlink dir escapes must be rejected everywhere.
    assert client.get("/files/download/evil.pdb", headers=auth_headers(OWNER_ALICE)).status_code == 400
    assert client.get("/files/view/evil.pdb", headers=auth_headers(OWNER_ALICE)).status_code == 400
    assert client.get("/files/download/evil_dir/outside_secret.txt", headers=auth_headers(OWNER_ALICE)).status_code == 400
    assert client.delete("/files/delete/evil.pdb", headers=auth_headers(OWNER_ALICE)).status_code == 400
    assert client.post(
        "/files/upload",
        headers=auth_headers(OWNER_ALICE),
        files={"file": ("evil.pdb", b"OVERWRITE", "text/plain")},
    ).status_code == 400
    assert client.post(
        "/files/upload?subdir=evil_dir",
        headers=auth_headers(OWNER_ALICE),
        files={"file": ("pwn.txt", b"OVERWRITE", "text/plain")},
    ).status_code == 400
    assert outside_secret.read_text(encoding="utf-8") == "TOP SECRET OUTSIDE WORKSPACE"

    # Symlinks are not listed in /files/list.
    listing = client.get("/files/list", headers=auth_headers(OWNER_ALICE))
    assert listing.status_code == 200
    listed_names = [item["name"] for item in listing.json()["files"]]
    assert "evil.pdb" not in listed_names
    assert "evil_dir" not in listed_names

    # Workflow path escapes (.., absolute, symlink, leading dash) rejected with 400.
    for bad_payload in [
        {"pdb_file": "../outside_secret.txt"},
        {"pdb_file": "/etc/passwd"},
        {"pdb_file": "evil.pdb"},
        {"pdb_file": "evil_dir/outside_secret.txt"},
        {"pdb_file": "protein.pdb", "working_dir": ".."},
        {"pdb_file": "protein.pdb", "working_dir": "/tmp"},
        {"pdb_file": "protein.pdb", "output_prefix": "../pwn"},
        {"pdb_file": "-flag.pdb"},
    ]:
        resp = client.post("/workflows/pdb2gmx", headers=auth_headers(OWNER_ALICE), json=bad_payload)
        assert resp.status_code == 400, f"Expected 400 for {bad_payload}, got {resp.status_code}: {resp.text}"


def test_cross_user_and_cross_company_isolation(env_setup):
    client, _, _ = env_setup

    # Alice uploads and runs a workflow.
    up = client.post(
        "/files/upload",
        headers=auth_headers(OWNER_ALICE),
        files={"file": ("alice.pdb", b"ATOM 1 CA ALA\n", "text/plain")},
    )
    assert up.status_code == 200

    submit = client.post(
        "/workflows/pdb2gmx",
        headers=auth_headers(OWNER_ALICE),
        json={"pdb_file": "alice.pdb", "output_prefix": "alice_out"},
    )
    assert submit.status_code == 200
    job_id = submit.json()["job_id"]
    wait_for_terminal(client, job_id, OWNER_ALICE)

    # Bob (same company) and Alice in company B cannot see or touch Alice's files or job.
    for other_owner in (OWNER_BOB, OWNER_ALICE_OTHER_CO):
        assert client.get("/files/list", headers=auth_headers(other_owner)).json()["files"] == []
        assert client.get("/files/download/alice.pdb", headers=auth_headers(other_owner)).status_code == 404
        assert client.get("/files/download/alice_out.gro", headers=auth_headers(other_owner)).status_code == 404
        assert client.delete("/files/delete/alice.pdb", headers=auth_headers(other_owner)).status_code == 404
        assert client.get("/jobs", headers=auth_headers(other_owner)).json()["jobs"] == []
        assert client.get(f"/jobs/{job_id}", headers=auth_headers(other_owner)).status_code == 404
        assert client.get(f"/jobs/{job_id}/logs", headers=auth_headers(other_owner)).status_code == 404
        assert client.post(f"/jobs/{job_id}/cancel", headers=auth_headers(other_owner)).status_code == 404
        assert client.delete(f"/jobs/{job_id}", headers=auth_headers(other_owner)).status_code == 404

    # Missing or invalid owner header fails with 403.
    assert client.get("/files/list", headers={"X-Gromacs-Secret": SECRET}).status_code == 403
    assert client.get("/files/list", headers=auth_headers(owner="not-a-sha256")).status_code == 403


def test_upload_size_limits(env_setup):
    client, _, _ = env_setup

    # Empty upload rejected with 400.
    empty = client.post(
        "/files/upload",
        headers=auth_headers(OWNER_ALICE),
        files={"file": ("empty.pdb", b"", "text/plain")},
    )
    assert empty.status_code == 400

    # Within limit (<= 2048 bytes) succeeds.
    ok = client.post(
        "/files/upload",
        headers=auth_headers(OWNER_ALICE),
        files={"file": ("small.pdb", b"A" * 1024, "text/plain")},
    )
    assert ok.status_code == 200
    assert ok.json()["size"] == 1024

    # Over limit (> 2048 bytes) rejected with 413 and leaves no partial file.
    too_big = client.post(
        "/files/upload",
        headers=auth_headers(OWNER_ALICE),
        files={"file": ("huge.pdb", b"B" * 4096, "text/plain")},
    )
    assert too_big.status_code == 413
    assert too_big.json()["code"] == "FILE_TOO_LARGE"
    assert client.get("/files/download/huge.pdb", headers=auth_headers(OWNER_ALICE)).status_code == 404


def test_single_job_busy_nonblocking_health_and_cancel(env_setup, monkeypatch: pytest.MonkeyPatch):
    client, _, _ = env_setup
    monkeypatch.setenv("FAKE_GMX_SLEEP", "4.0")

    # Upload inputs for both Alice and Bob.
    for owner in (OWNER_ALICE, OWNER_BOB):
        assert client.post(
            "/files/upload",
            headers=auth_headers(owner),
            files={"file": ("em.tpr", b"TPR", "application/octet-stream")},
        ).status_code == 200

    # Alice starts a slow mdrun job.
    first = client.post(
        "/workflows/mdrun",
        headers=auth_headers(OWNER_ALICE),
        json={"tpr_file": "em.tpr", "output_prefix": "em"},
    )
    assert first.status_code == 200
    first_job_id = first.json()["job_id"]

    # Health and job status must respond promptly while the job is running.
    t0 = time.monotonic()
    health = client.get("/health")
    elapsed = time.monotonic() - t0
    assert health.status_code == 200
    assert health.json()["busy"] is True
    assert elapsed < 1.5, f"/health blocked for {elapsed:.2f}s"

    status_resp = client.get(f"/jobs/{first_job_id}", headers=auth_headers(OWNER_ALICE))
    assert status_resp.status_code == 200
    assert status_resp.json()["status"] in ("queued", "running")

    # Overlapping job from Bob returns 503 GROMACS_BUSY without leaking Alice's job_id.
    busy = client.post(
        "/workflows/mdrun",
        headers=auth_headers(OWNER_BOB),
        json={"tpr_file": "em.tpr", "output_prefix": "bob_em"},
    )
    assert busy.status_code == 503
    assert busy.json()["code"] == "GROMACS_BUSY"
    assert busy.json()["busy"] is True
    assert busy.headers.get("retry-after") == "5"
    assert first_job_id not in busy.text

    # Bob cannot cancel Alice's running job.
    assert client.post(f"/jobs/{first_job_id}/cancel", headers=auth_headers(OWNER_BOB)).status_code == 404

    # Alice cancels her own job and frees the slot.
    cancel = client.post(f"/jobs/{first_job_id}/cancel", headers=auth_headers(OWNER_ALICE))
    assert cancel.status_code == 200
    assert cancel.json()["status"] == "cancelled"

    final_first = wait_for_terminal(client, first_job_id, OWNER_ALICE)
    assert final_first["status"] == "cancelled"

    # Wait briefly for worker thread cleanup to release active_job_id.
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        if client.get("/health").json()["busy"] is False:
            break
        time.sleep(0.05)
    assert client.get("/health").json()["busy"] is False

    # Now Bob can submit immediately without sleep.
    monkeypatch.delenv("FAKE_GMX_SLEEP", raising=False)
    second = client.post(
        "/workflows/mdrun",
        headers=auth_headers(OWNER_BOB),
        json={"tpr_file": "em.tpr", "output_prefix": "bob_em"},
    )
    assert second.status_code == 200
    final_second = wait_for_terminal(client, second.json()["job_id"], OWNER_BOB)
    assert final_second["status"] == "completed"


def test_grompp_inputs_cannot_reference_files_outside_the_workspace(env_setup):
    client, work_dir, _ = env_setup
    headers = auth_headers(OWNER_ALICE)

    def upload(name: str, text: str, owner: str = OWNER_ALICE):
        resp = client.post(
            "/files/upload", headers=auth_headers(owner), files={"file": (name, text.encode(), "text/plain")}
        )
        assert resp.status_code == 200, resp.text

    def grompp():
        return client.post(
            "/workflows/grompp",
            headers=headers,
            json={"mdp_file": "em.mdp", "structure_file": "s.gro", "topology_file": "t.top", "output_file": "o.tpr"},
        )

    good_mdp = "integrator = steep ; a/b comment\ndefine = -DPOSRES\n"
    good_top = '#include "oplsaa.ff/forcefield.itp"\n#include "posre.itp"\n'
    upload("secret.itp", "BOB PRIVATE", OWNER_BOB)
    upload("s.gro", "x")
    upload("posre.itp", "; fine\n")

    bob_file = work_dir / "workspaces" / OWNER_BOB / "secret.itp"
    for bad_top in (
        f'#include "{bob_file}"\n',
        f'  #  include <{bob_file}>\n',
        f'#include "../{OWNER_BOB}/secret.itp"\n',
        '#include "sub/../../x.itp"\n',
        '#include \\\n"/etc/passwd"\n',
        '#inc\\\nlude "/etc/passwd"\n',
        "#include MACRO\n",
        '#include "a\x00b"\n',
    ):
        upload("em.mdp", good_mdp)
        upload("t.top", bad_top)
        resp = grompp()
        assert resp.status_code == 400, (bad_top, resp.text)
        assert resp.json()["code"] == "INVALID_PATH"

    # Nested through an allowed file.
    upload("t.top", good_top)
    upload("posre.itp", '#include "/etc/passwd"\n')
    assert grompp().status_code == 400
    upload("posre.itp", "; fine\n")

    for bad_mdp in ("include = -I/data\n", "Inc_lude = -Isub\n", "define = -DX -I/data\n", "colvars-configfile = /etc/passwd\n", '#include "/etc/passwd"\n'):
        upload("em.mdp", bad_mdp)
        assert grompp().status_code == 400, bad_mdp

    # A refused job leaves no record and frees the slot; legitimate inputs still run.
    assert client.get("/jobs", headers=headers).json() == {"jobs": [], "total": 0, "busy": False}
    upload("em.mdp", good_mdp)
    resp = grompp()
    assert resp.status_code == 200, resp.text
    assert wait_for_terminal(client, resp.json()["job_id"])["status"] == "completed"


def test_running_job_locks_only_its_own_workspace_and_never_sees_the_secret(env_setup, monkeypatch):
    client, _, tmp_path = env_setup
    files = {"file": ("em.tpr", b"TPR", "application/octet-stream")}
    assert client.post("/files/upload", headers=auth_headers(), files=files).status_code == 200
    gmx = tmp_path / "env_gmx.py"
    gmx.write_text(f"#!{sys.executable}\nimport os, time\ntime.sleep(1)\nprint('SECRET' , 'GROMACS_API_SECRET' in os.environ)\n")
    gmx.chmod(0o755)
    monkeypatch.setenv("GMX_BIN", str(gmx))
    job = client.post("/workflows/mdrun", headers=auth_headers(), json={"tpr_file": "em.tpr", "output_prefix": "em"})
    assert job.status_code == 200
    blocked = client.post("/files/upload", headers=auth_headers(), files=files)
    assert (blocked.status_code, blocked.json()["code"]) == (409, "WORKSPACE_BUSY")
    assert client.delete("/files/delete/em.tpr", headers=auth_headers()).status_code == 409
    assert client.post("/files/upload", headers=auth_headers(OWNER_BOB), files=files).status_code == 200
    assert wait_for_terminal(client, job.json()["job_id"])["result"]["output"].strip() == "SECRET False"


def test_slot_is_released_when_a_job_never_starts(env_setup, monkeypatch):
    client, _, _ = env_setup
    files = {"file": ("em.tpr", b"TPR", "application/octet-stream")}
    assert client.post("/files/upload", headers=auth_headers(), files=files).status_code == 200
    run = lambda: client.post("/workflows/mdrun", headers=auth_headers(), json={"tpr_file": "em.tpr", "output_prefix": "em"})

    class NoThread:
        def __init__(self, **_kwargs):
            pass

        def start(self):
            raise RuntimeError("can't start new thread")

    with monkeypatch.context() as patch:
        patch.setattr(gromacs_app.threading, "Thread", NoThread)
        with pytest.raises(RuntimeError):
            run()
    assert gromacs_app.active_job_id is None

    # Cancelled before its thread runs: slot freed and nothing left behind.
    started = []
    with monkeypatch.context() as patch:
        patch.setattr(gromacs_app.threading, "Thread", lambda **kw: type("Held", (), {"start": lambda self: started.append(kw)})())
        job_id = run().json()["job_id"]
    assert client.post(f"/jobs/{job_id}/cancel", headers=auth_headers()).status_code == 200
    started[0]["target"](*started[0]["args"])
    assert gromacs_app.active_job_id is None and not gromacs_app.cancelled_jobs
    assert client.get(f"/jobs/{job_id}", headers=auth_headers()).json()["status"] == "cancelled"
    assert run().status_code == 200
