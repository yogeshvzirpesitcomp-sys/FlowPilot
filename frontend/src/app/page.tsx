import { Check } from 'lucide-react';
import Link from 'next/link';
import { Logo, buttonClass } from '@/components/shared';
import { formatPrice, planFeatures } from '@/lib/format';
import type { Plan } from '@/lib/types';

/** Mirrors backend/src/config/plans.ts so the landing page never waits for the API. */
const PLANS: Plan[] = [
  { id: 'free', name: 'Free', priceCents: 0, maxWebsites: 1, minIntervalMinutes: 1440, aiSuggestions: false, queuePriority: 0 },
  { id: 'pro', name: 'Pro', priceCents: 1900, maxWebsites: 10, minIntervalMinutes: 60, aiSuggestions: true, queuePriority: 0 },
  { id: 'business', name: 'Business', priceCents: 4900, maxWebsites: null, minIntervalMinutes: 15, aiSuggestions: true, queuePriority: 10 },
];

const CHECKS = [
  ['SEO', 'Titles, descriptions, headings, sitemap, robots.txt and structured data.'],
  ['Speed', 'Response time, page weight, compression and scripts that block the page.'],
  ['Accessibility', 'Alt text, form labels, link text, heading order and zoom.'],
  ['Content', 'Thin pages, missing subheadings and repeated descriptions.'],
  ['Security', 'HTTPS, redirects, error pages and broken internal links.'],
];

export default function Home() {
  return (
    <>
      <header className="mx-auto flex max-w-6xl items-center justify-between px-4 py-5 sm:px-6">
        <Logo />
        <nav className="flex items-center gap-1 sm:gap-2">
          <Link href="/login" className={buttonClass('ghost')}>
            Log in
          </Link>
          <Link href="/signup" className={buttonClass()}>
            Sign up
          </Link>
        </nav>
      </header>
      <main>
        <section className="mx-auto max-w-6xl px-4 pt-14 pb-20 sm:px-6 sm:pt-24">
          <h1 className="max-w-3xl text-4xl leading-[1.08] font-extrabold tracking-tight sm:text-6xl">
            Know what to fix on your website.
          </h1>
          <p className="mt-5 max-w-xl text-lg text-muted">
            FlowPilot audits your live site on a schedule, scores it out of 100, and tells you in plain English which
            updates will help the most.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/signup" className={buttonClass('primary', 'px-6')}>
              Audit your website
            </Link>
            <a href="#pricing" className={buttonClass('secondary', 'px-6')}>
              See plans
            </a>
          </div>
        </section>

        <section className="bg-ink text-white">
          <div className="mx-auto grid max-w-6xl gap-10 px-4 py-16 sm:px-6 lg:grid-cols-[1fr_1.6fr]">
            <h2 className="text-3xl font-bold tracking-tight">What each audit covers</h2>
            <dl className="divide-y divide-white/15">
              {CHECKS.map(([name, text]) => (
                <div key={name} className="grid gap-1 py-4 first:pt-0 sm:grid-cols-[9rem_1fr]">
                  <dt className="font-semibold">{name}</dt>
                  <dd className="text-white/75">{text}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section id="pricing" className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
          <h2 className="text-3xl font-bold tracking-tight">Plans</h2>
          <p className="mt-2 text-muted">Payments run in test mode. No real card is ever charged.</p>
          <div className="mt-8 grid gap-4 md:grid-cols-3">
            {PLANS.map((plan) => (
              <div key={plan.id} className="flex flex-col rounded-xl border border-line bg-white p-6">
                <h3 className="font-semibold">{plan.name}</h3>
                <p className="mt-2 text-4xl font-extrabold tracking-tight">
                  {formatPrice(plan.priceCents)}
                  <span className="text-base font-medium tracking-normal text-muted"> / month</span>
                </p>
                <ul className="mt-5 mb-7 space-y-2 text-sm">
                  {planFeatures(plan).map((feature) => (
                    <li key={feature} className="flex gap-2">
                      <Check className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
                      {feature}
                    </li>
                  ))}
                </ul>
                <Link href="/signup" className={buttonClass(plan.id === 'pro' ? 'primary' : 'secondary', 'mt-auto')}>
                  Start with {plan.name}
                </Link>
              </div>
            ))}
          </div>
        </section>
      </main>
    </>
  );
}
