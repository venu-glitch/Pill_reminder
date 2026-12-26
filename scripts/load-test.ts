/**
 * PRD Quality Gate 8: Load Test
 * 100 tenants × 300 patients = 30,000 synthetic patients + 30,000 schedules.
 * Verifies:
 *   1. Bulk tenant + patient + schedule provisioning under PostgreSQL 16 + RLS
 *   2. Reminder burst dispatch throughput across tenants
 *   3. Today dashboard & Reports query latency < 2,000 ms (p95 & max) under 30k-patient load
 *   4. Cleans up synthetic load-test tenants afterward
 */

// Never dispatch synthetic load-test traffic to a live WhatsApp provider
process.env.WHATSAPP_PROVIDER = "mock";

import { withPlatformAdmin, withTenant } from "../src/lib/db";
import { dispatchReminder } from "../src/lib/reminder-engine";
import { performance } from "node:perf_hooks";

const TENANT_COUNT = Number(process.env.LOAD_TEST_TENANTS || 100);
const PATIENTS_PER_TENANT = Number(process.env.LOAD_TEST_PATIENTS_PER_TENANT || 300);
const DISPATCH_SAMPLE_PER_TENANT = Number(process.env.LOAD_TEST_DISPATCH_SAMPLE || 10);

async function runLoadTest() {
  console.log(
    `[load-test] Starting PRD Gate 8: ${TENANT_COUNT} tenants × ${PATIENTS_PER_TENANT} patients = ${TENANT_COUNT * PATIENTS_PER_TENANT} patients`
  );
  const tStart = performance.now();
  const createdTenantIds: string[] = [];

  try {
    // 1. Seed 100 synthetic load-test tenants + 300 patients + 300 schedules each
    await withPlatformAdmin(async (client) => {
      for (let t = 0; t < TENANT_COUNT; t++) {
        const slug = `loadtest-t-${t}-${Date.now()}`;
        const tRes = await client.query(
          `INSERT INTO tenants (slug, name, country_code, timezone, currency, phone, whatsapp_number, is_demo)
           VALUES ($1, $2, 'IN', 'Asia/Kolkata', 'INR', $3, $3, TRUE)
           RETURNING id`,
          [slug, `LoadTest Pharmacy ${t + 1}`, `+9188000${String(t).padStart(5, "0")}`]
        );
        const tenantId = tRes.rows[0].id as string;
        createdTenantIds.push(tenantId);

        // Bulk insert 300 patients + 300 schedules in 2 set-based SQL statements per tenant
        await client.query(
          `INSERT INTO patients (tenant_id, mobile, name, language, status, care_consent, enrolled_via)
           SELECT $1,
                  '+917' || LPAD(($2 * 1000 + g)::text, 9, '0'),
                  'Synthetic Patient ' || g,
                  CASE WHEN g % 2 = 0 THEN 'en' ELSE 'hi' END,
                  'active',
                  TRUE,
                  'counter'
           FROM generate_series(1, $3) AS g`,
          [tenantId, t + 1, PATIENTS_PER_TENANT]
        );

        await client.query(
          `INSERT INTO schedules (tenant_id, patient_id, medicine_name, quantity, times_per_day, start_date, run_out_date, status)
           SELECT $1, p.id, 'Metformin 500mg', 30, 2, CURRENT_DATE, CURRENT_DATE + 15, 'active'
           FROM patients p
           WHERE p.tenant_id = $1`,
          [tenantId]
        );
      }
    });

    const seedMs = Math.round(performance.now() - tStart);
    console.log(
      `[load-test] Seeded ${TENANT_COUNT} tenants × ${PATIENTS_PER_TENANT} patients (${TENANT_COUNT * PATIENTS_PER_TENANT} total) in ${seedMs} ms`
    );

    // 2. Dispatch real reminders via dispatchReminder (consent, guardrails, cost cap, idempotency, provider)
    //    and seed open/done tasks across 20 sampled tenants so Today & Reports queries hit realistic data.
    const burstStart = performance.now();
    const sampleTenants = createdTenantIds.slice(0, 20);
    let dispatchedCount = 0;

    await Promise.all(
      sampleTenants.map(async (tenantId) => {
        const sampleRows = await withTenant(tenantId, async (client) => {
          // Disable quiet hours on synthetic tenant so real dispatchReminder sends regardless of wall-clock hour
          await client.query(
            `UPDATE tenants SET quiet_hours_enabled = FALSE WHERE id = $1`,
            [tenantId]
          );

          // Seed 25 realistic tasks (open refills, help, missed_dose, and completed refills) per sampled tenant
          await client.query(
            `INSERT INTO tasks (tenant_id, patient_id, schedule_id, task_type, priority, status, summary, recovered_value_minor)
             SELECT $1::uuid, s.patient_id, s.id,
                    CASE WHEN rn % 3 = 0 THEN 'help' WHEN rn % 3 = 1 THEN 'refill' ELSE 'missed_dose' END,
                    CASE WHEN rn % 3 = 0 THEN 1 ELSE 2 END,
                    CASE WHEN rn <= 15 THEN 'open' ELSE 'done' END,
                    'Synthetic load-test task #' || rn,
                    CASE WHEN rn > 15 THEN 45000 ELSE 0 END
             FROM (
               SELECT id, patient_id, ROW_NUMBER() OVER () AS rn
               FROM schedules
               WHERE tenant_id = $1::uuid
               LIMIT 25
             ) s`,
            [tenantId]
          );

          const res = await client.query(
            `SELECT s.id AS schedule_id, s.patient_id, p.mobile, p.language
             FROM schedules s
             JOIN patients p ON p.id = s.patient_id
             WHERE s.tenant_id = $1::uuid
             LIMIT $2`,
            [tenantId, DISPATCH_SAMPLE_PER_TENANT]
          );
          return res.rows as Array<{
            schedule_id: string;
            patient_id: string;
            mobile: string;
            language: "en" | "hi";
          }>;
        });

        for (const row of sampleRows) {
          const outcome = await dispatchReminder({
            tenantId,
            patientId: row.patient_id,
            scheduleId: row.schedule_id,
            reminderType: "dose_morning",
            idempotencyKey: `loadtest:${tenantId}:${row.patient_id}`,
            toMobile: row.mobile,
            body: "Good morning! Time for your Metformin 500mg.",
            buttons: [
              { id: "taken", title: "Taken" },
              { id: "missed", title: "Missed" },
            ],
          });
          if (outcome.status === "sent") {
            dispatchedCount += 1;
          }
        }
      })
    );
    const burstMs = Math.round(performance.now() - burstStart);
    console.log(
      `[load-test] Dispatched ${dispatchedCount} reminders via dispatchReminder across ${sampleTenants.length} concurrent tenants in ${burstMs} ms`
    );
    if (dispatchedCount === 0) {
      throw new Error("Expected dispatchReminder to send at least 1 reminder during load test!");
    }

    // 3. Benchmark full Today dashboard (/api/tasks) + Reports (/api/reports) queries under 30,000-patient DB load
    const monthKey = new Date().toISOString().slice(0, 7);
    const latenciesMs: number[] = [];
    await Promise.all(
      sampleTenants.map(async (tenantId) => {
        const q0 = performance.now();
        await withTenant(tenantId, async (client) => {
          // Today inbox queries (matching src/app/api/tasks/route.ts)
          await client.query(
            `SELECT name, currency, phone, kill_switch_active, cost_auto_paused
             FROM tenants WHERE id = $1`,
            [tenantId]
          );
          await client.query(
            `SELECT tk.*, p.name AS patient_name, p.mobile AS patient_mobile, p.language AS patient_language,
                    p.outbound_call_consent, s.medicine_name, s.quantity, s.run_out_date
             FROM tasks tk
             JOIN patients p ON p.id = tk.patient_id
             LEFT JOIN schedules s ON s.id = tk.schedule_id
             WHERE tk.status = 'open'
             ORDER BY tk.priority ASC, tk.created_at DESC
             LIMIT 100`
          );
          await client.query(
            `SELECT
               COUNT(*) FILTER (WHERE status = 'open' AND task_type = 'refill')::int AS refills_due,
               COUNT(*) FILTER (WHERE status = 'open' AND task_type = 'help')::int AS help_requests,
               COUNT(*) FILTER (WHERE status = 'open' AND task_type = 'missed_dose')::int AS missed_doses,
               COALESCE(SUM(recovered_value_minor) FILTER (WHERE status = 'done' AND task_type = 'refill'), 0)::bigint AS revenue_recovered_minor
             FROM tasks`
          );

          // Owner Reports queries (matching src/app/api/reports/route.ts)
          await client.query(
            `SELECT
               COUNT(*)::int AS total_reminders,
               COUNT(*) FILTER (WHERE status IN ('sent', 'delivered', 'read'))::int AS sent_count,
               COUNT(*) FILTER (WHERE status IN ('delivered', 'read'))::int AS delivered_count,
               COUNT(*) FILTER (WHERE status = 'read')::int AS read_count,
               COUNT(*) FILTER (WHERE status IN ('failed', 'dead_letter'))::int AS failed_count,
               COUNT(*) FILTER (WHERE status = 'suppressed')::int AS suppressed_count,
               COUNT(*) FILTER (WHERE reminder_type IN ('refill_d3', 'refill_d1', 'refill_overdue2'))::int AS refill_reminders_sent
             FROM reminders`
          );
          await client.query(
            `SELECT
               COUNT(*)::int AS total_patients,
               COUNT(*) FILTER (WHERE status = 'active')::int AS active_patients,
               COUNT(*) FILTER (WHERE status = 'opted_out')::int AS opted_out_patients,
               COUNT(*) FILTER (WHERE care_consent = TRUE)::int AS care_consented,
               COUNT(*) FILTER (WHERE marketing_consent = TRUE)::int AS marketing_consented
             FROM patients`
          );
          await client.query(
            `SELECT
               COUNT(*) FILTER (WHERE action = 'taken')::int AS taken_count,
               COUNT(*) FILTER (WHERE action = 'missed')::int AS missed_count,
               COUNT(*) FILTER (WHERE action = 'refill')::int AS refill_requested_count,
               COUNT(*) FILTER (WHERE action = 'help')::int AS help_count,
               COUNT(*) FILTER (WHERE action = 'stop')::int AS stop_count
             FROM replies`
          );
          await client.query(
            `SELECT month_key, utility_count, marketing_count, total_cost_minor, cap_minor, auto_paused_at
             FROM message_costs
             WHERE month_key = $1`,
            [monthKey]
          );
          await client.query(
            `SELECT id, month_key, currency, plan_fee_minor, evening_addon_fee_minor,
                    message_passthrough_minor, utility_messages, marketing_messages,
                    total_minor, status, issued_at
             FROM invoices
             ORDER BY month_key DESC
             LIMIT 6`
          );
        });
        latenciesMs.push(performance.now() - q0);
      })
    );

    latenciesMs.sort((a, b) => a - b);
    const p50 = Math.round(latenciesMs[Math.floor(latenciesMs.length * 0.5)] ?? 0);
    const p95 = Math.round(latenciesMs[Math.floor(latenciesMs.length * 0.95)] ?? 0);
    const maxMs = Math.round(latenciesMs[latenciesMs.length - 1] ?? 0);

    console.log(
      `[load-test] Dashboard+Reports latency under 30k-patient load: p50=${p50}ms, p95=${p95}ms, max=${maxMs}ms (target <2000ms)`
    );

    if (p95 >= 2000) {
      throw new Error(`Dashboard p95 latency ${p95}ms exceeded 2000ms PRD gate!`);
    }
    console.log("[load-test] PASS: PRD Quality Gate 8 verified.");
  } finally {
    // 4. Clean up all synthetic load-test tenants (CASCADE removes patients/schedules/reminders)
    if (createdTenantIds.length > 0) {
      await withPlatformAdmin(async (client) => {
        await client.query("DELETE FROM tenants WHERE id = ANY($1::uuid[])", [
          createdTenantIds,
        ]);
      });
      console.log(`[load-test] Cleaned up ${createdTenantIds.length} synthetic load-test tenants.`);
    }
  }
}

runLoadTest()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[load-test] FAILED:", err);
    process.exit(1);
  });
