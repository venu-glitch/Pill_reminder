import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, requireAuth, requireTenantId } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";

const UpdateSettingsSchema = z.object({
  name: z.string().min(2).max(120).optional(),
  phone: z.string().min(6).max(30).optional(),
  logo_url: z.string().url().nullable().optional(),
  default_morning_time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  evening_reminder_addon: z.boolean().optional(),
  quiet_hours_enabled: z.boolean().optional(),
  quiet_hours_start: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  quiet_hours_end: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  kill_switch_active: z.boolean().optional(),
  kill_switch_reason: z.string().max(240).nullable().optional(),
  monthly_cost_cap_minor: z.number().int().min(1000).max(50000000).optional(),
});

export async function GET(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "staff", "read_only"]);
    const tenantId = requireTenantId(user);

    const tenant = await withTenant(tenantId, async (client) => {
      const res = await client.query("SELECT * FROM tenants WHERE id = $1", [tenantId]);
      return res.rows[0] || null;
    });

    if (!tenant) {
      return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
    }
    return NextResponse.json({ tenant });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to load settings" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "platform_admin"]);
    const tenantId = requireTenantId(user);

    const body = await req.json();
    const parsed = UpdateSettingsSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid settings", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const d = parsed.data;
    const updated = await withTenant(tenantId, async (client) => {
      const res = await client.query(
        `UPDATE tenants
         SET name = COALESCE($1, name),
             phone = COALESCE($2, phone),
             logo_url = COALESCE($3, logo_url),
             default_morning_time = COALESCE($4, default_morning_time),
             evening_reminder_addon = COALESCE($5, evening_reminder_addon),
             quiet_hours_enabled = COALESCE($6, quiet_hours_enabled),
             quiet_hours_start = COALESCE($7, quiet_hours_start),
             quiet_hours_end = COALESCE($8, quiet_hours_end),
             kill_switch_active = COALESCE($9, kill_switch_active),
             kill_switch_reason = COALESCE($10, kill_switch_reason),
             kill_switch_activated_at = CASE WHEN $9 = TRUE THEN NOW() WHEN $9 = FALSE THEN NULL ELSE kill_switch_activated_at END,
             monthly_cost_cap_minor = COALESCE($11, monthly_cost_cap_minor),
             cost_auto_paused = CASE WHEN $11 IS NOT NULL THEN FALSE ELSE cost_auto_paused END,
             updated_at = NOW()
         WHERE id = $12
         RETURNING *`,
        [
          d.name ?? null,
          d.phone ?? null,
          d.logo_url === undefined ? null : d.logo_url,
          d.default_morning_time ?? null,
          d.evening_reminder_addon ?? null,
          d.quiet_hours_enabled ?? null,
          d.quiet_hours_start ?? null,
          d.quiet_hours_end ?? null,
          d.kill_switch_active ?? null,
          d.kill_switch_reason === undefined ? null : d.kill_switch_reason,
          d.monthly_cost_cap_minor ?? null,
          tenantId,
        ]
      );

      if (d.monthly_cost_cap_minor !== undefined) {
        const monthKey = new Date().toISOString().slice(0, 7);
        await client.query(
          `UPDATE message_costs
           SET cap_minor = $1,
               auto_paused_at = CASE WHEN total_cost_minor < $1 THEN NULL ELSE auto_paused_at END,
               updated_at = NOW()
           WHERE tenant_id = $2 AND month_key = $3`,
          [d.monthly_cost_cap_minor, tenantId, monthKey]
        );
      }

      await recordAuditEvent(client, {
        tenantId,
        actorUserId: user.id,
        action:
          d.kill_switch_active !== undefined
            ? d.kill_switch_active
              ? "kill_switch.activated"
              : "kill_switch.deactivated"
            : "tenant.settings_updated",
        entityType: "tenant",
        entityId: tenantId,
        details: d,
      });

      return res.rows[0];
    });

    return NextResponse.json({ tenant: updated });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to update settings" }, { status: 500 });
  }
}
