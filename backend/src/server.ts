import mongoose from 'mongoose';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { startWorker } from './jobs/worker.js';
import { connectDb } from './lib/db.js';
import { logger } from './lib/logger.js';
import { aiProvider } from './services/ai/index.js';

await connectDb();
const server = createApp().listen(env.PORT, () => {
  logger.info(
    { port: env.PORT, billing: env.billingProvider, ai: `${aiProvider.name}/${aiProvider.model}` },
    'API listening',
  );
});
const worker = env.RUN_WORKER ? startWorker() : null;

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  logger.info('Shutting down');
  server.close();
  await worker?.stop();
  await mongoose.disconnect();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
