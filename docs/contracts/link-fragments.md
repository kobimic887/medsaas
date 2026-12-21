# Link Fragments (Scaffolding Hop)

Read before changing the linker search, its jobs, refinement or SDF export.
Update it in the same change as the behavior. Index: [AGENTS.md](../../AGENTS.md).

- Link Fragments: `docs/LINK-FRAGMENTS.md`, `services/link-fragments/README.md`.
  Owned 3D linker archive/index, matching workers and Python RDKit refinement stay
  on the scientific data host. Two connected V2000 fragments, explicit one-based
  atom selections (original numbering) replacing an implicit or explicit H;
  geometric matching preserves fragment coordinates. Searches are owner-scoped
  background jobs over every pair in a provably safe distance window; only a
  finished full scan is "complete". Optional receptors are validated before search
  and rank every accepted pose by rigid excluded-volume overlaps before RMSD;
  receptor jobs must never use RMSD-only retention pruning; they may skip building
  only placements strictly behind the full K-th receptor key, after every torsion is scored. Private job history is
  a separate bounded SQLite database on the scientific host; interrupted scans
  restore as failed/partial, never complete. MMFF94/UFF refinement keeps uploaded atoms
  fixed and is not MOE refinement, affinity or synthesis scoring. Assembled
  products are discovery-only. History owns saved Linker searches; query deep links
  reopen that exact job. Active scans allow provisional previews; exports and
  refinement require a retained result and a server-confirmed terminal state,
  never a local polling failure. Bulk SDF export is owner-scoped and includes retained original
  products only (maximum 50), with rank/job/result and complete/partial provenance.
  Staging and consumer apps may share the scientific service. An app-only release
  can aggregate older owner-scoped terminal result APIs for bulk export; never
  restart shared science on staging-only authorization.
  Ship `services/link-fragments/sdf.mjs` with the
  application server for input parsing. Refined SDF downloads retain linker IDs,
  source atom mapping and original placement scores; new hydrogens are appended,
  so source atom numbers remain valid. RDKit molblock output alone drops SD tags.
  Optional Duplicate Window (`duplicateWindow` 0.05–5 Å) keeps distinct poses of the
  same stereo product via symmetry-aware unaligned heavy-atom RMSD; it disables
  top-K deferral and is shown only when the service advertises
  `capabilities.duplicateWindow`. It never merges different chemistry.
