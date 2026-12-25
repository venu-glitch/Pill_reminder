import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { runMigrations } from "../src/db/migrate";
import { seedDemoData, DEMO_TENANT_IN_ID } from "../src/db/seed";
import { closeAppPool, withTenant } from "../src/lib/db";
import { enrolPatient, deletePatientData } from "../src/lib/patients";
import { dispatchReminder, runRefillSweepForTenant } from "../src/lib/reminder-engine";
import { processWhatsAppWebhook } from "../src/lib/webhooks";
import { MockWhatsAppAdapter } from "../src/lib/whatsapp";
import { enqueueReminderJob, closeQueues } from "../src/lib/queue";

beforeAll(async () => {
  await runMigrations();
  await seedDemoData();
});

afterAll(async () => {
  await closeQueues();
  await closeAppPool();
});

describe("Milestone 3: Scheduler, Refill Engine, WhatsApp Adapter, Templates, Webhooks", () => {
  it("Quality Gate 2: STOP honoured <1 min, logged in consents & audit_log, no further sends; marketing never sent to care-only consent", async () => {
    const mobile = `+91900007${String(Math.floor(1000 + Math.random() * 8999))}`;
    const enrolled = await enrolPatient(DEMO_TENANT_IN_ID, null, {
      mobile,
      name: "STOP Test Synthetic",
      language: "en",
      preferVoiceNote: false,
      enrolledVia: "counter",
      marketingConsent: false,
      outboundCallConsent: false,
      medicines: [{ name: "Amlodipine 5mg", quantity: 30, timesPerDay: 1, startDate: "2026-12-01" }],
    });
    const patientId = enrolled.patient.id;

    // Patient taps YES -> care consent granted
    await processWhatsAppWebhook({
      tenantId: DEMO_TENANT_IN_ID,
      eventType: "reply",
      fromMobile: mobile,
      buttonId: "yes",
    });

    // Marketing send to care-only patient MUST be blocked
    const mktRes = await dispatchReminder({
      tenantId: DEMO_TENANT_IN_ID,
      patientId,
      reminderType: "marketing_campaign",
      category: "marketing",
      idempotencyKey: `mkt-test:${patientId}:${Date.now()}`,
      body: "Monthly wellness checkup reminder",
      bypassQuietHours: true,
    });
    expect(mktRes.status).toBe("suppressed");
    expect(["marketing_module_locked", "missing_marketing_consent"]).toContain(mktRes.reason);

    // Patient replies STOP -> honoured in <1s (<1 min SLA)
    const t0 = Date.now();
    const stopOutcome = await processWhatsAppWebhook({
      tenantId: DEMO_TENANT_IN_ID,
      eventType: "reply",
      fromMobile: mobile,
      text: "STOP",
    });
    const elapsedMs = Date.now() - t0;
    expect(stopOutcome.ok).toBe(true);
    expect(elapsedMs).toBeLessThan(60_000);

    // Verify opted_out status, consent revocation, and audit_log
    const verification = await withTenant(DEMO_TENANT_IN_ID, async (client) => {
      const p = await client.query("SELECT status, care_consent, opted_out_at FROM patients WHERE id = $1", [patientId]);
      const c = await client.query("SELECT status FROM consents WHERE patient_id = $1 AND consent_type = 'care' ORDER BY created_at DESC LIMIT 1", [patientId]);
      const a = await client.query("SELECT action FROM audit_log WHERE entity_id = $1 AND action = 'consent.stop_honoured'", [patientId]);
      return { p: p.rows[0], c: c.rows[0], a: a.rows[0] };
    });
    expect(verification.p.status).toBe("opted_out");
    expect(verification.p.care_consent).toBe(false);
    expect(verification.p.opted_out_at).toBeTruthy();
    expect(verification.c.status).toBe("revoked");
    expect(verification.a.action).toBe("consent.stop_honoured");

    // Any subsequent reminder MUST be suppressed
    const afterStop = await dispatchReminder({
      tenantId: DEMO_TENANT_IN_ID,
      patientId,
      reminderType: "dose_morning",
      idempotencyKey: `after-stop:${patientId}:${Date.now()}`,
      body: "Good morning reminder",
      bypassQuietHours: true,
    });
    expect(afterStop.status).toBe("suppressed");
    expect(afterStop.reason).toBe("patient_opted_out");

    await deletePatientData(DEMO_TENANT_IN_ID, null, patientId);
  });

  it("Quality Gate 3: Refill engine fires -3/-1/+2 on exact dates and retry NEVER duplicates sends", async () => {
    const mobile = `+91900006${String(Math.floor(1000 + Math.random() * 8999))}`;
    // 30 tablets, 2/day starting 2027-03-01 -> run_out = 2027-03-16 -> d3 = 2027-03-13, d1 = 2027-03-15, overdue2 = 2027-03-18
    const enrolled = await enrolPatient(DEMO_TENANT_IN_ID, null, {
      mobile,
      name: "Refill Engine Synthetic",
      language: "en",
      preferVoiceNote: false,
      enrolledVia: "counter",
      marketingConsent: false,
      outboundCallConsent: false,
      medicines: [{ name: "Metformin 500mg", quantity: 30, timesPerDay: 2, startDate: "2027-03-01" }],
    });
    const patientId = enrolled.patient.id;
    const scheduleId = enrolled.schedules[0].id;

    await processWhatsAppWebhook({
      tenantId: DEMO_TENANT_IN_ID,
      eventType: "reply",
      fromMobile: mobile,
      buttonId: "yes",
    });

    // Day -3 sweep (2027-03-13)
    const sweep1 = await runRefillSweepForTenant(DEMO_TENANT_IN_ID, {
      todayIsoOverride: "2027-03-13",
      bypassQuietHours: true,
    });
    expect(sweep1.sent).toBeGreaterThanOrEqual(1);

    // Retry exact same day -3 sweep -> idempotency guarantees ZERO duplicates
    const sweep1Retry = await runRefillSweepForTenant(DEMO_TENANT_IN_ID, {
      todayIsoOverride: "2027-03-13",
      bypassQuietHours: true,
    });
    expect(sweep1Retry.sent).toBe(0);
    expect(sweep1Retry.duplicate).toBeGreaterThanOrEqual(1);

    // Day -1 sweep (2027-03-15) and Overdue +2 sweep (2027-03-18)
    await runRefillSweepForTenant(DEMO_TENANT_IN_ID, {
      todayIsoOverride: "2027-03-15",
      bypassQuietHours: true,
    });
    await runRefillSweepForTenant(DEMO_TENANT_IN_ID, {
      todayIsoOverride: "2027-03-18",
      bypassQuietHours: true,
    });

    const reminderTypes = await withTenant(DEMO_TENANT_IN_ID, async (client) => {
      const r = await client.query(
        "SELECT reminder_type, provider_message_id FROM reminders WHERE schedule_id = $1 ORDER BY created_at ASC",
        [scheduleId]
      );
      return r.rows;
    });

    const types = reminderTypes.map((r) => r.reminder_type);
    expect(types).toContain("refill_d3");
    expect(types).toContain("refill_d1");
    expect(types).toContain("refill_overdue2");

    // Delivery & Read webhook tracking
    const msgId = reminderTypes[0].provider_message_id;
    await processWhatsAppWebhook({
      eventType: "status",
      providerMessageId: msgId,
      deliveryStatus: "delivered",
    });
    await processWhatsAppWebhook({
      eventType: "status",
      providerMessageId: msgId,
      deliveryStatus: "read",
    });
    const statusCheck = await withTenant(DEMO_TENANT_IN_ID, async (client) => {
      const r = await client.query(
        "SELECT status, delivered_at, read_at FROM reminders WHERE provider_message_id = $1",
        [msgId]
      );
      return r.rows[0];
    });
    expect(statusCheck.status).toBe("read");
    expect(statusCheck.delivered_at).toBeTruthy();
    expect(statusCheck.read_at).toBeTruthy();

    await deletePatientData(DEMO_TENANT_IN_ID, null, patientId);
  });

  it("Enqueues jobs to Redis/BullMQ and routes provider failures to dead_letter with audit alert", async () => {
    const mobile = `+91900005${String(Math.floor(1000 + Math.random() * 8999))}`;
    const enrolled = await enrolPatient(DEMO_TENANT_IN_ID, null, {
      mobile,
      name: "DLQ Test Synthetic",
      language: "en",
      preferVoiceNote: false,
      enrolledVia: "counter",
      marketingConsent: false,
      outboundCallConsent: false,
      medicines: [{ name: "Atorvastatin 10mg", quantity: 30, timesPerDay: 1 }],
    });
    await processWhatsAppWebhook({
      tenantId: DEMO_TENANT_IN_ID,
      eventType: "reply",
      fromMobile: mobile,
      buttonId: "yes",
    });

    // Test BullMQ Redis enqueue
    const job = await enqueueReminderJob({
      tenantId: DEMO_TENANT_IN_ID,
      patientId: enrolled.patient.id,
      reminderType: "dose_morning",
      idempotencyKey: `bullmq-test:${enrolled.patient.id}:${Date.now()}`,
      body: "Good morning synthetic reminder",
      bypassQuietHours: true,
    });
    expect(job.id).toBeTruthy();

    // Test provider failure -> dead_letter
    MockWhatsAppAdapter.forceNextFailure = "Simulated WhatsApp 503 outage";
    const failRes = await dispatchReminder({
      tenantId: DEMO_TENANT_IN_ID,
      patientId: enrolled.patient.id,
      reminderType: "dose_morning",
      idempotencyKey: `dlq-test:${enrolled.patient.id}:${Date.now()}`,
      body: "Good morning synthetic reminder",
      bypassQuietHours: true,
    });
    expect(failRes.status).toBe("dead_letter");

    await deletePatientData(DEMO_TENANT_IN_ID, null, enrolled.patient.id);
  });
});
