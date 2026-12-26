import { withPlatformAdmin, withTenant } from "./db";
import { recordAuditEvent } from "./audit";
import { WhatsAppButton } from "./whatsapp";
import { DeliveryChannel, sendViaChannel } from "./channels";
import { validateTemplateGuardrails } from "./guardrails";
import {
  addCalendarDays,
  getCurrentHHMMInTimezone,
  getTodayInTimezone,
  isWithinQuietHours,
} from "./schedule-math";
import { getLanguagePack, interpolate } from "@/i18n";

export type ReminderType =
  | "consent_invite"
  | "dose_morning"
  | "dose_evening"
  | "dose_snooze"
  | "course_complete"
  | "refill_d3"
  | "refill_d1"
  | "refill_overdue2"
  | "caregiver_refill"
  | "refill_ready"
  | "help_auto_reply"
  | "marketing_campaign";

export interface DispatchReminderInput {
  tenantId: string;
  patientId: string;
  scheduleId?: string | null;
  caregiverId?: string | null;
  toMobile?: string;
  channel?: DeliveryChannel;
  reminderType: ReminderType;
  idempotencyKey: string;
  body: string;
  buttons?: WhatsAppButton[];
  voiceNoteUrl?: string;
  templateName?: string;
  category?: "utility" | "marketing";
  bypassQuietHours?: boolean;
  now?: Date;
}

export interface DispatchReminderResult {
  status: "sent" | "duplicate" | "suppressed" | "dead_letter";
  channel?: DeliveryChannel;
  reminderId?: string;
  providerMessageId?: string;
  reason?: string;
}

const UTILITY_COST_MINOR = 15;
const MARKETING_COST_MINOR = 80;

export async function dispatchReminder(
  input: DispatchReminderInput
): Promise<DispatchReminderResult> {
  const category =
    input.category ??
    (input.reminderType === "marketing_campaign" ? "marketing" : "utility");
  const now = input.now ?? new Date();
  const monthKey = now.toISOString().slice(0, 7);

  // Step 1: Validate safety checks & reserve idempotency key inside tenant RLS transaction
  const prep = await withTenant(input.tenantId, async (client) => {
    const existing = await client.query(
      "SELECT id, status FROM reminders WHERE idempotency_key = $1 LIMIT 1",
      [input.idempotencyKey]
    );
    if (existing.rowCount && existing.rowCount > 0) {
      return { duplicate: true as const, reminderId: existing.rows[0].id as string };
    }

    const tenantRes = await client.query("SELECT * FROM tenants WHERE id = $1", [
      input.tenantId,
    ]);
    const tenant = tenantRes.rows[0];
    if (!tenant) throw new Error("Tenant not found");

    const patientRes = await client.query("SELECT * FROM patients WHERE id = $1", [
      input.patientId,
    ]);
    const patient = patientRes.rows[0];
    if (!patient) throw new Error("Patient not found");

    // Check template kill switch if a matching template exists
    const tplRes = await client.query(
      `SELECT id, kill_switch_active FROM templates
       WHERE tenant_id = $1 AND code = $2 AND language = $3 LIMIT 1`,
      [input.tenantId, input.reminderType, patient.language || "en"]
    );
    const tpl = tplRes.rows[0];

    // Check monthly cost meter
    const costRes = await client.query(
      "SELECT total_cost_minor, cap_minor FROM message_costs WHERE tenant_id = $1 AND month_key = $2",
      [input.tenantId, monthKey]
    );
    const currentCost = costRes.rows[0]?.total_cost_minor ?? 0;
    const costCap = costRes.rows[0]?.cap_minor ?? tenant.monthly_cost_cap_minor;

    // Quiet hours: defer WITHOUT consuming the idempotency key so daytime sweep delivers cleanly
    if (!input.bypassQuietHours && tenant.quiet_hours_enabled) {
      const hhmm = getCurrentHHMMInTimezone(tenant.timezone, now);
      if (isWithinQuietHours(hhmm, tenant.quiet_hours_start, tenant.quiet_hours_end)) {
        return {
          suppressed: true as const,
          reminderId: undefined,
          reason: "quiet_hours_active",
        };
      }
    }

    // Re-verify caregiver has not been revoked mid-sweep
    let caregiverRevoked = false;
    if (input.caregiverId) {
      const cgCheck = await client.query(
        "SELECT revoked_at FROM caregivers WHERE id = $1",
        [input.caregiverId]
      );
      if (!cgCheck.rows[0] || cgCheck.rows[0].revoked_at !== null) {
        caregiverRevoked = true;
      }
    }

    let suppressionReason: string | null = null;

    if (caregiverRevoked) {
      suppressionReason = "caregiver_revoked";
    } else if (tenant.kill_switch_active && input.reminderType !== "help_auto_reply") {
      suppressionReason = "tenant_kill_switch_active";
    } else if (tpl?.kill_switch_active) {
      suppressionReason = "template_kill_switch_active";
    } else if (patient.status === "opted_out") {
      suppressionReason = "patient_opted_out";
    } else if (
      patient.status === "paused" &&
      input.reminderType !== "help_auto_reply"
    ) {
      suppressionReason = "patient_paused";
    } else if (
      category === "utility" &&
      input.reminderType !== "consent_invite" &&
      input.reminderType !== "help_auto_reply" &&
      !patient.care_consent
    ) {
      suppressionReason = "missing_care_consent";
    } else if (category === "marketing") {
      if (!tenant.marketing_enabled) {
        suppressionReason = "marketing_module_locked";
      } else if (
        tenant.country_code === "AE" &&
        (!tenant.dha_mohap_licence_number || !tenant.dha_mohap_licence_verified)
      ) {
        suppressionReason = "dubai_dha_mohap_licence_required";
      } else if (!patient.marketing_consent) {
        suppressionReason = "missing_marketing_consent";
      }
    }

    if (
      !suppressionReason &&
      input.reminderType !== "help_auto_reply" &&
      currentCost >= costCap
    ) {
      suppressionReason = "monthly_cost_cap_reached";
      if (!tenant.cost_auto_paused) {
        await client.query(
          "UPDATE tenants SET cost_auto_paused = TRUE, updated_at = NOW() WHERE id = $1",
          [input.tenantId]
        );
        await client.query(
          `INSERT INTO message_costs (tenant_id, month_key, cap_minor, auto_paused_at)
           VALUES ($1, $2, $3, NOW())
           ON CONFLICT (tenant_id, month_key) DO UPDATE SET auto_paused_at = COALESCE(message_costs.auto_paused_at, NOW())`,
          [input.tenantId, monthKey, costCap]
        );
        await recordAuditEvent(client, {
          tenantId: input.tenantId,
          action: "cost.auto_paused",
          entityType: "tenant",
          entityId: input.tenantId,
          details: { monthKey, currentCost, costCap },
        });
      }
    }

    // Guardrail check on outgoing text
    if (!suppressionReason) {
      const rxRows = await client.query(
        "SELECT name FROM medicines WHERE tenant_id = $1 AND is_rx = TRUE",
        [input.tenantId]
      );
      const guard = validateTemplateGuardrails({
        category,
        body: input.body,
        buttons: input.buttons,
        tenantRxNames: rxRows.rows.map((r) => r.name),
      });
      if (!guard.passed) {
        suppressionReason = `guardrail_blocked:${guard.violations.join("; ")}`;
      }
    }

    // Channel-independent resolution + WhatsApp policy approval gate (Section 4 & 8)
    let effectiveChannel: DeliveryChannel =
      input.channel || (patient.preferred_channel as DeliveryChannel) || "whatsapp";
    const allowedChannels: string[] = Array.isArray(tenant.allowed_channels)
      ? tenant.allowed_channels
      : ["whatsapp", "sms", "pwa_web_push"];

    if (effectiveChannel === "whatsapp" && tenant.whatsapp_policy_approved === false) {
      if (allowedChannels.includes("sms")) {
        effectiveChannel = "sms";
      } else if (allowedChannels.includes("pwa_web_push")) {
        effectiveChannel = "pwa_web_push";
      } else if (!suppressionReason) {
        suppressionReason = "whatsapp_policy_not_approved";
      }
    }

    const pack = getLanguagePack(patient.language || "en");
    const footer = interpolate(pack.footer.call_pharmacy, {
      pharmacyName: tenant.name,
      pharmacyPhone: tenant.phone,
    });

    const insertRes = await client.query(
      `INSERT INTO reminders (
        tenant_id, patient_id, schedule_id, caregiver_id, template_id,
        reminder_type, channel, idempotency_key, scheduled_for, status, suppression_reason,
        rendered_body, rendered_buttons, voice_note_url, cost_minor
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, 0)
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING id`,
      [
        input.tenantId,
        input.patientId,
        input.scheduleId ?? null,
        input.caregiverId ?? null,
        tpl?.id ?? null,
        input.reminderType,
        effectiveChannel,
        input.idempotencyKey,
        now.toISOString(),
        suppressionReason ? "suppressed" : "queued",
        suppressionReason,
        input.body,
        JSON.stringify((input.buttons || []).map((b) => b.title)),
        input.voiceNoteUrl ?? null,
      ]
    );

    if (!insertRes.rows[0]) {
      return { duplicate: true as const };
    }

    const reminderId = insertRes.rows[0].id as string;

    if (suppressionReason) {
      await recordAuditEvent(client, {
        tenantId: input.tenantId,
        action: "reminder.suppressed",
        entityType: "reminder",
        entityId: reminderId,
        details: {
          reminderType: input.reminderType,
          reason: suppressionReason,
        },
      });
      return {
        suppressed: true as const,
        reminderId,
        reason: suppressionReason,
      };
    }

    return {
      ready: true as const,
      reminderId,
      channel: effectiveChannel,
      to: input.toMobile || (patient.mobile as string),
      footer,
      wabaPhoneNumberId: tenant.waba_phone_number_id as string | null,
      costCap: Number(costCap),
    };
  });

  if ("duplicate" in prep) {
    return { status: "duplicate", reminderId: prep.reminderId };
  }
  if ("suppressed" in prep) {
    return {
      status: "suppressed",
      reminderId: prep.reminderId,
      reason: prep.reason,
    };
  }

  // Step 2: Send via channel-independent adapter (WhatsApp / SMS / PWA Push) outside DB transaction
  const sendResult = await sendViaChannel({
    channel: prep.channel,
    tenantId: input.tenantId,
    to: prep.to,
    body: input.body,
    footer: prep.footer,
    buttons: input.buttons,
    voiceNoteUrl: input.voiceNoteUrl,
    wabaPhoneNumberId: prep.wabaPhoneNumberId,
    templateName: input.templateName,
    idempotencyKey: input.idempotencyKey,
  });

  // Step 3: Persist outcome + meter cost (or mark dead_letter)
  const msgCost =
    category === "marketing" ? MARKETING_COST_MINOR : UTILITY_COST_MINOR;

  await withTenant(input.tenantId, async (client) => {
    if (sendResult.ok) {
      await client.query(
        `UPDATE reminders
         SET status = 'sent', sent_at = NOW(), provider_message_id = $1, cost_minor = $2
         WHERE id = $3`,
        [sendResult.providerMessageId ?? null, msgCost, prep.reminderId]
      );

      await client.query(
        `INSERT INTO message_costs (tenant_id, month_key, utility_count, marketing_count, total_cost_minor, cap_minor)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (tenant_id, month_key) DO UPDATE SET
           utility_count = message_costs.utility_count + EXCLUDED.utility_count,
           marketing_count = message_costs.marketing_count + EXCLUDED.marketing_count,
           total_cost_minor = message_costs.total_cost_minor + EXCLUDED.total_cost_minor,
           updated_at = NOW()`,
        [
          input.tenantId,
          monthKey,
          category === "utility" ? 1 : 0,
          category === "marketing" ? 1 : 0,
          msgCost,
          prep.costCap,
        ]
      );
    } else {
      await client.query(
        `UPDATE reminders
         SET status = 'dead_letter', error_message = $1
         WHERE id = $2`,
        [sendResult.error || "Unknown provider failure", prep.reminderId]
      );
      await recordAuditEvent(client, {
        tenantId: input.tenantId,
        action: "reminder.dead_letter",
        entityType: "reminder",
        entityId: prep.reminderId,
        details: { error: sendResult.error },
      });
    }
  });

  if (!sendResult.ok) {
    return {
      status: "dead_letter",
      reminderId: prep.reminderId,
      reason: sendResult.error,
    };
  }

  return {
    status: "sent",
    channel: prep.channel,
    reminderId: prep.reminderId,
    providerMessageId: sendResult.providerMessageId,
  };
}

/**
 * Refill engine sweep for a tenant on a given calendar date (in tenant timezone).
 * Fires refill_d3 (-3d), refill_d1 (-1d), refill_overdue2 (+2d) and caregiver refill copies.
 * Deterministic idempotency keys ensure retries NEVER duplicate sends.
 */
export async function runRefillSweepForTenant(
  tenantId: string,
  options?: { todayIsoOverride?: string; bypassQuietHours?: boolean }
) {
  const candidates = await withTenant(tenantId, async (client) => {
    const tRes = await client.query(
      "SELECT id, name, phone, timezone FROM tenants WHERE id = $1",
      [tenantId]
    );
    const tenant = tRes.rows[0];
    if (!tenant) return { tenant: null, rows: [] };

    const todayIso =
      options?.todayIsoOverride || getTodayInTimezone(tenant.timezone);
    const targetD3 = addCalendarDays(todayIso, 3); // run_out_date = today + 3 -> 3 days before run-out
    const targetD1 = addCalendarDays(todayIso, 1); // run_out_date = today + 1 -> 1 day before run-out
    const targetOverdue2 = addCalendarDays(todayIso, -2); // run_out_date = today - 2 -> 2 days overdue

    const res = await client.query(
      `SELECT s.id AS schedule_id, s.medicine_name, s.run_out_date::text AS run_out_date,
              p.id AS patient_id, p.name AS patient_name, p.mobile AS patient_mobile,
              p.language, p.prefer_voice_note,
              p.hide_medicine_name_in_alerts, p.preferred_channel,
              cg.id AS caregiver_id, cg.name AS caregiver_name, cg.mobile AS caregiver_mobile,
              cg.language AS caregiver_language
       FROM schedules s
       JOIN patients p ON p.id = s.patient_id
       LEFT JOIN caregivers cg ON cg.patient_id = p.id AND cg.revoked_at IS NULL AND cg.refill_only = TRUE
       WHERE s.status = 'active'
         AND p.status = 'active'
         AND p.care_consent = TRUE
         AND p.refill_prompts_enabled = TRUE
         AND s.run_out_date IN ($1::date, $2::date, $3::date)`,
      [targetD3, targetD1, targetOverdue2]
    );
    return { tenant, todayIso, targetD3, targetD1, targetOverdue2, rows: res.rows };
  });

  if (!candidates.tenant) return { sent: 0, duplicate: 0, suppressed: 0, deadLetter: 0 };

  const stats = { sent: 0, duplicate: 0, suppressed: 0, deadLetter: 0 };

  for (const row of candidates.rows) {
    const runOut = String(row.run_out_date).slice(0, 10);
    let reminderType: "refill_d3" | "refill_d1" | "refill_overdue2";
    let daysLabel = 3;
    if (runOut === candidates.targetD3) {
      reminderType = "refill_d3";
      daysLabel = 3;
    } else if (runOut === candidates.targetD1) {
      reminderType = "refill_d1";
      daysLabel = 1;
    } else {
      reminderType = "refill_overdue2";
      daysLabel = -2;
    }

    const pack = getLanguagePack(row.language || "en");
    const tpl = pack[reminderType];
    const hideMedName = row.hide_medicine_name_in_alerts !== false;
    const body = hideMedName
      ? `Hello from ${candidates.tenant.name}. One of your prescribed medicines is due for a refill. Reply Refill to request a pickup from ${candidates.tenant.name}.`
      : interpolate(tpl.body, {
          pharmacyName: candidates.tenant.name,
          medicineName: row.medicine_name,
          patientName: row.patient_name,
        });
    const buttons: WhatsAppButton[] = Object.entries(tpl.buttons).map(
      ([id, title]) => ({ id, title })
    );

    const idempotencyKey = `${reminderType}:${row.schedule_id}:${runOut}`;
    const result = await dispatchReminder({
      tenantId,
      patientId: row.patient_id,
      scheduleId: row.schedule_id,
      channel: row.preferred_channel || "whatsapp",
      reminderType,
      idempotencyKey,
      body,
      buttons,
      voiceNoteUrl: row.prefer_voice_note
        ? `/api/voice-notes/${row.language || "en"}/${reminderType}`
        : undefined,
      bypassQuietHours: options?.bypassQuietHours,
    });

    if (result.status === "sent") stats.sent++;
    else if (result.status === "duplicate") stats.duplicate++;
    else if (result.status === "suppressed") stats.suppressed++;
    else stats.deadLetter++;

    // Caregiver refill-only copy (no dose details)
    if (row.caregiver_id && row.caregiver_mobile && daysLabel > 0) {
      const cgPack = getLanguagePack(row.caregiver_language || "en");
      const cgBody = interpolate(cgPack.caregiver_refill.body, {
        pharmacyName: candidates.tenant.name,
        patientName: row.patient_name,
        days: daysLabel,
        pharmacyPhone: candidates.tenant.phone,
      });
      await dispatchReminder({
        tenantId,
        patientId: row.patient_id,
        scheduleId: row.schedule_id,
        caregiverId: row.caregiver_id,
        toMobile: row.caregiver_mobile,
        reminderType: "caregiver_refill",
        idempotencyKey: `caregiver_refill:${row.caregiver_id}:${row.schedule_id}:${runOut}:${reminderType}`,
        body: cgBody,
        buttons: [
          {
            id: "call_pharmacy",
            title: cgPack.caregiver_refill.buttons.call_pharmacy,
          },
        ],
        bypassQuietHours: options?.bypassQuietHours,
      });
    }
  }

  // Record worker heartbeat
  await withPlatformAdmin(async (client) => {
    await client.query(
      `INSERT INTO scheduler_heartbeats (worker_id, last_heartbeat_at, jobs_processed, dead_letter_count, status)
       VALUES ('primary-scheduler', NOW(), $1, $2, 'healthy')
       ON CONFLICT (worker_id) DO UPDATE SET
         last_heartbeat_at = NOW(),
         jobs_processed = scheduler_heartbeats.jobs_processed + EXCLUDED.jobs_processed,
         dead_letter_count = scheduler_heartbeats.dead_letter_count + EXCLUDED.dead_letter_count,
         status = 'healthy'`,
      [stats.sent, stats.deadLetter]
    );
  });

  return stats;
}
