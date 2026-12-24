# Security

## Measures

**Accounts**
- Passwords are hashed with bcrypt (cost 12), 8 characters minimum, 72 bytes maximum.
- Tokens live in httpOnly, SameSite=Lax cookies (Secure in production), never in JavaScript.
- Refresh tokens rotate, are stored as hashes, and reuse ends the session.
- Reset tokens are random, stored as hashes, valid for 30 minutes and spent atomically. They travel in
  the URL fragment, so they do not reach server logs.
- Login and password reset do not reveal whether an email exists, in text or in timing.
- Accounts are loaded on every request, so disabling one takes effect immediately.

**Server-side requests (SSRF).** Users tell our server which URL to open, which is the biggest risk here.
- Only http and https on ports 80 and 443, without credentials.
- The address is checked inside the connection's own DNS lookup, so the approved IP is the one used
  (no DNS rebinding). Private, loopback, link-local, metadata and mapped IPv6 ranges are refused.
- Redirects are followed by hand and each hop is checked again.
- Time, size (3 MB) and redirect limits apply to every request.

**API**
- Input is validated with Zod, which also stops MongoDB operator injection.
- Every query for a website or run includes the owner's id. Someone else's id returns 404.
- Writes with a foreign `Origin` are refused (CSRF), on top of SameSite cookies.
- Rate limits per account on login and reset, and per IP overall.
- Helmet headers, a 50 KB body limit, and no internal details in error messages.

**Billing**
- Webhook signatures are verified on the raw body with a timestamp tolerance.
- Prices and plans come from the server. The client sends a plan name only.
- Live Stripe keys are refused at startup. Card data never touches this app.

**AI**
- The model receives the report, not HTML. Site text inside it is marked as data.
- Output must match a schema and is shown as plain text, so a hostile page can at worst cause odd wording.

**Secrets** come from the environment. Production refuses to start with missing or short ones.

## Known gaps

- An access token stays valid for up to 15 minutes after logout. Disabling an account or resetting the
  password closes this at once.
- Sign-up reveals whether an email is registered. Fixing that needs email verification.
- No email verification and no two-factor login.
- Rate limits are in memory: they reset on restart and are per instance.
- IP limits rely on `TRUST_PROXY` matching the number of proxies. Someone calling the API host directly
  can fake their IP; the per-account login limit still holds.
- The per-account login limit lets an attacker lock someone out of logging in for up to 15 minutes.
- No Content-Security-Policy on the frontend yet. Next.js needs per-request nonces for a strict one.
- Admin actions are not written to an audit log.
