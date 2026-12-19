from __future__ import annotations

from datetime import timedelta

import pytest

from admet_worker.queue import (
    ERROR,
    JobQueue,
    MAX_ATTEMPTS,
    QUEUED,
    RUNNING,
    utcnow,
)

from .fake_mongo import FakeCollection, FakeDatabase


@pytest.fixture()
def collection() -> FakeCollection:
    return FakeCollection()


@pytest.fixture()
def queue(collection: FakeCollection) -> JobQueue:
    return JobQueue(FakeDatabase(collection), worker_id="test:1", collection_name="admet_jobs")


def _queued(collection: FakeCollection, key="sim1", smiles=("CCO",), attempts=0):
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


def test_claim_returns_none_on_an_empty_queue(queue: JobQueue) -> None:
    assert queue.claim() is None


def test_claim_marks_running_and_counts_the_attempt(queue, collection) -> None:
    _queued(collection)
    job = queue.claim()

    assert job is not None
    assert job.simulation_key == "sim1"
    assert job.attempts == 1

    stored = collection.by_key("sim1")
    assert stored["status"] == RUNNING
    assert stored["workerId"] == "test:1"
    assert stored["heartbeatAt"] is not None


def test_two_workers_cannot_claim_the_same_job(collection) -> None:
    """The status is in the FILTER, so the loser's filter stops matching."""
    _queued(collection)
    first = JobQueue(FakeDatabase(collection), "worker-a", collection_name="admet_jobs")
    second = JobQueue(FakeDatabase(collection), "worker-b", collection_name="admet_jobs")

    assert first.claim() is not None
    assert second.claim() is None


def test_claims_take_the_oldest_job_first(queue, collection) -> None:
    old = _queued(collection, key="old")
    new = _queued(collection, key="new")
    old["createdAt"] = utcnow() - timedelta(hours=2)
    new["createdAt"] = utcnow()

    assert queue.claim().simulation_key == "old"


def test_failure_requeues_until_the_cap_then_parks(queue, collection) -> None:
    document = _queued(collection)
    for attempt in range(1, MAX_ATTEMPTS + 1):
        job = queue.claim()
        assert job is not None, f"job should be claimable on attempt {attempt}"
        status = queue.fail(job, f"boom {attempt}")
        expected = ERROR if attempt >= MAX_ATTEMPTS else QUEUED
        assert status == expected
        # Stand in for waiting out the retry backoff; without it the next claim is a no-op,
        # which is the whole point of the backoff and is asserted separately below.
        document["availableAt"] = utcnow() - timedelta(seconds=1)

    stored = collection.by_key("sim1")
    assert stored["status"] == ERROR
    assert stored["error"] == f"boom {MAX_ATTEMPTS}"
    assert stored["finishedAt"] is not None
    # And it must stay parked — never retry forever silently.
    assert queue.claim() is None


def test_complete_records_the_result(queue, collection) -> None:
    _queued(collection)
    job = queue.claim()
    queue.complete(job, {"engine": "stub", "value": 1})

    stored = collection.by_key("sim1")
    assert stored["status"] == "done"
    assert stored["result"] == {"engine": "stub", "value": 1}
    assert stored["error"] is None


def test_heartbeat_only_touches_a_running_job(queue, collection) -> None:
    _queued(collection)
    job = queue.claim()
    before = collection.by_key("sim1")["heartbeatAt"]

    queue.heartbeat(job)
    assert collection.by_key("sim1")["heartbeatAt"] >= before

    queue.complete(job, {})
    finished_beat = collection.by_key("sim1")["heartbeatAt"]
    queue.heartbeat(job)
    assert collection.by_key("sim1")["heartbeatAt"] == finished_beat


def test_a_job_abandoned_by_a_dead_worker_is_requeued(queue, collection) -> None:
    """The exact failure this rewrite exists to make visible."""
    document = _queued(collection)
    job = queue.claim()
    assert job is not None
    document["heartbeatAt"] = utcnow() - timedelta(hours=1)

    assert queue.reap_stale() == 1
    stored = collection.by_key("sim1")
    assert stored["status"] == QUEUED
    assert stored["workerId"] is None

    # A worker that died mid-job usually dies again straight away, so a reaped job serves
    # its backoff like any other failure rather than being re-claimed on the next poll.
    assert stored["availableAt"] > utcnow()
    assert queue.claim() is None

    document["availableAt"] = utcnow() - timedelta(seconds=1)
    assert queue.claim() is not None


def test_a_job_that_keeps_being_abandoned_is_parked_not_requeued(queue, collection) -> None:
    document = _queued(collection, attempts=MAX_ATTEMPTS - 1)
    queue.claim()  # attempts -> MAX_ATTEMPTS
    document["heartbeatAt"] = utcnow() - timedelta(hours=1)

    assert queue.reap_stale() == 1
    stored = collection.by_key("sim1")
    assert stored["status"] == ERROR
    assert "abandoned" in stored["error"]


def test_a_healthy_running_job_is_left_alone(queue, collection) -> None:
    _queued(collection)
    queue.claim()
    assert queue.reap_stale() == 0
    assert collection.by_key("sim1")["status"] == RUNNING


def test_reaping_never_touches_a_job_that_is_merely_old_and_queued(queue, collection) -> None:
    document = _queued(collection)
    document["createdAt"] = utcnow() - timedelta(days=30)
    assert queue.reap_stale() == 0
    assert collection.by_key("sim1")["status"] == QUEUED


def test_a_worker_that_lost_its_job_does_not_overwrite_the_reset(queue, collection) -> None:
    """DELETE mid-prediction must not be silently undone.

    The reaper, or an operator clearing the result, can take a job back while a worker is
    still predicting. If complete() did not check ownership that worker would write its
    stale result over the fresh state and mark it done — reversing exactly the reset that
    was just requested.
    """
    document = _queued(collection)
    job = queue.claim()
    assert job is not None

    # Somebody resets it while the prediction is still running.
    document.update(status=QUEUED, workerId=None, attempts=0, result=None)

    assert queue.complete(job, {"engine": "stub"}) == "lost"

    stored = collection.by_key("sim1")
    assert stored["status"] == QUEUED, "the reset must survive"
    assert stored.get("result") is None


def test_completing_a_job_this_worker_still_owns_succeeds(queue, collection) -> None:
    _queued(collection)
    job = queue.claim()
    assert queue.complete(job, {"engine": "stub"}) == "done"
    assert collection.by_key("sim1")["status"] == "done"


def test_claim_cutoff_leaves_pre_cutoff_work_untouched(collection) -> None:
    """Fail closed: work stamped before the cutoff, or never stamped, is never adopted."""
    cutoff = utcnow() - timedelta(days=1)
    guarded = JobQueue(
        FakeDatabase(collection), "test:1", collection_name="admet_jobs", claim_available_after=cutoff
    )
    legacy = _queued(collection, key="legacy")
    legacy["availableAt"] = cutoff - timedelta(days=90)
    _queued(collection, key="unstamped")  # no availableAt at all
    before = collection.all()

    assert guarded.claim() is None
    assert collection.all() == before

    fresh = _queued(collection, key="fresh")
    fresh["availableAt"] = utcnow() - timedelta(seconds=1)
    assert guarded.claim().simulation_key == "fresh"
    assert collection.by_key("legacy")["status"] == QUEUED
    assert collection.by_key("legacy")["attempts"] == 0

    # An owner-initiated reset restamps availableAt, which makes the old row eligible again.
    legacy["availableAt"] = utcnow() - timedelta(seconds=1)
    assert guarded.claim().simulation_key == "legacy"


def test_claim_cutoff_must_be_timezone_aware(collection) -> None:
    from datetime import datetime

    with pytest.raises(ValueError):
        JobQueue(FakeDatabase(collection), "w", collection_name="admet_jobs", claim_available_after=datetime(2026, 1, 1))
