import { describe, it, expect, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { withTenant } from "@/lib/db";
import { SESSION_COOKIE_NAME, signSessionToken } from "@/lib/auth";
import { POST as createRxEnrol } from "@/app/api/prescriptions/enrol/route";
import { GET as getActivate, POST as postActivate } from "@/app/api/activate/[token]/route";
import { GET as getReports } from "@/app/api/reports/route";
import { dispatchReminder } from "@/lib/reminder-engine";
import { runDailyDoseSummaryForTenant } from "@/lib/dose-engine";
import { processWhatsAppWebhook } from "@/lib/webhooks";
import { DEMO_TENANT_CA_ID, DEMO_TENANT_AE_ID } from "@/db/seed";

async function makeOwnerCookie(tenantId: string, mobile: string) {
  const userId = await withTenant(tenantId, async (client) => {
    const r = await client.query("SELECT id FROM users WHERE mobile = $1 LIMIT 1", [mobile]);
    return r.rows[0]?.id as string;
  });
  const token = await signSessionToken({
    id: userId,
    tenantId,
    mobile,
    name: "Owner",
    role: "owner",
  });
  return `${SESSION_COOKIE_NAME}=${token}`;
}

describe("Revised Concept: Prescription-Triggered Medication Reminders Flow (Canada & UAE)", () => {
  const createdPatientIds: Array<{ tenantId: string; patientId: string }> = [];

  afterAll(async () => {
    for (const item of createdPatientIds) {
      await withTenant(item.tenantId, async (client) => {
        await client.query("DELETE FROM patients WHERE id = $1", [item.patientId]);
      });
    }
  });

  it("End-to-end: Billing event -> QR token -> QR open -> Canada SMS activation -> neutral lock-screen alert -> Remind later / Pause / Resume", async () => {
    const caCookie = await makeOwnerCookie(DEMO_TENANT_CA_ID, "+14165550001");

    // 1. Pharmacy bills a prescription -> generates short-lived QR & activation link
    const enrolRes = await createRxEnrol(
      new NextRequest("http://localhost:3000/api/prescriptions/enrol", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: caCookie },
        body: JSON.stringify({
          rxReference: `RX-CA-${Date.now()}`,
          source: "receipt_handoff",
          patientName: "Claire Tremblay",
          patientMobile: "+14165550142",
          medicines: [
            {
              name: "Metformin 500mg",
              prescribedDirections: "Take 1 tablet by mouth twice daily with meals",
              quantity: 60,
              timesPerDay: 2,
            },
          ],
        }),
      })
    );
    expect(enrolRes.status).toBe(201);
    const enrolJson = await enrolRes.json();
    expect(enrolJson.qrDataUrl).toContain("data:image/png;base64");
    const token: string = enrolJson.enrolment.token;

    // 2. Patient scans QR -> opens branded onboarding page (tracks qr_opened)
    const getRes = await getActivate(
      new NextRequest(`http://localhost:3000/api/activate/${token}`),
      { params: Promise.resolve({ token }) }
    );
    expect(getRes.status).toBe(200);
    const getJson = await getRes.json();
    expect(getJson.pharmacy.whatsappPolicyApproved).toBe(false);
    expect(getJson.enrolment.status).toBe("qr_opened");
    expect(getJson.enrolment.hasMissingDirections).toBe(false);

    // 3. Attempting WhatsApp activation on Canada tenant (policy pending) is blocked with 422
    const blockedWaRes = await postActivate(
      new NextRequest(`http://localhost:3000/api/activate/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "confirm_and_activate",
          patientName: "Claire Tremblay",
          patientMobile: "+14165550142",
          preferredChannel: "whatsapp",
          confirmedTimes: ["08:00", "20:00"],
          consentAccepted: true,
        }),
      }),
      { params: Promise.resolve({ token }) }
    );
    expect(blockedWaRes.status).toBe(422);

    // 4. Patient activates via approved SMS channel with lock-screen privacy ON (default)
    const actRes = await postActivate(
      new NextRequest(`http://localhost:3000/api/activate/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "confirm_and_activate",
          patientName: "Claire Tremblay",
          patientMobile: "+14165550142",
          preferredChannel: "sms",
          confirmedTimes: ["08:00", "20:00"],
          hideMedicineNameInAlerts: true,
          refillPromptsEnabled: false,
          consentAccepted: true,
        }),
      }),
      { params: Promise.resolve({ token }) }
    );
    expect(actRes.status).toBe(201);
    const actJson = await actRes.json();
    const patientId: string = actJson.patient.id;
    createdPatientIds.push({ tenantId: DEMO_TENANT_CA_ID, patientId });
    expect(actJson.channel).toBe("sms");
    expect(actJson.hideMedicineName).toBe(true);

    // 5. Daily dose summary sends NEUTRAL lock-screen reminder (no medicine name exposed) over SMS
    const doseStats = await runDailyDoseSummaryForTenant(DEMO_TENANT_CA_ID, "morning", {
      bypassQuietHours: true,
    });
    expect(doseStats.sent).toBeGreaterThanOrEqual(1);

    // Evening confirmed time (20:00) also sends even without tenant evening_reminder_addon
    const eveningStats = await runDailyDoseSummaryForTenant(DEMO_TENANT_CA_ID, "evening", {
      bypassQuietHours: true,
    });
    expect(eveningStats.sent).toBeGreaterThanOrEqual(1);

    const sentReminder = await withTenant(DEMO_TENANT_CA_ID, async (client) => {
      const r = await client.query(
        `SELECT channel, rendered_body FROM reminders WHERE patient_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [patientId]
      );
      return r.rows[0];
    });
    expect(sentReminder.channel).toBe("sms");
    expect(sentReminder.rendered_body).not.toContain("Metformin");
    expect(sentReminder.rendered_body).toContain("medication reminder scheduled for now");

    // 6. Channel fallback: direct dispatchReminder asking for WhatsApp on unapproved Canada tenant falls back to SMS
    const fallbackRes = await dispatchReminder({
      tenantId: DEMO_TENANT_CA_ID,
      patientId,
      channel: "whatsapp",
      reminderType: "dose_snooze",
      idempotencyKey: `fallback-sms:${Date.now()}`,
      body: "Hello from Maple Leaf Pharmacy. You have a medication reminder scheduled for now.",
      bypassQuietHours: true,
    });
    expect(fallbackRes.status).toBe("sent");
    expect(fallbackRes.channel).toBe("sms");

    // 7. Self-reported patient responses: Remind me later, Pause, Resume
    const snooze = await processWhatsAppWebhook({
      tenantId: DEMO_TENANT_CA_ID,
      eventType: "reply",
      fromMobile: "+14165550142",
      text: "Remind me later",
    });
    expect((snooze as { action?: string }).action).toBe("remind_later");

    const paused = await processWhatsAppWebhook({
      tenantId: DEMO_TENANT_CA_ID,
      eventType: "reply",
      fromMobile: "+14165550142",
      text: "Pause",
    });
    expect((paused as { action?: string }).action).toBe("pause");

    const statusAfterPause = await withTenant(DEMO_TENANT_CA_ID, async (client) => {
      const r = await client.query("SELECT status FROM patients WHERE id = $1", [patientId]);
      return r.rows[0].status;
    });
    expect(statusAfterPause).toBe("paused");

    const resumed = await processWhatsAppWebhook({
      tenantId: DEMO_TENANT_CA_ID,
      eventType: "reply",
      fromMobile: "+14165550142",
      text: "Resume",
    });
    expect((resumed as { action?: string }).action).toBe("resume");

    // 8. Partner funnel reporting reflects invitation, QR open, and activation
    const repRes = await getReports(
      new NextRequest("http://localhost:3000/api/reports", { headers: { cookie: caCookie } })
    );
    expect(repRes.status).toBe(200);
    const repJson = await repRes.json();
    expect(repJson.rxFunnel.invitations_total).toBeGreaterThanOrEqual(1);
    expect(repJson.rxFunnel.qr_opens_total).toBeGreaterThanOrEqual(1);
    expect(repJson.rxFunnel.activations_total).toBeGreaterThanOrEqual(1);
  });

  it("Medication Safety Rule: Missing directions block activation (422) and refer back to pharmacy without guessing", async () => {
    const aeCookie = await makeOwnerCookie(DEMO_TENANT_AE_ID, "+971500000001");

    const enrolRes = await createRxEnrol(
      new NextRequest("http://localhost:3000/api/prescriptions/enrol", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: aeCookie },
        body: JSON.stringify({
          rxReference: `RX-AE-MISSING-${Date.now()}`,
          source: "qr_manual",
          patientName: "Omar Al Mansoori",
          patientMobile: "+971500099988",
          medicines: [
            {
              name: "Atorvastatin 20mg",
              prescribedDirections: "",
            },
          ],
        }),
      })
    );
    expect(enrolRes.status).toBe(201);
    const { enrolment } = await enrolRes.json();

    // Attempting to activate with missing directions MUST fail with 422 (never guess!)
    const actRes = await postActivate(
      new NextRequest(`http://localhost:3000/api/activate/${enrolment.token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "confirm_and_activate",
          patientName: "Omar Al Mansoori",
          patientMobile: "+971500099988",
          preferredChannel: "whatsapp",
          confirmedTimes: ["08:00"],
          consentAccepted: true,
        }),
      }),
      { params: Promise.resolve({ token: enrolment.token }) }
    );
    expect(actRes.status).toBe(422);

    // Patient refers unclear directions back to pharmacy -> creates staff task
    const refRes = await postActivate(
      new NextRequest(`http://localhost:3000/api/activate/${enrolment.token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "refer_to_pharmacy",
          patientName: "Omar Al Mansoori",
          patientMobile: "+971500099988",
          reason: "Directions missing from printed receipt",
        }),
      }),
      { params: Promise.resolve({ token: enrolment.token }) }
    );
    expect(refRes.status).toBe(200);
    const refJson = await refRes.json();
    expect(refJson.status).toBe("referred_to_pharmacy");

    const taskCheck = await withTenant(DEMO_TENANT_AE_ID, async (client) => {
      const p = await client.query("SELECT id FROM patients WHERE mobile = '+971500099988'");
      if (p.rows[0]) {
        createdPatientIds.push({ tenantId: DEMO_TENANT_AE_ID, patientId: p.rows[0].id });
      }
      const t = await client.query(
        `SELECT task_type, status FROM tasks WHERE task_type = 'unclear_directions' ORDER BY created_at DESC LIMIT 1`
      );
      return t.rows[0];
    });
    expect(taskCheck.task_type).toBe("unclear_directions");
    expect(taskCheck.status).toBe("open");
  });
});
