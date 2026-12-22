#!/usr/bin/env node
// Company Admin: unsaved edits survive the reload after every save, and typing in
// the audit filter neither refetches nor unmounts the input.
// Usage: bun scripts/check-company-admin-ui.mjs   (or node)

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  memberDraftUpdates,
  mergeDraft,
  mergeMemberDrafts,
  normalizeMemberDraft,
} from '../client/src/utils/companyAdminDrafts.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const page = readFileSync(path.join(ROOT, 'client/src/pages/dashboard/company-admin.jsx'), 'utf8');

let failed = 0;
let passed = 0;
function check(label, condition) {
  if (condition) passed += 1;
  else failed += 1;
  console[condition ? 'log' : 'error'](`  ${condition ? '✓' : '✗'} ${label}`);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const draft = (role, simulationTokens, active = true) => ({ role, active, simulationTokens });

console.log('\n[company-admin-ui] Draft merging');
const baseline = { ann: draft('member', '50'), bob: draft('member', '50'), cat: draft('member', '50') };

check('an untouched row takes the new server values',
  same(mergeMemberDrafts(baseline, baseline, { ann: draft('admin', '42', false) }), { ann: draft('admin', '42', false) }));
check('saving one member keeps the unsaved edit on another',
  same(
    // ann was saved with 80, so her submitted draft is the baseline; bob is still being edited.
    mergeMemberDrafts(
      { ...baseline, ann: draft('member', '80'), bob: draft('member', '75') },
      { ...baseline, ann: draft('member', '80') },
      { ann: draft('member', '80'), bob: draft('member', '50') },
    ),
    { ann: draft('member', '80'), bob: draft('member', '75') },
  ));
check('a role edit does not hold on to an old credit balance',
  same(mergeDraft(draft('admin', '50'), baseline.ann, draft('member', '47')), draft('admin', '47')));
check('the saved row shows what the server stored, not what was typed',
  mergeDraft(draft('member', '10.7'), draft('member', '10.7'), draft('member', '10')).simulationTokens === '10');
check('text typed while its own save was running is kept',
  mergeDraft(draft('member', '800'), draft('member', '80'), draft('member', '80')).simulationTokens === '800');
check('a removed member leaves no draft and a new member starts from the server',
  same(mergeMemberDrafts({ ...baseline, bob: draft('admin', '1') }, baseline, { ann: draft('member', '50'), dan: draft('member', '5') }),
    { ann: draft('member', '50'), dan: draft('member', '5') }));
check('the first load fills forms that have no baseline yet',
  same(mergeDraft({ monthlySimulationCap: '' }, null, { monthlySimulationCap: '100' }), { monthlySimulationCap: '100' }));

console.log('\n[company-admin-ui] What a row save sends');
const member = { username: 'ann', role: 'member', simulationTokens: 50 };
check('no difference sends nothing', same(memberDraftUpdates(member, normalizeMemberDraft(member)), {}));
check('only changed fields are sent, with whole credits',
  same(memberDraftUpdates(member, draft('member', '60.9')), { simulationTokens: 60 })
    && same(memberDraftUpdates(member, draft('admin', '50')), { role: 'admin' }));
check('0 is a valid balance but a cleared field is not saved as 0',
  same(memberDraftUpdates(member, draft('member', '0')), { simulationTokens: 0 })
    && same(memberDraftUpdates(member, draft('member', '')), {}));
check("an owner's role is never sent",
  same(memberDraftUpdates({ ...member, role: 'owner' }, draft('member', '50')), {}));

console.log('\n[company-admin-ui] Page wiring');
const loadAudit = page.slice(page.indexOf('const loadAudit ='), page.indexOf('const refreshAll ='));
check('the audit request reads applied filters and does not change while typing',
  loadAudit.includes('appliedAuditFiltersRef.current') && !loadAudit.includes('auditFilters.') && /\}, \[\]\);\s*$/.test(loadAudit));
check('Filter is a form submit, so Enter works',
  page.includes('onSubmit={handleAuditFilter}') && page.includes('appliedAuditFiltersRef.current = auditFilters;'));
check('a refresh keeps loaded content on screen', page.includes('{loading && !usageData ? (') && !page.includes('{loading ? ('));
check('usage reloads merge all three sets of drafts',
  page.includes('mergeDraft(current, previous.policy') && page.includes('mergeDraft(current, previous.ligandService')
    && page.includes('mergeMemberDrafts(current, previous.members'));

console.log('\n[company-admin-ui] Failures, credits and reach');
const between = (from, to) => page.slice(page.indexOf(from), page.indexOf(to, page.indexOf(from)));
check('a failed first load says so and offers a retry instead of 0 accounts and an unlimited cap',
  page.includes('setUsageError(error.message)') && page.includes('Members and usage could not be loaded: {usageError}')
    && page.includes('activeTab === "members" && usageData && (') && page.includes('activeTab === "usage" && usageData && ('));
check('a failed audit request is not reported as an empty log',
  page.includes('setAuditError(error.message)') && page.includes('Audit events could not be loaded: {auditError}')
    && page.includes('auditLogs.length === 0 && !auditError'));
check('clearing the default credits cannot save 0 for everyone',
  /\brequired\b/.test(between('label="Default user tokens"', '/>')));
check('changing credits refreshes the balance in the top bar',
  between('const handleMemberSave =', 'const handleMemberActive =').includes('notifyCreditsChanged()')
    && between('const handleUsagePolicySave =', 'const handleLigandServiceConfigSave =').includes('notifyCreditsChanged()'));
check('the wide member table scrolls inside its card, so Save and Remove stay reachable',
  page.includes('xl:grid-cols-[380px_minmax(0,1fr)]') && !page.includes('[380px_1fr]'));
check('a failed reload after a save says the change was saved',
  page.includes('Your change was saved, but the page could not be refreshed.')
    && page.split('await Promise.all([loadUsage(), loadAudit()]);').length === 2
    && page.split('await reloadAfterSave();').length === 6);
check('row feedback stays in view on a long team, and a long name cannot push the actions away',
  page.includes('className="sticky top-24 z-20 text-sm"') && page.includes('minmax(0,1fr)') && page.includes('max-w-[260px] break-words'));
check('row actions name the member they act on',
  ['Role for ${member.username}', 'Save ${member.username}', 'Remove ${member.username}'].every((label) => page.includes(label)));

console.log(`\n[company-admin-ui] ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
