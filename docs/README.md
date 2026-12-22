# Documentation

Start with the [project README](../README.md) for [new-machine setup](../README.md#set-up-a-new-machine) and commands. These guides
cover behavior and maintenance; private deployment records are kept separately.

## Development

| Guide | Use it for |
| --- | --- |
| [Repository map](../REPOS.md) | Finding the app and scientific services |
| [Product direction](../GOAL.md) | What to improve, and what needs explicit scope |
| [CI and verification](CI-CD.md) | Choosing checks and understanding GitHub Actions |
| [Staging](STAGING.md) | Build modes, shared data, and environment boundaries |
| [Browser compatibility](KNOWN-BROWSER-ISSUES.md) | Molstar compatibility and result restoration |
| [Agent conventions](../AGENTS.md) | Project invariants and task-specific skills |
| [Contracts](contracts/) | Detailed rules per area: Home search, billing, compute, sessions, folding, Link Fragments |

## Scientific features

| Guide | Use it for |
| --- | --- |
| [Stock compounds](DATA-STOCK-COMPOUNDS.md) | Import format and stock similarity search |
| [Prices and stock availability](STOCK-AVAILABILITY.md) | Price book mapping, snapshot data and the weekly availability feed tool |
| [Instant JChem stock sync](../services/jchem-sync/README.md) | Instant JChem vials to Postgres and the shop's availability snapshot; not installed live yet |
| [Public stock catalog](../services/stock-catalog/README.md) | WordPress plugin: branded stock listing for the marketing site |
| [Learning Center](../services/learning-center/README.md) | WordPress plugin: `/learning/` hub, topics, "What is …?" articles and glossary |
| [Insights agent](../services/insights-agent/README.md) | Automated blog: PubMed paper → grounded Insights draft in WordPress |
| [Macrocycles](DATA-MACROCYCLES.md) | Real/virtual sources and index formats |
| [Link Fragments](LINK-FRAGMENTS.md) | Two-fragment 3D matching, attachment rules and scientific limits |
| [Compound shop](COMPOUND-SHOP.md) | Buying compounds, signed offers, and orders |
| [Owned-source search](../services/owned-search/README.md) | ID, exact, and substructure search service and routes |
| [SQL catalog](../services/catalog-sql/README.md) | Inspecting stock and macrocycle catalogs in a database client |
| [Open compounds](DATA-OPEN-COMPOUNDS.md) | ChEMBL search and optional AI assistance |
| [Fingerprint metrics](REFERENCE-STOCK-FP-METRICS.md) | Comparing engines and similarity scores |
| [Docking](DOCKING-CONTRACT.md) | Request/response format and result verification |
| [Protein folding](OPENFOLD-UI-CONTRACT.md) | OpenFold requests and viewer behavior |
| [Protein complex + glue](PROTEIN-COMPLEX-FOLDING.md) | Multi-protein sequences plus a candidate ligand, provider limits |
| [Blog editorial guidelines](../services/insights-agent/EDITORIAL-GUIDELINES.md) | Macrocycle relevance, short drafts and conceptual illustrations |
| [MCP tools](../services/mcp-server/README.md) | Connecting a compatible assistant (also [MCP integration notes](CLAUDE-LIFE-SCIENCES.md)) |

## Operations and security

- [Operations](OPERATIONS.md): release checks and access to private operator records.
- [Compute architecture](BOX-ARCHITECTURE.md), [host requirements](BOX-SPEC.md), and [cutover checklist](ARRIVAL-RUNBOOK.md).
- [Compute services](../deploy/box/BRIEF-SERVICES.md) and the [single-GPU workstation guide (Ubuntu USB install)](../deploy/box/WORKSTATION.md).
- [Billing integration](STRIPE_LIVE_CUTOVER.md).
- [Security conventions](SECURITY-FINDINGS.md).
- [Rollback requirements](../ROLLBACK.md).

Keep shared documentation about the product and its contracts. Do not append
session transcripts, customer/account details, procurement information, host
inventories, secrets, or dated deployment evidence. Store those in private
operator records. Update the relevant guide when behavior changes instead of
adding another handoff document.
