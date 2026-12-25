import "dotenv/config";
import { Worker } from "bullmq";
import {
  getRedisConnection,
  getDeadLetterQueue,
  recordSchedulerHeartbeat,
} from "../lib/queue";
import {
  dispatchReminder,
  DispatchReminderInput,
  runRefillSweepForTenant,
} from "../lib/reminder-engine";
import { withPlatformAdmin } from "../lib/db";

const WORKER_ID = process.env.WORKER_ID || "primary-scheduler";

async function startWorker() {
  console.log(`[worker] starting ${WORKER_ID}...`);
  await recordSchedulerHeartbeat(WORKER_ID, 0, 0);

  const worker = new Worker<DispatchReminderInput>(
    "pillloop-reminders",
    async (job) => {
      const res = await dispatchReminder(job.data);
      if (res.status === "dead_letter") {
        throw new Error(res.reason || "WhatsApp provider send failed");
      }
      await recordSchedulerHeartbeat(WORKER_ID, res.status === "sent" ? 1 : 0, 0);
      return res;
    },
    {
      connection: getRedisConnection(),
      concurrency: 10,
    }
  );

  worker.on("failed", async (job, err) => {
    if (job && job.attemptsMade >= (job.opts.attempts || 3)) {
      await getDeadLetterQueue().add("dead-letter", {
        job: job.data,
        error: err.message,
      });
      await recordSchedulerHeartbeat(WORKER_ID, 0, 1);
      console.error(`[worker] moved job ${job.id} to DLQ: ${err.message}`);
    }
  });

  // Periodic heartbeat & tenant refill sweep every 5 minutes
  setInterval(async () => {
    try {
      const tenants = await withPlatformAdmin(async (client) => {
        const res = await client.query(
          "SELECT id FROM tenants WHERE kill_switch_active = FALSE"
        );
        return res.rows as Array<{ id: string }>;
      });
      for (const t of tenants) {
        await runRefillSweepForTenant(t.id);
      }
      await recordSchedulerHeartbeat(WORKER_ID, 0, 0);
    } catch (err) {
      console.error("[worker] periodic sweep error", err);
    }
  }, 5 * 60 * 1000);

  console.log(`[worker] ${WORKER_ID} ready and listening on pillloop-reminders`);
}

startWorker().catch((err) => {
  console.error("[worker] fatal error", err);
  process.exit(1);
});
