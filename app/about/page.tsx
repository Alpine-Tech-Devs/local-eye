import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { SiteHeader } from "@/components/SiteHeader";

export const metadata: Metadata = {
  title: "Our mission",
  description:
    "Little adventures. Less searching. More memories. Little Plans Around Here helps families quickly discover free and affordable activities close to home.",
};

export default function AboutPage() {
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
            Our mission
          </p>
          <h1 className="mt-3 text-3xl font-bold leading-tight tracking-tight text-slate-950 sm:text-4xl">
            Little adventures. Less searching. More memories.
          </h1>
          <div className="mt-6 space-y-5 text-base leading-7 text-slate-600 sm:text-lg">
            <p>
              We believe making memories with your children shouldn&apos;t be
              expensive or complicated.
            </p>
            <p>
              Little Plans Around Here helps families quickly discover free and
              affordable activities close to home, without endless scrolling,
              overwhelming calendars or unnecessary distractions.
            </p>
            <p>
              Our platform is always free for families and supported by local
              businesses that believe in building stronger, more connected
              communities.
            </p>
          </div>
          <p className="mt-8 text-lg font-semibold tracking-tight text-slate-950 sm:text-xl">
            Less time planning. More time together.
          </p>
          <p className="mt-10 border-t border-orange-100 pt-6 text-sm leading-6 text-slate-500">
            Are you a local business?{" "}
            <Link
              className="font-medium text-orange-700 underline decoration-orange-200 underline-offset-4 hover:text-orange-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500"
              href="/sponsors"
            >
              Learn about becoming a community sponsor
            </Link>
            .
          </p>
        </section>
      </main>
    </div>
  );
}
