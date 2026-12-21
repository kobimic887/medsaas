# WordPress site and SAR Explorer

Read before changing the public catalog, Learning Center, Insights agent or the SAR Explorer page.
Update it in the same change as the behavior. Index: [AGENTS.md](../../AGENTS.md).

- Public stock catalog for the WordPress site: `services/stock-catalog/`, a WordPress
  plugin (`[pyxis_stock_catalog]`). By owner decision it proxies the Asinex stock shop
  API and hotlinks `compounds.asinex.com` images. WordPress-only and not an 84
  artifact; never wire it into the app, where the supplier catalog/shop retirement above still applies.
- WordPress site content (not 84 artifacts). The Insights blog is the theme's
  `pyxis_insights` post type; core `posts` are disabled there.
  `services/learning-center/`: plugin serving `/learning/` (own rewrite rules,
  `glossary` reserved). Activation imports starter articles only for missing
  slugs. Its templates render inside the Timber theme's `base.twig` content block;
  `get_header()` alone loses this theme's real navigation/footer. `services/insights-agent/`: scheduled PubMed → model → Insights
  **draft** agent. Stories require an explicit macrocycle connection in their
  source, lead with that relevance, and use 150–250 words plus an original
  conceptual PNG illustration (inline and featured media). Unreviewed drafts
  never claim human review. It defaults to the direct OmniRoute free API; Claude
  subscription mode is explicit opt-in, never an automatic fallback. Its guard rejects scientific numbers absent from the abstract and any
  links other than the paper and Learning Center pages; citations are generated,
  never written by the model. Keep `WP_STATUS=draft` unless the owner opts in.
- Pyxis SAR Explorer is a separate desktop program (a GPL-licensed, modified DataWarrior
  with Pyxis scaffold/R-group analysis), built and released from its own repository
  `kobimic887/pyxis-sar-explorer`; it is not part of this repo and is not an 84 artifact.
  The app only links to it: `/dashboard/sar-explorer`, out of the menus since 2026-11 (owner) but still reachable by URL (`client/src/pages/dashboard/sar-explorer.jsx`,
  links and installer names in `client/src/utils/sarExplorer.js`). Installer file names
  must match that repository's `pyxis/stable-installer-names.sh`. Buttons download
  the newest release directly (`SAR_EXPLORER_DIRECT_DOWNLOADS`; first release `pyxis-v1.0.0`).
  Switch it off only if the releases are withdrawn, since a direct link is then a 404. Keep the DataWarrior/GPL
  attribution on the page and make no claim that it reproduces another SAR product.
