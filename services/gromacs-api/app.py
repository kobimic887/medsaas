from datetime import datetime, timezone
import hmac
import json
import math
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import tempfile
import threading
from typing import Any, Callable, Dict, List, Literal, Optional
import uuid

from fastapi import Depends, FastAPI, File, Header, HTTPException, Query, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
import psutil
from pydantic import BaseModel, ConfigDict, Field, field_validator


APP_VERSION = "2.0.0"

OWNER_ID_RE = re.compile(r"^[0-9a-f]{64}$")
SAFE_TOKEN_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$")
SAFE_ION_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_+-]{0,15}$")
SAFE_TEMPLATE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,123}\.mdp$")
JOB_ID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

UPLOAD_CHUNK_SIZE = 64 * 1024
DEFAULT_MAX_UPLOAD_SIZE = 25 * 1024 * 1024  # 25 MB
DEFAULT_JOB_TIMEOUT = 3600  # 1 hour

SUPPORTED_WORKFLOWS = (
    "pdb2gmx",
    "editconf",
    "solvate",
    "genion",
    "grompp",
    "mdrun",
    "energy",
    "trjconv",
)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_work_dir() -> Path:
    return Path(os.getenv("WORK_DIR", "/data")).resolve()


def get_jobs_file() -> Path:
    return get_work_dir() / ".jobs.json"


def get_job_logs_dir() -> Path:
    return get_work_dir() / ".job_logs"


def get_templates_dir() -> Path:
    return get_work_dir() / ".templates"


def get_workspaces_root() -> Path:
    return get_work_dir() / "workspaces"


def get_max_upload_size() -> int:
    raw = os.getenv("MAX_UPLOAD_SIZE", str(DEFAULT_MAX_UPLOAD_SIZE)).strip()
    try:
        value = int(raw)
        return value if value > 0 else DEFAULT_MAX_UPLOAD_SIZE
    except ValueError:
        return DEFAULT_MAX_UPLOAD_SIZE


def get_job_timeout() -> int:
    raw = os.getenv("JOB_TIMEOUT", str(DEFAULT_JOB_TIMEOUT)).strip()
    try:
        value = int(raw)
        return value if value > 0 else DEFAULT_JOB_TIMEOUT
    except ValueError:
        return DEFAULT_JOB_TIMEOUT


def get_service_secret() -> str:
    return os.getenv("GROMACS_API_SECRET", "").strip()


def get_gmx_bin() -> str:
    return os.getenv("GMX_BIN", "gmx").strip() or "gmx"


def api_error(status_code: int, message: str, code: str, extra: Optional[Dict[str, Any]] = None) -> HTTPException:
    detail: Dict[str, Any] = {"error": message, "code": code}
    if extra:
        detail.update(extra)
    return HTTPException(status_code=status_code, detail=detail)


app = FastAPI(
    title="GROMACS API",
    description="Authenticated, multi-user REST API for GROMACS molecular dynamics workflows",
    version=APP_VERSION,
)


@app.exception_handler(HTTPException)
async def http_exception_handler(_request: Request, exc: HTTPException):
    if isinstance(exc.detail, dict):
        body = dict(exc.detail)
        body.setdefault("error", str(body.get("detail") or "Request failed"))
        body.setdefault("detail", body["error"])
    else:
        msg = str(exc.detail or "Request failed")
        body = {"error": msg, "detail": msg}
    return JSONResponse(status_code=exc.status_code, content=body, headers=exc.headers)


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(_request: Request, exc: RequestValidationError):
    errors = exc.errors()
    parts = []
    for err in errors[:5]:
        loc = ".".join(str(x) for x in err.get("loc", []) if x != "body")
        msg = err.get("msg", "Invalid value")
        parts.append(f"{loc}: {msg}" if loc else msg)
    summary = "; ".join(parts) if parts else "Invalid request payload"
    return JSONResponse(
        status_code=422,
        content={
            "error": summary,
            "code": "VALIDATION_ERROR",
            # Only plain fields: `ctx` can hold the raw exception, which JSON cannot encode.
            "detail": [
                {"loc": list(err.get("loc", ())), "msg": err.get("msg"), "type": err.get("type")}
                for err in errors
            ],
        },
    )


# In-memory job state protected by state_lock. Never hold state_lock while waiting
# on a GROMACS subprocess so /health, /info, and status reads never block.
state_lock = threading.Lock()
jobs_db: Dict[str, Dict[str, Any]] = {}
running_processes: Dict[str, subprocess.Popen] = {}
cancelled_jobs: set[str] = set()
active_job_id: Optional[str] = None
_loaded_work_dir: Optional[Path] = None


def _ensure_storage_dirs() -> None:
    work_dir = get_work_dir()
    work_dir.mkdir(parents=True, exist_ok=True)
    get_workspaces_root().mkdir(parents=True, exist_ok=True)
    get_job_logs_dir().mkdir(parents=True, exist_ok=True)
    get_templates_dir().mkdir(parents=True, exist_ok=True)


def _save_jobs_unlocked() -> None:
    _ensure_storage_dirs()
    jobs_file = get_jobs_file()
    tmp_file = jobs_file.with_suffix(".json.tmp")
    with open(tmp_file, "w", encoding="utf-8") as handle:
        json.dump(jobs_db, handle, indent=2)
    os.replace(tmp_file, jobs_file)


def _load_jobs_unlocked() -> None:
    global _loaded_work_dir, active_job_id
    work_dir = get_work_dir()
    _ensure_storage_dirs()
    jobs_db.clear()
    running_processes.clear()
    cancelled_jobs.clear()
    active_job_id = None
    jobs_file = get_jobs_file()
    if jobs_file.exists():
        try:
            with open(jobs_file, "r", encoding="utf-8") as handle:
                loaded = json.load(handle)
            if isinstance(loaded, dict):
                changed = False
                for jid, record in loaded.items():
                    if not isinstance(record, dict):
                        continue
                    if record.get("status") in ("queued", "running"):
                        record["status"] = "failed"
                        record["completed_at"] = _utc_now_iso()
                        record["result"] = {
                            "success": False,
                            "output": "Interrupted by service restart",
                            "returncode": -1,
                        }
                        changed = True
                    jobs_db[jid] = record
                if changed:
                    _save_jobs_unlocked()
        except Exception:
            jobs_db.clear()
    _loaded_work_dir = work_dir


def _ensure_state_loaded_unlocked() -> None:
    if _loaded_work_dir != get_work_dir():
        _load_jobs_unlocked()


def reset_state_for_tests() -> None:
    with state_lock:
        _load_jobs_unlocked()


# Initialize storage on import if WORK_DIR is writable.
try:
    with state_lock:
        _load_jobs_unlocked()
except OSError:
    pass


# --- Authentication & Ownership Dependencies ---


def require_service_auth(
    x_gromacs_secret: Optional[str] = Header(default=None, alias="X-Gromacs-Secret"),
) -> None:
    expected = get_service_secret()
    if not expected:
        raise api_error(
            503,
            "GROMACS service secret is not configured.",
            "GROMACS_NOT_CONFIGURED",
        )
    if not x_gromacs_secret or not hmac.compare_digest(x_gromacs_secret, expected):
        raise api_error(
            401,
            "Unauthorized GROMACS service request.",
            "GROMACS_UNAUTHORIZED",
        )


def require_owner(
    x_pyxis_owner: Optional[str] = Header(default=None, alias="X-Pyxis-Owner"),
) -> str:
    if not x_pyxis_owner or not OWNER_ID_RE.match(x_pyxis_owner):
        raise api_error(
            403,
            "A verified workspace owner is required for this GROMACS operation.",
            "GROMACS_OWNER_REQUIRED",
        )
    return x_pyxis_owner


# --- Path & Workspace Containment Helpers ---


def _is_within(candidate: Path, root: Path) -> bool:
    try:
        candidate.relative_to(root)
        return True
    except ValueError:
        return False


def get_owner_workspace(owner_id: str) -> Path:
    if not OWNER_ID_RE.match(owner_id):
        raise api_error(403, "Invalid workspace owner identifier.", "GROMACS_OWNER_REQUIRED")
    _ensure_storage_dirs()
    workspaces_root = get_workspaces_root().resolve()
    owner_root = (workspaces_root / owner_id)
    if owner_root.is_symlink():
        raise api_error(400, "Workspace path cannot be a symlink.", "INVALID_PATH")
    resolved = owner_root.resolve(strict=False)
    if not _is_within(resolved, workspaces_root) or resolved == workspaces_root:
        raise api_error(400, "Workspace path escapes root directory.", "INVALID_PATH")
    resolved.mkdir(parents=True, exist_ok=True)
    return resolved


def _split_safe_relative_parts(raw_path: str, *, allow_root: bool) -> List[str]:
    if not isinstance(raw_path, str):
        raise api_error(400, "Path must be a string.", "INVALID_PATH")
    if "\x00" in raw_path or any(ord(ch) < 32 for ch in raw_path):
        raise api_error(400, "Path contains invalid control characters.", "INVALID_PATH")
    if "\\" in raw_path:
        raise api_error(400, "Backslashes are not allowed in workspace paths.", "INVALID_PATH")

    trimmed = raw_path.strip()
    if trimmed in ("", "."):
        if allow_root:
            return []
        raise api_error(400, "A relative file path is required.", "INVALID_PATH")

    if trimmed.startswith("/") or os.path.isabs(trimmed) or re.match(r"^[A-Za-z]:", trimmed):
        raise api_error(400, "Absolute paths are not allowed.", "INVALID_PATH")

    parts = trimmed.split("/")
    cleaned: List[str] = []
    for part in parts:
        if part == "":
            raise api_error(400, "Path contains empty path segments.", "INVALID_PATH")
        if part == ".." or part == ".":
            raise api_error(400, "Path traversal segments are not allowed.", "INVALID_PATH")
        if part.startswith("."):
            raise api_error(400, "Hidden file or directory names are not allowed.", "INVALID_PATH")
        if part.startswith("-"):
            raise api_error(400, "Path segments cannot start with '-'.", "INVALID_PATH")
        if len(part) > 255:
            raise api_error(400, "Path segment is too long.", "INVALID_PATH")
        cleaned.append(part)

    return cleaned


def resolve_workspace_path(
    owner_root: Path,
    rel_path: str,
    *,
    base_dir: Optional[Path] = None,
    allow_root: bool = False,
) -> Path:
    root = owner_root.resolve()
    anchor = root if base_dir is None else base_dir.resolve()
    if not _is_within(anchor, root):
        raise api_error(400, "Working directory escapes workspace.", "INVALID_PATH")

    parts = _split_safe_relative_parts(rel_path, allow_root=allow_root)
    current = anchor
    for part in parts:
        current = current / part
        if current.is_symlink():
            raise api_error(400, "Symlinks are not allowed inside workspace paths.", "INVALID_PATH")
        resolved_step = current.resolve(strict=False)
        if not _is_within(resolved_step, root):
            raise api_error(400, "Path escapes workspace.", "INVALID_PATH")

    resolved = current.resolve(strict=False)
    if not _is_within(resolved, root):
        raise api_error(400, "Path escapes workspace.", "INVALID_PATH")
    if not allow_root and resolved == root:
        raise api_error(400, "Path must point to a file inside the workspace.", "INVALID_PATH")
    return resolved


def validate_upload_filename(filename: Optional[str]) -> str:
    if not filename or not isinstance(filename, str):
        raise api_error(400, "Upload filename is required.", "INVALID_PATH")
    if "/" in filename or "\\" in filename or "\x00" in filename:
        raise api_error(400, "Upload filename must not contain path separators.", "INVALID_PATH")
    parts = _split_safe_relative_parts(filename, allow_root=False)
    if len(parts) != 1:
        raise api_error(400, "Upload filename must be a single file name.", "INVALID_PATH")
    return parts[0]


def validate_template_name(name: str) -> Path:
    if not SAFE_TEMPLATE_RE.match(name) or ".." in name:
        raise api_error(400, "Invalid template filename.", "INVALID_PATH")
    templates_dir = get_templates_dir().resolve()
    candidate = templates_dir / name
    if candidate.is_symlink():
        raise api_error(400, "Template symlinks are not allowed.", "INVALID_PATH")
    resolved = candidate.resolve(strict=False)
    if not _is_within(resolved, templates_dir) or not resolved.is_file():
        raise api_error(404, "Template not found.", "TEMPLATE_NOT_FOUND")
    return resolved


def _validate_safe_token(value: str, field_name: str, pattern: re.Pattern = SAFE_TOKEN_RE) -> str:
    if not isinstance(value, str) or not pattern.match(value):
        raise ValueError(f"{field_name} contains unsupported characters")
    return value


def _validate_stdin_text(value: str, field_name: str) -> str:
    if "\x00" in value:
        raise ValueError(f"{field_name} contains invalid NUL characters")
    return value


INCLUDE_RE = re.compile(r"^\s*#\s*include\b(.*)$")
INCLUDE_TARGET_RE = re.compile(r"""^\s*(?:"([^"]+)"|<([^>]+)>)\s*(?:;.*)?$""")


def _is_unsafe_reference(value: str) -> bool:
    return "\x00" in value or value.startswith(("/", "~")) or "\\" in value or ".." in value.split("/")


def check_grompp_references(owner_root: Path, work_path: Path, topology: Path, mdp: Path) -> None:
    """Refuse grompp inputs that name files outside the caller's workspace.

    grompp opens files named INSIDE its inputs (#include, mdp file options) and quotes
    their content in errors, so checking only the request's own paths would let one user
    read another's workspace or the service's job list. Names that do not exist in the
    workspace are left to GROMACS, which finds them in its bundled force fields.
    """
    for number, raw in enumerate(mdp.read_text(encoding="latin-1").splitlines(), 1):
        if INCLUDE_RE.match(raw):
            raise api_error(400, f"{mdp.name} line {number}: #include is not allowed here.", "INVALID_PATH")
        key, _, value = raw.split(";", 1)[0].partition("=")
        name = re.sub(r"[-_\s]", "", key).lower()
        tokens = [token.strip("\"'") for token in value.split()]
        if (name == "include" and tokens) or any(
            token.startswith("-I") or _is_unsafe_reference(token) for token in tokens
        ):
            raise api_error(
                400,
                f"{mdp.name} line {number}: include paths and files outside the workspace are not allowed.",
                "INVALID_PATH",
            )

    pending, seen = [topology], set()
    while pending:
        current = pending.pop()
        if current in seen:
            continue
        seen.add(current)
        for number, line in enumerate(current.read_text(encoding="latin-1").splitlines(), 1):
            directive = line.lstrip().startswith("#")
            include = INCLUDE_RE.match(line)
            # A continued directive could hide an include from this check.
            target = INCLUDE_TARGET_RE.match(include.group(1)) if include else None
            name = (target.group(1) or target.group(2)).strip() if target else ""
            if (directive and line.rstrip().endswith("\\")) or (
                include and (not name or _is_unsafe_reference(name))
            ):
                raise api_error(
                    400,
                    f"{current.name} line {number}: only files inside the workspace can be included.",
                    "INVALID_PATH",
                )
            if not include:
                continue
            for base in (current.parent, work_path):
                candidate = (base / name).resolve(strict=False)
                if not _is_within(candidate, owner_root):
                    raise api_error(400, "Included file escapes the workspace.", "INVALID_PATH")
                if candidate.is_file():
                    pending.append(candidate)


def _public_job_view(job: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in job.items() if k != "owner_id"}


# --- Validated Workflow Request Models ---


class WorkflowBase(BaseModel):
    model_config = ConfigDict(extra="forbid")
    working_dir: str = Field(".", description="Working directory relative to the private workspace")


class Pdb2gmxRequest(WorkflowBase):
    pdb_file: str = Field(..., min_length=1, max_length=512)
    force_field: str = Field("oplsaa", min_length=1, max_length=64)
    water: str = Field("spce", min_length=1, max_length=64)
    output_prefix: str = Field("processed", min_length=1, max_length=255)
    ignh: bool = True

    @field_validator("force_field")
    @classmethod
    def check_force_field(cls, value: str) -> str:
        return _validate_safe_token(value, "force_field")

    @field_validator("water")
    @classmethod
    def check_water(cls, value: str) -> str:
        return _validate_safe_token(value, "water")


class EditconfRequest(WorkflowBase):
    input_file: str = Field(..., min_length=1, max_length=512)
    output_file: str = Field(..., min_length=1, max_length=512)
    box_type: Literal["triclinic", "cubic", "dodecahedron", "octahedron"] = "cubic"
    distance: float = Field(1.0, gt=0, le=100)
    center: bool = True

    @field_validator("distance")
    @classmethod
    def check_finite_distance(cls, value: float) -> float:
        if not math.isfinite(value):
            raise ValueError("distance must be a finite number")
        return value


class SolvateRequest(WorkflowBase):
    structure_file: str = Field(..., min_length=1, max_length=512)
    topology_file: str = Field(..., min_length=1, max_length=512)
    output_file: str = Field(..., min_length=1, max_length=512)


class GenionRequest(WorkflowBase):
    structure_file: str = Field(..., min_length=1, max_length=512)
    topology_file: str = Field(..., min_length=1, max_length=512)
    tpr_file: str = Field(..., min_length=1, max_length=512)
    output_file: str = Field(..., min_length=1, max_length=512)
    pname: str = Field("NA", min_length=1, max_length=16)
    nname: str = Field("CL", min_length=1, max_length=16)
    neutral: bool = True

    @field_validator("pname")
    @classmethod
    def check_pname(cls, value: str) -> str:
        return _validate_safe_token(value, "pname", SAFE_ION_RE)

    @field_validator("nname")
    @classmethod
    def check_nname(cls, value: str) -> str:
        return _validate_safe_token(value, "nname", SAFE_ION_RE)


class GromppRequest(WorkflowBase):
    mdp_file: str = Field(..., min_length=1, max_length=512)
    structure_file: str = Field(..., min_length=1, max_length=512)
    topology_file: str = Field(..., min_length=1, max_length=512)
    output_file: str = Field(..., min_length=1, max_length=512)
    index_file: Optional[str] = Field(None, min_length=1, max_length=512)
    maxwarn: int = Field(0, ge=0, le=100)


class MdrunRequest(WorkflowBase):
    tpr_file: str = Field(..., min_length=1, max_length=512)
    output_prefix: str = Field(..., min_length=1, max_length=255)
    nsteps: Optional[int] = Field(None, ge=1, le=100_000_000)


class EnergyRequest(WorkflowBase):
    edr_file: str = Field(..., min_length=1, max_length=512)
    output_file: str = Field(..., min_length=1, max_length=512)
    terms: str = Field("Potential\nKinetic-En\nTotal-Energy\n", min_length=1, max_length=2000)

    @field_validator("terms")
    @classmethod
    def check_terms(cls, value: str) -> str:
        return _validate_stdin_text(value, "terms")


class TrjconvRequest(WorkflowBase):
    structure_file: str = Field(..., min_length=1, max_length=512)
    trajectory_file: str = Field(..., min_length=1, max_length=512)
    output_file: str = Field(..., min_length=1, max_length=512)
    pbc: Literal["none", "mol", "res", "atom", "nojump", "cluster", "whole"] = "mol"
    center: bool = True
    ur: Literal["rect", "tric", "compact"] = "compact"
    selection: str = Field("System\nSystem\n", min_length=1, max_length=2000)

    @field_validator("selection")
    @classmethod
    def check_selection(cls, value: str) -> str:
        return _validate_stdin_text(value, "selection")


class CopyTemplateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    subdir: str = ""
    target_name: Optional[str] = Field(None, min_length=1, max_length=255)


# --- Subprocess Runner (single-job concurrency on background thread) ---


def _terminate_process_group(process: subprocess.Popen) -> None:
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    except Exception:
        process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        except Exception:
            process.kill()
        try:
            process.wait(timeout=5)
        except Exception:
            pass


def _run_job_thread(
    job_id: str,
    command: str,
    args: List[str],
    work_path: Path,
    log_file: Path,
    timeout_seconds: int,
    stdin_input: Optional[str],
) -> None:
    global active_job_id
    full_cmd = [get_gmx_bin(), command] + args
    process: Optional[subprocess.Popen] = None

    with state_lock:
        if job_id in cancelled_jobs:
            cancelled_jobs.discard(job_id)
            if active_job_id == job_id:
                active_job_id = None
            _save_jobs_unlocked()
            return
        jobs_db[job_id]["status"] = "running"
        jobs_db[job_id]["started_at"] = _utc_now_iso()
        _save_jobs_unlocked()

    try:
        log_file.parent.mkdir(parents=True, exist_ok=True)
        with open(log_file, "w", encoding="utf-8") as log_handle:
            process = subprocess.Popen(
                full_cmd,
                cwd=str(work_path),
                stdout=log_handle,
                stderr=subprocess.STDOUT,
                text=True,
                stdin=subprocess.PIPE if stdin_input is not None else subprocess.DEVNULL,
                env={k: v for k, v in os.environ.items() if k != "GROMACS_API_SECRET"},
                start_new_session=True,
            )
            with state_lock:
                running_processes[job_id] = process
                was_cancelled = job_id in cancelled_jobs

            if was_cancelled:
                _terminate_process_group(process)
                return

            if stdin_input is not None and process.stdin is not None:
                try:
                    process.stdin.write(stdin_input)
                    process.stdin.close()
                except BrokenPipeError:
                    pass

            returncode = process.wait(timeout=timeout_seconds)

        output = ""
        if log_file.exists():
            with open(log_file, "r", encoding="utf-8", errors="replace") as log_handle:
                output = log_handle.read()

        with state_lock:
            if job_id in cancelled_jobs:
                jobs_db[job_id]["status"] = "cancelled"
                jobs_db[job_id].setdefault("completed_at", _utc_now_iso())
                jobs_db[job_id]["result"] = {
                    "success": False,
                    "output": output or "Job cancelled",
                    "returncode": returncode,
                }
            else:
                jobs_db[job_id]["status"] = "completed" if returncode == 0 else "failed"
                jobs_db[job_id]["completed_at"] = _utc_now_iso()
                jobs_db[job_id]["result"] = {
                    "success": returncode == 0,
                    "output": output,
                    "returncode": returncode,
                }
    except subprocess.TimeoutExpired:
        if process is not None:
            _terminate_process_group(process)
        with state_lock:
            if job_id not in cancelled_jobs:
                jobs_db[job_id]["status"] = "failed"
                jobs_db[job_id]["completed_at"] = _utc_now_iso()
                jobs_db[job_id]["result"] = {
                    "success": False,
                    "output": f"Job timed out after {timeout_seconds} seconds",
                    "returncode": -1,
                }
    except Exception as exc:
        with state_lock:
            if job_id not in cancelled_jobs:
                jobs_db[job_id]["status"] = "failed"
                jobs_db[job_id]["completed_at"] = _utc_now_iso()
                jobs_db[job_id]["result"] = {
                    "success": False,
                    "output": str(exc),
                    "returncode": -1,
                }
    finally:
        with state_lock:
            running_processes.pop(job_id, None)
            cancelled_jobs.discard(job_id)
            if active_job_id == job_id:
                active_job_id = None
            _save_jobs_unlocked()


def _prepare_workflow_paths(
    owner_id: str,
    working_dir: str,
    *,
    input_files: List[str],
    output_paths: List[str],
) -> tuple[Path, Dict[str, str], Dict[str, str]]:
    owner_root = get_owner_workspace(owner_id)
    work_path = resolve_workspace_path(owner_root, working_dir, allow_root=True)
    if not work_path.exists():
        work_path.mkdir(parents=True, exist_ok=True)
    if not work_path.is_dir():
        raise api_error(400, "working_dir must be a directory.", "INVALID_PATH")

    resolved_inputs: Dict[str, str] = {}
    for rel in input_files:
        target = resolve_workspace_path(owner_root, rel, base_dir=work_path, allow_root=False)
        if not target.exists():
            raise api_error(400, f"Input file '{rel}' not found in workspace.", "INPUT_FILE_NOT_FOUND")
        if not target.is_file():
            raise api_error(400, f"Input path '{rel}' is not a regular file.", "INVALID_PATH")
        resolved_inputs[rel] = target.relative_to(work_path).as_posix()

    resolved_outputs: Dict[str, str] = {}
    for rel in output_paths:
        target = resolve_workspace_path(owner_root, rel, base_dir=work_path, allow_root=False)
        if target.exists() and target.is_dir():
            raise api_error(400, f"Output path '{rel}' cannot be an existing directory.", "INVALID_PATH")
        target.parent.mkdir(parents=True, exist_ok=True)
        resolved_outputs[rel] = target.relative_to(work_path).as_posix()

    return work_path, resolved_inputs, resolved_outputs


def _submit_workflow_job(
    *,
    owner_id: str,
    workflow: str,
    command: str,
    args: List[str],
    working_dir: str,
    work_path: Path,
    job_name: str,
    stdin_input: Optional[str] = None,
    preflight: Optional[Callable[[], None]] = None,
) -> Dict[str, Any]:
    global active_job_id
    job_id = str(uuid.uuid4())
    timeout_seconds = get_job_timeout()
    log_file = get_job_logs_dir() / f"{job_id}.log"

    with state_lock:
        _ensure_state_loaded_unlocked()
        if active_job_id is not None:
            raise HTTPException(
                status_code=503,
                detail={
                    "error": "GROMACS is busy running another job. Please wait until it finishes and try again.",
                    "code": "GROMACS_BUSY",
                    "busy": True,
                },
                headers={"Retry-After": "5"},
            )
        active_job_id = job_id
        jobs_db[job_id] = {
            "job_id": job_id,
            "owner_id": owner_id,
            "job_name": job_name,
            "workflow": workflow,
            "command": command,
            "args": args,
            "working_dir": working_dir,
            "status": "queued",
            "created_at": _utc_now_iso(),
        }
        _save_jobs_unlocked()

    worker = threading.Thread(
        target=_run_job_thread,
        args=(job_id, command, args, work_path, log_file, timeout_seconds, stdin_input),
        daemon=True,
        name=f"gromacs-job-{job_id[:8]}",
    )
    try:
        # Runs after the slot is taken: changes to this workspace are refused from
        # here on, so the files checked are the files GROMACS reads.
        if preflight is not None:
            preflight()
        worker.start()
    except BaseException:
        with state_lock:
            jobs_db.pop(job_id, None)
            cancelled_jobs.discard(job_id)
            active_job_id = None
            _save_jobs_unlocked()
        raise

    return {
        "job_id": job_id,
        "job_name": job_name,
        "workflow": workflow,
        "status": "queued",
        "message": "Job submitted successfully",
    }


def _require_idle_workspace_unlocked(owner_id: str) -> None:
    job = jobs_db.get(active_job_id) if active_job_id else None
    if job and job.get("owner_id") == owner_id:
        raise api_error(409, "Wait for your running job to finish before changing files.", "WORKSPACE_BUSY")


def _check_gromacs_available() -> tuple[bool, str]:
    try:
        result = subprocess.run(
            [get_gmx_bin(), "--version"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        return result.returncode == 0, result.stdout
    except Exception:
        return False, "Unable to get GROMACS version"


def _require_owned_job(job_id: str, owner_id: str) -> Dict[str, Any]:
    if not JOB_ID_RE.match(job_id):
        raise api_error(400, "Invalid job identifier.", "INVALID_JOB_ID")
    with state_lock:
        _ensure_state_loaded_unlocked()
        job = jobs_db.get(job_id)
        if not job or job.get("owner_id") != owner_id:
            raise api_error(404, "Job not found.", "JOB_NOT_FOUND")
        return dict(job)


# --- Public Health & Service Info Endpoints ---


@app.get("/")
def root():
    return {
        "name": "GROMACS API",
        "version": APP_VERSION,
        "health": "/health",
    }


@app.get("/health")
def health_check():
    gromacs_ok, _ = _check_gromacs_available()
    with state_lock:
        _ensure_state_loaded_unlocked()
        busy = active_job_id is not None
    return {
        "status": "healthy" if gromacs_ok else "unhealthy",
        "gromacs": "available" if gromacs_ok else "unavailable",
        "busy": busy,
        "active_jobs": 1 if busy else 0,
        "timestamp": _utc_now_iso(),
    }


@app.get("/info", dependencies=[Depends(require_service_auth)])
def system_info():
    _, version_info = _check_gromacs_available()
    max_upload = get_max_upload_size()
    with state_lock:
        _ensure_state_loaded_unlocked()
        busy = active_job_id is not None
    return {
        "api_version": APP_VERSION,
        "gromacs_version": version_info,
        "max_upload_size_bytes": max_upload,
        "max_upload_size_mb": round(max_upload / (1024 * 1024), 2),
        "job_timeout_seconds": get_job_timeout(),
        "busy": busy,
        "workflows": list(SUPPORTED_WORKFLOWS),
    }


@app.get("/metrics", dependencies=[Depends(require_service_auth)])
def system_metrics():
    cpu_percent = psutil.cpu_percent(interval=None)
    memory = psutil.virtual_memory()
    disk = psutil.disk_usage(str(get_work_dir()))
    with state_lock:
        _ensure_state_loaded_unlocked()
        busy = active_job_id is not None
    return {
        "cpu_percent": cpu_percent,
        "memory_percent": memory.percent,
        "memory_available_gb": memory.available / (1024**3),
        "disk_percent": disk.percent,
        "disk_free_gb": disk.free / (1024**3),
        "active_jobs": 1 if busy else 0,
        "busy": busy,
    }


@app.get("/gromacs/version", dependencies=[Depends(require_service_auth)])
def gromacs_version():
    ok, version_info = _check_gromacs_available()
    return {"success": ok, "version": version_info}


# --- Owner-Scoped File Management Endpoints ---


@app.post("/files/upload", dependencies=[Depends(require_service_auth)])
async def upload_file(
    request: Request,
    file: UploadFile = File(...),
    subdir: str = Query(""),
    owner_id: str = Depends(require_owner),
):
    """Upload a size-limited file into the caller's private workspace."""
    max_size = get_max_upload_size()
    content_length = request.headers.get("content-length")
    if content_length:
        try:
            # Allow modest multipart header overhead while failing fast on obviously huge bodies.
            if int(content_length) > max_size + (128 * 1024):
                raise api_error(
                    413,
                    f"File exceeds the maximum upload size of {round(max_size / (1024 * 1024), 2)} MB.",
                    "FILE_TOO_LARGE",
                    {"max_upload_size_bytes": max_size},
                )
        except ValueError:
            pass

    safe_name = validate_upload_filename(file.filename)
    owner_root = get_owner_workspace(owner_id)
    target_dir = resolve_workspace_path(owner_root, subdir, allow_root=True)
    target_dir.mkdir(parents=True, exist_ok=True)
    if not target_dir.is_dir():
        raise api_error(400, "Target upload directory is not a directory.", "INVALID_PATH")

    target_path = resolve_workspace_path(owner_root, safe_name, base_dir=target_dir, allow_root=False)
    if target_path.exists() and target_path.is_dir():
        raise api_error(400, "Cannot overwrite a directory with a file.", "INVALID_PATH")

    tmp_fd, tmp_name = tempfile.mkstemp(prefix=".upload_", dir=str(target_dir))
    tmp_path = Path(tmp_name)
    total_bytes = 0
    try:
        with os.fdopen(tmp_fd, "wb") as handle:
            while True:
                chunk = await file.read(UPLOAD_CHUNK_SIZE)
                if not chunk:
                    break
                total_bytes += len(chunk)
                if total_bytes > max_size:
                    raise api_error(
                        413,
                        f"File exceeds the maximum upload size of {round(max_size / (1024 * 1024), 2)} MB.",
                        "FILE_TOO_LARGE",
                        {"max_upload_size_bytes": max_size},
                    )
                handle.write(chunk)

        if total_bytes == 0:
            raise api_error(400, "Uploaded file is empty.", "EMPTY_FILE")

        if target_path.is_symlink():
            raise api_error(400, "Symlinks are not allowed inside workspace paths.", "INVALID_PATH")
        with state_lock:
            _require_idle_workspace_unlocked(owner_id)
            os.replace(tmp_path, target_path)
    except HTTPException:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise
    except Exception as exc:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise api_error(500, f"Failed to store uploaded file: {exc}", "UPLOAD_FAILED") from exc
    finally:
        await file.close()

    return {
        "success": True,
        "filename": safe_name,
        "path": target_path.relative_to(owner_root).as_posix(),
        "size": total_bytes,
    }


@app.get("/files/list", dependencies=[Depends(require_service_auth)])
def list_files(
    subdir: str = Query(""),
    owner_id: str = Depends(require_owner),
):
    owner_root = get_owner_workspace(owner_id)
    target_dir = resolve_workspace_path(owner_root, subdir, allow_root=True)
    if not target_dir.exists():
        return {"files": [], "directory": subdir}
    if not target_dir.is_dir():
        raise api_error(400, "Path is not a directory.", "INVALID_PATH")

    files = []
    for entry in sorted(target_dir.iterdir(), key=lambda item: item.name):
        if entry.name.startswith(".") or entry.is_symlink():
            continue
        stat = entry.stat()
        files.append(
            {
                "name": entry.name,
                "path": entry.relative_to(owner_root).as_posix(),
                "type": "directory" if entry.is_dir() else "file",
                "size": stat.st_size if entry.is_file() else None,
                "modified": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
            }
        )

    return {"files": files, "directory": subdir}


@app.get("/files/download/{file_path:path}", dependencies=[Depends(require_service_auth)])
def download_file(
    file_path: str,
    owner_id: str = Depends(require_owner),
):
    owner_root = get_owner_workspace(owner_id)
    full_path = resolve_workspace_path(owner_root, file_path, allow_root=False)
    if not full_path.exists():
        raise api_error(404, "File not found.", "FILE_NOT_FOUND")
    if not full_path.is_file():
        raise api_error(400, "Path is not a file.", "INVALID_PATH")
    return FileResponse(str(full_path), filename=full_path.name)


@app.get("/files/view/{file_path:path}", dependencies=[Depends(require_service_auth)])
def view_file(
    file_path: str,
    lines: int = Query(100, ge=1, le=5000, description="Number of lines to return"),
    owner_id: str = Depends(require_owner),
):
    owner_root = get_owner_workspace(owner_id)
    full_path = resolve_workspace_path(owner_root, file_path, allow_root=False)
    if not full_path.exists():
        raise api_error(404, "File not found.", "FILE_NOT_FOUND")
    if not full_path.is_file():
        raise api_error(400, "Path is not a file.", "INVALID_PATH")

    try:
        shown: List[str] = []
        truncated = False
        with open(full_path, "r", encoding="utf-8") as handle:
            for idx, line in enumerate(handle):
                if idx >= lines:
                    truncated = True
                    break
                shown.append(line)
        return {
            "path": full_path.relative_to(owner_root).as_posix(),
            "content": "".join(shown),
            "lines_shown": len(shown),
            "truncated": truncated,
        }
    except UnicodeDecodeError as exc:
        raise api_error(400, "File is not a UTF-8 text file.", "NOT_TEXT_FILE") from exc


@app.delete("/files/delete/{file_path:path}", dependencies=[Depends(require_service_auth)])
def delete_file(
    file_path: str,
    owner_id: str = Depends(require_owner),
):
    owner_root = get_owner_workspace(owner_id)
    full_path = resolve_workspace_path(owner_root, file_path, allow_root=False)
    if not full_path.exists():
        raise api_error(404, "File not found.", "FILE_NOT_FOUND")
    with state_lock:
        _require_idle_workspace_unlocked(owner_id)
        if full_path.is_file():
            full_path.unlink()
        elif full_path.is_dir():
            shutil.rmtree(full_path)
    return {"success": True, "message": f"Deleted {full_path.relative_to(owner_root).as_posix()}"}


# --- Read-Only MDP Templates ---


@app.get("/templates/list", dependencies=[Depends(require_service_auth)])
def list_templates():
    templates_dir = get_templates_dir()
    if not templates_dir.exists():
        return {"templates": []}
    templates = []
    for entry in sorted(templates_dir.iterdir(), key=lambda item: item.name):
        if entry.is_symlink() or not entry.is_file():
            continue
        if SAFE_TEMPLATE_RE.match(entry.name):
            templates.append({"name": entry.name, "size": entry.stat().st_size})
    return {"templates": templates}


@app.get("/templates/{name}", dependencies=[Depends(require_service_auth)])
def get_template(name: str):
    template_path = validate_template_name(name)
    content = template_path.read_text(encoding="utf-8")
    return {"name": template_path.name, "content": content}


@app.post("/templates/{name}/copy", dependencies=[Depends(require_service_auth)])
def copy_template_to_workspace(
    name: str,
    body: CopyTemplateRequest = CopyTemplateRequest(),
    owner_id: str = Depends(require_owner),
):
    template_path = validate_template_name(name)
    owner_root = get_owner_workspace(owner_id)
    target_dir = resolve_workspace_path(owner_root, body.subdir, allow_root=True)
    target_dir.mkdir(parents=True, exist_ok=True)
    target_filename = validate_upload_filename(body.target_name or template_path.name)
    dest_path = resolve_workspace_path(owner_root, target_filename, base_dir=target_dir, allow_root=False)
    with state_lock:
        _require_idle_workspace_unlocked(owner_id)
        shutil.copyfile(template_path, dest_path)
    return {
        "success": True,
        "name": template_path.name,
        "path": dest_path.relative_to(owner_root).as_posix(),
        "size": dest_path.stat().st_size,
    }


# --- Owner-Scoped Job Management Endpoints ---


@app.get("/jobs", dependencies=[Depends(require_service_auth)])
def list_jobs(
    status: Optional[str] = Query(None),
    limit: int = Query(100, ge=1, le=500),
    owner_id: str = Depends(require_owner),
):
    with state_lock:
        _ensure_state_loaded_unlocked()
        jobs_list = [
            _public_job_view(job)
            for job in jobs_db.values()
            if job.get("owner_id") == owner_id and (not status or job.get("status") == status)
        ]
        busy = active_job_id is not None
    jobs_list.sort(key=lambda item: item.get("created_at", ""), reverse=True)
    return {"jobs": jobs_list[:limit], "total": len(jobs_list), "busy": busy}


@app.get("/jobs/{job_id}", dependencies=[Depends(require_service_auth)])
def get_job(
    job_id: str,
    owner_id: str = Depends(require_owner),
):
    job = _require_owned_job(job_id, owner_id)
    return _public_job_view(job)


@app.delete("/jobs/{job_id}", dependencies=[Depends(require_service_auth)])
def delete_job(
    job_id: str,
    owner_id: str = Depends(require_owner),
):
    if not JOB_ID_RE.match(job_id):
        raise api_error(400, "Invalid job identifier.", "INVALID_JOB_ID")
    with state_lock:
        _ensure_state_loaded_unlocked()
        job = jobs_db.get(job_id)
        if not job or job.get("owner_id") != owner_id:
            raise api_error(404, "Job not found.", "JOB_NOT_FOUND")
        if job.get("status") in ("queued", "running"):
            raise api_error(400, "Cancel a running job before deleting it.", "JOB_ACTIVE")
        del jobs_db[job_id]
        _save_jobs_unlocked()

    log_file = get_job_logs_dir() / f"{job_id}.log"
    log_file.unlink(missing_ok=True)
    return {"success": True, "message": f"Job {job_id} deleted"}


@app.post("/jobs/{job_id}/cancel", dependencies=[Depends(require_service_auth)])
def cancel_job(
    job_id: str,
    owner_id: str = Depends(require_owner),
):
    if not JOB_ID_RE.match(job_id):
        raise api_error(400, "Invalid job identifier.", "INVALID_JOB_ID")

    process: Optional[subprocess.Popen] = None
    with state_lock:
        _ensure_state_loaded_unlocked()
        job = jobs_db.get(job_id)
        if not job or job.get("owner_id") != owner_id:
            raise api_error(404, "Job not found.", "JOB_NOT_FOUND")
        if job.get("status") not in ("queued", "running"):
            raise api_error(400, "Job is not running.", "JOB_NOT_RUNNING")
        cancelled_jobs.add(job_id)
        job["status"] = "cancelled"
        job["completed_at"] = _utc_now_iso()
        process = running_processes.get(job_id)
        _save_jobs_unlocked()

    if process is not None:
        _terminate_process_group(process)

    return {"success": True, "job_id": job_id, "status": "cancelled", "message": "Job cancelled"}


@app.get("/jobs/{job_id}/logs", dependencies=[Depends(require_service_auth)])
def get_job_logs(
    job_id: str,
    owner_id: str = Depends(require_owner),
):
    _require_owned_job(job_id, owner_id)
    log_file = get_job_logs_dir() / f"{job_id}.log"
    if not log_file.exists():
        return {"job_id": job_id, "logs": ""}
    logs = log_file.read_text(encoding="utf-8", errors="replace")
    return {"job_id": job_id, "logs": logs}


# --- Validated JSON Workflow Endpoints ---


@app.post("/workflows/pdb2gmx", dependencies=[Depends(require_service_auth)])
def workflow_pdb2gmx(
    payload: Pdb2gmxRequest,
    owner_id: str = Depends(require_owner),
):
    """Generate topology from PDB."""
    work_path, inputs, outputs = _prepare_workflow_paths(
        owner_id,
        payload.working_dir,
        input_files=[payload.pdb_file],
        output_paths=[
            f"{payload.output_prefix}.gro",
            f"{payload.output_prefix}.top",
            f"{payload.output_prefix}.itp",
        ],
    )
    args = [
        "-f", inputs[payload.pdb_file],
        "-o", outputs[f"{payload.output_prefix}.gro"],
        "-p", outputs[f"{payload.output_prefix}.top"],
        "-i", outputs[f"{payload.output_prefix}.itp"],
        "-ff", payload.force_field,
        "-water", payload.water,
    ]
    if payload.ignh:
        args.append("-ignh")
    return _submit_workflow_job(
        owner_id=owner_id,
        workflow="pdb2gmx",
        command="pdb2gmx",
        args=args,
        working_dir=payload.working_dir,
        work_path=work_path,
        job_name=f"pdb2gmx_{payload.output_prefix}",
    )


@app.post("/workflows/editconf", dependencies=[Depends(require_service_auth)])
def workflow_editconf(
    payload: EditconfRequest,
    owner_id: str = Depends(require_owner),
):
    """Define simulation box."""
    work_path, inputs, outputs = _prepare_workflow_paths(
        owner_id,
        payload.working_dir,
        input_files=[payload.input_file],
        output_paths=[payload.output_file],
    )
    args = [
        "-f", inputs[payload.input_file],
        "-o", outputs[payload.output_file],
        "-bt", payload.box_type,
        "-d", str(payload.distance),
    ]
    if payload.center:
        args.extend(["-center", "0", "0", "0"])
    return _submit_workflow_job(
        owner_id=owner_id,
        workflow="editconf",
        command="editconf",
        args=args,
        working_dir=payload.working_dir,
        work_path=work_path,
        job_name=f"editconf_{payload.output_file}",
    )


@app.post("/workflows/solvate", dependencies=[Depends(require_service_auth)])
def workflow_solvate(
    payload: SolvateRequest,
    owner_id: str = Depends(require_owner),
):
    """Add solvent to system."""
    work_path, inputs, outputs = _prepare_workflow_paths(
        owner_id,
        payload.working_dir,
        input_files=[payload.structure_file, payload.topology_file],
        output_paths=[payload.output_file],
    )
    args = [
        "-cp", inputs[payload.structure_file],
        "-cs", "spc216.gro",
        "-p", inputs[payload.topology_file],
        "-o", outputs[payload.output_file],
    ]
    return _submit_workflow_job(
        owner_id=owner_id,
        workflow="solvate",
        command="solvate",
        args=args,
        working_dir=payload.working_dir,
        work_path=work_path,
        job_name=f"solvate_{payload.output_file}",
    )


@app.post("/workflows/genion", dependencies=[Depends(require_service_auth)])
def workflow_genion(
    payload: GenionRequest,
    owner_id: str = Depends(require_owner),
):
    """Add ions for neutralization."""
    work_path, inputs, outputs = _prepare_workflow_paths(
        owner_id,
        payload.working_dir,
        input_files=[payload.structure_file, payload.topology_file, payload.tpr_file],
        output_paths=[payload.output_file],
    )
    args = [
        "-s", inputs[payload.tpr_file],
        "-o", outputs[payload.output_file],
        "-p", inputs[payload.topology_file],
        "-pname", payload.pname,
        "-nname", payload.nname,
    ]
    if payload.neutral:
        args.append("-neutral")
    return _submit_workflow_job(
        owner_id=owner_id,
        workflow="genion",
        command="genion",
        args=args,
        working_dir=payload.working_dir,
        work_path=work_path,
        job_name=f"genion_{payload.output_file}",
        stdin_input="SOL\n",
    )


@app.post("/workflows/grompp", dependencies=[Depends(require_service_auth)])
def workflow_grompp(
    payload: GromppRequest,
    owner_id: str = Depends(require_owner),
):
    """Preprocess MD parameters."""
    input_files = [payload.mdp_file, payload.structure_file, payload.topology_file]
    if payload.index_file:
        input_files.append(payload.index_file)
    work_path, inputs, outputs = _prepare_workflow_paths(
        owner_id,
        payload.working_dir,
        input_files=input_files,
        output_paths=[payload.output_file],
    )
    args = [
        "-f", inputs[payload.mdp_file],
        "-c", inputs[payload.structure_file],
        "-p", inputs[payload.topology_file],
        "-o", outputs[payload.output_file],
        "-maxwarn", str(payload.maxwarn),
    ]
    if payload.index_file:
        args.extend(["-n", inputs[payload.index_file]])
    owner_root = get_owner_workspace(owner_id)
    return _submit_workflow_job(
        preflight=lambda: check_grompp_references(
            owner_root,
            work_path,
            work_path / inputs[payload.topology_file],
            work_path / inputs[payload.mdp_file],
        ),
        owner_id=owner_id,
        workflow="grompp",
        command="grompp",
        args=args,
        working_dir=payload.working_dir,
        work_path=work_path,
        job_name=f"grompp_{payload.output_file}",
    )


@app.post("/workflows/mdrun", dependencies=[Depends(require_service_auth)])
def workflow_mdrun(
    payload: MdrunRequest,
    owner_id: str = Depends(require_owner),
):
    """Run molecular dynamics simulation."""
    work_path, inputs, outputs = _prepare_workflow_paths(
        owner_id,
        payload.working_dir,
        input_files=[payload.tpr_file],
        output_paths=[payload.output_prefix],
    )
    args = [
        "-s", inputs[payload.tpr_file],
        "-deffnm", outputs[payload.output_prefix],
    ]
    if payload.nsteps is not None:
        args.extend(["-nsteps", str(payload.nsteps)])
    return _submit_workflow_job(
        owner_id=owner_id,
        workflow="mdrun",
        command="mdrun",
        args=args,
        working_dir=payload.working_dir,
        work_path=work_path,
        job_name=f"mdrun_{payload.output_prefix}",
    )


@app.post("/workflows/energy", dependencies=[Depends(require_service_auth)])
def workflow_energy(
    payload: EnergyRequest,
    owner_id: str = Depends(require_owner),
):
    """Extract energy components."""
    work_path, inputs, outputs = _prepare_workflow_paths(
        owner_id,
        payload.working_dir,
        input_files=[payload.edr_file],
        output_paths=[payload.output_file],
    )
    args = [
        "-f", inputs[payload.edr_file],
        "-o", outputs[payload.output_file],
    ]
    return _submit_workflow_job(
        owner_id=owner_id,
        workflow="energy",
        command="energy",
        args=args,
        working_dir=payload.working_dir,
        work_path=work_path,
        job_name=f"energy_{payload.output_file}",
        stdin_input=payload.terms,
    )


@app.post("/workflows/trjconv", dependencies=[Depends(require_service_auth)])
def workflow_trjconv(
    payload: TrjconvRequest,
    owner_id: str = Depends(require_owner),
):
    """Convert and process trajectories."""
    work_path, inputs, outputs = _prepare_workflow_paths(
        owner_id,
        payload.working_dir,
        input_files=[payload.structure_file, payload.trajectory_file],
        output_paths=[payload.output_file],
    )
    args = [
        "-s", inputs[payload.structure_file],
        "-f", inputs[payload.trajectory_file],
        "-o", outputs[payload.output_file],
        "-pbc", payload.pbc,
        "-ur", payload.ur,
    ]
    if payload.center:
        args.append("-center")
    return _submit_workflow_job(
        owner_id=owner_id,
        workflow="trjconv",
        command="trjconv",
        args=args,
        working_dir=payload.working_dir,
        work_path=work_path,
        job_name=f"trjconv_{payload.output_file}",
        stdin_input=payload.selection,
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=8000)

