import { useCallback, useEffect, useRef, useState } from "react";
import { Typography, Button, Input, Textarea } from "@material-tailwind/react";
import { API_CONFIG, getAuthToken } from "@/utils/constants";

const DEFAULT_MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const POLL_INTERVAL_MS = 2000;
const TERMINAL_JOB_STATUSES = new Set(["completed", "failed", "cancelled"]);

const WORKFLOW_TEMPLATES = {
  pdb2gmx: {
    pdb_file: "protein.pdb",
    force_field: "oplsaa",
    water: "spce",
    output_prefix: "processed",
    ignh: true,
    working_dir: ".",
  },
  editconf: {
    input_file: "processed.gro",
    output_file: "boxed.gro",
    box_type: "cubic",
    distance: 1.0,
    center: true,
    working_dir: ".",
  },
  solvate: {
    structure_file: "boxed.gro",
    topology_file: "processed.top",
    output_file: "solvated.gro",
    working_dir: ".",
  },
  genion: {
    structure_file: "solvated.gro",
    topology_file: "processed.top",
    tpr_file: "ions.tpr",
    output_file: "solvated_ions.gro",
    pname: "NA",
    nname: "CL",
    neutral: true,
    working_dir: ".",
  },
  grompp: {
    mdp_file: "em.mdp",
    structure_file: "solvated.gro",
    topology_file: "processed.top",
    output_file: "em.tpr",
    maxwarn: 0,
    working_dir: ".",
  },
  mdrun: {
    tpr_file: "em.tpr",
    output_prefix: "em",
    working_dir: ".",
  },
  energy: {
    edr_file: "em.edr",
    output_file: "energy.xvg",
    terms: "Potential\nKinetic-En\nTotal-Energy\n",
    working_dir: ".",
  },
  trjconv: {
    structure_file: "em.tpr",
    trajectory_file: "em.trr",
    output_file: "trajectory_noPBC.xtc",
    pbc: "mol",
    center: true,
    ur: "compact",
    selection: "System\nSystem\n",
    working_dir: ".",
  },
};

function authHeaders(extra = {}) {
  const token = getAuthToken();
  return {
    ...extra,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

function formatBytes(bytes) {
  if (bytes == null || Number.isNaN(Number(bytes))) return "—";
  const value = Number(bytes);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

function extractErrorMessage(status, data, fallback = "GROMACS request failed") {
  if (data && typeof data === "object") {
    if (data.code === "GROMACS_BUSY") {
      return data.error || "GROMACS is currently running another job. Please wait and try again.";
    }
    if (data.code === "SERVICE_NOT_CONFIGURED") {
      return data.error || "GROMACS is not configured on this server.";
    }
    if (data.code === "FILE_TOO_LARGE" || status === 413) {
      return data.error || "Uploaded file exceeds the maximum allowed size.";
    }
    if (typeof data.error === "string" && data.error.trim()) {
      return data.error;
    }
    if (typeof data.detail === "string" && data.detail.trim()) {
      return data.detail;
    }
    if (Array.isArray(data.detail) && data.detail.length > 0) {
      return data.detail
        .map((item) => {
          const loc = Array.isArray(item.loc)
            ? item.loc.filter((part) => part !== "body").join(".")
            : "";
          return loc ? `${loc}: ${item.msg}` : item.msg;
        })
        .filter(Boolean)
        .join("; ");
    }
    if (typeof data.details === "string" && data.details.trim()) {
      return data.details;
    }
  }
  if (typeof data === "string" && data.trim()) {
    return data.trim();
  }
  if (status === 502) {
    return "The GROMACS service is temporarily unreachable or rejected the server credentials.";
  }
  return fallback;
}

async function parseResponseBody(response) {
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }
  try {
    return await response.text();
  } catch {
    return null;
  }
}

const GromacsMd = () => {
  const [workflow, setWorkflow] = useState("pdb2gmx");
  const [payload, setPayload] = useState(() =>
    JSON.stringify(WORKFLOW_TEMPLATES.pdb2gmx, null, 2)
  );
  const [jobId, setJobId] = useState("");
  const [activeJob, setActiveJob] = useState(null);
  const [jobLogs, setJobLogs] = useState("");
  const [recentJobs, setRecentJobs] = useState([]);
  const [isPolling, setIsPolling] = useState(false);

  // Only a successful listing can establish that the workspace is empty.
  const [files, setFiles] = useState(undefined);
  const [templates, setTemplates] = useState([]);
  const [uploadSubdir, setUploadSubdir] = useState("");
  const [selectedFile, setSelectedFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [uploadMessage, setUploadMessage] = useState(null);
  const [maxUploadBytes, setMaxUploadBytes] = useState(DEFAULT_MAX_UPLOAD_BYTES);
  const [serviceUnavailable, setServiceUnavailable] = useState(null);

  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const requestControllerRef = useRef(null);
  const pollControllerRef = useRef(null);
  const pollTimerRef = useRef(null);
  const fileInputRef = useRef(null);
  const mountedRef = useRef(true);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (pollControllerRef.current) {
      pollControllerRef.current.abort();
      pollControllerRef.current = null;
    }
    if (mountedRef.current) {
      setIsPolling(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopPolling();
      requestControllerRef.current?.abort();
    };
  }, [stopPolling]);

  const fetchJson = useCallback(async (path, { method = "GET", body, signal } = {}) => {
    const response = await fetch(API_CONFIG.buildApiUrl(path), {
      method,
      signal,
      headers: authHeaders(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = await parseResponseBody(response);
    if (!response.ok) {
      const err = new Error(extractErrorMessage(response.status, data));
      err.status = response.status;
      err.code = data?.code;
      err.data = data;
      throw err;
    }
    return data;
  }, []);

  const refreshFiles = useCallback(async (signal) => {
    try {
      const data = await fetchJson("/gromacs/files/list", { signal });
      if (mountedRef.current) {
        setFiles(Array.isArray(data?.files) ? data.files : null);
      }
    } catch (err) {
      if (err.name === "AbortError") return;
      if (mountedRef.current) setFiles(null);
      if (err.code === "SERVICE_NOT_CONFIGURED") {
        if (mountedRef.current) setServiceUnavailable(err.message);
      }
    }
  }, [fetchJson]);

  const refreshJobs = useCallback(async (signal) => {
    try {
      const data = await fetchJson("/gromacs/jobs?limit=20", { signal });
      if (mountedRef.current) {
        setRecentJobs(Array.isArray(data?.jobs) ? data.jobs : []);
      }
    } catch (err) {
      if (err.name === "AbortError") return;
    }
  }, [fetchJson]);

  const fetchLogs = useCallback(async (targetJobId, signal) => {
    if (!targetJobId) return;
    try {
      const data = await fetchJson(`/gromacs/jobs/${encodeURIComponent(targetJobId)}/logs`, {
        signal,
      });
      if (mountedRef.current) {
        setJobLogs(typeof data?.logs === "string" ? data.logs : "");
      }
    } catch (err) {
      if (err.name === "AbortError") return;
      if (mountedRef.current) {
        setError(err.message);
      }
    }
  }, [fetchJson]);

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const info = await fetchJson("/gromacs/info", { signal: controller.signal });
        if (!mountedRef.current) return;
        setServiceUnavailable(null);
        if (Number(info?.max_upload_size_bytes) > 0) {
          setMaxUploadBytes(Number(info.max_upload_size_bytes));
        }
        await Promise.all([
          refreshFiles(controller.signal),
          refreshJobs(controller.signal),
          fetchJson("/gromacs/templates", { signal: controller.signal })
            .then((tplData) => {
              if (mountedRef.current) {
                setTemplates(Array.isArray(tplData?.templates) ? tplData.templates : []);
              }
            })
            .catch(() => {}),
        ]);
      } catch (err) {
        if (err.name === "AbortError" || !mountedRef.current) return;
        setFiles(null);
        if (err.code === "SERVICE_NOT_CONFIGURED" || err.status === 503) {
          setServiceUnavailable(err.message);
        }
      }
    })();
    return () => controller.abort();
  }, [fetchJson, refreshFiles, refreshJobs]);

  const startPollingJob = useCallback((targetJobId) => {
    stopPolling();
    if (!targetJobId || !mountedRef.current) return;
    setIsPolling(true);

    const pollOnce = async () => {
      if (!mountedRef.current) return;
      const controller = new AbortController();
      pollControllerRef.current = controller;
      try {
        const jobData = await fetchJson(`/gromacs/jobs/${encodeURIComponent(targetJobId)}`, {
          signal: controller.signal,
        });
        if (!mountedRef.current) return;
        setActiveJob(jobData);
        setResult(jobData);

        if (TERMINAL_JOB_STATUSES.has(jobData?.status)) {
          stopPolling();
          fetchLogs(targetJobId);
          refreshFiles();
          refreshJobs();
          return;
        }
        pollTimerRef.current = window.setTimeout(pollOnce, POLL_INTERVAL_MS);
      } catch (err) {
        if (err.name === "AbortError" || !mountedRef.current) return;
        stopPolling();
        setError(err.message);
      }
    };

    pollOnce();
  }, [fetchJson, fetchLogs, refreshFiles, refreshJobs, stopPolling]);

  const callApi = async (path, method = "GET", body) => {
    requestControllerRef.current?.abort();
    const controller = new AbortController();
    requestControllerRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const data = await fetchJson(path, { method, body, signal: controller.signal });
      if (!mountedRef.current) return null;
      setResult(data);
      if (data?.job_id) {
        setJobId(data.job_id);
        setActiveJob(data);
        setJobLogs("");
        refreshJobs();
        if (!TERMINAL_JOB_STATUSES.has(data.status)) {
          startPollingJob(data.job_id);
        } else {
          stopPolling();
          fetchLogs(data.job_id);
        }
      }
      return data;
    } catch (err) {
      if (err.name === "AbortError") return null;
      if (mountedRef.current) {
        setError(err.message);
      }
      return null;
    } finally {
      if (requestControllerRef.current === controller) {
        requestControllerRef.current = null;
        if (mountedRef.current) setLoading(false);
      }
    }
  };

  const handleWorkflowChange = (nextWorkflow) => {
    setWorkflow(nextWorkflow);
    if (WORKFLOW_TEMPLATES[nextWorkflow]) {
      setPayload(JSON.stringify(WORKFLOW_TEMPLATES[nextWorkflow], null, 2));
    }
  };

  const runWorkflow = (e) => {
    e.preventDefault();
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      setError("Workflow payload must be valid JSON.");
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      setError("Workflow payload must be a JSON object.");
      return;
    }
    callApi(`/gromacs/workflows/${encodeURIComponent(workflow)}`, "POST", parsed);
  };

  const handleUpload = async (e) => {
    e.preventDefault();
    setError(null);
    setUploadMessage(null);
    if (!selectedFile) {
      setError("Select a file to upload into your private workspace.");
      return;
    }
    if (selectedFile.size === 0) {
      setError("Selected file is empty.");
      return;
    }
    if (selectedFile.size > maxUploadBytes) {
      setError(
        `File "${selectedFile.name}" (${formatBytes(selectedFile.size)}) exceeds the ${formatBytes(maxUploadBytes)} upload limit.`
      );
      return;
    }

    requestControllerRef.current?.abort();
    const controller = new AbortController();
    requestControllerRef.current = controller;
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      const trimmedSubdir = uploadSubdir.trim();
      const query = trimmedSubdir ? `?subdir=${encodeURIComponent(trimmedSubdir)}` : "";
      const response = await fetch(API_CONFIG.buildApiUrl(`/gromacs/files/upload${query}`), {
        method: "POST",
        signal: controller.signal,
        headers: authHeaders(),
        body: formData,
      });
      const data = await parseResponseBody(response);
      if (!response.ok) {
        throw new Error(extractErrorMessage(response.status, data, "File upload failed."));
      }
      if (!mountedRef.current) return;
      setUploadMessage(`Uploaded ${data.path} (${formatBytes(data.size)}).`);
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      await refreshFiles();
    } catch (err) {
      if (err.name === "AbortError") return;
      if (mountedRef.current) setError(err.message);
    } finally {
      if (requestControllerRef.current === controller) {
        requestControllerRef.current = null;
      }
      if (mountedRef.current) setUploading(false);
    }
  };

  const handleDownloadFile = async (filePath) => {
    setError(null);
    try {
      const response = await fetch(
        API_CONFIG.buildApiUrl(`/gromacs/files/download?path=${encodeURIComponent(filePath)}`),
        {
          method: "GET",
          headers: authHeaders(),
        }
      );
      if (!response.ok) {
        const data = await parseResponseBody(response);
        throw new Error(extractErrorMessage(response.status, data, "Download failed."));
      }
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filePath.split("/").pop() || "download";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      if (mountedRef.current) setError(err.message);
    }
  };

  const handleDeleteFile = async (filePath) => {
    setError(null);
    setUploadMessage(null);
    try {
      await fetchJson(`/gromacs/files?path=${encodeURIComponent(filePath)}`, {
        method: "DELETE",
      });
      await refreshFiles();
    } catch (err) {
      if (mountedRef.current) setError(err.message);
    }
  };

  const handleCopyTemplate = async (templateName) => {
    setError(null);
    setUploadMessage(null);
    try {
      const data = await fetchJson(`/gromacs/templates/${encodeURIComponent(templateName)}/copy`, {
        method: "POST",
        body: { subdir: uploadSubdir.trim() },
      });
      if (mountedRef.current) {
        setUploadMessage(`Copied template ${templateName} to ${data.path}.`);
      }
      await refreshFiles();
    } catch (err) {
      if (mountedRef.current) setError(err.message);
    }
  };

  const handleCancelJob = async (targetJobId) => {
    if (!targetJobId) return;
    setError(null);
    try {
      const data = await fetchJson(`/gromacs/jobs/${encodeURIComponent(targetJobId)}/cancel`, {
        method: "POST",
      });
      stopPolling();
      if (mountedRef.current) {
        setActiveJob((prev) => (prev ? { ...prev, status: "cancelled" } : data));
        setResult(data);
      }
      await Promise.all([fetchLogs(targetJobId), refreshJobs()]);
    } catch (err) {
      if (mountedRef.current) setError(err.message);
    }
  };

  const isJobRunning = activeJob && !TERMINAL_JOB_STATUSES.has(activeJob.status);

  return (
    <div className="w-full space-y-8 rounded bg-white p-6 shadow dark:bg-slate-900 dark:text-slate-100">
      <div>
        <Typography variant="h4" color="blue-gray" className="dark:text-slate-50">
          GROMACS Molecular Dynamics
        </Typography>
        <Typography className="mt-2 text-gray-600 dark:text-slate-300">
          Upload input structures into your private company workspace, run validated GROMACS workflows
          (one active job at a time), monitor progress automatically, and download results.
        </Typography>
      </div>

      {serviceUnavailable && (
        <div
          role="alert"
          className="rounded border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
        >
          {serviceUnavailable}
        </div>
      )}

      <div className="flex flex-wrap gap-3">
        <Button variant="outlined" disabled={loading} onClick={() => callApi("/gromacs/health")}>
          Health check
        </Button>
        <Button variant="outlined" disabled={loading} onClick={() => callApi("/gromacs/info")}>
          System info
        </Button>
        <Button variant="outlined" disabled={loading} onClick={() => callApi("/platform/health")}>
          Platform health
        </Button>
      </div>

      {/* Private Workspace Upload & Files */}
      <section className="space-y-4 rounded border border-gray-200 p-4 dark:border-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <Typography variant="h6" className="dark:text-slate-100">
              Private Workspace Files
            </Typography>
            <p className="text-xs text-gray-700 dark:text-slate-300">
              Maximum upload size: {formatBytes(maxUploadBytes)}. Files are isolated to your account and company.
            </p>
          </div>
          <Button size="sm" variant="outlined" onClick={() => refreshFiles()}>
            Refresh files
          </Button>
        </div>

        <form onSubmit={handleUpload} className="grid grid-cols-1 gap-3 md:grid-cols-3 md:items-end">
          <div>
            <label
              htmlFor="gromacs-upload-file"
              className="mb-1 block text-xs font-medium text-gray-700 dark:text-slate-300"
            >
              File (.pdb, .gro, .top, .itp, .mdp, .tpr, .ndx)
            </label>
            <input
              id="gromacs-upload-file"
              ref={fileInputRef}
              type="file"
              onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
              className="block w-full rounded border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>
          <Input
            label="Subdirectory (optional)" aria-label="Subdirectory (optional)"
            value={uploadSubdir}
            onChange={(e) => setUploadSubdir(e.target.value)}
          />
          <div>
            <Button type="submit" disabled={uploading || !selectedFile} className="w-full md:w-auto">
              {uploading ? "Uploading..." : "Upload file"}
            </Button>
          </div>
        </form>

        {templates.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
            <span className="font-medium text-gray-600 dark:text-slate-300">
              Copy built-in MDP template:
            </span>
            {templates.map((tpl) => (
              <Button
                key={tpl.name}
                size="sm"
                variant="text"
                className="px-2 py-1 text-xs"
                onClick={() => handleCopyTemplate(tpl.name)}
              >
                + {tpl.name}
              </Button>
            ))}
          </div>
        )}

        {uploadMessage && (
          <p className="text-sm font-medium text-green-700 dark:text-green-400">{uploadMessage}</p>
        )}

        {files === undefined ? (
          <p role="status">Loading workspace files…</p>
        ) : files === null ? (
          <p className="text-sm text-gray-700 dark:text-slate-300">Workspace files have not loaded. Use Refresh files to try again.</p>
        ) : files.length === 0 ? (
          <p className="text-sm text-gray-700 dark:text-slate-300">
            No files in your workspace yet. Upload a structure file to begin.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-gray-200 text-xs uppercase text-gray-500 dark:border-slate-700 dark:text-slate-400">
                <tr>
                  <th className="py-2 pr-4">Path</th>
                  <th className="py-2 pr-4">Type</th>
                  <th className="py-2 pr-4">Size</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                {files.map((item) => {
                  const itemPath = item.path || item.name;
                  return (
                    <tr key={itemPath}>
                      <td className="py-2 pr-4 font-mono text-xs">{itemPath}</td>
                      <td className="py-2 pr-4">{item.type}</td>
                      <td className="py-2 pr-4">{formatBytes(item.size)}</td>
                      <td className="space-x-2 py-2 text-right">
                        {item.type === "file" && (
                          <Button
                            size="sm"
                            variant="outlined"
                            onClick={() => handleDownloadFile(itemPath)}
                          >
                            Download
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="text"
                          color="red"
                          onClick={() => handleDeleteFile(itemPath)}
                        >
                          Delete
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Workflow Runner */}
      <form onSubmit={runWorkflow} className="max-w-3xl space-y-4">
        <div>
          <label
            htmlFor="gromacs-workflow-select"
            className="mb-1 block text-xs font-medium text-gray-700 dark:text-slate-300"
          >
            Workflow
          </label>
          <select
            id="gromacs-workflow-select"
            value={workflow}
            onChange={(e) => handleWorkflowChange(e.target.value)}
            className="block w-full rounded border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          >
            {Object.keys(WORKFLOW_TEMPLATES).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>

        <Textarea
          label="JSON payload" aria-label="JSON payload"
          rows={10}
          value={payload}
          onChange={(e) => setPayload(e.target.value)}
        />
        <Button type="submit" disabled={loading || Boolean(isJobRunning)}>
          {loading ? "Submitting..." : isJobRunning ? "Job in progress..." : "Run workflow"}
        </Button>
      </form>

      {/* Job Tracking, Auto-Polling & Logs */}
      <section className="space-y-4 rounded border border-gray-200 p-4 dark:border-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Typography variant="h6" className="dark:text-slate-100">
            Job Status &amp; Logs
          </Typography>
          <div className="flex flex-wrap items-center gap-2">
            {isPolling && (
              <span className="rounded bg-blue-100 px-2 py-1 text-xs font-medium text-blue-800 dark:bg-blue-900/40 dark:text-blue-200">
                Polling automatically…
              </span>
            )}
            {isPolling && (
              <Button size="sm" variant="outlined" onClick={stopPolling}>
                Stop polling
              </Button>
            )}
            {activeJob?.job_id && isJobRunning && (
              <Button
                size="sm"
                color="red"
                variant="outlined"
                onClick={() => handleCancelJob(activeJob.job_id)}
              >
                Cancel job
              </Button>
            )}
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (jobId.trim()) {
              callApi(`/gromacs/jobs/${encodeURIComponent(jobId.trim())}`);
            }
          }}
          className="flex max-w-2xl flex-wrap items-end gap-3"
        >
          <div className="min-w-[220px] flex-1">
            <Input label="Job ID" aria-label="Job ID" value={jobId} onChange={(e) => setJobId(e.target.value)} />
          </div>
          <Button type="submit" color="blue" disabled={loading || !jobId.trim()}>
            Check job
          </Button>
          <Button
            type="button"
            variant="outlined"
            disabled={!jobId.trim()}
            onClick={() => fetchLogs(jobId.trim())}
          >
            View logs
          </Button>
        </form>

        {recentJobs.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-medium text-gray-600 dark:text-slate-400">Your recent jobs</p>
            <div className="flex flex-wrap gap-2">
              {recentJobs.slice(0, 8).map((job) => (
                <button
                  key={job.job_id}
                  type="button"
                  onClick={() => {
                    setJobId(job.job_id);
                    callApi(`/gromacs/jobs/${encodeURIComponent(job.job_id)}`);
                  }}
                  className="rounded border border-gray-300 px-2.5 py-1 text-xs hover:bg-gray-100 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  <span className="font-mono">{job.job_name || job.workflow || job.job_id.slice(0, 8)}</span>{" "}
                  <span className="text-gray-700 dark:text-slate-300">({job.status})</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {jobLogs && (
          <div>
            <p className="mb-1 text-xs font-medium text-gray-600 dark:text-slate-400">Job Logs</p>
            <pre className="max-h-64 overflow-auto rounded bg-gray-50 p-3 text-xs dark:bg-slate-950 dark:text-slate-200">
              {jobLogs}
            </pre>
          </div>
        )}
      </section>

      {error && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-4 text-sm font-medium text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200"
        >
          {error}
        </div>
      )}

      {result && (
        <pre className="max-h-96 overflow-auto rounded bg-gray-50 p-4 text-sm dark:bg-slate-950 dark:text-slate-200">
          {JSON.stringify(result, null, 2)}
        </pre>
      )}
    </div>
  );
};

export default GromacsMd;

