import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, requireAuth, requireTenantId } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import { calculateRunOut, getTodayInTimezone } from "@/lib/schedule-math";
import { dispatchReminder } from "@/lib/reminder-engine";
import { getLanguagePack, interpolate } from "@/i18n";

const PatchTaskSchema = z.object({
  action: z.enum(["done", "confirm_ready", "call"]),
  recoveredValueMinor: z.number().int().min(0).optional(),
});

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth(req, ["owner", "staff"]);
    const tenantId = requireTenantId(user);
    const { id } = await context.params;
    const body = PatchTaskSchema.parse(await req.json());

    const outcome = await withTenant(tenantId, async (client) => {
      const taskRes = await client.query(
        `SELECT tk.*, p.mobile AS patient_mobile, p.language AS patient_language,
                p.outbound_call_consent, t.name AS pharmacy_name, t.phone AS pharmacy_phone, t.timezone
         FROM tasks tk
         JOIN patients p ON p.id = tk.patient_id
         JOIN tenants t ON t.id = tk.tenant_id
         WHERE tk.id = $1`,
        [id]
      );
      const task = taskRes.rows[0];
      if (!task) return null;
      if (task.status === "done") {
        return { conflict: true as const };
      }

      if (body.action === "call") {
        await client.query(
          `UPDATE tasks SET call_logged = TRUE, status = 'called', resolved_by = $1, resolved_at = NOW()
           WHERE id = $2`,
          [user.id, id]
        );
        await recordAuditEvent(client, {
          tenantId,
          actorUserId: user.id,
          action: "task.outbound_call_logged",
          entityType: "task",
          entityId: id,
          details: {
            patientId: task.patient_id,
            taskType: task.task_type,
            outboundCallConsent: task.outbound_call_consent,
          },
        });
        return {
          status: "called",
          telHref: `tel:${task.patient_mobile}`,
          notifyRefillReady: false as const,
        };
      }

      // Done or Confirm Ready (for refill tasks)
      const recovered =
        task.task_type === "refill"
          ? body.recoveredValueMinor ?? Number(task.estimated_value_minor || 0)
          : 0;

      await client.query(
        `UPDATE tasks
         SET status = 'done', recovered_value_minor = $1, resolved_by = $2, resolved_at = NOW()
         WHERE id = $3`,
        [recovered, user.id, id]
      );

      // If refill confirmed ready, reset schedule run-out date for next strip
      if (task.task_type === "refill" && task.schedule_id) {
        const sRes = await client.query("SELECT * FROM schedules WHERE id = $1", [
          task.schedule_id,
        ]);
        const sched = sRes.rows[0];
        if (sched) {
          const todayIso = getTodayInTimezone(task.timezone || "Asia/Kolkata");
          const nextCalc = calculateRunOut(
            todayIso,
            sched.quantity,
            Number(sched.times_per_day)
          );
          await client.query(
            `UPDATE schedules
             SET start_date = $1,
                 run_out_date = $2,
                 course_end_date = CASE
                   WHEN course_end_date IS NOT NULL THEN GREATEST(course_end_date, $2::date)
                   ELSE NULL
                 END,
                 status = CASE WHEN status = 'completed' THEN 'active' ELSE status END,
                 last_refill_confirmed_at = NOW(),
                 consecutive_missed = 0,
                 updated_at = NOW()
             WHERE id = $3`,
            [nextCalc.startDate, nextCalc.runOutDate, sched.id]
          );
          await client.query(
            `INSERT INTO schedule_changes (tenant_id, schedule_id, changed_by, change_reason, previous_state, new_state)
             VALUES ($1, $2, $3, 'refill_confirmed_ready', $4::jsonb, $5::jsonb)`,
            [
              tenantId,
              sched.id,
              user.id,
              JSON.stringify({ run_out_date: sched.run_out_date }),
              JSON.stringify({ start_date: nextCalc.startDate, run_out_date: nextCalc.runOutDate }),
            ]
          );
        }
      }

      await recordAuditEvent(client, {
        tenantId,
        actorUserId: user.id,
        action: `task.${body.action}`,
        entityType: "task",
        entityId: id,
        details: { taskType: task.task_type, recoveredValueMinor: recovered },
      });

      return {
        status: "done",
        recoveredValueMinor: recovered,
        notifyRefillReady: task.task_type === "refill" && body.action === "confirm_ready",
        patientId: task.patient_id as string,
        language: (task.patient_language || "en") as string,
        pharmacyName: task.pharmacy_name as string,
        pharmacyPhone: task.pharmacy_phone as string,
      };
    });

    if (!outcome) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 });
    }
    if ("conflict" in outcome) {
      return NextResponse.json(
        { error: "Task is already completed" },
        { status: 409 }
      );
    }

    let notificationSent = false;
    let notificationReason: string | undefined;
    if (outcome.notifyRefillReady) {
      const pack = getLanguagePack(outcome.language);
      const msgBody = interpolate(pack.refill_ready.body, {
        pharmacyName: outcome.pharmacyName,
        pharmacyPhone: outcome.pharmacyPhone,
      });
      const dispatchRes = await dispatchReminder({
        tenantId,
        patientId: outcome.patientId,
        reminderType: "refill_ready",
        idempotencyKey: `refill_ready:${id}`,
        body: msgBody,
        buttons: [
          { id: "call_pharmacy", title: pack.refill_ready.buttons.call_pharmacy },
        ],
        bypassQuietHours: true,
      });
      notificationSent = Boolean("sent" in dispatchRes && dispatchRes.sent);
      if (!notificationSent && "reason" in dispatchRes) {
        notificationReason = String(dispatchRes.reason);
      }
    }

    return NextResponse.json({
      ok: true,
      ...outcome,
      notificationSent,
      notificationReason,
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to update task" }, { status: 400 });
  }
}
