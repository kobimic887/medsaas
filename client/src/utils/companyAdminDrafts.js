// Pure form-draft rules for Company Admin (client/src/pages/dashboard/company-admin.jsx).
//
// Every save on that page reloads /company/usage, which holds all members and
// both settings forms. `baseline` is the server value a draft started from, so a
// reload replaces untouched fields and keeps the ones the admin is still editing.
// Checked by scripts/check-company-admin-ui.mjs.

export function normalizeMemberDraft(member) {
  return {
    role: member.role || "member",
    active: member.active !== false,
    simulationTokens: String(Number.isFinite(Number(member.simulationTokens)) ? member.simulationTokens : 0),
  };
}

/** Per field: keep an edit (draft differs from its baseline), otherwise take `next`. */
export function mergeDraft(draft, baseline, next) {
  if (!draft || !baseline) return next;
  return Object.fromEntries(
    Object.keys(next).map((key) => [key, draft[key] === baseline[key] ? next[key] : draft[key]]),
  );
}

/** mergeDraft for every listed member; drafts of removed members are dropped. */
export function mergeMemberDrafts(drafts, baselines, nextDrafts) {
  return Object.fromEntries(
    Object.entries(nextDrafts).map(([username, next]) => [
      username,
      mergeDraft(drafts[username], baselines[username], next),
    ]),
  );
}

/** The PATCH body for one member row; empty when there is nothing to save. */
export function memberDraftUpdates(member, draft) {
  const updates = {};
  if (!draft) return updates;
  const saved = normalizeMemberDraft(member);
  if (saved.role !== "owner" && draft.role !== saved.role) updates.role = draft.role;
  // A cleared field is an unfinished edit, not a balance of 0.
  if (String(draft.simulationTokens).trim() !== "") {
    const tokens = Math.floor(Number(draft.simulationTokens));
    if (Number.isFinite(tokens) && tokens !== Number(saved.simulationTokens)) updates.simulationTokens = tokens;
  }
  return updates;
}
