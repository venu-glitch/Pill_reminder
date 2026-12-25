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
import { runDailyDoseSummaryForTenant } from "../lib/dose-engine";
import { withPlatformAdmin, withTenant } from "../lib/db";
import { getWhatsAppProvider } from "../lib/whatsapp";
import { getCurrentHHMMInTimezone, isWithinQuietHours } from "../lib/schedule-math";

const WORKER_ID = process.env.WORKER_ID || "primary-scheduler";
const UTILITY_MSG_COST_MINOR = 15;

async function flushQueuedConsentInvites(tenantId: string) {
  const now = new Date();
  const monthKey = now.toISOString().slice(0, 7);

  const prep = await withTenant(tenantId, async (client) => {
    const tenantRes = await client.query(
      `SELECT id, timezone, quiet_hours_enabled, quiet_hours_start, quiet_hours_end,
              kill_switch_active, monthly_cost_cap_minor, waba_phone_number_id
       FROM tenants WHERE id = $1`,
      [tenantId]
    );
    const tenant = tenantRes.rows[0];
    if (!tenant || tenant.kill_switch_active) return { tenant: null, queued: [], currentCost: 0, costCap: 0 };

    if (tenant.quiet_hours_enabled) {
      const hhmm = getCurrentHHMMInTimezone(tenant.timezone, now);
      if (isWithinQuietHours(hhmm, tenant.quiet_hours_start, tenant.quiet_hours_end)) {
        return { tenant: null, queued: [], currentCost: 0, costCap: 0 };
      }
    }

    const costRes = await client.query(
      "SELECT total_cost_minor, cap_minor FROM message_costs WHERE tenant_id = $1 AND month_key = $2",
      [tenantId, monthKey]
    );
    const currentCost = costRes.rows[0]?.total_cost_minor ?? 0;
    const costCap = costRes.rows[0]?.cap_minor ?? tenant.monthly_cost_cap_minor;

    // Suppress any queued invites for opted-out/paused patients or kill-switched templates
    await client.query(
      `UPDATE reminders r
       SET status = 'suppressed', error_message = 'patient_not_active_or_template_disabled'
       FROM patients p
       WHERE r.patient_id = p.id
         AND r.reminder_type = 'consent_invite'
         AND r.status = 'queued'
         AND (
           p.status NOT IN ('active', 'pending_consent')
           OR EXISTS (
             SELECT 1 FROM templates tpl
             WHERE tpl.id = r.template_id AND tpl.kill_switch_active = TRUE
           )
         )`
    );

    const res = await client.query(
      `SELECT r.id, r.idempotency_key, r.rendered_body, r.rendered_buttons, p.mobile
       FROM reminders r
       JOIN patients p ON p.id = r.patient_id
       LEFT JOIN templates tpl ON tpl.id = r.template_id
       WHERE r.reminder_type = 'consent_invite'
         AND r.status = 'queued'
         AND p.status IN ('active', 'pending_consent')
         AND COALESCE(tpl.kill_switch_active, FALSE) = FALSE
       LIMIT 50`
    );
    return { tenant, queued: res.rows, currentCost, costCap };
  });

  if (!prep.tenant || prep.queued.length === 0) return;

  const provider = getWhatsAppProvider();
  let runningCost = prep.currentCost;

  for (const row of prep.queued) {
    if (runningCost + UTILITY_MSG_COST_MINOR > prep.costCap) {
      await withTenant(tenantId, async (client) => {
        await client.query(
          "UPDATE reminders SET status = 'suppressed', error_message = 'monthly_cost_cap_reached' WHERE id = $1",
          [row.id]
        );
      });
      continue;
    }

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
      wabaPhoneNumberId: prep.tenant.waba_phone_number_id,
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
      if (sendRes.ok) {
        await client.query(
          `INSERT INTO message_costs (tenant_id, month_key, utility_count, marketing_count, total_cost_minor, cap_minor)
           VALUES ($1, $2, 1, 0, $3, $4)
           ON CONFLICT (tenant_id, month_key) DO UPDATE SET
             utility_count = message_costs.utility_count + 1,
             total_cost_minor = message_costs.total_cost_minor + $3,
             updated_at = NOW()`,
          [tenantId, monthKey, UTILITY_MSG_COST_MINOR, prep.costCap]
        );
        runningCost += UTILITY_MSG_COST_MINOR;
      }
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
          `SELECT id, timezone, default_morning_time, default_evening_time, evening_reminder_addon
           FROM tenants WHERE kill_switch_active = FALSE`
        );
        return res.rows as Array<{
          id: string;
          timezone: string;
          default_morning_time: string;
          default_evening_time: string;
          evening_reminder_addon: boolean;
        }>;
      });
      const now = new Date();
      for (const t of tenants) {
        await flushQueuedConsentInvites(t.id);
        const hhmm = getCurrentHHMMInTimezone(t.timezone || "Asia/Kolkata", now);
        const morningTarget = t.default_morning_time || "08:00";
        const eveningTarget = t.default_evening_time || "20:00";
        if (hhmm >= morningTarget && hhmm < "12:00") {
          await runDailyDoseSummaryForTenant(t.id, "morning");
        }
        if (t.evening_reminder_addon && hhmm >= eveningTarget && hhmm < "22:00") {
          await runDailyDoseSummaryForTenant(t.id, "evening");
        }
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
