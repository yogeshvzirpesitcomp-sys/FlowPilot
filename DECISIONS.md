# Decisions

## Built and skipped

**Built:** everything in sections 3.1 to 3.6 of the brief: auth with rotation and reset, admin panel, three
plans enforced on the server, two payment gateways, live URL checks, crawler and scoring, background
queue with retries, AI suggestions, and a responsive dashboard.

**Skipped, and why**

| Skipped | Reason |
|---|---|
| Rendering pages in a headless browser | Needs far more memory than a free host has. The crawler reads HTML as delivered, and the report says so when a page looks script-only. |
| Email verification on sign-up | Not in the brief, and it would block click-through testing with mocked email. |
| Browser tests in CI | Backend tests cover the risky logic. The UI flow was checked in a real browser by hand-run script. |
| Annual plans, invoices list, coupons | Not in the brief; they add no new technical problem. |

## Changes from the preferred stack, and mocks

| What | Why | Trade-off |
|---|---|---|
| **Own queue on MongoDB** instead of Agenda or BullMQ (`node-cron` only triggers the scheduler) | The run record *is* the job. One document holds status, lease, retries, report and history, so queue and history can never disagree. No Redis to host. | We own about 300 lines of queue code. It polls every 2 seconds, which would not suit thousands of jobs per second. |
| **TypeScript** on both sides | Billing and job states are easy to get wrong without it. | A build step. |
| **Mock payment gateway** when no Stripe key is set | The app runs with zero setup. It keeps its own state and reaches the app only through HMAC-signed webhooks, handled by the same code as Stripe's. | It cannot prove Stripe itself works. The Stripe adapter is tested with a stubbed HTTP client and real signatures. |
| **Rule-based suggestions** when no AI key is set | Same reason. The UI states that no AI was used. | It repeats the report's own findings and adds no insight. |
| **PageSpeed skipped** without a key | We leave it out of the score rather than show invented numbers. | No Core Web Vitals until a free key is added. |
| **Email printed to the console** without `SMTP_URL` | Allowed by the brief. | On a live demo the reset link is only in the server log. |

## The three hardest trade-offs

**1. What happens on a downgrade.** A Business user with 40 websites who moves to Free keeps all 40, but
only the one added first stays active. The other 39 are paused with the reason `plan_limit`. We never delete
data because of a billing event, which may be a mistake or a failed card. Upgrading resumes those 39,
but not websites the user paused personally. The chosen schedule is stored untouched and the plan's
minimum is applied when it is used, so "every 15 minutes" returns after an upgrade. To choose a
different survivor, the user pauses one and resumes another. Downgrades to Free take effect at the
period end by default, or at once if the user asks.

**2. Trusting webhooks versus asking the gateway.** Stripe does not promise event order. If we applied
each event's payload, a late "past due" could overwrite a newer "active". So for Stripe an event only
says *which* subscription changed, and we fetch its current state. This costs one API call per event
and removes a whole class of bugs.

**3. When the AI step fails.** The audit is useful without the AI, and crawling a site again because a
free model was busy would be rude. So a run has two phases, each with its own retries. The report is
saved first; an AI failure retries only the AI. If that fails for good, the run still counts as
successful and the page explains the missing suggestions.

## How the critical parts work

### Idempotent runs

- Each run has a unique `runKey` of website id plus schedule slot. Two schedulers, or one that crashed
  halfway, produce the same key and the database rejects the second insert.
- A partial unique index allows one open run per website.
- A worker claims a run with one atomic update that sets a random lock token and a 3-minute lease. If
  the worker dies, the lease expires and another worker continues **the same document**.
- Every later write must match the lock token, so a slow worker that lost its lease cannot overwrite
  the result.
- Transient errors (timeouts, 5xx, rate limits) retry after about 30s, 60s and 120s with jitter, honouring
  `Retry-After`. The audit gets 3 attempts, the AI step 4. Permanent errors (domain gone, blocked by
  robots.txt) fail at once with a reason.
- Slots missed while the server slept collapse into one run.
- Business runs are claimed first. One of the three worker lanes ignores priority, so other plans
  cannot starve.

One side effect is not exactly-once: a crash in the instant after a result is saved can lose the alert
email. It can never send it twice.

### Token rotation

- Access token: 15-minute JWT. Refresh token: 30 days, random, stored only as a SHA-256 hash. Both are
  httpOnly cookies.
- Each refresh marks the old token as used and issues a new one in the same *family* (one login).
- A used token that returns after more than 10 seconds is treated as stolen and the family is revoked.
  Within 10 seconds it is accepted, because two browser tabs often refresh together.
- Logout revokes the family. A password reset or a disabled account revokes all of them.
- The browser reaches the API through a Next.js rewrite, so cookies are first-party even though the
  hosts differ.

### Webhook sync

1. Verify the signature against the raw body.
2. Skip if the event id was already processed.
3. Turn it into a gateway-neutral *snapshot* and apply it with a conditional update that ignores
   anything older than the last applied state.
4. Adjust websites to the plan.
5. Only then store the event id. A crash earlier makes the gateway resend, and applying the same
   snapshot twice changes nothing.

After checkout the billing page also asks the gateway directly, so a slow webhook does not leave the
user waiting. A failed payment keeps the plan for 3 days, then Free limits apply until it is paid.

### Plan limits

All checks use one function, `effectivePlan(user)`. Creating or resuming a website takes a short
per-user lock, because two parallel requests could otherwise both see room for one more. "Run now"
follows the plan's shortest schedule too; without that it would bypass the limit. Known gap: deleting
and re-adding a website starts a fresh first audit.

## Scoring

Each check returns a value from 0 to 1. Page checks score the share of pages that pass, element checks
(alt text, labels) the share of elements, and measurements such as response time a straight line
between a good and a bad value. A category is the weighted average of its checks. Checks that do not
apply, such as alt text on a site without images, are left out instead of counted as passed.

**Overall = SEO 30% + speed 25% + accessibility 20% + content 15% + security and reliability 10%.**

An issue's severity is the check's weight times how badly it failed. All rules sit in one table in
`backend/src/services/audit/scoring.ts`.

The crawler reads the homepage and up to 5 internal pages, then samples up to 10 more links. It waits
at least 0.3 seconds between requests, respects `Crawl-delay` up to 5 seconds, and stops after 2 minutes.

## Scaling to 10,000 users

**First bottleneck: worker throughput.** An audit takes roughly 5 to 20 seconds, nearly all of it waiting on
the network, so one process with 3 lanes handles about 10 to 35 a minute. If 10,000 users average one hourly
website, that is about 170 a minute. A single Business user on a 15-minute schedule adds 4 an hour per website.

In order:

1. Run the worker as its own service (`RUN_WORKER=false` on the API) with more lanes and instances.
   Claiming is already safe across processes.
2. Spread start times. Schedules cluster at round moments; a small random offset flattens the peak.
3. Shrink history. At 170 runs a minute, reports of about 10 KB add over 2 GB a day. Keep full reports for
   recent runs and only scores for older ones. The free Atlas tier (512 MB) fills long before this.
4. AI rate limits come next. Free models will not serve this volume: skip the AI when a report has not
   changed, then pay for a model.
5. Move rate-limit counters from memory to Redis once there is more than one API instance. Move the
   queue to BullMQ only if polling MongoDB becomes measurable.
