import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { runMigrations } from "../src/db/migrate";
import { seedDemoData, DEMO_TENANT_IN_ID, DEMO_TENANT_AE_ID } from "../src/db/seed";
import { withTenant, withPlatformAdmin, closeAppPool } from "../src/lib/db";
import { requestOtp, verifyOtp, verifySessionToken } from "../src/lib/auth";
import { recordAuditEvent } from "../src/lib/audit";

beforeAll(async () => {
  await runMigrations();
  await seedDemoData();
});

afterAll(async () => {
  await closeAppPool();
});

describe("Milestone 1: Foundation — Auth OTP, Roles, Postgres RLS Isolation, Audit Log, Demo Seed", () => {
  it("Quality Gate 1: Enforces strict Postgres RLS tenant isolation (Tenant A cannot access Tenant B data)", async () => {
    const inPatients = await withTenant(DEMO_TENANT_IN_ID, async (client) => {
      const res = await client.query("SELECT id, tenant_id, mobile FROM patients");
      return res.rows;
    });
    const aePatients = await withTenant(DEMO_TENANT_AE_ID, async (client) => {
      const res = await client.query("SELECT id, tenant_id, mobile FROM patients");
      return res.rows;
    });

    expect(inPatients.length).toBeGreaterThanOrEqual(50);
    expect(aePatients.length).toBeGreaterThanOrEqual(10);
    expect(inPatients.every((p) => p.tenant_id === DEMO_TENANT_IN_ID)).toBe(true);
    expect(aePatients.every((p) => p.tenant_id === DEMO_TENANT_AE_ID)).toBe(true);

    // Attempt direct cross-tenant SELECT by Tenant B patient ID from Tenant A context
    const targetAePatientId = aePatients[0].id;
    const crossRead = await withTenant(DEMO_TENANT_IN_ID, async (client) => {
      const res = await client.query("SELECT * FROM patients WHERE id = $1", [
        targetAePatientId,
      ]);
      return res.rows;
    });
    expect(crossRead.length).toBe(0);

    // Attempt direct cross-tenant UPDATE from Tenant A context
    const crossUpdateCount = await withTenant(DEMO_TENANT_IN_ID, async (client) => {
      const res = await client.query(
        "UPDATE patients SET name = 'HACKED' WHERE id = $1",
        [targetAePatientId]
      );
      return res.rowCount;
    });
    expect(crossUpdateCount).toBe(0);

    // Attempt cross-tenant INSERT with Tenant B's tenant_id inside Tenant A context
    await expect(
      withTenant(DEMO_TENANT_IN_ID, async (client) => {
        await client.query(
          `INSERT INTO patients (tenant_id, mobile, name) VALUES ($1, '+971500009999', 'Cross Tenant Intruder')`,
          [DEMO_TENANT_AE_ID]
        );
      })
    ).rejects.toThrow();
  });

  it("Completes passwordless mobile OTP login and issues valid signed session JWT", async () => {
    await withPlatformAdmin(async (client) => {
      await client.query("DELETE FROM otp_codes WHERE mobile = '+919000000001'");
    });
    const otpReq = await requestOtp("+919000000001");
    expect(otpReq.sent).toBe(true);
    expect(otpReq.demoOtp).toMatch(/^\d{6}$/);

    // Wrong OTP must fail
    await expect(verifyOtp("+919000000001", "000000")).rejects.toThrow("Invalid OTP");

    // Correct OTP succeeds
    const { user, token } = await verifyOtp("+919000000001", otpReq.demoOtp!);
    expect(user.role).toBe("owner");
    expect(user.tenantId).toBe(DEMO_TENANT_IN_ID);

    const verified = await verifySessionToken(token);
    expect(verified?.id).toBe(user.id);
    expect(verified?.tenantId).toBe(DEMO_TENANT_IN_ID);

    // Replay of consumed OTP must fail
    await expect(verifyOtp("+919000000001", otpReq.demoOtp!)).rejects.toThrow(
      "OTP already used"
    );
  });

  it("Enforces append-only immutability on audit_log and consents ledgers", async () => {
    const auditId = await withTenant(DEMO_TENANT_IN_ID, async (client) => {
      await recordAuditEvent(client, {
        tenantId: DEMO_TENANT_IN_ID,
        action: "test.immutability_check",
        entityType: "tenant",
        entityId: DEMO_TENANT_IN_ID,
      });
      const res = await client.query(
        "SELECT id FROM audit_log WHERE action = 'test.immutability_check' ORDER BY created_at DESC LIMIT 1"
      );
      return res.rows[0].id;
    });

    await expect(
      withTenant(DEMO_TENANT_IN_ID, async (client) => {
        await client.query("DELETE FROM audit_log WHERE id = $1", [auditId]);
      })
    ).rejects.toThrow(/append-only/);

    await expect(
      withPlatformAdmin(async (client) => {
        await client.query("UPDATE consents SET status = 'revoked' WHERE id = (SELECT id FROM consents LIMIT 1)");
      })
    ).rejects.toThrow(/append-only/);
  });

  it("Enforces PII minimisation: patients table has no diagnosis column", async () => {
    const cols = await withPlatformAdmin(async (client) => {
      const res = await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'patients'`
      );
      return res.rows.map((r) => r.column_name);
    });
    expect(cols).not.toContain("diagnosis");
    expect(cols).not.toContain("condition");
  });

  it("Verifies marketing is OFF/locked by default for all seeded tenants", async () => {
    const tenants = await withPlatformAdmin(async (client) => {
      const res = await client.query("SELECT slug, marketing_enabled FROM tenants");
      return res.rows;
    });
    expect(tenants.length).toBeGreaterThanOrEqual(2);
    expect(tenants.every((t) => t.marketing_enabled === false)).toBe(true);
  });
});
