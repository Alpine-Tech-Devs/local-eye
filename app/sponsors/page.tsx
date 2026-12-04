import { ArrowLeft, Check, Mail } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { CONTACT_EMAIL, SPONSOR_INQUIRY_HREF } from "@/components/ContactActions";
import { SiteHeader } from "@/components/SiteHeader";

export const metadata: Metadata = {
  title: "Become a community sponsor",
  description:
    "Support local families and grow your local business. Become a founding community sponsor of Little Plans Around Here for $25/month.",
};

const WHY_SPONSOR = [
  "Get in front of local families looking for things to do.",
  "Support free, accessible family experiences.",
  "Help a locally owned small business grow.",
];

const SPONSOR_PERKS = [
  "Your logo, name, description, and a link to your website.",
  "Rotating placement across Little Plans Around Here.",
  "Recognition on our community sponsors page.",
  "Monthly engagement stats.",
  "No contract. Cancel anytime.",
];

function SponsorCta() {
  return (
    <div className="flex flex-col items-start gap-3">
      <a
        className="bg-brand inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-6 py-2.5 text-sm font-semibold text-white shadow-md shadow-orange-200/70 transition-[filter,box-shadow] hover:shadow-lg hover:shadow-orange-200 hover:brightness-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500"
        href={SPONSOR_INQUIRY_HREF}
      >
        <Mail aria-hidden="true" className="size-4" />
        Become a Community Sponsor
      </a>
      <p className="text-sm text-slate-500">
        or email{" "}
        <a
          className="font-medium text-slate-700 underline decoration-orange-200 underline-offset-4 hover:text-orange-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500"
          href={`mailto:${CONTACT_EMAIL}`}
        >
          {CONTACT_EMAIL}
        </a>
      </p>
    </div>
  );
}

function CheckList({ items }: { items: string[] }) {
  return (
    <ul className="space-y-3">
      {items.map((item) => (
        <li className="flex items-start gap-3" key={item}>
          <Check
            aria-hidden="true"
            className="mt-1 size-4 shrink-0 text-orange-600"
            strokeWidth={2.5}
          />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

export default function SponsorsPage() {
  return (
    <div className="flex-1 text-slate-900">
      <SiteHeader />
      <main className="mx-auto max-w-3xl px-5 pb-12 pt-8 sm:px-8 sm:pt-12">
        <Link
          className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-orange-700 hover:text-orange-900 focus-visible:outline-2 focus-visible:outline-orange-500"
          href="/"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          Back to search
        </Link>

        <section className="mt-6">
          <p className="text-brand text-sm font-bold uppercase tracking-wide">
            For local businesses
          </p>
          <h1 className="mt-3 text-3xl font-bold leading-tight tracking-tight text-slate-950 sm:text-4xl">
            Support local families. Grow your local business.
          </h1>
          <p className="mt-6 text-base leading-7 text-slate-600 sm:text-lg">
            Little Plans Around Here helps families across Southern Maine and
            Seacoast New Hampshire find free and affordable things to do close
            to home, and it&apos;s always free for parents. Community sponsors
            keep it that way while reaching families right in their own
            neighborhood.
          </p>
          <div className="mt-8">
            <SponsorCta />
          </div>
        </section>

        <section className="mt-12">
          <h2 className="text-xl font-semibold tracking-tight text-slate-950">
            Why sponsor?
          </h2>
          <div className="mt-4 text-base leading-7 text-slate-600">
            <CheckList items={WHY_SPONSOR} />
          </div>
        </section>

        <section
          aria-labelledby="sponsor-tier"
          className="mt-12 rounded-2xl border border-orange-100 bg-white/70 p-6 shadow-sm shadow-orange-100/60 sm:p-8"
        >
          <p className="text-brand text-sm font-bold uppercase tracking-wide">
            Founding Community Sponsor
          </p>
          <h2
            className="mt-2 flex items-baseline gap-1 text-slate-950"
            id="sponsor-tier"
          >
            <span className="text-4xl font-bold tracking-tight">$25</span>
            <span className="text-base font-medium text-slate-500">/month</span>
          </h2>
          <div className="mt-6 text-base leading-7 text-slate-700">
            <CheckList items={SPONSOR_PERKS} />
          </div>
        </section>

        <section className="mt-12">
          <h2 className="text-xl font-semibold tracking-tight text-slate-950">
            Our commitment to families
          </h2>
          <p className="mt-3 text-base leading-7 text-slate-600">
            Sponsorships are always clearly labeled and never affect how
            activities are ranked.
          </p>
        </section>

        <section className="mt-12 border-t border-orange-100 pt-10">
          <h2 className="text-2xl font-bold tracking-tight text-slate-950">
            Let&apos;s make little adventures possible.
          </h2>
          <p className="mt-3 text-base leading-7 text-slate-600">
            We&apos;re welcoming founding community sponsors who share our
            passion for supporting local families.
          </p>
          <div className="mt-6">
            <SponsorCta />
          </div>
          <p className="mt-10 text-sm text-slate-500">
            Little Plans Around Here is locally owned and operated by{" "}
            <a
              className="font-medium text-slate-600 underline decoration-orange-200 underline-offset-4 hover:text-orange-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500"
              href="https://alpinetechdevs.com/"
              rel="noreferrer"
              target="_blank"
            >
              Alpine Technologies LLC
            </a>
            .
          </p>
        </section>
      </main>
    </div>
  );
}
