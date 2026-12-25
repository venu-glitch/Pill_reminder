import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireAuth, requireTenantId } from "@/lib/auth";
import { exportPatientData } from "@/lib/patients";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth(req, ["owner", "staff"]);
    const tenantId = requireTenantId(user);
    const { id } = await context.params;
    const bundle = await exportPatientData(tenantId, user.id, id);
    if (!bundle) {
      return NextResponse.json({ error: "Patient not found" }, { status: 404 });
    }
    return new NextResponse(JSON.stringify(bundle, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="patient-${id}-export.json"`,
      },
    });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to export patient data" }, { status: 500 });
  }
}
