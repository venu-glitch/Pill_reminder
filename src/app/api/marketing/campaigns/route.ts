import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, requireAuth, requireTenantId } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import { validateTemplateGuardrails } from "@/lib/guardrails";
import { dispatchReminder } from "@/lib/reminder-engine";

const CreateCampaignSchema = z.object({
  title: z.string().min(2).max(120),
  body: z.string().min(5).max(500),
});

export async function GET(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "staff", "read_only"]);
    const tenantId = requireTenantId(user);

    const data = await withTenant(tenantId, async (client) => {
      const tenantRes = await client.query(
        "SELECT marketing_enabled, marketing_campaigns_per_month_cap FROM tenants WHERE id = $1",
        [tenantId]
      );
      const campaigns = await client.query(
        `SELECT id, month_key, title, body, status, blocked_reason, recipients_count, created_at
         FROM marketing_campaigns
         ORDER BY created_at DESC
         LIMIT 30`
      );
      return {
        marketingEnabled: Boolean(tenantRes.rows[0]?.marketing_enabled),
        monthlyCap: Number(tenantRes.rows[0]?.marketing_campaigns_per_month_cap ?? 2),
        campaigns: campaigns.rows,
      };
    });

    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to load campaigns" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "platform_admin"]);
    const tenantId = requireTenantId(user);
    const monthKey = new Date().toISOString().slice(0, 7);

    const body = await req.json();
    const parsed = CreateCampaignSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid campaign payload", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const result = await withTenant(tenantId, async (client) => {
      const tenantRes = await client.query(
        "SELECT id, marketing_enabled, marketing_campaigns_per_month_cap, kill_switch_active FROM tenants WHERE id = $1",
        [tenantId]
      );
      const tenant = tenantRes.rows[0];

      // PRD Quality Gate 6: marketing send with module locked MUST be blocked + audited
      if (!tenant?.marketing_enabled) {
        const blocked = await client.query(
          `INSERT INTO marketing_campaigns (tenant_id, month_key, title, body, status, blocked_reason, created_by)
           VALUES ($1, $2, $3, $4, 'blocked', 'marketing_module_locked', $5)
           RETURNING *`,
          [tenantId, monthKey, parsed.data.title, parsed.data.body, user.id]
        );
        await recordAuditEvent(client, {
          tenantId,
          actorUserId: user.id,
          action: "marketing.blocked_module_locked",
          entityType: "marketing_campaign",
          entityId: blocked.rows[0].id,
          details: { title: parsed.data.title },
        });
        return {
          status: 403,
          body: {
            error: "Marketing module is OFF/locked by default. Platform admin unlock + consent attestation required.",
            blocked: true,
            reason: "marketing_module_locked",
            campaign: blocked.rows[0],
          },
        };
      }

      // Guardrail check: no Rx medicine names, no cure claims, no medical advice
      const rxRows = await client.query(
        "SELECT name FROM medicines WHERE tenant_id = $1 AND is_rx = TRUE",
        [tenantId]
      );
      const guard = validateTemplateGuardrails({
        category: "marketing",
        body: parsed.data.body,
        tenantRxNames: rxRows.rows.map((r) => r.name),
      });

      if (!guard.passed) {
        const blocked = await client.query(
          `INSERT INTO marketing_campaigns (tenant_id, month_key, title, body, status, blocked_reason, created_by)
           VALUES ($1, $2, $3, $4, 'blocked', $5, $6)
           RETURNING *`,
          [tenantId, monthKey, parsed.data.title, parsed.data.body, guard.violations.join("; "), user.id]
        );
        await recordAuditEvent(client, {
          tenantId,
          actorUserId: user.id,
          action: "marketing.blocked_guardrail",
          entityType: "marketing_campaign",
          entityId: blocked.rows[0].id,
          details: { violations: guard.violations },
        });
        return {
          status: 422,
          body: {
            error: "Blocked by Pill Reminder marketing guardrails",
            blocked: true,
            violations: guard.violations,
            campaign: blocked.rows[0],
          },
        };
      }

      if (tenant.kill_switch_active) {
        return {
          status: 409,
          body: {
            error: "Cannot send marketing campaign while tenant kill switch is active.",
            blocked: true,
          },
        };
      }

      // Monthly cap check (default max 2/month)
      const cap = Number(tenant.marketing_campaigns_per_month_cap ?? 2);
      const monthCountRes = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM marketing_campaigns
         WHERE status = 'sent' AND month_key = $1`,
        [monthKey]
      );
      if ((monthCountRes.rows[0]?.cnt ?? 0) >= cap) {
        return {
          status: 429,
          body: {
            error: `Marketing cap reached: maximum ${cap} campaigns per month.`,
            blocked: true,
          },
        };
      }

      // Select ONLY patients with explicit separate marketing_consent = TRUE and status = 'active'
      const recipientsRes = await client.query(
        `SELECT id FROM patients
         WHERE status = 'active' AND marketing_consent = TRUE`
      );

      if ((recipientsRes.rowCount ?? 0) === 0) {
        return {
          status: 409,
          body: {
            error: "No active patients with separate marketing consent; campaign not sent.",
            blocked: true,
          },
        };
      }

      const tplRes = await client.query(
        `SELECT name FROM templates
         WHERE category = 'marketing' AND approval_status = 'approved' AND kill_switch_active = FALSE
         LIMIT 1`
      );
      const approvedTemplateName = (tplRes.rows[0]?.name as string | undefined) || undefined;

      const campaignRes = await client.query(
        `INSERT INTO marketing_campaigns (tenant_id, month_key, title, body, status, recipients_count, created_by)
         VALUES ($1, $2, $3, $4, 'sent', $5, $6)
         RETURNING *`,
        [
          tenantId,
          monthKey,
          parsed.data.title,
          parsed.data.body,
          recipientsRes.rowCount ?? 0,
          user.id,
        ]
      );
      const campaign = campaignRes.rows[0];

      await recordAuditEvent(client, {
        tenantId,
        actorUserId: user.id,
        action: "marketing.campaign_sent",
        entityType: "marketing_campaign",
        entityId: campaign.id,
        details: { recipients: recipientsRes.rowCount ?? 0 },
      });

      return {
        status: 201,
        campaign,
        approvedTemplateName,
        recipientIds: recipientsRes.rows.map((r) => r.id as string),
      };
    });

    if ("body" in result) {
      return NextResponse.json(result.body, { status: result.status });
    }

    let sent = 0;
    for (const patientId of result.recipientIds) {
      const res = await dispatchReminder({
        tenantId,
        patientId,
        reminderType: "marketing_campaign",
        category: "marketing",
        body: parsed.data.body,
        buttons: [{ id: "stop", title: "STOP" }],
        templateName: result.approvedTemplateName,
        idempotencyKey: `mkt:${result.campaign.id}:${patientId}`,
        bypassQuietHours: true,
      });
      if (res.status === "sent") sent++;
    }

    return NextResponse.json(
      { campaign: result.campaign, sent },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to process campaign" }, { status: 500 });
  }
}
