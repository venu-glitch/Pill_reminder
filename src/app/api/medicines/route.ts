import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireAuth, requireTenantId } from "@/lib/auth";
import { withTenant } from "@/lib/db";

export async function GET(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "staff", "read_only"]);
    const tenantId = requireTenantId(user);
    const q = (req.nextUrl.searchParams.get("q") || "").trim();

    const medicines = await withTenant(tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, name, default_quantity, default_times_per_day, unit_price_minor, is_rx, usage_count
         FROM medicines
         WHERE ($1 = '' OR name ILIKE '%' || $1 || '%')
         ORDER BY usage_count DESC, name ASC
         LIMIT 25`,
        [q]
      );
      return res.rows;
    });

    return NextResponse.json({ medicines });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to load medicines" }, { status: 500 });
  }
}
