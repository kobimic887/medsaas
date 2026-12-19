"""Entrypoint. `python -m admet_worker`"""

from __future__ import annotations

import argparse
import logging
import os
import signal
import socket
import sys
from datetime import datetime, timezone
from urllib.parse import urlsplit

from .callback import PlatformCallback
from .predictor import create_predictor
from .queue import JobQueue, STALE_AFTER_SECONDS
from .worker import Worker


def _float_env(name: str, default: float) -> float:
    raw = os.environ.get(name)
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError:
        return default


def _claim_cutoff(collection_name: str) -> datetime | None:
    """The oldest `availableAt` this worker may claim.

    Required for the production queue: it still holds work from before ownership checks
    existed, and a worker must never adopt it by accident. Set it to a moment after that
    work was enqueued; `1970-01-01T00:00:00Z` deliberately re-allows everything.
    """
    raw = (os.environ.get("ADMET_CLAIM_AVAILABLE_AFTER") or "").strip()
    if not raw:
        if collection_name == "admet_jobs":
            raise SystemExit("ADMET_CLAIM_AVAILABLE_AFTER is required for the production queue (ISO-8601 UTC)")
        return None
    try:
        value = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        raise SystemExit("ADMET_CLAIM_AVAILABLE_AFTER must be ISO-8601, e.g. 2026-12-20T00:00:00Z") from None
    if value.tzinfo is None:
        raise SystemExit("ADMET_CLAIM_AVAILABLE_AFTER must include a UTC offset or Z")
    return value.astimezone(timezone.utc)


def report_accelerator() -> None:
    """Say out loud whether this worker is on a GPU.

    The build asserts the cu128 torch survived installation, but it cannot assert
    availability — there is no GPU during a docker build. This is the other half: a worker
    that quietly fell back to CPU is not an error, it is just permanently slow, and the only
    way anyone finds out is if it says so on every start.
    """
    logger = logging.getLogger(__name__)
    try:
        import torch
    except ImportError:
        logger.info("torch is not installed — stub engine only")
        return

    if torch.cuda.is_available():
        logger.info("CUDA available: %s (torch %s)", torch.cuda.get_device_name(0), torch.__version__)
    else:
        logger.warning(
            "CUDA NOT available — predictions will run on the CPU (torch %s)", torch.__version__
        )


def build_worker():
    collection_name = os.environ.get("ADMET_JOBS_COLLECTION")
    if collection_name not in ("admet_jobs", "admet_jobs_staging"):
        raise SystemExit("ADMET_JOBS_COLLECTION must explicitly select admet_jobs or admet_jobs_staging")

    callback_url = os.environ.get("ADMET_CALLBACK_URL", "")
    base = urlsplit(callback_url)
    expected_path = "/staging" if collection_name == "admet_jobs_staging" else ""
    if not base.hostname or base.scheme not in ("http", "https") or base.query or base.fragment:
        raise SystemExit("ADMET_CALLBACK_URL must be an HTTP(S) application base URL")
    if base.path.rstrip("/") != expected_path:
        raise SystemExit("ADMET_JOBS_COLLECTION and ADMET_CALLBACK_URL disagree about the application base")
    claim_after = _claim_cutoff(collection_name)
    callback = PlatformCallback(callback_url, os.environ.get("ADMET_CALLBACK_SECRET", ""))

    from pymongo import MongoClient

    mongodb_uri = os.environ.get("MONGODB_URI")
    if not mongodb_uri:
        raise SystemExit("MONGODB_URI is required")

    client = MongoClient(mongodb_uri, serverSelectionTimeoutMS=10_000)
    database = client.get_default_database()
    if database is None:
        # Atlas URIs in this project carry the database name; if one does not, say so
        # rather than silently polling the wrong place.
        raise SystemExit("MONGODB_URI must name a database")

    worker_id = f"{socket.gethostname()}:{os.getpid()}"
    queue = JobQueue(
        database,
        worker_id,
        collection_name=collection_name,
        stale_after_seconds=int(_float_env("ADMET_STALE_AFTER_SECONDS", STALE_AFTER_SECONDS)),
        claim_available_after=claim_after,
    )
    predictor = create_predictor(os.environ.get("ADMET_ENGINE") or "admet-ai")

    return Worker(
        queue,
        predictor,
        callback,
        poll_seconds=_float_env("ADMET_POLL_SECONDS", 10.0),
        heartbeat_seconds=_float_env("ADMET_HEARTBEAT_SECONDS", 30.0),
    )


def main() -> None:
    parser = argparse.ArgumentParser(prog="admet-worker")
    parser.add_argument(
        "--once",
        action="store_true",
        help="process at most one job and exit — for a smoke test on the box",
    )
    arguments = parser.parse_args()

    logging.basicConfig(
        level=os.environ.get("LOG_LEVEL", "INFO"),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )

    worker = build_worker()
    report_accelerator()

    if arguments.once:
        processed = worker.run_once()
        print("processed one job" if processed else "queue was empty")
        return

    def handle_signal(signum, _frame):
        logging.getLogger(__name__).info("received signal %s, finishing current job", signum)
        worker.stop()

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    try:
        worker.run_forever()
    except KeyboardInterrupt:
        pass
    sys.exit(0)


if __name__ == "__main__":
    main()
