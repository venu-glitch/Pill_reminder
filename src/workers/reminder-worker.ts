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
import { withPlatformAdmin, withTenant } from "../lib/db";
import { getWhatsAppProvider } from "../lib/whatsapp";

const WORKER_ID = process.env.WORKER_ID || "primary-scheduler";

async function flushQueuedConsentInvites(tenantId: string) {
  const queued = await withTenant(tenantId, async (client) => {
    const res = await client.query(
      `SELECT r.id, r.idempotency_key, r.rendered_body, r.rendered_buttons,
              p.mobile, t.waba_phone_number_id
       FROM reminders r
       JOIN patients p ON p.id = r.patient_id
       JOIN tenants t ON t.id = r.tenant_id
       WHERE r.reminder_type = 'consent_invite' AND r.status = 'queued'
       LIMIT 50`
    );
    return res.rows;
  });

  const provider = getWhatsAppProvider();
  for (const row of queued) {
    const buttons = Array.isArray(row.rendered_buttons)
      ? (row.rendered_buttons as string[]).map((title) => ({
          id: title.toLowerCase(),
          title,
        }))
      : [];
    const sendRes = await provider.sendMessage({
      tenantId,
      to: row.mobile,
      body: row.rendered_body,
      buttons,
      wabaPhoneNumberId: row.waba_phone_number_id,
      idempotencyKey: row.idempotency_key,
    });
    await withTenant(tenantId, async (client) => {
      await client.query(
        `UPDATE reminders
         SET status = $1, sent_at = CASE WHEN $1 = 'sent' THEN NOW() ELSE sent_at END,
             provider_message_id = $2, error_message = $3
         WHERE id = $4`,
        [
          sendRes.ok ? "sent" : "dead_letter",
          sendRes.providerMessageId ?? null,
          sendRes.ok ? null : sendRes.error || "Send failed",
          row.id,
        ]
      );
    });
  }
}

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
        await flushQueuedConsentInvites(t.id);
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
