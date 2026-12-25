import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireAuth, requireTenantId } from "@/lib/auth";
import { withPlatformAdmin, withTenant } from "@/lib/db";

export async function GET(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "platform_admin"]);
    const limit = Math.min(Number(req.nextUrl.searchParams.get("limit") || 50), 200);
    const actionFilter = req.nextUrl.searchParams.get("action") || "";

    const rows =
      user.role === "platform_admin"
        ? await withPlatformAdmin(async (client) => {
            const res = await client.query(
              `SELECT a.*, u.name AS actor_name, t.name AS tenant_name
               FROM audit_log a
               LEFT JOIN users u ON u.id = a.actor_user_id
               LEFT JOIN tenants t ON t.id = a.tenant_id
               WHERE ($1 = '' OR a.action ILIKE '%' || $1 || '%')
               ORDER BY a.created_at DESC
               LIMIT $2`,
              [actionFilter, limit]
            );
            return res.rows;
          })
        : await withTenant(requireTenantId(user), async (client) => {
            const res = await client.query(
              `SELECT a.*, u.name AS actor_name
               FROM audit_log a
               LEFT JOIN users u ON u.id = a.actor_user_id
               WHERE ($1 = '' OR a.action ILIKE '%' || $1 || '%')
               ORDER BY a.created_at DESC
               LIMIT $2`,
              [actionFilter, limit]
            );
            return res.rows;
          });

    return NextResponse.json({ logs: rows });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to fetch audit logs" }, { status: 500 });
  }
}
