from __future__ import annotations

from datetime import timedelta
from unittest.mock import Mock

import pytest

from admet_worker.__main__ import build_worker
from admet_worker.callback import CallbackError, PlatformCallback
from admet_worker.predictor import StubPredictor, create_predictor
from admet_worker.queue import ERROR, JobQueue, MAX_ATTEMPTS, QUEUED, utcnow
from admet_worker.worker import Worker

from .fake_mongo import FakeCollection, FakeDatabase


class RecordingCallback:
    def __init__(self, *, fail_with: str | None = None) -> None:
        self.sent: list[tuple[str, dict]] = []
        self._fail_with = fail_with

    def send(self, simulation_key: str, admet: dict) -> None:
        if self._fail_with:
            raise CallbackError(self._fail_with)
        self.sent.append((simulation_key, admet))


class ExplodingPredictor:
    name = "exploding"

    def predict(self, smiles):
        raise RuntimeError("model went missing")


@pytest.fixture()
def collection() -> FakeCollection:
    return FakeCollection()


def _worker(collection, predictor=None, callback=None) -> tuple[Worker, RecordingCallback]:
    recorder = callback or RecordingCallback()
    worker = Worker(
        JobQueue(FakeDatabase(collection), "test:1", collection_name="admet_jobs"),
        predictor or StubPredictor(),
        recorder,
        poll_seconds=0.01,
        heartbeat_seconds=0.01,
    )
    return worker, recorder


def _queued(collection, key="sim1", smiles=("CCO",), attempts=0):
    return collection.insert(
        simulationKey=key,
        smiles=list(smiles),
        status=QUEUED,
        attempts=attempts,
        createdAt=utcnow(),
        startedAt=None,
        heartbeatAt=None,
        workerId=None,
    )


def test_an_empty_queue_is_not_work(collection) -> None:
    worker, _ = _worker(collection)
    assert worker.run_once() is False


@pytest.mark.parametrize("name, path", [
    (None, "/staging"), ("", "/staging"), (" ", "/staging"), ("wrong", "/staging"),
    ("admet_jobs", "/staging"), ("admet_jobs", "/staging/api"), ("admet_jobs_staging", "/"),
])
def test_staging_refuses_unsafe_queue_before_connecting(monkeypatch, name, path) -> None:
    monkeypatch.setenv("ADMET_CALLBACK_URL", f"https://example.test{path}")
    if name is None:
        monkeypatch.delenv("ADMET_JOBS_COLLECTION", raising=False)
    else:
        monkeypatch.setenv("ADMET_JOBS_COLLECTION", name)
    mongo = Mock()
    monkeypatch.setattr("pymongo.MongoClient", mongo)
    with pytest.raises(SystemExit, match="ADMET_JOBS_COLLECTION"):
        build_worker()
    mongo.assert_not_called()


def test_staging_worker_only_touches_staging_queue(monkeypatch) -> None:
    production, staging = FakeCollection(), FakeCollection()
    old = utcnow() - timedelta(days=30)
    _queued(production, key="same")["createdAt"] = old
    _queued(production, key="stale").update(status="running", heartbeatAt=old, attempts=1)
    before = production.all()
    mongo = Mock()
    mongo.return_value.get_default_database.return_value = {
        "admet_jobs": production,
        "admet_jobs_staging": staging,
    }
    monkeypatch.setattr("pymongo.MongoClient", mongo)
    monkeypatch.setenv("MONGODB_URI", "mongodb://example.invalid/test")
    monkeypatch.setenv("ADMET_JOBS_COLLECTION", "admet_jobs_staging")
    monkeypatch.setenv("ADMET_ENGINE", "stub")
    monkeypatch.setenv("ADMET_CALLBACK_URL", "https://example.test/staging/")
    monkeypatch.setenv("ADMET_CALLBACK_SECRET", "fixture")
    put = Mock(return_value=Mock(status_code=200))
    monkeypatch.setattr("requests.put", put)
    worker = build_worker()

    assert worker.run_once() is False
    put.assert_not_called()
    # Both collections issue the same IDs and have the same simulation keys.
    _queued(staging, key="same")
    _queued(staging, key="stale").update(status="running", heartbeatAt=old, attempts=1)
    assert worker.run_once() is True
    assert staging.by_key("same")["status"] == "done"
    assert staging.by_key("stale")["status"] == QUEUED
    assert put.call_args.args[0] == "https://example.test/staging/api/simulation/same/admet"
    assert put.call_args.kwargs["headers"]["x-admet-secret"] == "fixture"
    put.return_value = Mock(status_code=403, text="denied")
    _queued(staging, key="retry")
    assert worker.run_once() is True
    assert staging.by_key("retry")["status"] == QUEUED
    assert production.calls == []
    assert production.all() == before


def test_a_job_is_predicted_delivered_and_marked_done(collection) -> None:
    _queued(collection, smiles=("CCO", "CCN"))
    worker, recorder = _worker(collection)

    assert worker.run_once() is True

    assert len(recorder.sent) == 1
    key, payload = recorder.sent[0]
    assert key == "sim1"
    assert payload["engine"] == "stub"
    # Flat first — the dashboard reads simulation.admet as a property bag, so a payload
    # that only had a `compounds` array would render every field as "N/A" with no error.
    assert payload["molecular_weight"] == 3.0
    assert [c["smiles"] for c in payload["compounds"]] == ["CCO", "CCN"]

    stored = collection.by_key("sim1")
    assert stored["status"] == "done"
    assert stored["result"] == payload


def test_a_single_compound_result_carries_no_compounds_array(collection) -> None:
    _queued(collection, smiles=("CCO",))
    worker, recorder = _worker(collection)
    worker.run_once()

    _, payload = recorder.sent[0]
    assert payload["molecular_weight"] == 3.0
    assert "compounds" not in payload


def test_a_prediction_crash_requeues_rather_than_killing_the_loop(collection) -> None:
    _queued(collection)
    worker, _ = _worker(collection, predictor=ExplodingPredictor())

    assert worker.run_once() is True
    stored = collection.by_key("sim1")
    assert stored["status"] == QUEUED
    assert "model went missing" in stored["error"]


def test_a_rejected_callback_does_not_mark_the_job_done(collection) -> None:
    """The prediction succeeded; the platform never got it. That is not `done`."""
    _queued(collection)
    worker, _ = _worker(collection, callback=RecordingCallback(fail_with="callback returned 403"))

    worker.run_once()
    stored = collection.by_key("sim1")
    assert stored["status"] == QUEUED
    assert "403" in stored["error"]


def test_a_job_with_no_molecules_is_parked_immediately(collection) -> None:
    _queued(collection, smiles=())
    worker, recorder = _worker(collection)

    assert worker.run_once() is True
    stored = collection.by_key("sim1")
    assert stored["status"] == ERROR
    assert stored["error"] == "job carries no SMILES"
    assert recorder.sent == []


def test_a_job_abandoned_by_a_previous_worker_is_picked_up(collection) -> None:
    document = _queued(collection)
    document.update(status="running", startedAt=utcnow() - timedelta(hours=2), heartbeatAt=None, attempts=1)

    worker, recorder = _worker(collection)

    # First tick reaps it back to `queued` with a backoff; it is not claimable yet.
    assert worker.run_once() is False
    assert collection.by_key("sim1")["status"] == QUEUED

    document["availableAt"] = utcnow() - timedelta(seconds=1)
    assert worker.run_once() is True
    assert recorder.sent[0][0] == "sim1"
    assert collection.by_key("sim1")["status"] == "done"


def test_a_failed_job_is_not_re_claimed_immediately(collection) -> None:
    """A 20-second restart on 84 must not burn all three attempts.

    `fail` requeues and `run_once` returns True, so the loop skips its poll wait and comes
    straight back round. Without a backoff the same job — and the same full GPU prediction —
    would be retried three times inside one restart window.
    """
    _queued(collection)
    worker, _ = _worker(collection, predictor=ExplodingPredictor())

    assert worker.run_once() is True
    stored = collection.by_key("sim1")
    assert stored["status"] == QUEUED
    assert stored["availableAt"] > utcnow()

    # Immediately afterwards there is nothing claimable.
    assert worker.run_once() is False
    assert collection.by_key("sim1")["attempts"] == 1


def test_repeated_failure_eventually_parks(collection) -> None:
    document = _queued(collection)
    worker, _ = _worker(collection, predictor=ExplodingPredictor())

    for _ in range(MAX_ATTEMPTS):
        assert worker.run_once() is True
        # Stand in for waiting out the backoff.
        document["availableAt"] = utcnow() - timedelta(seconds=1)

    assert collection.by_key("sim1")["status"] == ERROR
    assert worker.run_once() is False


# ── the pieces around the loop ───────────────────────────────────────────────


def test_callback_url_shape_matches_the_platform_route() -> None:
    callback = PlatformCallback("https://app.pyxis-discovery.com/", "s" * 16)
    assert callback.url_for("abc123") == "https://app.pyxis-discovery.com/api/simulation/abc123/admet"


def test_a_worker_without_a_secret_refuses_to_start() -> None:
    """Better than claiming work it could never deliver, after the GPU time is spent."""
    with pytest.raises(ValueError, match="ADMET_CALLBACK_SECRET"):
        PlatformCallback("https://example.test", "")


def test_a_worker_without_a_callback_url_refuses_to_start() -> None:
    with pytest.raises(ValueError, match="ADMET_CALLBACK_URL"):
        PlatformCallback("", "secret")


def test_unknown_engine_is_rejected_by_name() -> None:
    with pytest.raises(ValueError, match="ADMET_ENGINE"):
        create_predictor("gpu-please")


def _production_env(monkeypatch, cutoff) -> Mock:
    mongo = Mock()
    monkeypatch.setattr("pymongo.MongoClient", mongo)
    monkeypatch.setenv("MONGODB_URI", "mongodb://example.invalid/test")
    monkeypatch.setenv("ADMET_JOBS_COLLECTION", "admet_jobs")
    monkeypatch.setenv("ADMET_ENGINE", "stub")
    monkeypatch.setenv("ADMET_CALLBACK_URL", "https://example.test")
    monkeypatch.setenv("ADMET_CALLBACK_SECRET", "fixture")
    if cutoff is None:
        monkeypatch.delenv("ADMET_CLAIM_AVAILABLE_AFTER", raising=False)
    else:
        monkeypatch.setenv("ADMET_CLAIM_AVAILABLE_AFTER", cutoff)
    return mongo


@pytest.mark.parametrize("cutoff", [None, "", "  ", "yesterday", "2026-12-20T00:00:00", "2026-12-20"])
def test_production_refuses_without_a_valid_claim_cutoff(monkeypatch, cutoff) -> None:
    mongo = _production_env(monkeypatch, cutoff)
    with pytest.raises(SystemExit, match="ADMET_CLAIM_AVAILABLE_AFTER"):
        build_worker()
    mongo.assert_not_called()


def test_production_worker_never_adopts_work_older_than_the_cutoff(monkeypatch) -> None:
    production = FakeCollection()
    cutoff = utcnow() - timedelta(days=1)
    mongo = _production_env(monkeypatch, cutoff.isoformat().replace("+00:00", "Z"))
    mongo.return_value.get_default_database.return_value = {"admet_jobs": production}
    put = Mock(return_value=Mock(status_code=200))
    monkeypatch.setattr("requests.put", put)
    legacy = _queued(production, key="legacy")
    legacy["availableAt"] = utcnow() - timedelta(days=90)
    before = production.all()
    worker = build_worker()

    assert worker.run_once() is False
    put.assert_not_called()
    assert production.all() == before

    fresh = _queued(production, key="fresh")
    fresh["availableAt"] = utcnow() - timedelta(seconds=1)
    assert worker.run_once() is True
    assert production.by_key("fresh")["status"] == "done"
    assert production.by_key("legacy")["status"] == QUEUED
    assert production.by_key("legacy")["attempts"] == 0


def test_staging_does_not_need_a_claim_cutoff(monkeypatch) -> None:
    mongo = _production_env(monkeypatch, None)
    monkeypatch.setenv("ADMET_JOBS_COLLECTION", "admet_jobs_staging")
    monkeypatch.setenv("ADMET_CALLBACK_URL", "https://example.test/staging")
    mongo.return_value.get_default_database.return_value = {"admet_jobs_staging": FakeCollection()}
    assert build_worker() is not None
