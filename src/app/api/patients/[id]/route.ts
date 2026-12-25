import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, requireAuth, requireTenantId } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import { deletePatientData } from "@/lib/patients";

const PatchPatientSchema = z.object({
  status: z.enum(["active", "paused", "opted_out"]).optional(),
  language: z.enum(["en", "hi", "te", "ta", "mr", "bn", "ar", "ur", "ml"]).optional(),
  preferVoiceNote: z.boolean().optional(),
  revokeCaregiverId: z.string().uuid().optional(),
});

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth(req, ["owner", "staff", "read_only"]);
    const tenantId = requireTenantId(user);
    const { id } = await context.params;

    const data = await withTenant(tenantId, async (client) => {
      const pRes = await client.query("SELECT * FROM patients WHERE id = $1", [id]);
      if (!pRes.rows[0]) return null;
      const [schedules, caregivers, consents, tasks] = await Promise.all([
        client.query("SELECT * FROM schedules WHERE patient_id = $1 ORDER BY created_at DESC", [id]),
        client.query("SELECT * FROM caregivers WHERE patient_id = $1 ORDER BY created_at DESC", [id]),
        client.query("SELECT * FROM consents WHERE patient_id = $1 ORDER BY created_at DESC", [id]),
        client.query("SELECT * FROM tasks WHERE patient_id = $1 ORDER BY created_at DESC LIMIT 20", [id]),
      ]);
      return {
        patient: pRes.rows[0],
        schedules: schedules.rows,
        caregivers: caregivers.rows,
        consents: consents.rows,
        tasks: tasks.rows,
      };
    });

    if (!data) {
      return NextResponse.json({ error: "Patient not found" }, { status: 404 });
    }
    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to load patient" }, { status: 500 });
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth(req, ["owner", "staff"]);
    const tenantId = requireTenantId(user);
    const { id } = await context.params;
    const body = PatchPatientSchema.parse(await req.json());

    const updated = await withTenant(tenantId, async (client) => {
      const existing = await client.query("SELECT * FROM patients WHERE id = $1", [id]);
      if (!existing.rows[0]) return null;

      if (body.revokeCaregiverId) {
        await client.query(
          "UPDATE caregivers SET revoked_at = NOW() WHERE id = $1 AND patient_id = $2",
          [body.revokeCaregiverId, id]
        );
        await recordAuditEvent(client, {
          tenantId,
          actorUserId: user.id,
          action: "caregiver.revoked",
          entityType: "caregiver",
          entityId: body.revokeCaregiverId,
          details: { patientId: id },
        });
      }

      if (body.status) {
        const isOptOut = body.status === "opted_out";
        await client.query(
          `UPDATE patients
           SET status = $1,
               care_consent = CASE WHEN $2 THEN FALSE ELSE care_consent END,
               marketing_consent = CASE WHEN $2 THEN FALSE ELSE marketing_consent END,
               opted_out_at = CASE WHEN $2 THEN NOW() ELSE opted_out_at END,
               updated_at = NOW()
           WHERE id = $3`,
          [body.status, isOptOut, id]
        );

        if (isOptOut || body.status === "paused") {
          await client.query(
            `UPDATE schedules SET status = $1, updated_at = NOW() WHERE patient_id = $2 AND status = 'active'`,
            [isOptOut ? "stopped" : "paused", id]
          );
        } else if (body.status === "active") {
          await client.query(
            `UPDATE schedules SET status = 'active', updated_at = NOW() WHERE patient_id = $1 AND status = 'paused'`,
            [id]
          );
        }

        if (isOptOut) {
          await client.query(
            `INSERT INTO consents (tenant_id, patient_id, consent_type, status, text_version, consent_text, channel, recorded_by)
             VALUES ($1, $2, 'care', 'revoked', 'v1.0', 'Stopped by pharmacy staff', 'counter', $3)`,
            [tenantId, id, user.id]
          );
          if (existing.rows[0].marketing_consent) {
            await client.query(
              `INSERT INTO consents (tenant_id, patient_id, consent_type, status, text_version, consent_text, channel, recorded_by)
               VALUES ($1, $2, 'marketing', 'revoked', 'v1.0-mkt', 'Marketing revoked on staff stop', 'counter', $3)`,
              [tenantId, id, user.id]
            );
          }
        }

        await recordAuditEvent(client, {
          tenantId,
          actorUserId: user.id,
          action: `patient.status_${body.status}`,
          entityType: "patient",
          entityId: id,
        });
      }

      if (body.language !== undefined || body.preferVoiceNote !== undefined) {
        await client.query(
          `UPDATE patients
           SET language = COALESCE($1, language),
               prefer_voice_note = COALESCE($2, prefer_voice_note),
               updated_at = NOW()
           WHERE id = $3`,
          [body.language ?? null, body.preferVoiceNote ?? null, id]
        );
      }

      const res = await client.query("SELECT * FROM patients WHERE id = $1", [id]);
      return res.rows[0];
    });

    if (!updated) {
      return NextResponse.json({ error: "Patient not found" }, { status: 404 });
    }
    return NextResponse.json({ patient: updated });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to update patient" }, { status: 400 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth(req, ["owner"]);
    const tenantId = requireTenantId(user);
    const { id } = await context.params;
    const deleted = await deletePatientData(tenantId, user.id, id);
    if (!deleted) {
      return NextResponse.json({ error: "Patient not found" }, { status: 404 });
    }
    return NextResponse.json({ deleted: true });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to delete patient" }, { status: 500 });
  }
}
