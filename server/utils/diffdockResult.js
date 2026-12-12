export function resolveDiffDockUrl(companyUrl, configuredUrl) {
  // Signup persisted the old platform default into company records. Let an
  // explicit operator cutover replace that exact default without editing Atlas.
  // Independent company providers still pass through the existing SSRF guard.
  const legacy = 'https://services.asinex.com:58000/molecular-docking/diffdock/generate';
  return configuredUrl && companyUrl?.replace(/\/$/, '') === legacy ? configuredUrl : companyUrl;
}

export function resolveDockingUrl(companyUrl, configuredUrl) {
  const legacy = 'https://services.asinex.com:8000/docking';
  return configuredUrl && companyUrl?.replace(/\/$/, '') === legacy ? configuredUrl : companyUrl;
}

export function persistedLigandServiceConfig(config, defaults) {
  // Omitted endpoints inherit operator defaults at request time. Persisting a
  // loopback default would turn it into a forbidden company override on rollback.
  return Object.fromEntries(Object.entries(config).filter(([key, value]) => value !== defaults[key]));
}

// Vina uses 422 for receptor preparation. Never relay provider text, which
// can include private inputs, stack traces, or a company proxy's HTML.
const receptorReasons = new Map([
  ['Meeko could not prepare a strict rigid receptor PDBQT', 'The protein could not be converted into a rigid receptor for docking.'],
  ['receptor has missing non-terminal heavy atoms', 'The protein structure is missing required atoms.'],
  ['PDB contains ambiguous nonblank alternate locations', 'The protein structure contains ambiguous atom positions.'],
  ['PDB MODEL records are unsupported', 'Docking requires a single protein model.'],
  ['PDB contains unsupported nonstandard ATOM residue', 'The protein contains an unsupported residue.'],
]);

export async function checkDockingResponse(response) {
  if (response.ok) return;
  const failure = new Error(`Docking service returned ${response.status}`);
  if (response.status === 422) {
    const body = await response.json().catch(() => null);
    const reason = receptorReasons.get(body?.error) || 'The protein structure could not be prepared for docking.';
    failure.code = 'DOCKING_RECEPTOR_UNSUPPORTED';
    failure.publicMessage = `${reason} Try another PDB entry for the same protein.`;
    failure.message += `: ${reason}`;
  }
  throw failure;
}

export function dockingFailureResponse(error, refunded) {
  if (error?.code !== 'DOCKING_RECEPTOR_UNSUPPORTED') {
    return { status: 502, body: { error: 'Docking service is unavailable' } };
  }
  const body = { code: error.code, error: error.publicMessage };
  // Demo mode has no credit ledger.
  if (refunded !== undefined) {
    body.refundStatus = refunded ? 'confirmed' : 'unconfirmed';
    body.error += refunded ? ' Your credit was refunded.' : ' We could not confirm your refund. Please contact support.';
  }
  return { status: 400, body };
}

export function completedDockingResult(data) {
  if (typeof data?.pdb !== 'string' || !data.pdb.trim()
    || typeof data?.sdf !== 'string' || !data.sdf.trim()) {
    throw new Error('Docking returned no receptor or pose structures');
  }
  return data;
}

// Keep the legacy workload unless an operator explicitly configures a qualified
// smaller run. Never rely on a compute service silently capping 100 requested poses.
export function configuredDiffDockPoseCount(raw) {
  if (raw === undefined || raw === '') return 100;
  if (!/^[1-9]\d*$/.test(String(raw)) || Number(raw) > 100) {
    throw new Error('DIFFDOCK_NUM_POSES must be an integer from 1 to 100');
  }
  return Number(raw);
}

export function completedDiffDockResult(data, requested) {
  if (data?.status !== 'success' || !Array.isArray(data.ligand_positions)
    || !Array.isArray(data.position_confidence)
    || data.ligand_positions.length !== requested
    || data.position_confidence.length !== requested
    || !data.ligand_positions.every((pose, index) => typeof pose === 'string'
      && pose.trim() && Number.isFinite(data.position_confidence[index]))) {
    const error = new Error('DiffDock returned an incomplete or failed pose set');
    if (data?.status === 'failed' && typeof data.details === 'string' && data.details.startsWith('DIFFDOCK_TIMEOUT:')) {
      error.code = 'DIFFDOCK_TIMEOUT';
    }
    throw error;
  }
  return { ...data, requested_poses: requested, generated_poses: requested };
}

export function diffDockFailureResponse(error, refunded = false, requestId) {
  let failure;
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || error?.code === 'DIFFDOCK_TIMEOUT') {
    failure = { status: 502, code: 'DIFFDOCK_TIMEOUT', error: 'DiffDock timed out before returning a result. Please try again.' };
  } else if (error?.code === 'DIFFDOCK_BUSY') {
    failure = { status: 503, code: 'DIFFDOCK_BUSY', error: 'DiffDock is processing another request. Please try again shortly.' };
  } else {
    failure = { status: 502, code: 'DIFFDOCK_FAILED', error: 'DiffDock did not return a complete result.' };
  }
  const refundMessage = refunded ? 'No credits were charged.'
    : `Your credit refund could not be confirmed. Contact support${requestId ? ` with reference ${requestId}` : ''}.`;
  return { ...failure, refundStatus: refunded ? 'confirmed' : 'unconfirmed', error: `${failure.error} ${refundMessage}` };
}
