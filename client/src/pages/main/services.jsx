
import { servicesImages } from "@/data/servicesImages";
import { Link } from "react-router-dom";

const SERVICE_SECTIONS = [
  {
    id: "structure-based",
    title: "Structure Based Selections",
    description:
      "With the development and free availability of AlphaFold, an interest in ultra large chemical libraries has spiked. We created a unique database of cell-permeable macrocycles. Our library consists of only drug-like macrocyclic compounds, validated for high synthesis success rate. We also offer structure-based virtual screening services.",
    cta: "Request Structure-Based Screening",
    subject: "Structure-Based Screening inquiry",
    image: servicesImages.structureBased,
    imageAlt: "Structure-based virtual screening selection",
    width: 1641,
    height: 837,
    eager: true,
  },
  {
    id: "query-based",
    title: "Query Based Selections",
    description:
      "The rapidly growing size of tangible chemical space can create technical challenges in handling and navigating structurally-rich datasets. To facilitate this, we offer ready-to-go products and services for analog and molecule selection, including scaffold-based, substructure, or pharmacophore-based queries within a larger chemical space.",
    cta: "Request Query-Based Selection",
    subject: "Query-Based Selection inquiry",
    image: servicesImages.queryBased,
    imageAlt: "Query-based analog and scaffold selection",
    width: 2560,
    height: 1097,
    reverse: true,
  },
  {
    id: "property-based",
    title: "Property Based Filtering",
    description:
      "Pyxis Discovery has years of experience in designing cell-permeable and CNS-like compounds. Our cell-permeable macrocycles are based on proprietary PAMPA data and all products are designed with cell-permeability in mind.",
    cta: "Request Property-Based Filtering",
    subject: "Property-Based Filtering inquiry",
    image: servicesImages.propertyBased,
    imageAlt: "Property-based filtering for cell-permeable macrocycles",
    width: 1120,
    height: 529,
  },
  {
    id: "synthesis-on-demand",
    title: "Synthesis on Demand",
    description:
      "Our unique platform of high throughput experimentation allows us to instantly and cost-efficiently produce molecules for your research.",
    cta: "Request Synthesis on Demand",
    subject: "Synthesis on Demand inquiry",
    image: servicesImages.synthesisOnDemand,
    imageAlt: "Automated high-throughput synthesis on demand",
    width: 2560,
    height: 1668,
    reverse: true,
  },
];

export default function Services() {
  return (
    <div className="about-us-page mx-auto w-full max-w-6xl">
      {/* Hero Section */}
      <section
        className="flex min-h-[240px] items-center justify-center rounded-2xl px-6 py-12 text-center text-white shadow-md sm:min-h-[280px] sm:px-10"
        style={{
          background:
            "linear-gradient(135deg, #03120f 0%, #072824 55%, #234440 100%)",
        }}
      >
        <div className="mx-auto max-w-3xl">
          <p className="mb-3 text-xs font-semibold uppercase tracking-[0.2em] text-brand-300">
            Discovery services
          </p>
          <h1 className="text-3xl font-bold tracking-tight text-white sm:text-5xl">
            Virtual Screening &amp; Synthesis on Demand
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-base leading-7 text-slate-200 sm:text-lg">
            Pyxis Discovery supports computational modeling, virtual docking and bioavailability optimization using an array of commercial and proprietary computational tools.
          </p>
        </div>
      </section>

      {/* Service Sections */}
      <section className="space-y-16 py-12 sm:py-16">
        {SERVICE_SECTIONS.map((service) => (
          <div
            key={service.id}
            className="grid items-center gap-8 lg:grid-cols-2 lg:gap-12"
          >
            <div
              className={`overflow-hidden rounded-2xl border border-slate-200 bg-slate-100 shadow-sm dark:border-slate-800 dark:bg-slate-900 ${
                service.reverse ? "lg:order-2" : ""
              }`}
            >
              <img
                src={service.image}
                alt={service.imageAlt}
                width={service.width}
                height={service.height}
                loading={service.eager ? "eager" : "lazy"}
                decoding="async"
                className="aspect-[16/10] w-full object-cover"
              />
            </div>
            <div className={service.reverse ? "lg:order-1" : ""}>
              <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50 sm:text-3xl">
                {service.title}
              </h2>
              <p className="mt-4 text-base leading-7 text-slate-700 dark:text-slate-300">
                {service.description}
              </p>
              <Link
                to={`/main/contact-us?subject=${encodeURIComponent(service.subject)}`}
                className="mt-6 inline-flex min-h-11 items-center justify-center rounded-lg border border-brand-600 px-4 py-2.5 text-sm font-semibold text-brand-700 no-underline transition hover:bg-brand-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:border-brand-400 dark:text-brand-200 dark:hover:bg-brand-900/40"
              >
                {service.cta}
              </Link>
            </div>
          </div>
        ))}

        {/* Contact/CTA Section */}
        <div className="rounded-2xl border border-brand-200 bg-brand-50 px-6 py-10 text-center dark:border-brand-900 dark:bg-slate-900">
          <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50 sm:text-3xl">
            Looking for advice or a screening partner?
          </h2>
          <p className="mx-auto mt-3 max-w-2xl text-sm leading-6 text-slate-700 dark:text-slate-300 sm:text-base">
            Share your target, library criteria, or synthesis needs and our team will follow up by email.
          </p>
          <Link
            to="/main/contact-us"
            className="mt-6 inline-flex min-h-11 items-center justify-center rounded-lg bg-brand-700 px-5 py-2.5 text-sm font-semibold text-white no-underline transition hover:bg-brand-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:bg-brand-500 dark:text-slate-950 dark:hover:bg-brand-400"
          >
            Contact Pyxis Discovery
          </Link>
        </div>
      </section>
    </div>
  );
}
