import { Queue } from "bullmq";
import IORedis from "ioredis";
import { DispatchReminderInput } from "./reminder-engine";
import { withPlatformAdmin } from "./db";

const REDIS_URL = process.env.REDIS_URL || "redis://127.0.0.1:6380";

let sharedConnection: IORedis | null = null;
let remindersQueue: Queue<DispatchReminderInput> | null = null;
let deadLetterQueue: Queue<{ job: DispatchReminderInput; error: string }> | null = null;

export function getRedisConnection(): IORedis {
  if (!sharedConnection) {
    sharedConnection = new IORedis(REDIS_URL, {
      maxRetriesPerRequest: null,
    });
  }
  return sharedConnection;
}

export function getRemindersQueue(): Queue<DispatchReminderInput> {
  if (!remindersQueue) {
    remindersQueue = new Queue<DispatchReminderInput>("pillloop-reminders", {
      connection: getRedisConnection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 2000 },
        removeOnComplete: 1000,
        removeOnFail: 1000,
      },
    });
  }
  return remindersQueue;
}

export function getDeadLetterQueue(): Queue<{ job: DispatchReminderInput; error: string }> {
  if (!deadLetterQueue) {
    deadLetterQueue = new Queue("pillloop-dlq", {
      connection: getRedisConnection(),
      defaultJobOptions: { removeOnComplete: false },
    });
  }
  return deadLetterQueue;
}

export async function enqueueReminderJob(input: DispatchReminderInput, delayMs?: number) {
  const queue = getRemindersQueue();
  // BullMQ jobId deduplicates queued retries on top of DB idempotency_key
  const safeJobId = input.idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, "_");
  return queue.add(input.reminderType, input, {
    jobId: safeJobId,
    ...(delayMs && delayMs > 0 ? { delay: delayMs } : {}),
  });
}

export async function recordSchedulerHeartbeat(
  workerId: string,
  jobsDelta = 0,
  dlqDelta = 0
) {
  await withPlatformAdmin(async (client) => {
    await client.query(
      `INSERT INTO scheduler_heartbeats (worker_id, last_heartbeat_at, jobs_processed, dead_letter_count, status)
       VALUES ($1, NOW(), $2, $3, 'healthy')
       ON CONFLICT (worker_id) DO UPDATE SET
         last_heartbeat_at = NOW(),
         jobs_processed = scheduler_heartbeats.jobs_processed + EXCLUDED.jobs_processed,
         dead_letter_count = scheduler_heartbeats.dead_letter_count + EXCLUDED.dead_letter_count,
         status = 'healthy'`,
      [workerId, jobsDelta, dlqDelta]
    );
  });
}

export async function closeQueues() {
  if (remindersQueue) {
    await remindersQueue.close();
    remindersQueue = null;
  }
  if (deadLetterQueue) {
    await deadLetterQueue.close();
    deadLetterQueue = null;
  }
  if (sharedConnection) {
    await sharedConnection.quit();
    sharedConnection = null;
  }
}
