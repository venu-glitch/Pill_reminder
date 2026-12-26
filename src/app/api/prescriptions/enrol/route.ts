import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import QRCode from "qrcode";
import { AuthError, normalizeMobile, requireAuth, requireTenantId } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";

export interface DispensedMedicineInput {
  name: string;
  prescribedDirections: string;
  quantity?: number;
  timesPerDay?: number;
  courseDays?: number;
  suggestedTimes?: string[];
}

export async function GET(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "staff", "read_only"]);
    const tenantId = requireTenantId(user);

    const rows = await withTenant(tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, ${user.role === "read_only" ? "NULL::text AS token" : "token"},
                rx_reference, source, patient_name, patient_mobile,
                medicines_json, status, qr_opened_at, activated_at,
                activated_patient_id, referred_reason, expires_at, created_at
         FROM prescription_enrolments
         ORDER BY created_at DESC
         LIMIT 50`
      );
      return res.rows;
    });

    return NextResponse.json({ enrolments: rows });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to load prescription enrolments" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "staff"]);
    const tenantId = requireTenantId(user);
    const body = await req.json();

    const rxReference = String(body.rxReference || "").trim();
    if (!rxReference) {
      return NextResponse.json({ error: "rxReference (bill/prescription number) is required" }, { status: 400 });
    }

    const source = ["qr_manual", "receipt_handoff", "pos_api"].includes(body.source)
      ? body.source
      : "qr_manual";

    const rawMeds: DispensedMedicineInput[] = Array.isArray(body.medicines) ? body.medicines : [];
    if (rawMeds.length === 0 || !rawMeds[0]?.name?.trim()) {
      return NextResponse.json(
        { error: "At least one dispensed medicine name is required" },
        { status: 400 }
      );
    }

    // Medication Safety Rule: store exact dispensing directions verbatim; NEVER infer or guess missing directions.
    const medicines = rawMeds.map((m) => ({
      name: String(m.name || "").trim(),
      prescribedDirections: String(m.prescribedDirections || "").trim(),
      quantity: m.quantity && Number(m.quantity) > 0 ? Math.floor(Number(m.quantity)) : null,
      timesPerDay: m.timesPerDay && Number(m.timesPerDay) > 0 ? Number(m.timesPerDay) : null,
      courseDays: m.courseDays && Number(m.courseDays) > 0 ? Math.floor(Number(m.courseDays)) : null,
      suggestedTimes: Array.isArray(m.suggestedTimes)
        ? m.suggestedTimes.map((t) => String(t).trim()).filter(Boolean)
        : [],
    }));

    const expiresHours = Math.min(Math.max(Number(body.expiresHours || 72), 1), 168);
    const expiresAt = new Date(Date.now() + expiresHours * 3600 * 1000);
    const token = crypto.randomBytes(24).toString("base64url");

    const created = await withTenant(tenantId, async (client) => {
      const tRes = await client.query(
        "SELECT name, sponsor_name, phone, country_code, whatsapp_policy_approved, allowed_channels FROM tenants WHERE id = $1",
        [tenantId]
      );
      const tenant = tRes.rows[0];

      const rawPatientMobile = String(body.patientMobile || "").trim();
      const normalizedPatientMobile = rawPatientMobile
        ? normalizeMobile(rawPatientMobile, tenant?.country_code || "CA")
        : null;

      const ins = await client.query(
        `INSERT INTO prescription_enrolments (
          tenant_id, token, rx_reference, source, patient_name, patient_mobile,
          medicines_json, status, expires_at, created_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 'invited', $8, $9)
        RETURNING *`,
        [
          tenantId,
          token,
          rxReference,
          source,
          body.patientName ? String(body.patientName).trim() : null,
          normalizedPatientMobile,
          JSON.stringify(medicines),
          expiresAt.toISOString(),
          user.id,
        ]
      );

      await recordAuditEvent(client, {
        tenantId,
        actorUserId: user.id,
        action: "prescription.enrolment_created",
        entityType: "prescription_enrolment",
        entityId: ins.rows[0].id,
        details: { rxReference, source, medicineCount: medicines.length },
      });

      return { enrolment: ins.rows[0], tenant };
    });

    const origin = req.nextUrl.origin;
    const activationPath = `/activate/${token}`;
    const activationUrl = `${origin}${activationPath}`;
    const qrDataUrl = await QRCode.toDataURL(activationUrl, {
      width: 320,
      margin: 2,
      color: { dark: "#0f172a", light: "#ffffff" },
    });

    return NextResponse.json(
      {
        enrolment: created.enrolment,
        tenant: created.tenant,
        activationPath,
        activationUrl,
        qrDataUrl,
        receiptCopy: "Get free reminders for your prescribed medicines.",
      },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create prescription enrolment" },
      { status: 500 }
    );
  }
}
