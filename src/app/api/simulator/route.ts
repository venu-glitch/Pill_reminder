import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, requireAuth, requireTenantId } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { dispatchReminder } from "@/lib/reminder-engine";
import { processWhatsAppWebhook } from "@/lib/webhooks";
import { getLanguagePack, interpolate } from "@/i18n";

const SimActionSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("trigger_reminder"),
    patientId: z.string().uuid(),
    reminderType: z.enum(["dose_morning", "refill_d3", "refill_d1", "consent_invite"]),
  }),
  z.object({
    mode: z.literal("patient_tap"),
    patientMobile: z.string().min(8),
    buttonId: z.enum([
      "yes",
      "taken",
      "missed",
      "help",
      "refill",
      "call_pharmacy",
      "already_bought",
      "stop",
    ]),
  }),
]);

export async function GET(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "staff", "read_only"]);
    const tenantId = requireTenantId(user);
    const patientId = req.nextUrl.searchParams.get("patientId");

    const data = await withTenant(tenantId, async (client) => {
      const patients = await client.query(
        `SELECT id, name, mobile, language, prefer_voice_note, status, care_consent
         FROM patients ORDER BY created_at DESC LIMIT 20`
      );
      const selectedId = patientId || patients.rows[0]?.id;
      const reminders = selectedId
        ? await client.query(
            `SELECT id, reminder_type, status, suppression_reason, rendered_body, rendered_buttons, voice_note_url, created_at
             FROM reminders WHERE patient_id = $1 ORDER BY created_at DESC LIMIT 15`,
            [selectedId]
          )
        : { rows: [] };
      const replies = selectedId
        ? await client.query(
            `SELECT id, action, raw_text, received_at FROM replies WHERE patient_id = $1 ORDER BY received_at DESC LIMIT 15`,
            [selectedId]
          )
        : { rows: [] };
      const tenant = await client.query("SELECT name, phone FROM tenants WHERE id = $1", [
        tenantId,
      ]);
      return {
        tenant: tenant.rows[0],
        patients: patients.rows,
        selectedPatientId: selectedId,
        reminders: reminders.rows,
        replies: replies.rows,
      };
    });

    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Simulator load failed" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    if (
      process.env.NODE_ENV === "production" &&
      (process.env.WHATSAPP_PROVIDER || "mock") !== "mock"
    ) {
      return NextResponse.json(
        { error: "WhatsApp simulator is disabled in production with a live provider" },
        { status: 403 }
      );
    }
    const user = await requireAuth(req, ["owner", "staff"]);
    const tenantId = requireTenantId(user);
    const body = SimActionSchema.parse(await req.json());

    if (body.mode === "patient_tap") {
      const result = await processWhatsAppWebhook({
        tenantId,
        eventType: "reply",
        fromMobile: body.patientMobile,
        buttonId: body.buttonId,
      });
      return NextResponse.json(result);
    }

    // Trigger a live reminder for demo/testing
    const info = await withTenant(tenantId, async (client) => {
      const p = await client.query("SELECT * FROM patients WHERE id = $1", [body.patientId]);
      const t = await client.query("SELECT * FROM tenants WHERE id = $1", [tenantId]);
      const s = await client.query(
        "SELECT * FROM schedules WHERE patient_id = $1 ORDER BY created_at DESC LIMIT 1",
        [body.patientId]
      );
      return { patient: p.rows[0], tenant: t.rows[0], schedule: s.rows[0] };
    });

    if (!info.patient || !info.tenant) {
      return NextResponse.json({ error: "Patient not found" }, { status: 404 });
    }
    if (body.reminderType !== "consent_invite" && !info.schedule) {
      return NextResponse.json(
        { error: "Patient has no active medicine schedule to simulate this reminder" },
        { status: 400 }
      );
    }

    const pack = getLanguagePack(info.patient.language || "en");
    const tpl = pack[body.reminderType];
    const medName = info.schedule?.medicine_name || "";
    const timeLabel = info.schedule?.morning_time || "08:00";
    const renderedBody = interpolate(tpl.body, {
      patientName: info.patient.name,
      pharmacyName: info.tenant.name,
      medicineName: medName,
      scheduleLines: info.schedule
        ? `• ${medName} (${info.schedule.times_per_day}/day · ${timeLabel})`
        : "",
    });
    const buttons = Object.entries(tpl.buttons).map(([id, title]) => ({
      id,
      title,
    }));

    const res = await dispatchReminder({
      tenantId,
      patientId: info.patient.id,
      scheduleId: info.schedule?.id ?? null,
      reminderType: body.reminderType,
      idempotencyKey: `sim:${body.reminderType}:${info.patient.id}:${Date.now()}`,
      body: renderedBody,
      buttons,
      voiceNoteUrl: `/api/voice-notes/${info.patient.language || "en"}/${body.reminderType}`,
      bypassQuietHours: true,
    });

    return NextResponse.json(res);
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Simulator action failed" }, { status: 400 });
  }
}
