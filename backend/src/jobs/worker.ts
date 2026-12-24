import { setTimeout as sleep } from 'node:timers/promises';
import cron from 'node-cron';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import type { RunDoc } from '../models/index.js';
import { enforceExpiredGrace, mockGateway } from '../services/billing/index.js';
import { claimRun, processRun, releaseRun, scheduleDueWebsites } from './queue.js';

const IDLE_POLL_MS = 2_000;
const SHUTDOWN_WAIT_MS = 15_000;

/** One scheduler tick. Each step is idempotent, so overlapping instances are harmless. */
export async function tick() {
  for (const step of [
    async () => mockGateway?.processPeriodEnds(),
    async () => enforceExpiredGrace(),
    async () => scheduleDueWebsites(),
  ]) {
    try {
      await step();
    } catch (err) {
      logger.error({ err }, 'Scheduler step failed');
    }
  }
}

export function startWorker(concurrency = env.WORKER_CONCURRENCY) {
  const stopping = new AbortController();
  const active = new Set<RunDoc>();

  async function lane(index: number) {
    // With more than one lane, the first serves strictly by age.
    const fair = index === 0 && concurrency > 1;
    while (!stopping.signal.aborted) {
      let run: RunDoc | null = null;
      try {
        run = await claimRun({ fair });
        if (run) {
          active.add(run);
          await processRun(run);
          logger.info({ runId: run.id }, 'Run processed');
        }
      } catch (err) {
        // Never let one job stop the lane; the lease expires and the run is retried.
        logger.error({ err, runId: run?.id }, 'Worker lane error');
        run = null;
      } finally {
        if (run) active.delete(run);
      }
      if (!run) await sleep(IDLE_POLL_MS, undefined, { signal: stopping.signal }).catch(() => {});
    }
  }

  const schedule = cron.schedule('*/30 * * * * *', tick, { noOverlap: true });
  void tick();
  const lanes = Promise.all(Array.from({ length: concurrency }, (_, index) => lane(index)));
  logger.info({ concurrency }, 'Worker started');

  return {
    async stop() {
      await schedule.stop();
      stopping.abort();
      await Promise.race([lanes, sleep(SHUTDOWN_WAIT_MS, undefined, { ref: false })]);
      await Promise.all([...active].map((run) => releaseRun(run)));
    },
  };
}
