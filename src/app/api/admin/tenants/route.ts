import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, requireAuth } from "@/lib/auth";
import { withPlatformAdmin } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";

const AdminTenantPatchSchema = z.object({
  tenantId: z.string().uuid(),
  killSwitchActive: z.boolean().optional(),
  marketingEnabled: z.boolean().optional(),
  eveningReminderAddon: z.boolean().optional(),
  monthlyCostCapMinor: z.number().int().min(1000).max(50000000).optional(),
});

export async function GET(req: NextRequest) {
  try {
    await requireAuth(req, ["platform_admin"]);

    const data = await withPlatformAdmin(async (client) => {
      const tenants = await client.query(
        `SELECT t.id, t.slug, t.name, t.country_code, t.currency, t.timezone,
                t.kill_switch_active, t.marketing_enabled, t.evening_reminder_addon,
                t.monthly_cost_cap_minor, t.cost_auto_paused,
                (SELECT COUNT(*)::int FROM patients p WHERE p.tenant_id = t.id) AS patient_count,
                (SELECT COUNT(*)::int FROM reminders r WHERE r.tenant_id = t.id AND r.status = 'dead_letter') AS dlq_count
         FROM tenants t
         ORDER BY t.created_at ASC`
      );
      const heartbeats = await client.query(
        `SELECT worker_id, last_heartbeat_at, jobs_processed, dead_letter_count, status
         FROM scheduler_heartbeats
         ORDER BY last_heartbeat_at DESC
         LIMIT 5`
      );
      return { tenants: tenants.rows, heartbeats: heartbeats.rows };
    });

    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to load admin overview" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["platform_admin"]);

    const body = await req.json();
    const parsed = AdminTenantPatchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }

    const d = parsed.data;
    const updated = await withPlatformAdmin(async (client) => {
      const res = await client.query(
        `UPDATE tenants
         SET kill_switch_active = COALESCE($1, kill_switch_active),
             marketing_enabled = COALESCE($2, marketing_enabled),
             marketing_attested_at = CASE WHEN $2 = TRUE THEN NOW() ELSE marketing_attested_at END,
             marketing_attested_by = CASE WHEN $2 = TRUE THEN $6 ELSE marketing_attested_by END,
             evening_reminder_addon = COALESCE($3, evening_reminder_addon),
             monthly_cost_cap_minor = COALESCE($4, monthly_cost_cap_minor),
             updated_at = NOW()
         WHERE id = $5
         RETURNING *`,
        [
          d.killSwitchActive ?? null,
          d.marketingEnabled ?? null,
          d.eveningReminderAddon ?? null,
          d.monthlyCostCapMinor ?? null,
          d.tenantId,
          user.id,
        ]
      );
      if (res.rowCount && res.rowCount > 0) {
        if (d.monthlyCostCapMinor !== undefined) {
          const monthKey = new Date().toISOString().slice(0, 7);
          await client.query(
            `UPDATE message_costs
             SET cap_minor = $1,
                 auto_paused_at = CASE WHEN total_cost_minor < $1 THEN NULL ELSE auto_paused_at END,
                 updated_at = NOW()
             WHERE tenant_id = $2 AND month_key = $3`,
            [d.monthlyCostCapMinor, d.tenantId, monthKey]
          );
        }
        await recordAuditEvent(client, {
          tenantId: d.tenantId,
          actorUserId: user.id,
          action: "admin.tenant_updated",
          entityType: "tenant",
          entityId: d.tenantId,
          details: d,
        });
      }
      return res.rows[0] || null;
    });

    if (!updated) {
      return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
    }
    return NextResponse.json({ tenant: updated });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to update tenant" }, { status: 500 });
  }
}
