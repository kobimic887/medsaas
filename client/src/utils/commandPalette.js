// Spotlight-style Command Palette catalog, context actions, private saved-work
// normalization, and fast ranked fuzzy search (aliases + typo tolerance).
//
// Pure ES module (no React/DOM requirement) so ranking, permission filtering,
// recents privacy, and stale-account guards are directly testable in Bun/Node.

import { OWNED_SEARCH_MODES, collectionsForSource } from './ownedSearch.js';
import { isRunnableQuery, savedRowLabels } from './savedSets.js';
import { normalizeDashboardPath } from './commandPaletteStorage.js';

export {
  HOME_FOCUS_EVENT,
  KNOWN_PAGE_PATHS,
  MAX_RECENT_PAGES,
  RECENT_PAGES_STORAGE_KEY,
  WORKSPACE_CHANGED_EVENT,
  clearCommandPaletteStorage,
  isEditableOrModalTarget,
  isMacLikePlatform,
  normalizeDashboardPath,
  queueHomeSearchFocus,
  readRecentPagePaths,
  recordRecentPagePath,
  shouldHandleCommandPaletteShortcut,
  takeQueuedHomeSearchFocus,
} from './commandPaletteStorage.js';

const SOURCE_LABELS = Object.freeze({ both: 'RPX + VPX', open: 'ChEMBL' });
const COLLECTION_SHORT = Object.freeze({ stock: 'Stock', smallvirtual: 'Virtual', real: 'RPX', virtual: 'VPX' });

function formatSourceLabel(source) {
  if (!source) return '';
  if (SOURCE_LABELS[source]) return SOURCE_LABELS[source];
  const collections = collectionsForSource(source);
  return collections.length ? collections.map((value) => COLLECTION_SHORT[value] || value).join(' + ') : String(source);
}

const plural = (count, singular, pluralWord = `${singular}s`) =>
  `${count} ${count === 1 ? singular : pluralWord}`;

/**
 * Visible dashboard page destinations.
 * Preserves all 11 standard destinations plus permission-gated Admin Panel.
 * Pages marked hideFromMenu in routes.jsx (Dashboard, Notifications, SAR Explorer,
 * GROMACS MD, Glioblastoma predict, Review order) stay excluded here too.
 */
export const PAGE_DESTINATIONS = Object.freeze([
  {
    id: 'page:/dashboard/simulation',
    kind: 'page',
    group: 'pages',
    label: 'Home',
    subtitle: 'Compound search, similarity, docking & DiffDock',
    path: '/dashboard/simulation',
    icon: 'home',
    hint: 'Open',
    aliases: [
      'simulation', 'search', 'compounds', 'molecules', 'stock', 'virtual',
      'smallvirtual', 'macrocycles', 'rpx', 'vpx', 'chembl', 'docking',
      'diffdock', 'smiles', 'smarts', 'substructure', 'exact', 'tanimoto',
    ],
  },
  {
    id: 'page:/dashboard/controlpanel',
    kind: 'page',
    group: 'pages',
    label: 'History',
    subtitle: 'Projects, saved sets, searches & past simulations',
    path: '/dashboard/controlpanel',
    icon: 'clock',
    hint: 'Open',
    aliases: [
      'controlpanel', 'control panel', 'logs', 'simulations', 'past',
      'admet', 'saved', 'workspace', 'activity', 'runs',
    ],
  },
  {
    id: 'page:/dashboard/link-fragments',
    kind: 'page',
    group: 'pages',
    label: 'Scaffolding Hop',
    subtitle: '3D fragment linking & scaffold replacement',
    path: '/dashboard/link-fragments',
    icon: 'layers',
    hint: 'Open',
    aliases: ['link fragments', 'link-fragments', 'linker', 'fragments', 'scaffold', '3d', 'hop'],
  },
  {
    id: 'page:/dashboard/molstar3d',
    kind: 'page',
    group: 'pages',
    label: 'Simulation Results',
    subtitle: '3D Mol* receptor & ligand pose viewer',
    path: '/dashboard/molstar3d',
    icon: 'cube',
    hint: 'Open',
    aliases: ['molstar', 'molstar3d', '3d viewer', 'poses', 'docking results', 'pdb', 'sdf'],
  },
  {
    id: 'page:/dashboard/moleculeviewer',
    kind: 'page',
    group: 'pages',
    label: 'Molecule Viewer',
    subtitle: 'RDKit 2D/3D structure visualiser & descriptors',
    path: '/dashboard/moleculeviewer',
    icon: 'beaker',
    hint: 'Open',
    aliases: ['rdkit', 'rdkit visualiser', 'visualizer', 'structure', '2d', 'smiles viewer'],
  },
  {
    id: 'page:/dashboard/generate-molecules',
    kind: 'page',
    group: 'pages',
    label: 'Generate Molecules',
    subtitle: 'MOLMIM generative molecule optimization',
    path: '/dashboard/generate-molecules',
    icon: 'sparkles',
    hint: 'Open',
    aliases: ['molmim', 'generator', 'de novo', 'ai molecules', 'nvidia'],
  },
  {
    id: 'page:/dashboard/protein-folding',
    kind: 'page',
    group: 'pages',
    label: 'Protein Folding',
    subtitle: 'OpenFold3 structure & protein complex prediction',
    path: '/dashboard/protein-folding',
    icon: 'dna',
    hint: 'Open',
    aliases: ['openfold', 'openfold3', 'fold', 'folding', 'complex', 'glue', 'mmcif', 'alphafold'],
  },
  {
    id: 'page:/dashboard/deep-similarity',
    kind: 'page',
    group: 'pages',
    label: 'Deep Similarity',
    subtitle: 'Deep chemical similarity analysis',
    path: '/dashboard/deep-similarity',
    icon: 'arrows',
    hint: 'Open',
    aliases: ['similarity', 'deep', 'analogs', 'analogues'],
  },
  {
    id: 'page:/dashboard/literature',
    kind: 'page',
    group: 'pages',
    label: 'Literature',
    subtitle: 'Scientific publications & research search',
    path: '/dashboard/literature',
    icon: 'book',
    hint: 'Open',
    aliases: ['papers', 'pubmed', 'articles', 'citations', 'research'],
  },
  {
    id: 'page:/dashboard/compound-orders',
    kind: 'page',
    group: 'pages',
    label: 'Compound orders',
    subtitle: 'Order status & past compound purchases',
    path: '/dashboard/compound-orders',
    icon: 'receipt',
    hint: 'Open',
    aliases: ['orders', 'purchases', 'receipts', 'invoices', 'shop'],
  },
  {
    id: 'page:/dashboard/paid-plans',
    kind: 'page',
    group: 'pages',
    label: 'Plans & Credits',
    subtitle: 'Token balance & credit packs',
    path: '/dashboard/paid-plans',
    icon: 'credit',
    hint: 'Open',
    aliases: ['billing', 'credits', 'tokens', 'plans', 'pricing', 'top up'],
  },
  {
    id: 'page:/dashboard/company-admin',
    kind: 'page',
    group: 'pages',
    label: 'Admin Panel',
    subtitle: 'Members, company branding, usage & audit logs',
    path: '/dashboard/company-admin',
    icon: 'building',
    hint: 'Open',
    adminOnly: true,
    aliases: ['company admin', 'company-admin', 'members', 'team', 'users', 'branding', 'audit', 'roles'],
  },
]);

/** Filter page destinations by current user permissions. */
export function getVisiblePageDestinations({ isAdmin = false } = {}) {
  return PAGE_DESTINATIONS.filter((page) => !page.adminOnly || Boolean(isAdmin));
}

/**
 * Safe, non-destructive, non-purchasing context actions.
 * Actions unavailable in the current viewport/route are omitted completely.
 */
export function buildContextActions({
  isDark = true,
  pathname = '',
  canToggleSidenav = false,
  openSidenav = false,
  canFilterHistorySimulations = false,
  canCopyLink = false,
} = {}) {
  const normalizedPath = normalizeDashboardPath(pathname);
  const onHome = normalizedPath === '/dashboard/simulation';
  const onHistory = normalizedPath === '/dashboard/controlpanel';

  const actions = [
    {
      id: 'action:focus-home-search',
      kind: 'action',
      group: 'actions',
      actionId: 'focus-home-search',
      label: 'Focus Home compound search',
      subtitle: onHome
        ? 'Move focus to the Home query input without running a search'
        : 'Open Home and focus the compound query input',
      icon: 'search',
      hint: 'Focus',
      featured: true,
      aliases: [
        'focus search', 'query', 'smiles', 'smarts', 'paste smiles',
        'search compounds', 'compound input', 'home search', 'find molecule',
      ],
    },
    {
      id: 'action:toggle-theme',
      kind: 'action',
      group: 'actions',
      actionId: 'toggle-theme',
      label: isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode',
      subtitle: isDark
        ? 'Change workspace appearance to light theme'
        : 'Change workspace appearance to dark theme',
      icon: isDark ? 'sun' : 'moon',
      hint: 'Toggle',
      featured: true,
      aliases: [
        'theme', 'appearance', 'dark mode', 'light mode', 'color scheme',
        'night', 'day', 'switch theme', 'toggle theme',
      ],
    },
    {
      id: 'action:jump-workspace',
      kind: 'action',
      group: 'actions',
      actionId: 'jump-workspace',
      label: 'Open Projects & Saved Sets',
      subtitle: 'Jump to your saved compound sets and projects in History',
      icon: 'folder',
      hint: 'Jump',
      featured: true,
      aliases: ['saved work', 'workspace', 'bookmarks', 'saved sets', 'projects', 'collections'],
    },
    {
      id: 'action:jump-compound-searches',
      kind: 'action',
      group: 'actions',
      actionId: 'jump-compound-searches',
      label: 'Open Saved Compound Searches',
      subtitle: 'Browse your 100 most recent Home searches in History',
      icon: 'clock',
      hint: 'Jump',
      featured: false,
      aliases: ['search history', 'recent searches', 'past queries', 'compound searches'],
    },
    {
      id: 'action:jump-linker-history',
      kind: 'action',
      group: 'actions',
      actionId: 'jump-linker-history',
      label: 'Open Saved Linker Searches',
      subtitle: 'View saved Scaffolding Hop searches in History',
      icon: 'layers',
      hint: 'Jump',
      featured: false,
      aliases: ['linker history', 'scaffolding hop history', 'saved linkers', 'fragment jobs'],
    },
    {
      id: 'action:jump-simulations',
      kind: 'action',
      group: 'actions',
      actionId: 'jump-simulations',
      label: 'Open Past Simulations',
      subtitle: 'Jump to docking & ADMET simulation logs in History',
      icon: 'clock',
      hint: 'Jump',
      featured: false,
      aliases: ['simulation logs', 'docking history', 'admet history', 'past runs'],
    },
  ];

  if (onHistory && canFilterHistorySimulations) {
    actions.push({
      id: 'action:filter-history-simulations',
      kind: 'action',
      group: 'actions',
      actionId: 'filter-history-simulations',
      label: 'Filter Past Simulations',
      subtitle: 'Focus the simulation filter box on this page',
      icon: 'filter',
      hint: 'Focus',
      featured: true,
      aliases: ['filter logs', 'search simulations', 'find pdb', 'find smiles'],
    });
  }

  if (canToggleSidenav) {
    actions.push({
      id: 'action:toggle-sidenav',
      kind: 'action',
      group: 'actions',
      actionId: 'toggle-sidenav',
      label: openSidenav ? 'Close Navigation Sidebar' : 'Open Navigation Sidebar',
      subtitle: 'Toggle the left navigation menu',
      icon: 'menu',
      hint: 'Toggle',
      featured: true,
      aliases: ['sidebar', 'menu', 'drawer', 'navigation', 'sidenav'],
    });
  }

  if (canCopyLink) {
    actions.push({
      id: 'action:copy-link',
      kind: 'action',
      group: 'actions',
      actionId: 'copy-link',
      label: 'Copy Link to Current Page',
      subtitle: 'Copy this page URL to your clipboard',
      icon: 'link',
      hint: 'Copy',
      featured: false,
      aliases: ['share url', 'copy url', 'bookmark link', 'permalink'],
    });
  }

  return actions;
}

/**
 * Convert private owner-scoped API payloads into command items.
 * Saved sets & searches strictly refill Home (never autorun, never charge),
 * or focus the exact item in History when not runnable.
 */
export function buildWorkspaceCommandItems({ projects = [], sets = [], searches = [] } = {}) {
  const safeProjects = Array.isArray(projects) ? projects : [];
  const safeSets = Array.isArray(sets) ? sets : [];
  const safeSearches = Array.isArray(searches) ? searches : [];

  const projectById = new Map();
  const setCountByProject = new Map();
  for (const project of safeProjects) {
    if (project?.id) projectById.set(project.id, project);
  }
  for (const set of safeSets) {
    if (set?.projectId) {
      setCountByProject.set(set.projectId, (setCountByProject.get(set.projectId) || 0) + 1);
    }
  }

  const setItems = [];
  for (const set of safeSets) {
    if (!set?.id || !set?.name) continue;
    const runnable = isRunnableQuery(set.query);
    const project = set.projectId ? projectById.get(set.projectId) : null;
    const rowCount = Array.isArray(set.rows) ? set.rows.length : 0;
    const sourceLabel = formatSourceLabel(set.query?.source);
    const queries = Array.isArray(set.query?.queries) ? set.query.queries.filter((q) => typeof q === 'string' && q.trim()) : [];
    const labels = savedRowLabels(set).filter(Boolean);
    const subtitleParts = [
      project?.name ? `Project: ${project.name}` : null,
      plural(rowCount, 'compound'),
      sourceLabel || null,
      runnable ? 'Refills Home (won’t autorun)' : 'Focus in History',
    ].filter(Boolean);

    setItems.push({
      id: `set:${set.id}`,
      kind: 'saved-set',
      group: 'sets',
      label: set.name,
      subtitle: subtitleParts.join(' · '),
      badge: project?.name || '',
      icon: 'bookmark',
      hint: runnable ? 'Load in Home' : 'View in History',
      updatedAt: set.updatedAt || set.createdAt || '',
      aliases: [
        'saved set',
        sourceLabel,
        project?.name || '',
        ...queries.slice(0, 4),
        ...labels.slice(0, 8),
      ].filter(Boolean),
      keywords: [set.note || '', ...queries.slice(4, 10), ...labels.slice(8, 20)].filter(Boolean),
      data: { set, runnable },
    });
  }

  const projectItems = [];
  for (const project of safeProjects) {
    if (!project?.id || !project?.name) continue;
    const setCount = setCountByProject.get(project.id) || 0;
    const linkCount = Array.isArray(project.links) ? project.links.length : 0;
    const notePreview = typeof project.note === 'string' && project.note.trim()
      ? project.note.trim().replace(/\s+/g, ' ').slice(0, 64)
      : '';
    const subtitleParts = [
      plural(setCount, 'saved set'),
      linkCount > 0 ? plural(linkCount, 'link') : null,
      notePreview || 'Filter & focus in History',
    ].filter(Boolean);

    projectItems.push({
      id: `project:${project.id}`,
      kind: 'project',
      group: 'projects',
      label: project.name,
      subtitle: subtitleParts.join(' · '),
      icon: 'folder',
      hint: 'Open in History',
      updatedAt: project.updatedAt || project.createdAt || '',
      aliases: [
        'project',
        ...(Array.isArray(project.links) ? project.links.map((link) => link?.label || '').filter(Boolean) : []),
      ],
      keywords: [project.note || ''].filter(Boolean),
      data: { project },
    });
  }

  const searchItems = [];
  for (const item of safeSearches) {
    const queries = Array.isArray(item?.queries)
      ? item.queries.filter((q) => typeof q === 'string' && q.trim())
      : [];
    if (!item?.searchId || !queries.length) continue;
    const sourceLabel = formatSourceLabel(item.source);
    const modeLabel = OWNED_SEARCH_MODES.find((option) => option.value === item.mode)?.label || item.mode || 'Search';
    const extra = queries.length > 1 ? ` +${queries.length - 1}` : '';
    const threshold = item.mode === 'similarity' && Number.isFinite(item.settings?.threshold)
      ? ` ≥ ${item.settings.threshold.toFixed(1)}`
      : '';

    searchItems.push({
      id: `search:${item.searchId}`,
      kind: 'saved-search',
      group: 'searches',
      label: `${queries[0]}${extra}`,
      subtitle: `${sourceLabel} · ${modeLabel}${threshold} · Refills Home`,
      icon: 'history-search',
      hint: 'Load in Home',
      updatedAt: item.lastRunAt || '',
      aliases: [sourceLabel, modeLabel, ...queries.slice(0, 5)].filter(Boolean),
      keywords: queries.slice(5, 10),
      data: { search: item },
    });
  }

  return { setItems, projectItems, searchItems };
}

/**
 * Verify whether an asynchronous on-demand private fetch is still valid to commit.
 * Protects against account switches, logouts, token changes, and overlapping requests.
 */
export function canCommitPrivateFetch({
  requestSeq,
  currentSeq,
  requestAccountKey,
  currentAccountKey,
  requestToken,
  currentToken,
  aborted = false,
}) {
  if (aborted) return false;
  if (!requestAccountKey || !currentAccountKey || requestAccountKey !== currentAccountKey) return false;
  if (!requestToken || !currentToken || requestToken !== currentToken) return false;
  return requestSeq === currentSeq;
}

// ---------------------------------------------------------------------------
// Fast Ranked Fuzzy Search (exact, prefix, word-start, acronym, aliases,
// subsequence, and bounded Damerau-Levenshtein typo tolerance)
// ---------------------------------------------------------------------------

function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitWords(normalized) {
  if (!normalized) return [];
  return normalized.split(/[\s/·.,:;_-]+/).filter(Boolean);
}

/** Bounded Damerau-Levenshtein distance with adjacent transpositions. */
export function boundedEditDistance(a, b, maxDistance = 2) {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDistance) return maxDistance + 1;
  if (a === b) return 0;
  if (lenA === 0) return lenB;
  if (lenB === 0) return lenA;

  let prevPrev = null;
  let prev = new Array(lenB + 1);
  let curr = new Array(lenB + 1);
  for (let j = 0; j <= lenB; j += 1) prev[j] = j;

  for (let i = 1; i <= lenA; i += 1) {
    curr[0] = i;
    let rowMin = i;
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= lenB; j += 1) {
      const chB = b.charCodeAt(j - 1);
      const cost = chA === chB ? 0 : 1;
      let val = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost
      );
      if (
        prevPrev &&
        i > 1 &&
        j > 1 &&
        chA === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === chB
      ) {
        val = Math.min(val, prevPrev[j - 2] + 1);
      }
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDistance) return maxDistance + 1;
    prevPrev = prev;
    prev = curr;
    curr = new Array(lenB + 1);
  }
  return prev[lenB];
}

/**
 * Tight ordered subsequence score. Rejects overly scattered matches so random
 * strings do not falsely match long descriptions.
 */
function subsequenceMatchScore(needle, haystack) {
  if (!needle || !haystack || needle.length > haystack.length) return 0;
  let hIdx = 0;
  let firstIdx = -1;
  let lastIdx = -1;
  let consecutive = 0;
  let maxConsecutive = 0;
  let boundaryHits = 0;

  for (let nIdx = 0; nIdx < needle.length; nIdx += 1) {
    const target = needle[nIdx];
    const found = haystack.indexOf(target, hIdx);
    if (found === -1) return 0;
    if (firstIdx === -1) firstIdx = found;
    if (found === lastIdx + 1) {
      consecutive += 1;
      if (consecutive > maxConsecutive) maxConsecutive = consecutive;
    } else {
      consecutive = 1;
    }
    if (found === 0 || /[\s/·.,:;_-]/.test(haystack[found - 1])) {
      boundaryHits += 1;
    }
    lastIdx = found;
    hIdx = found + 1;
  }

  const span = lastIdx - firstIdx + 1;
  const density = needle.length / span;
  // Require reasonably tight spread unless characters hit word boundaries.
  if (needle.length >= 3 && density < 0.34 && boundaryHits < Math.min(needle.length, 2)) {
    return 0;
  }
  return Math.round(430 + density * 90 + Math.min(maxConsecutive, 5) * 10 + boundaryHits * 16);
}

function scoreTokenAgainstString(token, text, { allowFuzzy = true, allowSubsequence = true } = {}) {
  if (!token || !text) return 0;
  if (text === token) return 1000;
  if (text.startsWith(token)) return 870 - Math.min(40, text.length - token.length);

  const words = splitWords(text);
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (word === token) return 830 - Math.min(20, i * 4);
  }
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (word.startsWith(token)) return 770 - Math.min(25, i * 5) - Math.min(20, word.length - token.length);
  }

  // Initials / acronym match (e.g. "pf" -> "Protein Folding", "sh" -> "Scaffolding Hop").
  if (token.length >= 2 && words.length >= token.length) {
    const initials = words.map((word) => word[0]).join('');
    if (initials === token) return 760;
    if (initials.startsWith(token)) return 700;
  }

  const pos = text.indexOf(token);
  if (pos !== -1) {
    return 620 - Math.min(45, pos * 2);
  }

  let best = 0;
  if (allowSubsequence && token.length >= 3) {
    const sub = subsequenceMatchScore(token, text);
    if (sub > best) best = sub;
  }

  // Typo tolerance via bounded Damerau-Levenshtein on words >= 4 chars.
  if (allowFuzzy && token.length >= 4) {
    const maxDist = token.length >= 7 ? 2 : 1;
    for (let i = 0; i < words.length; i += 1) {
      const word = words[i];
      if (word.length < 4) continue;
      // Full-word typo check (e.g. "histroy" -> "history", "fodling" -> "folding").
      const fullDist = boundedEditDistance(token, word, maxDist);
      if (fullDist <= maxDist) {
        const fuzzyScore = (fullDist === 1 ? 450 : 340) - Math.min(20, i * 4);
        if (fuzzyScore > best) best = fuzzyScore;
        continue;
      }
      // Prefix typo check for longer words (e.g. "scafold" -> "scaffolding").
      if (word.length > token.length + 1) {
        const prefixSlice = word.slice(0, token.length);
        const prefixDist = boundedEditDistance(token, prefixSlice, 1);
        if (prefixDist === 1) {
          const prefixScore = 415 - Math.min(20, i * 4);
          if (prefixScore > best) best = prefixScore;
        }
      }
    }
  }

  return best;
}

function scoreTokenOnItem(token, fields) {
  let best = 0;
  const labelScore = scoreTokenAgainstString(token, fields.label, { allowFuzzy: true, allowSubsequence: true });
  if (labelScore > best) best = labelScore;

  for (const alias of fields.aliases) {
    const raw = scoreTokenAgainstString(token, alias, { allowFuzzy: true, allowSubsequence: true });
    const weighted = Math.round(raw * 0.85);
    if (weighted > best) best = weighted;
  }

  if (fields.subtitle) {
    const raw = scoreTokenAgainstString(token, fields.subtitle, { allowFuzzy: token.length >= 5, allowSubsequence: false });
    const weighted = Math.round(raw * 0.64);
    if (weighted > best) best = weighted;
  }

  for (const kw of fields.keywords) {
    const raw = scoreTokenAgainstString(token, kw, { allowFuzzy: false, allowSubsequence: false });
    const weighted = Math.round(raw * 0.62);
    if (weighted > best) best = weighted;
  }

  return best;
}

function prepareItemFields(item) {
  return {
    label: normalizeText(item.label),
    subtitle: normalizeText(item.subtitle),
    aliases: Array.isArray(item.aliases) ? item.aliases.map(normalizeText).filter(Boolean) : [],
    keywords: Array.isArray(item.keywords) ? item.keywords.map(normalizeText).filter(Boolean) : [],
  };
}

/** Score a single command item against a user query. Returns 0 for non-matches. */
export function scoreCommandItem(item, query, { recentRankMap = null } = {}) {
  const normalizedQuery = normalizeText(query);
  if (!normalizedQuery) return 0;

  const fields = prepareItemFields(item);
  const tokens = normalizedQuery.split(' ').filter(Boolean);

  let totalScore = 0;
  if (tokens.length === 1) {
    totalScore = scoreTokenOnItem(tokens[0], fields);
  } else {
    let sum = 0;
    for (const token of tokens) {
      const tokenScore = scoreTokenOnItem(token, fields);
      if (tokenScore <= 0) return 0;
      sum += tokenScore;
    }
    totalScore = Math.round(sum / tokens.length);

    // Reward full multi-word phrase matches on label or alias.
    const phraseLabel = scoreTokenAgainstString(normalizedQuery, fields.label, {
      allowFuzzy: false,
      allowSubsequence: true,
    });
    if (phraseLabel > 0) {
      totalScore = Math.max(totalScore, phraseLabel) + 60;
    } else {
      for (const alias of fields.aliases) {
        const phraseAlias = scoreTokenAgainstString(normalizedQuery, alias, {
          allowFuzzy: false,
          allowSubsequence: false,
        });
        if (phraseAlias > 0) {
          totalScore = Math.max(totalScore, Math.round(phraseAlias * 0.92)) + 45;
          break;
        }
      }
    }
  }

  if (totalScore <= 0) return 0;

  // Small tie-breaking recency boost for recently visited pages without
  // overriding stronger semantic matches.
  if (recentRankMap && item.path && recentRankMap.has(item.path)) {
    totalScore += recentRankMap.get(item.path);
  }

  return totalScore;
}

const GROUP_META = Object.freeze({
  recent: { title: 'Recent', order: 0 },
  actions: { title: 'Quick Actions', order: 1 },
  saved: { title: 'Saved Work', order: 2 },
  sets: { title: 'Saved Sets', order: 3 },
  projects: { title: 'Projects', order: 4 },
  searches: { title: 'Recent Compound Searches', order: 5 },
  pages: { title: 'Pages', order: 6 },
});

function sortByUpdatedDesc(a, b) {
  const timeA = Date.parse(a.updatedAt || '') || 0;
  const timeB = Date.parse(b.updatedAt || '') || 0;
  if (timeB !== timeA) return timeB - timeA;
  return String(a.label || '').localeCompare(String(b.label || ''));
}

/**
 * Build grouped, ranked Spotlight results for either the empty state or a search query.
 * Every returned item has a unique `id` across all groups.
 */
export function buildCommandGroups({
  query = '',
  pages = [],
  actions = [],
  workspaceItems = { setItems: [], projectItems: [], searchItems: [] },
  recentPaths = [],
  currentPath = '',
} = {}) {
  const normalizedCurrent = normalizeDashboardPath(currentPath);
  const trimmedQuery = normalizeText(query);
  const pageByPath = new Map(pages.map((page) => [page.path, page]));
  const setItems = workspaceItems?.setItems || [];
  const projectItems = workspaceItems?.projectItems || [];
  const searchItems = workspaceItems?.searchItems || [];

  // Helpful structured empty state: Recent -> Quick Actions -> Saved Work -> Pages
  if (!trimmedQuery) {
    const groups = [];
    const shownPagePaths = new Set();

    const recentPages = [];
    for (const path of recentPaths) {
      const normalized = normalizeDashboardPath(path);
      if (normalized === normalizedCurrent) continue;
      const page = pageByPath.get(normalized);
      if (!page || shownPagePaths.has(page.path)) continue;
      shownPagePaths.add(page.path);
      recentPages.push({ ...page, group: 'recent' });
      if (recentPages.length >= 3) break;
    }
    if (recentPages.length > 0) {
      groups.push({ id: 'recent', title: GROUP_META.recent.title, items: recentPages });
    }

    const featuredActions = actions.filter((action) => action.featured);
    if (featuredActions.length > 0) {
      groups.push({ id: 'actions', title: GROUP_META.actions.title, items: featuredActions });
    }

    const savedPreview = [...setItems, ...projectItems].sort(sortByUpdatedDesc).slice(0, 4);
    const totalSaved = setItems.length + projectItems.length;
    if (savedPreview.length > 0) {
      groups.push({
        id: 'saved',
        title: GROUP_META.saved.title,
        meta: totalSaved > savedPreview.length ? `${totalSaved} total · type to filter` : '',
        items: savedPreview,
      });
    }

    const remainingPages = pages
      .filter((page) => !shownPagePaths.has(page.path))
      .map((page) => ({
        ...page,
        isCurrent: page.path === normalizedCurrent,
      }));
    if (remainingPages.length > 0) {
      groups.push({ id: 'pages', title: GROUP_META.pages.title, items: remainingPages });
    }

    return groups;
  }

  // Ranked fuzzy search across all sources.
  const recentRankMap = new Map();
  recentPaths.forEach((path, index) => {
    recentRankMap.set(normalizeDashboardPath(path), Math.max(2, 12 - index * 3));
  });

  const buckets = new Map();
  const addScored = (items, limit = 12) => {
    const scored = [];
    for (const item of items) {
      const score = scoreCommandItem(item, trimmedQuery, { recentRankMap });
      if (score > 0) {
        scored.push({
          ...item,
          isCurrent: item.path ? item.path === normalizedCurrent : false,
          _score: score,
        });
      }
    }
    if (!scored.length) return;
    scored.sort((a, b) => b._score - a._score || a.label.localeCompare(b.label));
    const sliced = scored.slice(0, limit);
    const groupId = sliced[0].group;
    buckets.set(groupId, {
      id: groupId,
      title: GROUP_META[groupId]?.title || groupId,
      topScore: sliced[0]._score,
      order: GROUP_META[groupId]?.order ?? 99,
      items: sliced,
    });
  };

  addScored(pages, 12);
  addScored(actions, 9);
  addScored(setItems, 6);
  addScored(projectItems, 6);
  addScored(searchItems, 5);

  return [...buckets.values()]
    .sort((a, b) => b.topScore - a.topScore || a.order - b.order)
    .map(({ id, title, items }) => ({ id, title, items }));
}
