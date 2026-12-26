import { z } from "zod";
import { withTenant } from "./db";
import { normalizeMobile } from "./auth";
import { recordAuditEvent } from "./audit";
import { calculateRunOut, getTodayInTimezone } from "./schedule-math";
import { getLanguagePack, interpolate } from "@/i18n";

export const EnrolPatientSchema = z.object({
  mobile: z.string().min(8).max(20),
  name: z.string().min(1).max(120),
  language: z.enum(["en", "hi", "te", "ta", "mr", "bn", "ar", "ur", "ml"]).default("en"),
  preferVoiceNote: z.boolean().default(false),
  enrolledVia: z.enum(["counter", "qr", "discharge"]).default("counter"),
  // Marketing consent is ALWAYS separate, unticked by default, never bundled
  marketingConsent: z.boolean().default(false),
  outboundCallConsent: z.boolean().default(false),
  caregiver: z
    .object({
      name: z.string().min(1).max(120),
      mobile: z.string().min(8).max(20),
      language: z.string().default("en"),
    })
    .optional(),
  medicines: z
    .array(
      z.object({
        name: z.string().min(1).max(150),
        quantity: z.number().int().min(1).max(365),
        timesPerDay: z.number().min(0.1).max(12),
        startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        unitPriceMinor: z.number().int().min(0).optional(),
      })
    )
    .min(1),
});

export type EnrolPatientInput = z.infer<typeof EnrolPatientSchema>;

export async function enrolPatient(
  tenantId: string,
  actorUserId: string | null,
  rawInput: EnrolPatientInput
) {
  const input = EnrolPatientSchema.parse(rawInput);

  return withTenant(tenantId, async (client) => {
    const tenantRes = await client.query(
      `SELECT id, name, country_code, timezone, default_morning_time, is_trial, trial_patient_cap
       FROM tenants WHERE id = $1`,
      [tenantId]
    );
    const tenant = tenantRes.rows[0];
    if (!tenant) throw new Error("Tenant not found");

    const mobile = normalizeMobile(input.mobile, tenant.country_code || "IN");

    // Trial patient cap check
    if (tenant.is_trial) {
      const cntRes = await client.query(
        "SELECT COUNT(*)::int AS cnt FROM patients WHERE tenant_id = $1 AND status != 'opted_out'",
        [tenantId]
      );
      if (cntRes.rows[0].cnt >= tenant.trial_patient_cap) {
        throw new Error(
          `Free trial patient cap (${tenant.trial_patient_cap}) reached. Upgrade plan to enrol more patients.`
        );
      }
    }

    const todayIso = getTodayInTimezone(tenant.timezone);

    // Upsert patient (status starts as pending_consent until YES tap, or active if already consented)
    const pRes = await client.query(
      `INSERT INTO patients (
        tenant_id, mobile, name, language, prefer_voice_note,
        status, care_consent, marketing_consent, outbound_call_consent,
        enrolled_via, enrolled_by
      ) VALUES ($1, $2, $3, $4, $5, 'pending_consent', FALSE, $6, $7, $8, $9)
      ON CONFLICT (tenant_id, mobile) DO UPDATE SET
        name = EXCLUDED.name,
        language = EXCLUDED.language,
        prefer_voice_note = EXCLUDED.prefer_voice_note,
        marketing_consent = patients.marketing_consent OR EXCLUDED.marketing_consent,
        outbound_call_consent = patients.outbound_call_consent OR EXCLUDED.outbound_call_consent,
        updated_at = NOW()
      RETURNING *`,
      [
        tenantId,
        mobile,
        input.name.trim(),
        input.language,
        input.preferVoiceNote,
        input.marketingConsent,
        input.outboundCallConsent,
        input.enrolledVia,
        actorUserId,
      ]
    );
    const patient = pRes.rows[0];

    // Record separate marketing consent ONLY if explicitly opted in
    if (input.marketingConsent) {
      await client.query(
        `INSERT INTO consents (tenant_id, patient_id, consent_type, status, text_version, consent_text, channel, recorded_by)
         VALUES ($1, $2, 'marketing', 'granted', 'v1.0-mkt', $3, $4, $5)`,
        [
          tenantId,
          patient.id,
          "Separate optional marketing updates opt-in (unbundled from care reminders).",
          input.enrolledVia,
          actorUserId,
        ]
      );
    }

    if (input.outboundCallConsent) {
      await client.query(
        `INSERT INTO consents (tenant_id, patient_id, consent_type, status, text_version, consent_text, channel, recorded_by)
         VALUES ($1, $2, 'outbound_call', 'granted', 'v1.0-call', $3, $4, $5)`,
        [
          tenantId,
          patient.id,
          "Permission for pharmacy staff to call regarding missed refills or help requests.",
          input.enrolledVia,
          actorUserId,
        ]
      );
    }

    // Optional caregiver (refill reminders only by default)
    let caregiver = null;
    if (input.caregiver) {
      const cgMobile = normalizeMobile(input.caregiver.mobile, tenant.country_code || "IN");
      const cgRes = await client.query(
        `INSERT INTO caregivers (tenant_id, patient_id, name, mobile, language, refill_only)
         VALUES ($1, $2, $3, $4, $5, TRUE)
         RETURNING *`,
        [
          tenantId,
          patient.id,
          input.caregiver.name.trim(),
          cgMobile,
          input.caregiver.language || input.language,
        ]
      );
      caregiver = cgRes.rows[0];
    }

    // Create schedules + upsert medicines catalog
    const createdSchedules = [];
    for (const med of input.medicines) {
      const medName = med.name.trim();
      const medRes = await client.query(
        `INSERT INTO medicines (tenant_id, name, default_quantity, default_times_per_day, unit_price_minor, usage_count)
         VALUES ($1, $2, $3, $4, $5, 1)
         ON CONFLICT (tenant_id, name) DO UPDATE SET
           usage_count = medicines.usage_count + 1
         RETURNING id, unit_price_minor`,
        [
          tenantId,
          medName,
          med.quantity,
          med.timesPerDay,
          med.unitPriceMinor ?? 15000,
        ]
      );
      const medRow = medRes.rows[0];
      const startDate = med.startDate || todayIso;
      const calc = calculateRunOut(startDate, med.quantity, med.timesPerDay);

      const sRes = await client.query(
        `INSERT INTO schedules (
          tenant_id, patient_id, medicine_id, medicine_name, quantity, times_per_day,
          start_date, run_out_date, reminder_times, status, estimated_refill_value_minor
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, ARRAY[$9], 'active', $10)
        RETURNING *`,
        [
          tenantId,
          patient.id,
          medRow.id,
          medName,
          med.quantity,
          med.timesPerDay,
          calc.startDate,
          calc.runOutDate,
          tenant.default_morning_time || "08:00",
          med.unitPriceMinor ?? medRow.unit_price_minor,
        ]
      );
      const schedule = sRes.rows[0];

      await client.query(
        `INSERT INTO schedule_changes (tenant_id, schedule_id, changed_by, change_reason, previous_state, new_state)
         VALUES ($1, $2, $3, 'initial_enrolment', NULL, $4::jsonb)`,
        [tenantId, schedule.id, actorUserId, JSON.stringify(schedule)]
      );

      createdSchedules.push({ ...schedule, refillAlerts: calc });
    }

    // Queue WhatsApp consent invite message record (dispatched by reminder worker / adapter)
    const pack = getLanguagePack(input.language);
    const consentBody = interpolate(pack.consent_invite.body, {
      pharmacyName: tenant.name,
    });
    const idempotencyKey = `consent_invite:${tenantId}:${patient.id}:${Date.now()}`;
    await client.query(
      `INSERT INTO reminders (
        tenant_id, patient_id, reminder_type, idempotency_key, scheduled_for,
        status, rendered_body, rendered_buttons, cost_minor
      ) VALUES ($1, $2, 'consent_invite', $3, NOW(), 'queued', $4, $5::jsonb, 15)`,
      [
        tenantId,
        patient.id,
        idempotencyKey,
        consentBody,
        JSON.stringify(Object.values(pack.consent_invite.buttons)),
      ]
    );

    await recordAuditEvent(client, {
      tenantId,
      actorUserId,
      action: "patient.enrolled",
      entityType: "patient",
      entityId: patient.id,
      details: {
        enrolledVia: input.enrolledVia,
        schedulesCount: createdSchedules.length,
        marketingConsent: input.marketingConsent,
      },
    });

    return {
      patient,
      caregiver,
      schedules: createdSchedules,
      consentInviteText: consentBody,
    };
  });
}

export async function exportPatientData(
  tenantId: string,
  actorUserId: string | null,
  patientId: string
) {
  return withTenant(tenantId, async (client) => {
    const pRes = await client.query("SELECT * FROM patients WHERE id = $1", [
      patientId,
    ]);
    if (!pRes.rows[0]) return null;

    const schedules = await client.query(
      "SELECT * FROM schedules WHERE patient_id = $1 ORDER BY created_at DESC",
      [patientId]
    );
    const caregivers = await client.query(
      "SELECT * FROM caregivers WHERE patient_id = $1",
      [patientId]
    );
    const consents = await client.query(
      "SELECT * FROM consents WHERE patient_id = $1 ORDER BY created_at DESC",
      [patientId]
    );
    const reminders = await client.query(
      "SELECT * FROM reminders WHERE patient_id = $1 ORDER BY scheduled_for DESC LIMIT 100",
      [patientId]
    );
    const replies = await client.query(
      "SELECT * FROM replies WHERE patient_id = $1 ORDER BY received_at DESC LIMIT 100",
      [patientId]
    );
    const tasks = await client.query(
      "SELECT * FROM tasks WHERE patient_id = $1 ORDER BY created_at DESC LIMIT 100",
      [patientId]
    );

    await recordAuditEvent(client, {
      tenantId,
      actorUserId,
      action: "patient.exported",
      entityType: "patient",
      entityId: patientId,
      details: { recordCounts: { schedules: schedules.rowCount, consents: consents.rowCount } },
    });

    return {
      exportedAt: new Date().toISOString(),
      patient: pRes.rows[0],
      schedules: schedules.rows,
      caregivers: caregivers.rows,
      consents: consents.rows,
      reminders: reminders.rows,
      replies: replies.rows,
      tasks: tasks.rows,
    };
  });
}

export async function deletePatientData(
  tenantId: string,
  actorUserId: string | null,
  patientId: string
): Promise<boolean> {
  return withTenant(tenantId, async (client) => {
    const existing = await client.query(
      "SELECT id, mobile FROM patients WHERE id = $1",
      [patientId]
    );
    if (!existing.rows[0]) return false;

    await client.query(
      `UPDATE prescription_enrolments
       SET patient_name = NULL,
           patient_mobile = NULL,
           medicines_json = '[]'::jsonb,
           referred_reason = NULL,
           status = 'revoked'
       WHERE activated_patient_id = $1 OR patient_mobile = $2`,
      [patientId, existing.rows[0].mobile]
    );
    await client.query("DELETE FROM patients WHERE id = $1", [patientId]);
    await recordAuditEvent(client, {
      tenantId,
      actorUserId,
      action: "patient.deleted",
      entityType: "patient",
      entityId: patientId,
      details: { reason: "privacy_delete_workflow" },
    });
    return true;
  });
}
