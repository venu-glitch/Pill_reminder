import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireAuth, requireTenantId } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { enrolPatient, EnrolPatientSchema } from "@/lib/patients";

export async function GET(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "staff", "read_only"]);
    const tenantId = requireTenantId(user);
    const q = (req.nextUrl.searchParams.get("q") || "").trim();
    const limit = Math.min(Number(req.nextUrl.searchParams.get("limit") || 100), 200);

    const patients = await withTenant(tenantId, async (client) => {
      const res = await client.query(
        `SELECT p.*,
                (SELECT COUNT(*)::int FROM schedules s WHERE s.patient_id = p.id AND s.status = 'active') AS active_schedules,
                (SELECT MIN(s.run_out_date) FROM schedules s WHERE s.patient_id = p.id AND s.status = 'active') AS next_run_out_date
         FROM patients p
         WHERE ($1 = '' OR p.name ILIKE '%' || $1 || '%' OR p.mobile ILIKE '%' || $1 || '%')
         ORDER BY p.created_at DESC
         LIMIT $2`,
        [q, limit]
      );
      return res.rows;
    });

    return NextResponse.json({ patients });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to fetch patients" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "staff"]);
    const tenantId = requireTenantId(user);
    const body = EnrolPatientSchema.parse(await req.json());
    const result = await enrolPatient(tenantId, user.id, body);
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : "Failed to enrol patient";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
