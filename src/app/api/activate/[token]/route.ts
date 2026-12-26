import { NextRequest, NextResponse } from "next/server";
import { withActivationToken, withPlatformAdmin, withTenant } from "@/lib/db";
import { normalizeMobile } from "@/lib/auth";
import { recordAuditEvent } from "@/lib/audit";
import { addCalendarDays, calculateRunOut, getTodayInTimezone } from "@/lib/schedule-math";
import { DeliveryChannel } from "@/lib/channels";

interface StoredMedicine {
  name: string;
  prescribedDirections: string;
  quantity?: number | null;
  timesPerDay?: number | null;
  courseDays?: number | null;
  suggestedTimes?: string[];
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await context.params;
    if (!token || token.length < 16) {
      return NextResponse.json({ error: "Invalid activation link" }, { status: 400 });
    }

    const found = await withActivationToken(token, async (client) => {
      const res = await client.query(
        `SELECT * FROM prescription_enrolments WHERE token = $1 LIMIT 1`,
        [token]
      );
      const enrolment = res.rows[0];
      if (!enrolment) return null;

      // Record QR / link open event on first visit
      if (enrolment.status === "invited") {
        await client.query(
          `UPDATE prescription_enrolments
           SET status = 'qr_opened', qr_opened_at = COALESCE(qr_opened_at, NOW())
           WHERE id = $1`,
          [enrolment.id]
        );
        enrolment.status = "qr_opened";
        enrolment.qr_opened_at = new Date().toISOString();
      }
      return enrolment;
    });

    if (!found) {
      return NextResponse.json({ error: "Activation link not found or expired" }, { status: 404 });
    }

    if (found.status === "revoked" || found.status === "expired") {
      return NextResponse.json({ error: "This prescription activation link is no longer valid" }, { status: 410 });
    }
    if (new Date(found.expires_at).getTime() < Date.now()) {
      return NextResponse.json({ error: "This prescription activation link has expired" }, { status: 410 });
    }

    const tenant = await withPlatformAdmin(async (client) => {
      const t = await client.query(
        `SELECT id, name, sponsor_name, phone, country_code, timezone, currency,
                primary_color, whatsapp_policy_approved, allowed_channels,
                quiet_hours_start, quiet_hours_end
         FROM tenants WHERE id = $1`,
        [found.tenant_id]
      );
      return t.rows[0];
    });

    const isFinalized =
      found.status === "activated" || found.status === "referred_to_pharmacy";
    const medicines: StoredMedicine[] =
      !isFinalized && Array.isArray(found.medicines_json) ? found.medicines_json : [];
    const hasMissingDirections = medicines.some(
      (m) => !m.prescribedDirections || m.prescribedDirections.trim().length === 0
    );

    return NextResponse.json({
      enrolment: {
        id: found.id,
        rxReference: found.rx_reference,
        source: found.source,
        patientName: isFinalized ? null : found.patient_name,
        patientMobile: isFinalized ? null : found.patient_mobile,
        medicines,
        status: found.status,
        hasMissingDirections,
        expiresAt: found.expires_at,
      },
      pharmacy: {
        name: tenant.name,
        sponsorName: tenant.sponsor_name || null,
        phone: tenant.phone,
        countryCode: tenant.country_code,
        timezone: tenant.timezone,
        brandColor: tenant.primary_color || "#0f766e",
        whatsappPolicyApproved: Boolean(tenant.whatsapp_policy_approved),
        allowedChannels: tenant.allowed_channels || ["whatsapp", "sms", "pwa_web_push"],
        quietHoursStart: tenant.quiet_hours_start || "21:00",
        quietHoursEnd: tenant.quiet_hours_end || "08:00",
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load activation" },
      { status: 500 }
    );
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await context.params;
    if (!token || token.length < 16) {
      return NextResponse.json({ error: "Invalid activation link" }, { status: 400 });
    }

    const body = await req.json();
    const action = body.action === "refer_to_pharmacy" ? "refer_to_pharmacy" : "confirm_and_activate";

    // Look up enrolment via RLS activation_token policy first
    const enrolment = await withActivationToken(token, async (client) => {
      const res = await client.query(
        "SELECT * FROM prescription_enrolments WHERE token = $1 LIMIT 1",
        [token]
      );
      return res.rows[0] || null;
    });

    if (!enrolment) {
      return NextResponse.json({ error: "Activation link not found" }, { status: 404 });
    }
    if (enrolment.status === "revoked" || enrolment.status === "expired") {
      return NextResponse.json({ error: "This prescription activation link is no longer valid" }, { status: 410 });
    }
    if (enrolment.status === "activated") {
      return NextResponse.json({ error: "This prescription has already been activated" }, { status: 409 });
    }
    if (new Date(enrolment.expires_at).getTime() < Date.now()) {
      return NextResponse.json({ error: "This prescription activation link has expired" }, { status: 410 });
    }

    const tenantId = enrolment.tenant_id as string;
    const medicines: StoredMedicine[] = Array.isArray(enrolment.medicines_json)
      ? enrolment.medicines_json
      : [];

    // Action 1: Unclear or missing directions -> NEVER guess; refer to pharmacy & create staff task
    if (action === "refer_to_pharmacy") {
      const reason = String(body.reason || "Patient reported missing or unclear prescription directions").trim();
      const result = await withTenant(tenantId, async (client) => {
        const tRes = await client.query("SELECT name, phone, country_code FROM tenants WHERE id = $1", [tenantId]);
        const tenant = tRes.rows[0];

        await client.query(
          `UPDATE prescription_enrolments
           SET status = 'referred_to_pharmacy', referred_reason = $1
           WHERE id = $2`,
          [reason, enrolment.id]
        );

        // If we have a mobile number, attach an unclear_directions task to Today Inbox
        const rawMobile = body.patientMobile || enrolment.patient_mobile;
        if (rawMobile) {
          const mobile = normalizeMobile(String(rawMobile), tenant.country_code || "CA");
          const pRes = await client.query(
            `INSERT INTO patients (tenant_id, mobile, name, status, care_consent, enrolled_via)
             VALUES ($1, $2, $3, 'pending_consent', FALSE, 'qr')
             ON CONFLICT (tenant_id, mobile) DO UPDATE SET updated_at = NOW()
             RETURNING id`,
            [tenantId, mobile, body.patientName || enrolment.patient_name || "Prescription Patient"]
          );
          await client.query(
            `INSERT INTO tasks (tenant_id, patient_id, task_type, status, priority, summary)
             VALUES ($1, $2, 'unclear_directions', 'open', 1, $3)`,
            [
              tenantId,
              pRes.rows[0].id,
              `Rx ${enrolment.rx_reference}: Directions missing/unclear — pharmacist clarification required (${reason})`,
            ]
          );
        }

        await recordAuditEvent(client, {
          tenantId,
          action: "prescription.referred_to_pharmacy",
          entityType: "prescription_enrolment",
          entityId: enrolment.id,
          details: { rxReference: enrolment.rx_reference, reason },
        });

        return { pharmacyName: tenant.name, pharmacyPhone: tenant.phone };
      });

      return NextResponse.json({
        status: "referred_to_pharmacy",
        message: `Please contact ${result.pharmacyName} at ${result.pharmacyPhone} to confirm your prescription directions before reminders begin.`,
        pharmacyPhone: result.pharmacyPhone,
      });
    }

    // Action 2: Confirm schedule + active privacy consent + channel choice
    if (!body.consentAccepted) {
      return NextResponse.json(
        { error: "Active consent to the privacy notice and reminder channel is required" },
        { status: 400 }
      );
    }

    // Medication Safety Rule: refuse to activate if any medicine is missing prescribed directions
    const missingDir = medicines.find(
      (m) => !m.prescribedDirections || m.prescribedDirections.trim().length === 0
    );
    if (missingDir) {
      return NextResponse.json(
        {
          error: `Prescribed directions are missing for ${missingDir.name}. The system never guesses doses — please refer to your pharmacy.`,
          referToPharmacy: true,
        },
        { status: 422 }
      );
    }

    const confirmedTimes: string[] = Array.isArray(body.confirmedTimes)
      ? body.confirmedTimes.map((t: unknown) => String(t).trim()).filter((t: string) => /^\d{2}:\d{2}$/.test(t))
      : [];
    if (confirmedTimes.length === 0) {
      return NextResponse.json(
        { error: "Please confirm at least one reminder time (HH:MM) matching your prescription directions" },
        { status: 400 }
      );
    }

    const requestedChannel: DeliveryChannel = ["whatsapp", "sms", "pwa_web_push"].includes(
      body.preferredChannel
    )
      ? body.preferredChannel
      : "sms";

    const rawMobile = String(body.patientMobile || enrolment.patient_mobile || "").trim();
    const patientName = String(body.patientName || enrolment.patient_name || "").trim();
    if (!rawMobile || !patientName) {
      return NextResponse.json(
        { error: "Patient name and mobile number are required to activate reminders" },
        { status: 400 }
      );
    }

    const activated = await withTenant(tenantId, async (client) => {
      const tRes = await client.query(
        `SELECT name, country_code, timezone, whatsapp_policy_approved, allowed_channels,
                quiet_hours_start, quiet_hours_end
         FROM tenants WHERE id = $1`,
        [tenantId]
      );
      const tenant = tRes.rows[0];

      // Enforce WhatsApp policy approval gate (Section 4 & 8)
      if (requestedChannel === "whatsapp" && tenant.whatsapp_policy_approved === false) {
        return {
          errorStatus: 422,
          errorBody: {
            error:
              "WhatsApp reminders are pending written policy approval for this jurisdiction. Please select SMS or Mobile Web (PWA) reminders.",
          },
        };
      }

      const mobile = normalizeMobile(rawMobile, tenant.country_code || "CA");

      // Prevent unverified mobile spoofing / overwriting another patient's consent & preferences
      if (enrolment.patient_mobile) {
        const expectedMobile = normalizeMobile(enrolment.patient_mobile, tenant.country_code || "CA");
        if (mobile !== expectedMobile) {
          return {
            errorStatus: 403,
            errorBody: {
              error:
                "Mobile number does not match the pharmacy dispensing record for this prescription. Please contact your pharmacy.",
            },
          };
        }
      } else {
        const existingPatient = await client.query(
          `SELECT id FROM patients WHERE tenant_id = $1 AND mobile = $2 LIMIT 1`,
          [tenantId, mobile]
        );
        if (existingPatient.rows[0]) {
          return {
            errorStatus: 409,
            errorBody: {
              error:
                "This mobile number is already registered. Ask your pharmacy to issue a prescription link bound to your mobile number.",
            },
          };
        }
      }

      const patientTz = String(body.timezone || tenant.timezone || "America/Toronto");
      const hideMedicineName = body.hideMedicineNameInAlerts !== false; // Default TRUE for lock-screen privacy
      const refillPromptsEnabled = Boolean(body.refillPromptsEnabled); // Optional & separate (default FALSE)
      const qStart = body.quietHoursStart || tenant.quiet_hours_start || "21:00";
      const qEnd = body.quietHoursEnd || tenant.quiet_hours_end || "08:00";

      const pRes = await client.query(
        `INSERT INTO patients (
          tenant_id, mobile, name, language, status, care_consent, marketing_consent,
          enrolled_via, preferred_channel, hide_medicine_name_in_alerts,
          refill_prompts_enabled, patient_timezone, quiet_hours_start, quiet_hours_end
        ) VALUES ($1, $2, $3, $4, 'active', TRUE, FALSE, 'qr', $5, $6, $7, $8, $9, $10)
        ON CONFLICT (tenant_id, mobile) DO UPDATE SET
          name = EXCLUDED.name,
          status = 'active',
          care_consent = TRUE,
          preferred_channel = EXCLUDED.preferred_channel,
          hide_medicine_name_in_alerts = EXCLUDED.hide_medicine_name_in_alerts,
          refill_prompts_enabled = EXCLUDED.refill_prompts_enabled,
          patient_timezone = EXCLUDED.patient_timezone,
          quiet_hours_start = EXCLUDED.quiet_hours_start,
          quiet_hours_end = EXCLUDED.quiet_hours_end,
          updated_at = NOW()
        RETURNING *`,
        [
          tenantId,
          mobile,
          patientName,
          body.language === "hi" ? "hi" : "en",
          requestedChannel,
          hideMedicineName,
          refillPromptsEnabled,
          patientTz,
          qStart,
          qEnd,
        ]
      );
      const patient = pRes.rows[0];

      // Immutable consent record
      await client.query(
        `INSERT INTO consents (tenant_id, patient_id, consent_type, status, text_version, consent_text, channel)
         VALUES ($1, $2, 'care', 'granted', 'rx-v2.0', $3, $4)`,
        [
          tenantId,
          patient.id,
          `Patient actively consented via QR activation page (${enrolment.rx_reference}) to receive medication reminders from ${tenant.name} on channel=${requestedChannel}. Refill prompts=${refillPromptsEnabled}.`,
          requestedChannel,
        ]
      );

      // Create confirmed schedules for each medicine on the prescription
      const todayIso = getTodayInTimezone(patientTz);
      const createdSchedules = [];
      for (const m of medicines) {
        const qty = m.quantity && m.quantity > 0 ? m.quantity : Math.max(confirmedTimes.length * 7, 1);
        const timesPerDay = m.timesPerDay && m.timesPerDay > 0 ? m.timesPerDay : confirmedTimes.length;
        const runOutDate = m.courseDays
          ? addCalendarDays(todayIso, m.courseDays)
          : calculateRunOut(todayIso, qty, timesPerDay).runOutDate;

        const sRes = await client.query(
          `INSERT INTO schedules (
            tenant_id, patient_id, medicine_name, prescribed_directions,
            quantity, times_per_day, reminder_times, confirmed_times,
            schedule_confirmed_at, schedule_confirmed_by,
            start_date, run_out_date, course_end_date, status
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $7, NOW(), 'patient', $8, $9, $9, 'active')
          RETURNING *`,
          [
            tenantId,
            patient.id,
            m.name,
            m.prescribedDirections,
            qty,
            timesPerDay,
            confirmedTimes,
            todayIso,
            runOutDate,
          ]
        );
        createdSchedules.push(sRes.rows[0]);
      }

      await client.query(
        `UPDATE prescription_enrolments
         SET status = 'activated', activated_at = NOW(), activated_patient_id = $1
         WHERE id = $2`,
        [patient.id, enrolment.id]
      );

      await recordAuditEvent(client, {
        tenantId,
        action: "prescription.patient_activated",
        entityType: "prescription_enrolment",
        entityId: enrolment.id,
        details: {
          rxReference: enrolment.rx_reference,
          patientId: patient.id,
          channel: requestedChannel,
          hideMedicineName,
          refillPromptsEnabled,
          confirmedTimes,
        },
      });

      return {
        status: "activated",
        patient,
        schedules: createdSchedules,
        channel: requestedChannel,
        hideMedicineName,
      };
    });

    if ("errorStatus" in activated) {
      return NextResponse.json(activated.errorBody, { status: activated.errorStatus });
    }

    return NextResponse.json(activated, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to activate prescription reminders" },
      { status: 500 }
    );
  }
}
