import { NextResponse } from "next/server";
import { withPlatformAdmin } from "@/lib/db";

export async function GET() {
  const start = Date.now();
  try {
    const health = await withPlatformAdmin(async (client) => {
      await client.query("SELECT 1");
      const hb = await client.query(
        `SELECT worker_id, last_heartbeat_at, jobs_processed, dead_letter_count, status,
                EXTRACT(EPOCH FROM (NOW() - last_heartbeat_at))::int AS seconds_since_heartbeat
         FROM scheduler_heartbeats
         ORDER BY last_heartbeat_at DESC
         LIMIT 1`
      );
      return hb.rows[0] || null;
    });

    const heartbeatStale =
      !health || Number(health.seconds_since_heartbeat) > 600;

    return NextResponse.json({
      status: heartbeatStale ? "degraded" : "ok",
      db: "ok",
      latencyMs: Date.now() - start,
      scheduler: health
        ? {
            workerId: health.worker_id,
            lastHeartbeatAt: health.last_heartbeat_at,
            secondsSinceHeartbeat: health.seconds_since_heartbeat,
            jobsProcessed: health.jobs_processed,
            deadLetterCount: health.dead_letter_count,
            alert: heartbeatStale
              ? "Scheduler heartbeat stale (>10 min)"
              : null,
          }
        : { alert: "No scheduler heartbeat recorded" },
    });
  } catch (err) {
    return NextResponse.json(
      {
        status: "error",
        error: err instanceof Error ? err.message : "Health check failed",
      },
      { status: 503 }
    );
  }
}
