import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { runMigrations } from "../src/db/migrate";
import { seedDemoData, DEMO_TENANT_IN_ID } from "../src/db/seed";
import { closeAppPool, withTenant } from "../src/lib/db";
import { enrolPatient, deletePatientData } from "../src/lib/patients";
import { runDailyDoseSummaryForTenant } from "../src/lib/dose-engine";
import { processWhatsAppWebhook } from "../src/lib/webhooks";
import { validateTemplateGuardrails } from "../src/lib/guardrails";
import enPack from "../src/i18n/en.json";
import hiPack from "../src/i18n/hi.json";

beforeAll(async () => {
  await runMigrations();
  await seedDemoData();
});

afterAll(async () => {
  await closeAppPool();
});

describe("Milestone 4: Dose Reminders, Replies, Tasks Inbox, Caregiver & Call Button", () => {
  it("Sends capped 1/day morning dose summary and blocks evening reminder unless paid add-on enabled", async () => {
    const mobile = `+91900004${String(Math.floor(1000 + Math.random() * 8999))}`;
    const enrolled = await enrolPatient(DEMO_TENANT_IN_ID, null, {
      mobile,
      name: "Dose Cap Synthetic",
      language: "hi",
      preferVoiceNote: true,
      enrolledVia: "counter",
      marketingConsent: false,
      outboundCallConsent: false,
      caregiver: { name: "Family Caregiver", mobile: "+919000049999", language: "hi" },
      medicines: [{ name: "Telmisartan 40mg", quantity: 30, timesPerDay: 1 }],
    });

    await processWhatsAppWebhook({
      tenantId: DEMO_TENANT_IN_ID,
      eventType: "reply",
      fromMobile: mobile,
      buttonId: "yes",
    });

    const morning = await runDailyDoseSummaryForTenant(DEMO_TENANT_IN_ID, "morning", {
      todayIsoOverride: "2027-04-01",
      bypassQuietHours: true,
    });
    expect(morning.sent).toBeGreaterThanOrEqual(1);

    // Evening reminder is blocked by default unless tenant enables paid add-on
    const evening = await runDailyDoseSummaryForTenant(DEMO_TENANT_IN_ID, "evening", {
      todayIsoOverride: "2027-04-01",
      bypassQuietHours: true,
    });
    expect(evening.skipped).toBe("evening_addon_disabled");

    // Caregiver NEVER receives dose reminders (refill only)
    const cgDoseCount = await withTenant(DEMO_TENANT_IN_ID, async (client) => {
      const r = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM reminders
         WHERE patient_id = $1 AND reminder_type IN ('dose_morning', 'dose_evening') AND caregiver_id IS NOT NULL`,
        [enrolled.patient.id]
      );
      return r.rows[0].cnt;
    });
    expect(cgDoseCount).toBe(0);

    await deletePatientData(DEMO_TENANT_IN_ID, null, enrolled.patient.id);
  });

  it("Two consecutive Missed replies create missed_dose call task; Taken resets streak", async () => {
    const mobile = `+91900003${String(Math.floor(1000 + Math.random() * 8999))}`;
    const enrolled = await enrolPatient(DEMO_TENANT_IN_ID, null, {
      mobile,
      name: "Missed Streak Synthetic",
      language: "en",
      preferVoiceNote: false,
      enrolledVia: "counter",
      marketingConsent: false,
      outboundCallConsent: false,
      medicines: [{ name: "Thyroxine 50mcg", quantity: 30, timesPerDay: 1 }],
    });
    await processWhatsAppWebhook({
      tenantId: DEMO_TENANT_IN_ID,
      eventType: "reply",
      fromMobile: mobile,
      buttonId: "yes",
    });

    // 1st missed -> no task yet
    await processWhatsAppWebhook({
      tenantId: DEMO_TENANT_IN_ID,
      eventType: "reply",
      fromMobile: mobile,
      buttonId: "missed",
    });
    // 2nd consecutive missed -> creates missed_dose staff call task
    await processWhatsAppWebhook({
      tenantId: DEMO_TENANT_IN_ID,
      eventType: "reply",
      fromMobile: mobile,
      buttonId: "missed",
    });

    const missedTasks = await withTenant(DEMO_TENANT_IN_ID, async (client) => {
      const r = await client.query(
        "SELECT id, task_type FROM tasks WHERE patient_id = $1 AND task_type = 'missed_dose'",
        [enrolled.patient.id]
      );
      return r.rows;
    });
    expect(missedTasks.length).toBe(1);

    // Taken resets streak to 0
    await processWhatsAppWebhook({
      tenantId: DEMO_TENANT_IN_ID,
      eventType: "reply",
      fromMobile: mobile,
      buttonId: "taken",
    });
    const streak = await withTenant(DEMO_TENANT_IN_ID, async (client) => {
      const r = await client.query(
        "SELECT consecutive_missed FROM schedules WHERE patient_id = $1 LIMIT 1",
        [enrolled.patient.id]
      );
      return r.rows[0].consecutive_missed;
    });
    expect(streak).toBe(0);

    await deletePatientData(DEMO_TENANT_IN_ID, null, enrolled.patient.id);
  });

  it("Quality Gate 7: Help flow creates priority-1 staff task + safe auto-reply only; zero medical advice in EN/HI packs", async () => {
    const mobile = `+91900002${String(Math.floor(1000 + Math.random() * 8999))}`;
    const enrolled = await enrolPatient(DEMO_TENANT_IN_ID, null, {
      mobile,
      name: "Help Flow Synthetic",
      language: "en",
      preferVoiceNote: false,
      enrolledVia: "counter",
      marketingConsent: false,
      outboundCallConsent: false,
      medicines: [{ name: "Glimepiride 2mg", quantity: 30, timesPerDay: 1 }],
    });
    await processWhatsAppWebhook({
      tenantId: DEMO_TENANT_IN_ID,
      eventType: "reply",
      fromMobile: mobile,
      buttonId: "yes",
    });

    await processWhatsAppWebhook({
      tenantId: DEMO_TENANT_IN_ID,
      eventType: "reply",
      fromMobile: mobile,
      buttonId: "help",
    });

    const check = await withTenant(DEMO_TENANT_IN_ID, async (client) => {
      const task = await client.query(
        "SELECT priority, task_type FROM tasks WHERE patient_id = $1 AND task_type = 'help'",
        [enrolled.patient.id]
      );
      const reply = await client.query(
        "SELECT rendered_body FROM reminders WHERE patient_id = $1 AND reminder_type = 'help_auto_reply'",
        [enrolled.patient.id]
      );
      return { task: task.rows[0], reply: reply.rows[0] };
    });

    expect(check.task.priority).toBe(1);
    expect(check.reply.rendered_body).toContain("cannot provide medical advice");

    // Verify all EN + HI language pack strings pass medical-advice & utility guardrails
    for (const pack of [enPack, hiPack]) {
      for (const [key, val] of Object.entries(pack)) {
        if (typeof val === "object" && val && "body" in val) {
          const guard = validateTemplateGuardrails({
            category: "utility",
            body: String(val.body),
            buttons: "buttons" in val && val.buttons ? Object.values(val.buttons) : [],
          });
          expect(guard.passed, `Guardrail failed for ${pack.locale}.${key}: ${guard.violations.join(", ")}`).toBe(true);
        }
      }
    }

    await deletePatientData(DEMO_TENANT_IN_ID, null, enrolled.patient.id);
  });
});
