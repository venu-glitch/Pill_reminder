import { withTenant } from "./db";
import { dispatchReminder } from "./reminder-engine";
import { getTodayInTimezone } from "./schedule-math";
import { getLanguagePack, interpolate } from "@/i18n";
import { WhatsAppButton } from "./whatsapp";
import { buildNeutralLockScreenReminder } from "./channels";

/**
 * Sends capped daily dose summary:
 * - Default: ONE morning WhatsApp summary/day listing today's active schedules.
 * - Optional second evening reminder ONLY if tenant enabled paid `evening_reminder_addon`.
 * - Caregivers NEVER receive dose reminders (refill reminders only by default).
 */
export async function runDailyDoseSummaryForTenant(
  tenantId: string,
  slot: "morning" | "evening",
  options?: { todayIsoOverride?: string; bypassQuietHours?: boolean }
): Promise<{ sent: number; duplicate: number; suppressed: number; skipped?: string }> {
  const data = await withTenant(tenantId, async (client) => {
    const tRes = await client.query(
      `SELECT id, name, phone, timezone, evening_reminder_addon, default_morning_time, default_evening_time
       FROM tenants WHERE id = $1`,
      [tenantId]
    );
    const tenant = tRes.rows[0];
    if (!tenant) return null;

    const todayIso =
      options?.todayIsoOverride || getTodayInTimezone(tenant.timezone);

    // Auto-complete prescription courses whose exclusive course_end_date has been reached
    await client.query(
      `UPDATE schedules
       SET status = 'completed', updated_at = NOW()
       WHERE status = 'active'
         AND course_end_date IS NOT NULL
         AND course_end_date <= $1::date`,
      [todayIso]
    );

    const rowsRes = await client.query(
      `SELECT p.id AS patient_id, p.name AS patient_name, p.mobile, p.language, p.prefer_voice_note,
              p.hide_medicine_name_in_alerts, p.preferred_channel,
              json_agg(json_build_object(
                'scheduleId', s.id,
                'medicineName', s.medicine_name,
                'timesPerDay', s.times_per_day,
                'reminderTimes', s.reminder_times,
                'confirmedTimes', s.confirmed_times,
                'scheduleConfirmedAt', s.schedule_confirmed_at
              ) ORDER BY s.created_at ASC) AS schedules
       FROM patients p
       JOIN schedules s ON s.patient_id = p.id
         AND s.status = 'active'
         AND (s.course_end_date IS NULL OR s.course_end_date > $1::date)
       WHERE p.status = 'active' AND p.care_consent = TRUE
       GROUP BY p.id`,
      [todayIso]
    );

    const matchingPatients = rowsRes.rows
      .map((p) => {
        const schedules = (
          p.schedules as Array<{
            scheduleId: string;
            medicineName: string;
            timesPerDay: number;
            reminderTimes: string[];
            confirmedTimes?: string[] | null;
            scheduleConfirmedAt?: string | null;
          }>
        ).filter((s) => {
          const confirmed =
            s.scheduleConfirmedAt && Array.isArray(s.confirmedTimes)
              ? s.confirmedTimes
              : [];
          if (confirmed.length === 0) {
            return slot === "morning" || Boolean(tenant.evening_reminder_addon);
          }
          return slot === "morning"
            ? confirmed.some((t) => t < "12:00")
            : confirmed.some((t) => t >= "12:00");
        });
        return { ...p, schedules };
      })
      .filter((p) => p.schedules.length > 0);

    if (slot === "evening" && !tenant.evening_reminder_addon && matchingPatients.length === 0) {
      return { skipped: "evening_addon_disabled" as const, tenant };
    }

    return { tenant, todayIso, patients: matchingPatients };
  });

  if (!data) return { sent: 0, duplicate: 0, suppressed: 0, skipped: "tenant_not_found" };
  if ("skipped" in data) return { sent: 0, duplicate: 0, suppressed: 0, skipped: data.skipped };

  const stats = { sent: 0, duplicate: 0, suppressed: 0 };
  const reminderType = slot === "morning" ? "dose_morning" : "dose_evening";

  for (const p of data.patients) {
    const pack = getLanguagePack(p.language || "en");
    const tpl = pack[reminderType];
    const scheduleLines = (
      p.schedules as Array<{
        scheduleId: string;
        medicineName: string;
        timesPerDay: number;
        reminderTimes: string[];
      }>
    )
      .map(
        (s) =>
          `• ${s.medicineName} (${s.timesPerDay}/day · ${(s.reminderTimes || [data.tenant.default_morning_time]).join(", ")})`
      )
      .join("\n");

    const hideMedName = p.hide_medicine_name_in_alerts !== false;
    const body = hideMedName
      ? buildNeutralLockScreenReminder(data.tenant.name)
      : interpolate(tpl.body, {
          patientName: p.patient_name,
          pharmacyName: data.tenant.name,
          scheduleLines,
        });

    const buttons: WhatsAppButton[] = hideMedName
      ? [
          { id: "taken", title: "Taken" },
          { id: "remind_later", title: "Remind me later" },
          { id: "help", title: "I need help" },
        ]
      : [
          { id: "taken", title: tpl.buttons.taken },
          { id: "missed", title: tpl.buttons.missed },
          { id: "help", title: tpl.buttons.help },
        ];

    const res = await dispatchReminder({
      tenantId,
      patientId: p.patient_id,
      scheduleId: p.schedules[0]?.scheduleId ?? null,
      channel: p.preferred_channel || "whatsapp",
      reminderType,
      idempotencyKey: `${reminderType}:${p.patient_id}:${data.todayIso}`,
      body,
      buttons,
      voiceNoteUrl: p.prefer_voice_note
        ? `/api/voice-notes/${p.language || "en"}/${reminderType}`
        : undefined,
      bypassQuietHours: options?.bypassQuietHours,
    });

    if (res.status === "sent") stats.sent++;
    else if (res.status === "duplicate") stats.duplicate++;
    else stats.suppressed++;
  }

  return stats;
}
