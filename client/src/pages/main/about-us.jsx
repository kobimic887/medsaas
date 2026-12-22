import { Link } from "react-router-dom";
import { withAppBase } from "@/utils/appEnv";

export default function AboutUs() {
  const heroImageUrl = withAppBase("/img/pyxis-hero.jpg");

  return (
    <div className="about-us-page mx-auto w-full max-w-6xl">
      {/* Hero Section with background */}
      <section
        className="relative flex min-h-[280px] items-center justify-center overflow-hidden rounded-2xl px-6 py-12 text-center text-white shadow-md sm:min-h-[340px] sm:px-10"
        style={{
          background: `linear-gradient(rgba(3,18,15,0.68), rgba(7,40,36,0.72)), url('${heroImageUrl}') center/cover no-repeat`,
        }}
      >
        <div className="mx-auto max-w-3xl">
          <p className="mb-3 text-xs font-semibold uppercase tracking-[0.2em] text-brand-300">
            About us
          </p>
          <h1 className="text-3xl font-bold tracking-tight text-white sm:text-5xl">
            About Pyxis Discovery
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-base leading-7 text-slate-200 sm:text-lg">
            Chemistry-driven innovation for macrocyclic drug discovery
          </p>
        </div>
      </section>

      {/* Company Overview */}
      <section className="space-y-16 py-12 sm:py-16">
        <div className="grid items-center gap-8 lg:grid-cols-2 lg:gap-12">
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-100 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <img
              src={withAppBase("/img/pyxis-team.jpeg")}
              alt="Pyxis Discovery Team"
              width={2560}
              height={1928}
              loading="lazy"
              decoding="async"
              className="aspect-[4/3] w-full object-cover"
            />
          </div>
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50 sm:text-3xl">
              Who We Are
            </h2>
            <p className="mt-4 text-base leading-7 text-slate-700 dark:text-slate-300">
              Pyxis Discovery is a chemistry-driven company specializing in the
              design and synthesis of macrocyclic compound libraries for drug
              discovery. Our mission is to accelerate the development of new
              medicines by providing unique, high-quality chemical space and
              innovative solutions for pharmaceutical research.
            </p>
            <ul className="mt-5 space-y-2.5 text-sm leading-6 text-slate-700 dark:text-slate-200 sm:text-base">
              <li className="flex items-start gap-2.5">
                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-600 dark:bg-brand-400" aria-hidden="true" />
                <span>Scaffold-based macrocycle libraries</span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-600 dark:bg-brand-400" aria-hidden="true" />
                <span>Molecular glues and diversity libraries</span>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-600 dark:bg-brand-400" aria-hidden="true" />
                <span>AI-ready, drug-like chemical space for pharma and biotech</span>
              </li>
            </ul>
          </div>
        </div>

        {/* Vision, Mission & Values */}
        <div className="grid gap-6 md:grid-cols-3">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-lg font-bold text-slate-900 dark:text-slate-50">Our Vision</h3>
            <p className="mt-3 text-sm leading-6 text-slate-700 dark:text-slate-300">
              Unlock the potential of macrocycles to create tomorrow&apos;s
              breakthrough drugs — unique small molecules that interact with
              novel biological targets, with the possibility of oral
              bioavailability.
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-lg font-bold text-slate-900 dark:text-slate-50">Our Mission</h3>
            <p className="mt-3 text-sm leading-6 text-slate-700 dark:text-slate-300">
              Enable the discovery of future medicines by unlocking the
              potential of macrocyclic chemistry. We empower partners with
              innovative libraries and expertise to accelerate drug discovery.
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-lg font-bold text-slate-900 dark:text-slate-50">Our Values</h3>
            <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-6 text-slate-700 dark:text-slate-300">
              <li>Innovation in chemistry and technology</li>
              <li>Collaboration and partnership</li>
              <li>Scientific excellence</li>
              <li>Integrity and transparency</li>
            </ul>
          </div>
        </div>

        {/* Our Team */}
        <div className="grid items-center gap-8 lg:grid-cols-2 lg:gap-12">
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-100 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:order-2">
            <img
              src={withAppBase("/img/pyxis-lab.jpeg")}
              alt="Pyxis Discovery Lab"
              width={2560}
              height={1440}
              loading="lazy"
              decoding="async"
              className="aspect-[16/9] w-full object-cover"
            />
          </div>
          <div className="lg:order-1">
            <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50 sm:text-3xl">
              Our Team
            </h2>
            <p className="mt-4 text-base leading-7 text-slate-700 dark:text-slate-300">
              Pyxis Discovery was founded by a group of experienced scientists
              with backgrounds in medicinal chemistry, computational chemistry,
              and chemical biology. Our team combines deep scientific expertise
              with a passion for innovation and collaboration.
            </p>
          </div>
        </div>

        {/* Our Approach */}
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-8">
          <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50 sm:text-3xl">
            Our Approach
          </h2>
          <p className="mt-4 text-base leading-7 text-slate-700 dark:text-slate-300">
            We embrace scaffold-based chemical space exploration, focusing on
            drug-like, synthetically tractable macrocycles. Our libraries are
            designed to be compatible with modern drug discovery workflows,
            including AI-driven design, high-throughput screening, and
            structure-based drug design — and the app lets research
            teams search catalogs, run docking, and inspect poses in 3D.
          </p>
        </div>

        {/* Contact Section */}
        <div className="rounded-2xl border border-brand-200 bg-brand-50 px-6 py-10 text-center dark:border-brand-900 dark:bg-slate-900">
          <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50 sm:text-3xl">
            Contact Us
          </h2>
          <p className="mx-auto mt-3 max-w-2xl text-base leading-7 text-slate-700 dark:text-slate-300">
            Interested in learning more about Pyxis Discovery or collaborating
            with us?
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Link
              to="/main/contact-us"
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-brand-700 px-5 py-2.5 text-sm font-semibold text-white no-underline transition hover:bg-brand-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:bg-brand-500 dark:text-slate-950 dark:hover:bg-brand-400"
            >
              Contact Us
            </Link>
            <Link
              to="/main/services"
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 no-underline transition hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
            >
              Explore Services
            </Link>
          </div>
        </div>
      </section>
    </div>
  );
}
