import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireAuth, requireTenantId } from "@/lib/auth";
import { withTenant } from "@/lib/db";

export async function GET(req: NextRequest) {
  try {
    const user = await requireAuth(req, ["owner", "staff", "read_only"]);
    const tenantId = requireTenantId(user);
    const monthKey = new Date().toISOString().slice(0, 7);

    const report = await withTenant(tenantId, async (client) => {
      const tenantRes = await client.query(
        `SELECT id, name, country_code, currency, timezone, phone,
                monthly_cost_cap_minor, cost_auto_paused, kill_switch_active,
                marketing_enabled, evening_reminder_addon,
                quiet_hours_enabled, quiet_hours_start, quiet_hours_end
         FROM tenants WHERE id = $1`,
        [tenantId]
      );
      const tenant = tenantRes.rows[0];

      const reminderStats = await client.query(
        `SELECT
           COUNT(*)::int AS total_reminders,
           COUNT(*) FILTER (WHERE status IN ('sent', 'delivered', 'read'))::int AS sent_count,
           COUNT(*) FILTER (WHERE status IN ('delivered', 'read'))::int AS delivered_count,
           COUNT(*) FILTER (WHERE status = 'read')::int AS read_count,
           COUNT(*) FILTER (WHERE status IN ('failed', 'dead_letter'))::int AS failed_count,
           COUNT(*) FILTER (WHERE status = 'suppressed')::int AS suppressed_count,
           COUNT(*) FILTER (WHERE reminder_type IN ('refill_d3', 'refill_d1', 'refill_overdue2'))::int AS refill_reminders_sent
         FROM reminders`
      );

      const patientStats = await client.query(
        `SELECT
           COUNT(*)::int AS total_patients,
           COUNT(*) FILTER (WHERE status = 'active')::int AS active_patients,
           COUNT(*) FILTER (WHERE status = 'opted_out')::int AS opted_out_patients,
           COUNT(*) FILTER (WHERE care_consent = TRUE)::int AS care_consented,
           COUNT(*) FILTER (WHERE marketing_consent = TRUE)::int AS marketing_consented
         FROM patients`
      );

      const replyStats = await client.query(
        `SELECT
           COUNT(*) FILTER (WHERE action = 'taken')::int AS taken_count,
           COUNT(*) FILTER (WHERE action = 'missed')::int AS missed_count,
           COUNT(*) FILTER (WHERE action = 'remind_later')::int AS remind_later_count,
           COUNT(*) FILTER (WHERE action = 'pause')::int AS pause_count,
           COUNT(*) FILTER (WHERE action = 'refill')::int AS refill_requested_count,
           COUNT(*) FILTER (WHERE action = 'help')::int AS help_count,
           COUNT(*) FILTER (WHERE action = 'stop')::int AS stop_count
         FROM replies`
      );

      const rxFunnelRes = await client.query(
        `SELECT
           COUNT(*)::int AS invitations_total,
           COUNT(*) FILTER (WHERE qr_opened_at IS NOT NULL OR status IN ('qr_opened', 'activated', 'referred_to_pharmacy'))::int AS qr_opens_total,
           COUNT(*) FILTER (WHERE status = 'activated')::int AS activations_total,
           COUNT(*) FILTER (WHERE status = 'referred_to_pharmacy')::int AS referred_to_pharmacy_total
         FROM prescription_enrolments`
      );

      const revenueStats = await client.query(
        `SELECT
           COUNT(*) FILTER (WHERE task_type = 'refill' AND status = 'done')::int AS refills_completed,
           COALESCE(SUM(recovered_value_minor) FILTER (WHERE status = 'done'), 0)::int AS recovered_revenue_minor
         FROM tasks`
      );

      const costRes = await client.query(
        `SELECT month_key, utility_count, marketing_count, total_cost_minor, cap_minor, auto_paused_at
         FROM message_costs
         WHERE month_key = $1`,
        [monthKey]
      );

      const invoicesRes = await client.query(
        `SELECT id, month_key, currency, plan_fee_minor, evening_addon_fee_minor,
                message_passthrough_minor, utility_messages, marketing_messages,
                total_minor, status, issued_at
         FROM invoices
         ORDER BY month_key DESC
         LIMIT 6`
      );

      const rs = reminderStats.rows[0];
      const ps = patientStats.rows[0];
      const rep = replyStats.rows[0];
      const rev = revenueStats.rows[0];

      const deliveryRatePct =
        rs.sent_count > 0 ? Math.round((rs.delivered_count / rs.sent_count) * 1000) / 10 : 0;
      const readRatePct =
        rs.delivered_count > 0 ? Math.round((rs.read_count / rs.delivered_count) * 1000) / 10 : 0;
      const optOutRatePct =
        ps.total_patients > 0
          ? Math.round((ps.opted_out_patients / ps.total_patients) * 1000) / 10
          : 0;
      const doseTotal = rep.taken_count + rep.missed_count;
      const missedDoseRatePct =
        doseTotal > 0 ? Math.round((rep.missed_count / doseTotal) * 1000) / 10 : 0;
      const refillConversionPct =
        rs.refill_reminders_sent > 0
          ? Math.round((rev.refills_completed / rs.refill_reminders_sent) * 1000) / 10
          : rev.refills_completed > 0
          ? 100
          : 0;

      return {
        tenant,
        metrics: {
          deliveryRatePct,
          readRatePct,
          refillConversionPct,
          missedDoseRatePct,
          optOutRatePct,
          recoveredRevenueMinor: rev.recovered_revenue_minor,
          refillsCompleted: rev.refills_completed,
        },
        reminders: rs,
        patients: ps,
        replies: rep,
        rxFunnel: rxFunnelRes.rows[0],
        costMeter: costRes.rows[0] || {
          month_key: monthKey,
          utility_count: 0,
          marketing_count: 0,
          total_cost_minor: 0,
          cap_minor: tenant?.monthly_cost_cap_minor ?? 500000,
          auto_paused_at: null,
        },
        invoices: invoicesRes.rows,
      };
    });

    return NextResponse.json(report);
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Failed to load reports" }, { status: 500 });
  }
}
