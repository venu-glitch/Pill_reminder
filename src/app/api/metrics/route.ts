import { NextRequest, NextResponse } from "next/server";
import { withPlatformAdmin } from "@/lib/db";

export async function GET(req: NextRequest) {
  const format = req.nextUrl.searchParams.get("format");

  try {
    const stats = await withPlatformAdmin(async (client) => {
      const counts = await client.query(`
        SELECT
          (SELECT COUNT(*)::int FROM tenants) AS tenants_total,
          (SELECT COUNT(*)::int FROM patients) AS patients_total,
          (SELECT COUNT(*)::int FROM reminders WHERE status IN ('sent', 'delivered', 'read')) AS reminders_sent_total,
          (SELECT COUNT(*)::int FROM reminders WHERE status = 'dead_letter') AS reminders_dlq_total,
          (SELECT COUNT(*)::int FROM reminders WHERE status = 'suppressed') AS reminders_suppressed_total,
          (SELECT COUNT(*)::int FROM tasks WHERE status = 'open') AS open_tasks_total
      `);
      const hb = await client.query(`
        SELECT worker_id, EXTRACT(EPOCH FROM (NOW() - last_heartbeat_at))::int AS age_seconds,
               jobs_processed, dead_letter_count, status
        FROM scheduler_heartbeats
        ORDER BY last_heartbeat_at DESC
        LIMIT 1
      `);
      return {
        ...counts.rows[0],
        heartbeat: hb.rows[0] || null,
      };
    });

    if (format === "json") {
      return NextResponse.json({ ok: true, dbUp: 1, ...stats });
    }

    const lines = [
      "# HELP pillloop_db_up PostgreSQL connectivity (1=up)",
      "# TYPE pillloop_db_up gauge",
      "pillloop_db_up 1",
      "# HELP pillloop_tenants_total Total registered pharmacy/hospital tenants",
      "# TYPE pillloop_tenants_total gauge",
      `pillloop_tenants_total ${stats.tenants_total}`,
      "# HELP pillloop_patients_total Total enrolled patients",
      "# TYPE pillloop_patients_total gauge",
      `pillloop_patients_total ${stats.patients_total}`,
      "# HELP pillloop_reminders_sent_total Total reminders sent/delivered/read",
      "# TYPE pillloop_reminders_sent_total counter",
      `pillloop_reminders_sent_total ${stats.reminders_sent_total}`,
      "# HELP pillloop_reminders_dlq_total Total reminders in dead-letter state",
      "# TYPE pillloop_reminders_dlq_total gauge",
      `pillloop_reminders_dlq_total ${stats.reminders_dlq_total}`,
      "# HELP pillloop_open_tasks_total Open staff tasks across tenants",
      "# TYPE pillloop_open_tasks_total gauge",
      `pillloop_open_tasks_total ${stats.open_tasks_total}`,
      "# HELP pillloop_scheduler_heartbeat_age_seconds Seconds since last worker heartbeat (-1 if never)",
      "# TYPE pillloop_scheduler_heartbeat_age_seconds gauge",
      `pillloop_scheduler_heartbeat_age_seconds ${stats.heartbeat ? stats.heartbeat.age_seconds : -1}`,
    ];

    return new NextResponse(lines.join("\n") + "\n", {
      status: 200,
      headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" },
    });
  } catch {
    return new NextResponse("pillloop_db_up 0\n", {
      status: 503,
      headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" },
    });
  }
}
