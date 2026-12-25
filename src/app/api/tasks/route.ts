import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireAuth, requireTenantId } from "@/lib/auth";
import { withTenant } from "@/lib/db";

export async function GET(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "staff", "read_only"]);
    const tenantId = requireTenantId(user);
    const statusFilter = req.nextUrl.searchParams.get("status") || "open";

    const data = await withTenant(tenantId, async (client) => {
      const tenantRes = await client.query(
        "SELECT name, currency, phone, kill_switch_active, cost_auto_paused FROM tenants WHERE id = $1",
        [tenantId]
      );
      const tenant = tenantRes.rows[0];

      const tasksRes = await client.query(
        `SELECT tk.*, p.name AS patient_name, p.mobile AS patient_mobile, p.language AS patient_language,
                p.outbound_call_consent, s.medicine_name, s.quantity, s.run_out_date
         FROM tasks tk
         JOIN patients p ON p.id = tk.patient_id
         LEFT JOIN schedules s ON s.id = tk.schedule_id
         WHERE ($1 = 'all' OR tk.status = $1)
         ORDER BY tk.priority ASC, tk.created_at DESC
         LIMIT 100`,
        [statusFilter]
      );

      const kpiRes = await client.query(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'open' AND task_type = 'refill')::int AS refills_due,
           COUNT(*) FILTER (WHERE status = 'open' AND task_type = 'help')::int AS help_requests,
           COUNT(*) FILTER (WHERE status = 'open' AND task_type = 'missed_dose')::int AS missed_doses,
           COALESCE(SUM(recovered_value_minor) FILTER (WHERE status = 'done' AND task_type = 'refill'), 0)::bigint AS revenue_recovered_minor
         FROM tasks`
      );

      return {
        tenant,
        kpis: {
          refillsDue: kpiRes.rows[0].refills_due,
          helpRequests: kpiRes.rows[0].help_requests,
          missedDoses: kpiRes.rows[0].missed_doses,
          revenueRecoveredMinor: Number(kpiRes.rows[0].revenue_recovered_minor),
          currency: tenant?.currency || "INR",
        },
        tasks: tasksRes.rows,
      };
    });

    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to load Today inbox" }, { status: 500 });
  }
}
