import mongoose from 'mongoose';
import { env } from './config/env.js';
import { connectDb } from './lib/db.js';
import { User } from './models/index.js';
import { hashPassword } from './services/auth.js';

/** Creates the admin and demo accounts. Re-running resets their passwords only. */
const accounts = [
  { name: 'Admin', email: env.SEED_ADMIN_EMAIL, password: env.SEED_ADMIN_PASSWORD, fallback: 'admin-local-123', role: 'admin' as const },
  { name: 'Demo User', email: env.SEED_DEMO_EMAIL, password: env.SEED_DEMO_PASSWORD, fallback: 'demo-local-123', role: 'user' as const },
];

await connectDb();
for (const { name, email, password, fallback, role } of accounts) {
  if (!password && env.isProd) throw new Error('Set SEED_ADMIN_PASSWORD and SEED_DEMO_PASSWORD in production');
  await User.updateOne(
    { email: email.toLowerCase() },
    { $set: { role, passwordHash: await hashPassword(password ?? fallback) }, $setOnInsert: { name } },
    { upsert: true, setDefaultsOnInsert: true },
  );
  console.log(`${role}: ${email} / ${password ? '(password from env)' : fallback}`);
}
await mongoose.disconnect();
