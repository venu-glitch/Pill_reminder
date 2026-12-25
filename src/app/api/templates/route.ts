import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, requireAuth, requireTenantId } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { validateTemplateGuardrails } from "@/lib/guardrails";
import { recordAuditEvent } from "@/lib/audit";

const CreateTemplateSchema = z.object({
  code: z.string().min(2).max(60),
  name: z.string().min(2).max(120),
  category: z.enum(["utility", "marketing"]),
  language: z.enum(["en", "hi", "te", "ta", "mr", "bn", "ar", "ur", "ml"]).default("en"),
  body: z.string().min(5).max(1000),
  buttons: z.array(z.string().max(24)).max(3).default([]),
});

const PatchTemplateSchema = z.object({
  id: z.string().uuid(),
  killSwitchActive: z.boolean().optional(),
  approvalStatus: z.enum(["pending", "approved", "rejected"]).optional(),
});

export async function GET(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "staff", "read_only"]);
    const tenantId = requireTenantId(user);
    const templates = await withTenant(tenantId, async (client) => {
      const res = await client.query(
        "SELECT * FROM templates ORDER BY category ASC, code ASC, language ASC"
      );
      return res.rows;
    });
    return NextResponse.json({ templates });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to load templates" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner"]);
    const tenantId = requireTenantId(user);
    const body = CreateTemplateSchema.parse(await req.json());

    const result = await withTenant(tenantId, async (client) => {
      const rxRows = await client.query(
        "SELECT name FROM medicines WHERE tenant_id = $1 AND is_rx = TRUE",
        [tenantId]
      );
      const guard = validateTemplateGuardrails({
        category: body.category,
        body: body.body,
        buttons: body.buttons,
        tenantRxNames: rxRows.rows.map((r) => r.name),
      });

      if (!guard.passed) {
        await recordAuditEvent(client, {
          tenantId,
          actorUserId: user.id,
          action: "guardrail.template_blocked",
          entityType: "template",
          details: { code: body.code, category: body.category, violations: guard.violations },
        });
        return { blocked: true as const, violations: guard.violations };
      }

      const res = await client.query(
        `INSERT INTO templates (tenant_id, code, name, category, language, body, buttons, approval_status, guardrail_passed)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 'pending', TRUE)
         ON CONFLICT (tenant_id, code, language) DO UPDATE SET
           name = EXCLUDED.name, body = EXCLUDED.body, buttons = EXCLUDED.buttons,
           guardrail_passed = TRUE, updated_at = NOW()
         RETURNING *`,
        [
          tenantId,
          body.code,
          body.name,
          body.category,
          body.language,
          body.body,
          JSON.stringify(body.buttons),
        ]
      );

      await recordAuditEvent(client, {
        tenantId,
        actorUserId: user.id,
        action: "template.saved",
        entityType: "template",
        entityId: res.rows[0].id,
        details: { code: body.code, category: body.category },
      });

      return { blocked: false as const, template: res.rows[0] };
    });

    if (result.blocked) {
      return NextResponse.json(
        { error: "Blocked by safety guardrails", violations: result.violations },
        { status: 422 }
      );
    }
    return NextResponse.json({ template: result.template }, { status: 201 });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to save template" }, { status: 400 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "platform_admin"]);
    const tenantId = requireTenantId(user);
    const body = PatchTemplateSchema.parse(await req.json());

    if (body.approvalStatus !== undefined && user.role !== "platform_admin") {
      return NextResponse.json(
        { error: "Only platform_admin can change template approval status" },
        { status: 403 }
      );
    }

    const updated = await withTenant(tenantId, async (client) => {
      const res = await client.query(
        `UPDATE templates
         SET kill_switch_active = COALESCE($1, kill_switch_active),
             approval_status = COALESCE($2, approval_status),
             updated_at = NOW()
         WHERE id = $3
         RETURNING *`,
        [body.killSwitchActive ?? null, body.approvalStatus ?? null, body.id]
      );
      if (!res.rows[0]) return null;
      await recordAuditEvent(client, {
        tenantId,
        actorUserId: user.id,
        action:
          body.killSwitchActive !== undefined
            ? `template.kill_switch_${body.killSwitchActive ? "on" : "off"}`
            : "template.updated",
        entityType: "template",
        entityId: body.id,
        details: body,
      });
      return res.rows[0];
    });

    if (!updated) {
      return NextResponse.json({ error: "Template not found" }, { status: 404 });
    }
    return NextResponse.json({ template: updated });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to update template" }, { status: 400 });
  }
}
