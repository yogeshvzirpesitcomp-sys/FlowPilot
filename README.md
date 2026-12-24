# FlowPilot

A small subscription SaaS that audits live websites on a schedule and tells the owner what to update.
Sign up, pick a plan, add a website: a background worker crawls it, scores it, and an AI turns the
report into suggestions.

| | |
|---|---|
| **Frontend** | Next.js (App Router), React, Tailwind, TanStack Query |
| **Backend** | Node.js, Express, Mongoose, TypeScript |
| **Jobs** | MongoDB-backed queue and scheduler, no Redis needed |
| **Billing** | Stripe test mode, or a built-in mock gateway with signed webhooks |
| **AI** | OpenRouter, Gemini, Groq or Ollama; rule-based fallback without a key |

Read [DECISIONS.md](DECISIONS.md) for the reasoning and [SECURITY.md](SECURITY.md) for security.

## Run it locally

You need Node.js 22.12 or newer. No database, API key or account is required.

```bash
npm install
npm run dev
```

The first start downloads a MongoDB binary (about 90 MB) and keeps its data in `backend/.data`.
In a second terminal, create the test accounts:

```bash
npm run seed
```

Open <http://localhost:3000>.

| Account | Email | Password (local default) |
|---|---|---|
| User | `demo@flowpilot.dev` | `demo-local-123` |
| Admin | `admin@flowpilot.dev` | `admin-local-123` |

Password-reset emails are printed in the `npm run dev` terminal.

### Test payment details

- **Mock gateway (default):** choose one of the two test cards on the checkout page. The billing page
  can also simulate a paid renewal and a failed payment.
- **Stripe test mode:** card `4242 4242 4242 4242`, any future date, any CVC. To see a decline, use
  `4000 0000 0000 0002`.

## Optional services

Copy `backend/.env.example` to `backend/.env` and fill in what you want. Restart afterwards.

**Real AI (free).** Create a key at <https://openrouter.ai/keys>, then set `AI_API_KEY`. For another
provider also set `AI_PROVIDER` to `gemini`, `groq` or `ollama`. `AI_MODEL` overrides the default model.

**Stripe.** Set `STRIPE_SECRET_KEY` (`sk_test_...`). Products and prices are created on first use.
Then forward webhooks and copy the printed secret to `STRIPE_WEBHOOK_SECRET`:

```bash
stripe listen --forward-to localhost:4000/api/webhooks/billing
```

**Core Web Vitals.** Set `PAGESPEED_API_KEY` (free Google key).

**Real email.** Set `SMTP_URL`, for example from Mailtrap or Ethereal.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Database, API with worker, and frontend |
| `npm test` | Backend tests against a real temporary MongoDB |
| `npm run lint` / `npm run typecheck` | Both workspaces |
| `npm run build` | Production build of both |
| `npm run seed` | Creates the two accounts, or resets their passwords |

## Structure

```
backend/src
  routes/       HTTP only: validate input, call a service
  services/     business rules: auth, billing/, audit/, ai/, websites, entitlements
  jobs/         queue.ts (schedule, claim, process) and worker.ts (loops)
  models/       Mongoose schemas and indexes
frontend/src
  app/          routes; server components load the first data
  components/   interactive screens and shared UI
  lib/          API clients, types, formatting
```

## Deploy for free

1. **Database:** create a MongoDB Atlas M0 cluster and copy its connection string. Render's free plan
   has no fixed outgoing IP, so allow access from anywhere and use a strong database password.
2. **API:** on Render choose *New > Blueprint* and select this repository (`render.yaml`). Set
   `MONGODB_URI` and `FRONTEND_URL`. Leave Stripe and AI empty to use the mocks.
3. **Frontend:** import the repository in Vercel, set the root directory to `frontend` and
   `BACKEND_URL` to the Render URL. Set it before the first build: rewrites are fixed at build time.
4. **Accounts:** run the seed once from your machine, with your own passwords:

   ```bash
   MONGODB_URI="mongodb+srv://..." SEED_ADMIN_PASSWORD="..." SEED_DEMO_PASSWORD="..." npm run seed
   ```
5. **Stripe webhook (if used):** add the endpoint `https://<render-url>/api/webhooks/billing` with the events
   `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted`, `invoice.paid` and `invoice.payment_failed`.
6. **Keep it awake:** Render's free plan sleeps when idle, which also stops the schedule. Point a free
   uptime monitor at `https://<render-url>/api/health` every 10 minutes. Audits missed while asleep run
   once on wake-up.
