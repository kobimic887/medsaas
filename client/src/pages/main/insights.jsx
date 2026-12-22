

const INSIGHTS_ITEMS = [
  {
    id: "platform-launch",
    category: "News",
    title: "Pyxis Discovery platform goes live",
    summary:
      "Announcement of the new Pyxis Discovery platform launch — a digital playground for chemistry labs.",
  },
  {
    id: "rict-2023",
    category: "Event",
    title:
      "Pyxis Discovery at RICT 2023 — 57th International Conference on Medicinal Chemistry",
    summary:
      "Automated liquid handling system for high-throughput screening and new product lines announced at the 57th International Conference on Medicinal Chemistry in Lille.",
  },
  {
    id: "macrocycle-permeability-jmedchem",
    category: "Publication",
    title:
      "Conformational Effects on the Passive Membrane Permeability of Synthetic Macrocycles",
    summary:
      "Research into macrocyclic membrane permeability and breakthroughs in macrocyclic chemistry.",
    href: "https://pubs.acs.org/doi/10.1021/acs.jmedchem.1c02090",
    linkLabel: "Read publication on ACS Journal of Medicinal Chemistry",
  },
];

export default function Insights() {
  return (
    <div className="mx-auto w-full max-w-4xl px-2 py-8 sm:px-6 sm:py-12">
      <header className="mb-10">
        <p className="mb-2 text-xs font-semibold uppercase tracking-[0.2em] text-brand-600 dark:text-brand-300">
          Publications &amp; updates
        </p>
        <h1 className="text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-50 sm:text-4xl">
          Insights
        </h1>
        <p className="mt-3 text-base leading-7 text-slate-600 dark:text-slate-300">
          News, conference highlights, and peer-reviewed publications from Pyxis Discovery.
        </p>
      </header>

      {/* Pyxis Discovery Insights Feed */}
      <div className="space-y-6">
        {INSIGHTS_ITEMS.map((item) => (
          <article
            key={item.id}
            className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm transition hover:shadow-md dark:border-slate-800 dark:bg-slate-900"
          >
            <span className="inline-block rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-semibold text-brand-800 dark:border dark:border-brand-500/30 dark:bg-brand-900/40 dark:text-brand-200">
              {item.category}
            </span>
            <h2 className="mt-3 text-xl font-semibold text-slate-900 dark:text-slate-50">
              {item.href ? (
                <a
                  href={item.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded text-blue-700 no-underline transition hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:text-brand-300"
                >
                  {item.title}
                </a>
              ) : (
                item.title
              )}
            </h2>
            <p className="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300 sm:text-base">
              {item.summary}
            </p>
            {item.href && (
              <a
                href={item.href}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-4 inline-flex items-center gap-1.5 rounded text-sm font-semibold text-brand-700 no-underline hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:text-brand-300"
              >
                {item.linkLabel}
                <span aria-hidden="true">↗</span>
              </a>
            )}
          </article>
        ))}
      </div>
    </div>
  );
}
