import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireAuth, requireTenantId } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";

function csvCell(val: unknown): string {
  let s = String(val ?? "");
  const isE164Phone = /^\+\d{7,15}$/.test(s);
  if (!isE164Phone && /^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export async function GET(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "staff", "read_only"]);
    const tenantId = requireTenantId(user);

    const rows = await withTenant(tenantId, async (client) => {
      const res = await client.query(
        `SELECT p.id AS patient_id, p.name AS patient_name, p.mobile, p.status AS patient_status,
                p.language, p.care_consent, p.marketing_consent,
                s.medicine_name, s.quantity, s.times_per_day, s.run_out_date, s.status AS schedule_status
         FROM patients p
         LEFT JOIN schedules s ON s.patient_id = p.id
         ORDER BY p.created_at DESC`
      );

      await recordAuditEvent(client, {
        tenantId,
        actorUserId: user.id,
        action: "report.exported_csv",
        entityType: "tenant",
        entityId: tenantId,
        details: { rowCount: res.rowCount ?? 0 },
      });

      return res.rows;
    });

    const headers = [
      "patient_id",
      "patient_name",
      "mobile",
      "patient_status",
      "language",
      "care_consent",
      "marketing_consent",
      "medicine_name",
      "quantity",
      "times_per_day",
      "run_out_date",
      "schedule_status",
    ];

    const lines = [
      headers.join(","),
      ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(",")),
    ];

    return new NextResponse(lines.join("\n"), {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="pill-reminder-report-${tenantId.slice(0, 8)}.csv"`,
      },
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to export report" }, { status: 500 });
  }
}
