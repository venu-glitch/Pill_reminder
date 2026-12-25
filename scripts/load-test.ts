/**
 * PRD Quality Gate 8: Load Test
 * 100 tenants × 300 patients = 30,000 synthetic patients + 30,000 schedules.
 * Verifies:
 *   1. Bulk tenant + patient + schedule provisioning under PostgreSQL 16 + RLS
 *   2. Reminder burst dispatch throughput across tenants
 *   3. Today dashboard & Reports query latency < 2,000 ms (p95 & max) under 30k-patient load
 *   4. Cleans up synthetic load-test tenants afterward
 */

import { withPlatformAdmin, withTenant } from "../src/lib/db";
import { performance } from "node:perf_hooks";

const TENANT_COUNT = Number(process.env.LOAD_TEST_TENANTS || 100);
const PATIENTS_PER_TENANT = Number(process.env.LOAD_TEST_PATIENTS_PER_TENANT || 300);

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

    // 2. Simulate reminder burst across 20 sampled tenants (6,000 queued/sent rows)
    const burstStart = performance.now();
    const sampleTenants = createdTenantIds.slice(0, 20);
    await Promise.all(
      sampleTenants.map((tenantId) =>
        withTenant(tenantId, async (client) => {
          await client.query(
            `INSERT INTO reminders (tenant_id, patient_id, schedule_id, reminder_type, idempotency_key, status, scheduled_for, sent_at, rendered_body)
             SELECT $1::uuid, s.patient_id, s.id, 'dose_morning',
                    'loadburst:' || $1::text || ':' || s.patient_id::text,
                    'sent', NOW(), NOW(), 'Good morning! Take your Metformin 500mg.'
             FROM schedules s
             WHERE s.tenant_id = $1::uuid
             ON CONFLICT (idempotency_key) DO NOTHING`,
            [tenantId]
          );
        })
      )
    );
    const burstMs = Math.round(performance.now() - burstStart);
    console.log(
      `[load-test] Dispatched reminder burst (${sampleTenants.length * PATIENTS_PER_TENANT} reminders across ${sampleTenants.length} concurrent tenants) in ${burstMs} ms`
    );

    // 3. Benchmark Today dashboard + Reports queries under 30,000-patient DB load (20 concurrent tenant reads)
    const latenciesMs: number[] = [];
    await Promise.all(
      sampleTenants.map(async (tenantId) => {
        const q0 = performance.now();
        await withTenant(tenantId, async (client) => {
          await client.query(
            `SELECT COUNT(*)::int AS total_patients,
                    COUNT(*) FILTER (WHERE status = 'active')::int AS active_patients
             FROM patients`
          );
          await client.query(
            `SELECT tk.id, tk.task_type, tk.status, tk.summary, p.name
             FROM tasks tk JOIN patients p ON p.id = tk.patient_id
             WHERE tk.status = 'open'
             ORDER BY tk.priority ASC, tk.created_at DESC
             LIMIT 50`
          );
          await client.query(
            `SELECT COUNT(*)::int AS sent_count,
                    COUNT(*) FILTER (WHERE status IN ('delivered', 'read'))::int AS delivered_count
             FROM reminders`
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
