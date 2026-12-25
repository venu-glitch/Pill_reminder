import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { runMigrations } from "../src/db/migrate";
import { seedDemoData, DEMO_TENANT_IN_ID, DEMO_TENANT_AE_ID } from "../src/db/seed";
import { closeAppPool, withTenant } from "../src/lib/db";
import { calculateRunOut, isWithinQuietHours } from "../src/lib/schedule-math";
import { enrolPatient, exportPatientData, deletePatientData } from "../src/lib/patients";

beforeAll(async () => {
  await runMigrations();
  await seedDemoData();
});

afterAll(async () => {
  await closeAppPool();
});

describe("Milestone 2: Patients, Medicines, Schedules, Consent Ledger, QR Enrolment", () => {
  it("Quality Gate 3 (math): 30 tablets, 2/day -> exact run-out and -3/-1/+2 refill alert dates", () => {
    const calc = calculateRunOut("2026-12-01", 30, 2);
    expect(calc.durationDays).toBe(15);
    expect(calc.runOutDate).toBe("2026-12-16");
    expect(calc.refillD3Date).toBe("2026-12-13");
    expect(calc.refillD1Date).toBe("2026-12-15");
    expect(calc.refillOverdue2Date).toBe("2026-12-18");
  });

  it("Evaluates overnight quiet hours accurately", () => {
    expect(isWithinQuietHours("22:00", "21:30", "07:30")).toBe(true);
    expect(isWithinQuietHours("06:45", "21:30", "07:30")).toBe(true);
    expect(isWithinQuietHours("08:00", "21:30", "07:30")).toBe(false);
    expect(isWithinQuietHours("21:00", "21:30", "07:30")).toBe(false);
  });

  it("Enrols synthetic patient in 4 fields, keeps marketing consent separate & unticked, records schedule_changes & consent invite", async () => {
    const testMobile = `+91900009${String(Math.floor(1000 + Math.random() * 8999))}`;
    const res = await enrolPatient(DEMO_TENANT_IN_ID, null, {
      mobile: testMobile,
      name: "Synthetic Counter Test",
      language: "hi",
      preferVoiceNote: true,
      enrolledVia: "counter",
      marketingConsent: false,
      outboundCallConsent: true,
      caregiver: {
        name: "Synthetic Daughter",
        mobile: "+919000088888",
        language: "hi",
      },
      medicines: [
        {
          name: "Metformin 500mg",
          quantity: 30,
          timesPerDay: 2,
          startDate: "2026-12-26",
        },
      ],
    });

    expect(res.patient.mobile).toBe(testMobile);
    expect(res.patient.marketing_consent).toBe(false);
    expect(res.patient.care_consent).toBe(false); // Requires patient YES tap
    expect(res.schedules[0].refillAlerts.runOutDate).toBe("2027-01-10");
    expect(res.caregiver?.refill_only).toBe(true);
    expect(res.consentInviteText).toContain("YES");
    expect(res.consentInviteText).toContain("STOP");

    // Verify Tenant B cannot export or delete Tenant A's patient
    const crossExport = await exportPatientData(DEMO_TENANT_AE_ID, null, res.patient.id);
    expect(crossExport).toBeNull();
    const crossDelete = await deletePatientData(DEMO_TENANT_AE_ID, null, res.patient.id);
    expect(crossDelete).toBe(false);

    // Tenant A can export & delete
    const ownExport = await exportPatientData(DEMO_TENANT_IN_ID, null, res.patient.id);
    expect(ownExport?.patient.id).toBe(res.patient.id);
    expect(ownExport?.schedules.length).toBe(1);

    // Verify schedule_changes audit exists
    const changes = await withTenant(DEMO_TENANT_IN_ID, async (client) => {
      const r = await client.query(
        "SELECT * FROM schedule_changes WHERE schedule_id = $1",
        [res.schedules[0].id]
      );
      return r.rows;
    });
    expect(changes.length).toBe(1);

    const deleted = await deletePatientData(DEMO_TENANT_IN_ID, null, res.patient.id);
    expect(deleted).toBe(true);
  });
});
