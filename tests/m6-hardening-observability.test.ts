import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { withTenant } from "@/lib/db";
import { enrolPatient, deletePatientData } from "@/lib/patients";
import { getLanguagePack } from "@/i18n";
import { validateTemplateGuardrails } from "@/lib/guardrails";
import { GET as getVoiceNote } from "@/app/api/voice-notes/[lang]/[type]/route";
import { GET as getMetrics } from "@/app/api/metrics/route";
import { SESSION_COOKIE_NAME, signSessionToken } from "@/lib/auth";

const DEMO_TENANT_IN_ID = "11111111-1111-4111-8111-111111111111";

describe("Milestone 6: Hardening — Timed Enrolment, EN/HI Pack, Zero Medical Advice, 50 Demo Patients & Observability", () => {
  it("Quality Gate 4: Staff enrolment completes well under 30s SLA with automatic run-out math", async () => {
    const t0 = performance.now();
    const res = await enrolPatient(DEMO_TENANT_IN_ID, null, {
      mobile: "+919876543299",
      name: "Timed Enrol Synthetic",
      medicines: [
        {
          name: "Metformin 500mg",
          quantity: 30,
          timesPerDay: 2,
        },
      ],
      language: "hi",
      preferVoiceNote: true,
      marketingConsent: false,
      outboundCallConsent: false,
      enrolledVia: "counter",
    });
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(30_000);
    expect(res.schedules[0].quantity).toBe(30);
    expect(Number(res.schedules[0].times_per_day)).toBe(2);

    await deletePatientData(DEMO_TENANT_IN_ID, null, res.patient.id);
  });

  it("Quality Gate 5 & 7: EN & HI packs have max 3 buttons, zero medical advice, and valid WAV voice notes", async () => {
    for (const lang of ["en", "hi"] as const) {
      const pack = getLanguagePack(lang);
      const keys = [
        "consent_invite",
        "dose_morning",
        "dose_evening",
        "refill_d3",
        "refill_d1",
        "refill_overdue2",
        "caregiver_refill",
        "refill_ready",
        "help_auto_reply",
      ] as const;

      for (const k of keys) {
        const tpl = pack[k];
        const btnCount = Object.keys(tpl.buttons || {}).length;
        expect(btnCount).toBeLessThanOrEqual(3);

        const guard = validateTemplateGuardrails({
          category: "utility",
          body: tpl.body,
          buttons: Object.values(tpl.buttons || {}),
        });
        expect(guard.passed).toBe(true);
      }

      // Verify voice note endpoint returns real audio/wav bytes
      const vnReq = new NextRequest(
        `http://localhost:3000/api/voice-notes/${lang}/dose_morning`
      );
      const vnRes = await getVoiceNote(vnReq, {
        params: Promise.resolve({ lang, type: "dose_morning" }),
      });
      expect(vnRes.status).toBe(200);
      expect(vnRes.headers.get("content-type")).toContain("audio/wav");
      const buf = new Uint8Array(await vnRes.arrayBuffer());
      // RIFF header check
      expect(String.fromCharCode(buf[0], buf[1], buf[2], buf[3])).toBe("RIFF");
    }
  });

  it("Quality Gate 10: Demo India tenant has >= 50 synthetic patients ready for 2-min demo", async () => {
    const count = await withTenant(DEMO_TENANT_IN_ID, async (client) => {
      const r = await client.query("SELECT COUNT(*)::int AS cnt FROM patients");
      return r.rows[0].cnt as number;
    });
    expect(count).toBeGreaterThanOrEqual(50);
  });

  it("Observability: /api/metrics requires platform_admin and returns Prometheus & JSON metrics with dbUp=1", async () => {
    const unauthRes = await getMetrics(new NextRequest("http://localhost:3000/api/metrics"));
    expect(unauthRes.status).toBe(401);

    const adminToken = await signSessionToken({
      id: "00000000-0000-4000-8000-000000000001",
      tenantId: null,
      mobile: "+919999900000",
      name: "Platform Admin",
      role: "platform_admin",
    });
    const cookie = `${SESSION_COOKIE_NAME}=${adminToken}`;

    const promRes = await getMetrics(
      new NextRequest("http://localhost:3000/api/metrics", { headers: { cookie } })
    );
    expect(promRes.status).toBe(200);
    const promText = await promRes.text();
    expect(promText).toContain("pillloop_db_up 1");
    expect(promText).toContain("pillloop_tenants_total");

    const jsonRes = await getMetrics(
      new NextRequest("http://localhost:3000/api/metrics?format=json", {
        headers: { cookie },
      })
    );
    expect(jsonRes.status).toBe(200);
    const json = await jsonRes.json();
    expect(json.ok).toBe(true);
    expect(json.dbUp).toBe(1);
    expect(json.tenants_total).toBeGreaterThanOrEqual(2);
  });
});
