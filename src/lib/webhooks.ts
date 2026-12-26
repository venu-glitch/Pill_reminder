import { withPlatformAdmin, withTenant } from "./db";
import { recordAuditEvent } from "./audit";
import { normalizeMobile } from "./auth";
import { dispatchReminder } from "./reminder-engine";
import { enqueueReminderJob } from "./queue";
import { buildNeutralLockScreenReminder } from "./channels";
import { getLanguagePack, interpolate } from "@/i18n";

export interface IncomingWebhookPayload {
  tenantId?: string;
  tenantSlug?: string;
  wabaPhoneNumberId?: string;
  eventType: "reply" | "status";
  // For status events (delivered/read/failed)
  providerMessageId?: string;
  deliveryStatus?: "delivered" | "read" | "failed";
  errorMessage?: string;
  // For reply events
  fromMobile?: string;
  buttonId?: string;
  text?: string;
  reminderId?: string;
}

function classifyReplyAction(
  buttonId?: string,
  text?: string
):
  | "yes_consent"
  | "stop"
  | "start_qr"
  | "taken"
  | "missed"
  | "remind_later"
  | "pause"
  | "resume"
  | "help"
  | "refill"
  | "call_pharmacy"
  | "already_bought"
  | "unknown" {
  const raw = (buttonId || text || "").trim().toLowerCase();
  const hasNegation = /\b(?:don'?t|do\s+not|never|not)\s+stop\b/.test(raw);
  if (
    !hasNegation &&
    (raw === "stop" ||
      raw === "unsubscribe" ||
      raw === "बंद करें" ||
      raw === "बंद करें (stop)" ||
      /^please\s+stop[.!,\s]*$/i.test(raw) ||
      /^(?:please\s+)?stop(?:\s+(?:sending|me|my|these|all|whatsapp|reminders|messages|this))+[.!,\s]*$/i.test(raw) ||
      /^stop[.!,\s]*$/i.test(raw))
  ) {
    return "stop";
  }
  if (raw === "yes" || raw === "yes_consent" || raw === "हाँ") {
    return "yes_consent";
  }
  if (raw.startsWith("start")) {
    return "start_qr";
  }
  if (raw === "taken" || raw.includes("लिया")) return "taken";
  if (raw === "missed" || raw.includes("छूट")) return "missed";
  if (
    raw === "remind_later" ||
    raw === "snooze" ||
    raw.includes("remind me later") ||
    raw.includes("remind later") ||
    raw.includes("बाद में")
  ) {
    return "remind_later";
  }
  if (raw === "pause" || raw === "pause reminders") return "pause";
  if (raw === "resume" || raw === "resume reminders") return "resume";
  if (raw === "help" || raw.includes("need help") || raw.includes("मदद")) return "help";
  if (raw === "refill" || raw.includes("रिफिल")) return "refill";
  if (raw === "call_pharmacy" || raw.includes("call") || raw.includes("कॉल")) {
    return "call_pharmacy";
  }
  if (raw === "already_bought" || raw.includes("already") || raw.includes("ले ली")) {
    return "already_bought";
  }
  return "unknown";
}

export async function processWhatsAppWebhook(payload: IncomingWebhookPayload) {
  // 1. Handle delivery/read/failed status webhooks
  if (payload.eventType === "status" && payload.providerMessageId && payload.deliveryStatus) {
    return withPlatformAdmin(async (client) => {
      if (payload.deliveryStatus === "delivered") {
        await client.query(
          `UPDATE reminders SET status = 'delivered', delivered_at = COALESCE(delivered_at, NOW())
           WHERE provider_message_id = $1`,
          [payload.providerMessageId]
        );
      } else if (payload.deliveryStatus === "read") {
        await client.query(
          `UPDATE reminders SET status = 'read', read_at = COALESCE(read_at, NOW()), delivered_at = COALESCE(delivered_at, NOW())
           WHERE provider_message_id = $1`,
          [payload.providerMessageId]
        );
      } else if (payload.deliveryStatus === "failed") {
        await client.query(
          `UPDATE reminders SET status = 'failed', error_message = $2
           WHERE provider_message_id = $1`,
          [payload.providerMessageId, payload.errorMessage || "Delivery failed"]
        );
      }
      return { ok: true, eventType: "status", deliveryStatus: payload.deliveryStatus };
    });
  }

  // 2. Resolve tenant for incoming patient reply
  const action = classifyReplyAction(payload.buttonId, payload.text);
  const resolvedTenant = await withPlatformAdmin(async (client) => {
    if (payload.tenantId) {
      const r = await client.query("SELECT * FROM tenants WHERE id = $1", [payload.tenantId]);
      return r.rows[0] || null;
    }
    if (payload.wabaPhoneNumberId) {
      const r = await client.query(
        "SELECT * FROM tenants WHERE waba_phone_number_id = $1 LIMIT 1",
        [payload.wabaPhoneNumberId]
      );
      if (r.rows[0]) return r.rows[0];
    }
    const slugFromText = payload.text?.trim().split(/\s+/)[1];
    const slug = payload.tenantSlug || slugFromText;
    if (slug) {
      const r = await client.query("SELECT * FROM tenants WHERE slug = $1", [slug]);
      if (r.rows[0]) return r.rows[0];
    }
    if (payload.fromMobile) {
      const r = await client.query(
        `SELECT t.* FROM patients p JOIN tenants t ON t.id = p.tenant_id
         WHERE p.mobile = $1 ORDER BY p.updated_at DESC LIMIT 1`,
        [normalizeMobile(payload.fromMobile)]
      );
      return r.rows[0] || null;
    }
    return null;
  });

  if (!resolvedTenant || !payload.fromMobile) {
    return { ok: false, error: "Could not resolve tenant or sender mobile" };
  }

  const tenantId = resolvedTenant.id as string;
  const mobile = normalizeMobile(payload.fromMobile, resolvedTenant.country_code || "IN");

  // 3. Process inside tenant RLS transaction
  const outcome = await withTenant(tenantId, async (client) => {
    let pRes = await client.query("SELECT * FROM patients WHERE mobile = $1 LIMIT 1", [
      mobile,
    ]);
    let patient = pRes.rows[0];

    // QR START flow: patient scans poster & sends START <slug>
    if (!patient && action === "start_qr") {
      const created = await client.query(
        `INSERT INTO patients (tenant_id, mobile, name, language, status, care_consent, enrolled_via)
         VALUES ($1, $2, $3, $4, 'pending_consent', FALSE, 'qr')
         RETURNING *`,
        [tenantId, mobile, `QR Patient (${mobile.slice(-4)})`, resolvedTenant.default_language || "en"]
      );
      patient = created.rows[0];
    }

    if (!patient) {
      return { handled: false, reason: "unknown_patient" };
    }

    // Deduplicate redelivered webhooks with the same providerMessageId
    if (payload.providerMessageId) {
      const dup = await client.query(
        "SELECT id FROM replies WHERE provider_message_id = $1 LIMIT 1",
        [payload.providerMessageId]
      );
      if (dup.rowCount && dup.rowCount > 0) {
        return { handled: true, duplicate: true, action };
      }
    }

    // Record reply row
    await client.query(
      `INSERT INTO replies (tenant_id, patient_id, reminder_id, action, raw_text, provider_message_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        tenantId,
        patient.id,
        payload.reminderId ?? null,
        action,
        payload.text || payload.buttonId || action,
        payload.providerMessageId ?? null,
      ]
    );

    // Resolve target schedule: prefer the reminder being replied to, then latest refill reminder, then earliest active schedule
    let activeSchedule = null;
    if (payload.reminderId) {
      const remSched = await client.query(
        `SELECT s.* FROM reminders r JOIN schedules s ON s.id = r.schedule_id
         WHERE r.id = $1 AND r.patient_id = $2 LIMIT 1`,
        [payload.reminderId, patient.id]
      );
      activeSchedule = remSched.rows[0] || null;
    }
    if (!activeSchedule && (action === "refill" || action === "already_bought")) {
      const lastRefill = await client.query(
        `SELECT s.* FROM reminders r JOIN schedules s ON s.id = r.schedule_id
         WHERE r.patient_id = $1 AND r.reminder_type IN ('refill_d3', 'refill_d1', 'refill_overdue2')
         ORDER BY r.created_at DESC LIMIT 1`,
        [patient.id]
      );
      activeSchedule = lastRefill.rows[0] || null;
    }
    if (!activeSchedule) {
      const activeScheduleRes = await client.query(
        `SELECT * FROM schedules WHERE patient_id = $1 AND status = 'active' ORDER BY run_out_date ASC LIMIT 1`,
        [patient.id]
      );
      activeSchedule = activeScheduleRes.rows[0] || null;
    }

    if (action === "stop") {
      // STOP honoured immediately (<1 min), logged, no further sends
      await client.query(
        `UPDATE patients
         SET status = 'opted_out', care_consent = FALSE, marketing_consent = FALSE,
             opted_out_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [patient.id]
      );
      await client.query(
        `UPDATE schedules SET status = 'stopped', updated_at = NOW() WHERE patient_id = $1`,
        [patient.id]
      );
      await client.query(
        `UPDATE reminders SET status = 'suppressed', suppression_reason = 'patient_opted_out'
         WHERE patient_id = $1 AND status = 'queued'`,
        [patient.id]
      );
      await client.query(
        `INSERT INTO consents (tenant_id, patient_id, consent_type, status, text_version, consent_text, channel)
         VALUES ($1, $2, 'care', 'revoked', 'v1.0', 'Patient replied STOP on WhatsApp', 'whatsapp')`,
        [tenantId, patient.id]
      );
      if (patient.marketing_consent) {
        await client.query(
          `INSERT INTO consents (tenant_id, patient_id, consent_type, status, text_version, consent_text, channel)
           VALUES ($1, $2, 'marketing', 'revoked', 'v1.0-mkt', 'Marketing revoked via STOP', 'whatsapp')`,
          [tenantId, patient.id]
        );
      }
      await recordAuditEvent(client, {
        tenantId,
        action: "consent.stop_honoured",
        entityType: "patient",
        entityId: patient.id,
        details: { mobile },
      });
      return { handled: true, action: "stop", patientId: patient.id, language: patient.language };
    }

    if (action === "yes_consent") {
      const pack = getLanguagePack(patient.language || "en");
      const consentText = interpolate(pack.consent_invite.body, {
        pharmacyName: resolvedTenant.name,
      });
      await client.query(
        `UPDATE patients SET status = 'active', care_consent = TRUE, updated_at = NOW() WHERE id = $1`,
        [patient.id]
      );
      await client.query(
        `INSERT INTO consents (tenant_id, patient_id, consent_type, status, text_version, consent_text, channel)
         VALUES ($1, $2, 'care', 'granted', 'v1.0', $3, 'whatsapp')`,
        [tenantId, patient.id, consentText]
      );
      await recordAuditEvent(client, {
        tenantId,
        action: "consent.care_granted",
        entityType: "patient",
        entityId: patient.id,
        details: { channel: "whatsapp", textVersion: "v1.0" },
      });
      return { handled: true, action: "yes_consent", patientId: patient.id };
    }

    if (action === "start_qr") {
      await client.query(
        `INSERT INTO tasks (tenant_id, patient_id, task_type, status, priority, summary)
         VALUES ($1, $2, 'qr_enrol', 'open', 2, $3)`,
        [
          tenantId,
          patient.id,
          `QR START received from ${mobile} — complete medicine entry`,
        ]
      );
      return { handled: true, action: "start_qr", patientId: patient.id };
    }

    if (action === "taken" && activeSchedule) {
      await client.query(
        "UPDATE schedules SET consecutive_missed = 0, updated_at = NOW() WHERE id = $1",
        [activeSchedule.id]
      );
      return { handled: true, action: "taken", selfReported: true, patientId: patient.id };
    }

    if (action === "remind_later") {
      const snoozeMinutes = 30;
      const snoozeKey = `dose_snooze:${patient.id}:${Math.floor(Date.now() / (snoozeMinutes * 60 * 1000))}`;
      const tRes = await client.query("SELECT name FROM tenants WHERE id = $1", [tenantId]);
      const pharmacyName = tRes.rows[0]?.name || "Your Pharmacy";
      let scheduled = false;
      try {
        await enqueueReminderJob(
          {
            tenantId,
            patientId: patient.id,
            scheduleId: activeSchedule?.id ?? null,
            channel: patient.preferred_channel || "whatsapp",
            reminderType: "dose_snooze",
            idempotencyKey: snoozeKey,
            body: buildNeutralLockScreenReminder(pharmacyName),
            buttons: [
              { id: "taken", title: "Taken" },
              { id: "remind_later", title: "Remind me later" },
              { id: "help", title: "I need help" },
            ],
          },
          snoozeMinutes * 60 * 1000
        );
        scheduled = true;
      } catch {
        scheduled = false;
      }
      await recordAuditEvent(client, {
        tenantId,
        action: "reminder.snoozed",
        entityType: "patient",
        entityId: patient.id,
        details: { snoozeMinutes, scheduled, idempotencyKey: snoozeKey, selfReported: true },
      });
      return {
        handled: true,
        action: "remind_later",
        snoozeMinutes,
        scheduled,
        patientId: patient.id,
      };
    }

    if (action === "pause") {
      await client.query(
        `UPDATE patients SET status = 'paused', updated_at = NOW() WHERE id = $1`,
        [patient.id]
      );
      await recordAuditEvent(client, {
        tenantId,
        action: "patient.reminders_paused",
        entityType: "patient",
        entityId: patient.id,
        details: { channel: patient.preferred_channel || "whatsapp" },
      });
      return { handled: true, action: "pause", patientId: patient.id };
    }

    if (action === "resume") {
      if (patient.care_consent) {
        await client.query(
          `UPDATE patients SET status = 'active', updated_at = NOW() WHERE id = $1`,
          [patient.id]
        );
        await recordAuditEvent(client, {
          tenantId,
          action: "patient.reminders_resumed",
          entityType: "patient",
          entityId: patient.id,
          details: { channel: patient.preferred_channel || "whatsapp" },
        });
      }
      return { handled: true, action: "resume", patientId: patient.id };
    }

    if (action === "missed" && activeSchedule) {
      const updated = await client.query(
        `UPDATE schedules SET consecutive_missed = consecutive_missed + 1, updated_at = NOW()
         WHERE id = $1 RETURNING consecutive_missed`,
        [activeSchedule.id]
      );
      const streak = updated.rows[0].consecutive_missed as number;
      if (streak >= 2) {
        // Two missed/no-reply in a row -> staff call task
        await client.query(
          `INSERT INTO tasks (tenant_id, patient_id, schedule_id, task_type, status, priority, summary)
           VALUES ($1, $2, $3, 'missed_dose', 'open', 3, $4)`,
          [
            tenantId,
            patient.id,
            activeSchedule.id,
            `${streak} consecutive missed doses on ${activeSchedule.medicine_name} — call patient`,
          ]
        );
      }
      return { handled: true, action: "missed", patientId: patient.id, consecutiveMissed: streak };
    }

    if (action === "help") {
      // Help -> staff task + safe auto-reply only (ZERO medical advice)
      await client.query(
        `INSERT INTO tasks (tenant_id, patient_id, schedule_id, task_type, status, priority, summary)
         VALUES ($1, $2, $3, 'help', 'open', 1, $4)`,
        [
          tenantId,
          patient.id,
          activeSchedule?.id ?? null,
          `Patient tapped Help (${activeSchedule?.medicine_name || "general"}) — safe auto-reply sent, pharmacist callback needed`,
        ]
      );
      return {
        handled: true,
        action: "help",
        patientId: patient.id,
        language: patient.language || "en",
        sendHelpAutoReply: true,
      };
    }

    if (action === "refill") {
      await client.query(
        `INSERT INTO tasks (tenant_id, patient_id, schedule_id, task_type, status, priority, summary, estimated_value_minor)
         VALUES ($1, $2, $3, 'refill', 'open', 2, $4, $5)`,
        [
          tenantId,
          patient.id,
          activeSchedule?.id ?? null,
          `Refill requested: ${activeSchedule?.medicine_name || "Regular medicine"} (qty ${activeSchedule?.quantity || 30})`,
          activeSchedule?.estimated_refill_value_minor ?? 15000,
        ]
      );
      return { handled: true, action: "refill", patientId: patient.id };
    }

    if (action === "already_bought" && activeSchedule) {
      await recordAuditEvent(client, {
        tenantId,
        action: "refill.already_bought",
        entityType: "schedule",
        entityId: activeSchedule.id,
        details: { patientId: patient.id },
      });
      return { handled: true, action: "already_bought", patientId: patient.id };
    }

    if (action === "call_pharmacy") {
      await recordAuditEvent(client, {
        tenantId,
        action: "call.patient_initiated",
        entityType: "patient",
        entityId: patient.id,
        details: { pharmacyPhone: resolvedTenant.phone },
      });
      return { handled: true, action: "call_pharmacy", patientId: patient.id };
    }

    return { handled: true, action, patientId: patient.id };
  });

  // 4. Send safe Help auto-reply outside DB tx (NO medical advice)
  if (outcome && "sendHelpAutoReply" in outcome && outcome.sendHelpAutoReply) {
    const pack = getLanguagePack(outcome.language || "en");
    const safeBody = interpolate(pack.help_auto_reply.body, {
      pharmacyName: resolvedTenant.name,
      pharmacyPhone: resolvedTenant.phone,
    });
    await dispatchReminder({
      tenantId,
      patientId: outcome.patientId,
      reminderType: "help_auto_reply",
      idempotencyKey: `help_auto_reply:${outcome.patientId}:${Date.now()}`,
      body: safeBody,
      buttons: [
        {
          id: "call_pharmacy",
          title: pack.help_auto_reply.buttons.call_pharmacy,
        },
      ],
      bypassQuietHours: true,
    });
  }

  return { ok: true, ...outcome };
}
