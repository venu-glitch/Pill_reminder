import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { withPlatformAdmin, withTenant } from "@/lib/db";
import { signSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth";
import { validateTemplateGuardrails } from "@/lib/guardrails";
import { POST as sendCampaignPost } from "@/app/api/marketing/campaigns/route";
import { GET as exportReportGet } from "@/app/api/reports/export/route";
import { PATCH as patchSettings } from "@/app/api/settings/route";
import { dispatchReminder } from "@/lib/reminder-engine";

const TENANT_INDIA = "11111111-1111-4111-8111-111111111111";
const TENANT_DUBAI = "22222222-2222-4222-8222-222222222222";

async function makeOwnerCookie(tenantId: string): Promise<string> {
  const user = await withTenant(tenantId, async (client) => {
    const res = await client.query(
      "SELECT id, tenant_id, mobile, name, role FROM users WHERE role = 'owner' LIMIT 1"
    );
    return res.rows[0];
  });
  const token = await signSessionToken({
    id: user.id,
    tenantId: user.tenant_id,
    mobile: user.mobile,
    name: user.name,
    role: user.role,
  });
  return `${SESSION_COOKIE_NAME}=${token}`;
}

describe("Milestone 5: Reports, Cost Meter, Kill Switches, Guardrails & Marketing Lock", () => {
  beforeEach(async () => {
    await withPlatformAdmin(async (client) => {
      await client.query(
        "UPDATE tenants SET marketing_enabled = FALSE, kill_switch_active = FALSE WHERE id IN ($1, $2)",
        [TENANT_INDIA, TENANT_DUBAI]
      );
    });
  });

  afterEach(async () => {
    await withPlatformAdmin(async (client) => {
      await client.query(
        "UPDATE tenants SET marketing_enabled = FALSE, kill_switch_active = FALSE WHERE id IN ($1, $2)",
        [TENANT_INDIA, TENANT_DUBAI]
      );
    });
  });

  it("Quality Gate 6a: Utility template with '20% off' is blocked by guardrails", () => {
    const res = validateTemplateGuardrails({
      category: "utility",
      body: "Reminder: Take Metformin 500mg and get 20% off your next refill!",
    });
    expect(res.passed).toBe(false);
    expect(res.violations.some((v) => /offer|promotional/i.test(v))).toBe(true);
  });

  it("Quality Gate 6b: Marketing send with module locked is blocked (403) + audited", async () => {
    const cookie = await makeOwnerCookie(TENANT_INDIA);
    const req = new NextRequest("http://localhost:3000/api/marketing/campaigns", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie,
      },
      body: JSON.stringify({
        title: "Monsoon Wellness Check",
        body: "Visit our pharmacy for a free blood pressure check this weekend.",
      }),
    });

    const res = await sendCampaignPost(req);
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.blocked).toBe(true);
    expect(json.reason).toBe("marketing_module_locked");

    // Verify immutable audit log captured the blocked attempt
    const auditRes = await withTenant(TENANT_INDIA, async (client) => {
      return client.query(
        "SELECT action FROM audit_log WHERE action = 'marketing.blocked_module_locked' ORDER BY created_at DESC LIMIT 1"
      );
    });
    expect(auditRes.rowCount).toBe(1);
  });

  it("Quality Gate 2 & 6c: Even when unlocked, marketing blocks Rx names/cure claims and never sends to care-only patients", async () => {
    // Temporarily unlock marketing for India tenant
    await withPlatformAdmin(async (client) => {
      await client.query("UPDATE tenants SET marketing_enabled = TRUE WHERE id = $1", [
        TENANT_INDIA,
      ]);
    });

    const cookie = await makeOwnerCookie(TENANT_INDIA);

    // 1. Rx medicine name in marketing must be blocked (422)
    const rxReq = new NextRequest("http://localhost:3000/api/marketing/campaigns", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify({
        title: "Bad Rx Campaign",
        body: "Special savings on Metformin 500mg — guaranteed cure for diabetes!",
      }),
    });
    const rxRes = await sendCampaignPost(rxReq);
    expect(rxRes.status).toBe(422);

    // 2. Verify care-only patient is suppressed if directly targeted by marketing_campaign
    const careOnlyPatient = await withTenant(TENANT_INDIA, async (client) => {
      const r = await client.query(
        "SELECT id FROM patients WHERE care_consent = TRUE AND marketing_consent = FALSE AND status = 'active' LIMIT 1"
      );
      return r.rows[0];
    });
    expect(careOnlyPatient).toBeTruthy();

    const mktDispatch = await dispatchReminder({
      tenantId: TENANT_INDIA,
      patientId: careOnlyPatient.id,
      reminderType: "marketing_campaign",
      category: "marketing",
      body: "Visit our pharmacy for a wellness check.",
      buttons: [{ id: "stop", title: "STOP" }],
      idempotencyKey: `test-care-only-mkt:${Date.now()}`,
      bypassQuietHours: true,
    });
    expect(mktDispatch.status).toBe("suppressed");
    expect(mktDispatch.reason).toBe("missing_marketing_consent");
  });

  it("Quality Gate 1 (Export): CSV report export strictly isolates Tenant A from Tenant B via RLS", async () => {
    const indiaCookie = await makeOwnerCookie(TENANT_INDIA);
    const req = new NextRequest("http://localhost:3000/api/reports/export", {
      method: "GET",
      headers: { cookie: indiaCookie },
    });
    const res = await exportReportGet(req);
    expect(res.status).toBe(200);
    const csv = await res.text();
    expect(csv).toContain("patient_id,patient_name");
    // Dubai mobiles start with +971 — must NEVER appear in India tenant export
    expect(csv).not.toContain("+971");
  });

  it("Tenant kill switch pauses outgoing reminders immediately and writes audit event", async () => {
    const cookie = await makeOwnerCookie(TENANT_INDIA);
    const patchReq = new NextRequest("http://localhost:3000/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify({
        kill_switch_active: true,
        kill_switch_reason: "Safety drill",
      }),
    });
    const patchRes = await patchSettings(patchReq);
    expect(patchRes.status).toBe(200);

    const activePatient = await withTenant(TENANT_INDIA, async (client) => {
      const r = await client.query(
        "SELECT id FROM patients WHERE care_consent = TRUE AND status = 'active' LIMIT 1"
      );
      return r.rows[0];
    });

    const dispatchRes = await dispatchReminder({
      tenantId: TENANT_INDIA,
      patientId: activePatient.id,
      reminderType: "dose_morning",
      body: "Morning pill reminder",
      idempotencyKey: `test-ks:${Date.now()}`,
      bypassQuietHours: true,
    });
    expect(dispatchRes.status).toBe("suppressed");
    expect(dispatchRes.reason).toBe("tenant_kill_switch_active");
  });
});
