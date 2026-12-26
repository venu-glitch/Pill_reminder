"use client";

import React, { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { formatCurrencyMinor } from "@/lib/schedule-math";
import { Download, AlertTriangle, ShieldCheck, Receipt, Activity } from "lucide-react";

interface ReportPayload {
  tenant: {
    name: string;
    currency: string;
    country_code: string;
    monthly_cost_cap_minor: number;
    cost_auto_paused: boolean;
    kill_switch_active: boolean;
    marketing_enabled: boolean;
  };
  metrics: {
    deliveryRatePct: number;
    readRatePct: number;
    refillConversionPct: number;
    missedDoseRatePct: number;
    optOutRatePct: number;
    recoveredRevenueMinor: number;
    refillsCompleted: number;
  };
  reminders: {
    total_reminders: number;
    sent_count: number;
    delivered_count: number;
    read_count: number;
    failed_count: number;
    suppressed_count: number;
  };
  patients: {
    total_patients: number;
    active_patients: number;
    opted_out_patients: number;
    care_consented: number;
    marketing_consented: number;
  };
  rxFunnel?: {
    invitations_total: number;
    qr_opens_total: number;
    activations_total: number;
    referred_to_pharmacy_total: number;
  };
  costMeter: {
    month_key: string;
    utility_count: number;
    marketing_count: number;
    total_cost_minor: number;
    cap_minor: number;
    auto_paused_at: string | null;
  };
  invoices: Array<{
    id: string;
    month_key: string;
    currency: string;
    plan_fee_minor: number;
    evening_addon_fee_minor: number;
    message_passthrough_minor: number;
    utility_messages: number;
    marketing_messages: number;
    total_minor: number;
    status: string;
  }>;
}

export default function ReportsPage() {
  const [data, setData] = useState<ReportPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/reports")
      .then((r) => (r.ok ? r.json() : Promise.reject("Unable to load reports")))
      .then(setData)
      .catch((e) => setError(String(e)));
  }, []);

  const costPct = data
    ? Math.min(100, Math.round((data.costMeter.total_cost_minor / Math.max(1, data.costMeter.cap_minor)) * 100))
    : 0;

  return (
    <AppShell>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Reports &amp; Cost Meter</h1>
          <p className="text-xs text-slate-500">
            Delivery health, refill conversion, recovered revenue, and pass-through WhatsApp spend.
          </p>
        </div>
        <a
          href="/api/reports/export"
          className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white hover:bg-slate-800"
        >
          <Download className="h-4 w-4" /> Export CSV
        </a>
      </div>

      {error && (
        <div className="mb-4 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      )}

      {!data ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Loading pharmacy metrics...
        </div>
      ) : (
        <div className="space-y-6">
          {/* Core Owner KPIs */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
              <div className="text-xs font-semibold text-emerald-800">Recovered Revenue</div>
              <div className="mt-1 text-xl font-bold text-emerald-950">
                {formatCurrencyMinor(data.metrics.recoveredRevenueMinor, data.tenant.currency)}
              </div>
              <div className="text-[11px] text-emerald-700">
                {data.metrics.refillsCompleted} refills confirmed
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold text-slate-500">Delivery Rate</div>
              <div className="mt-1 text-xl font-bold text-slate-900">{data.metrics.deliveryRatePct}%</div>
              <div className="text-[11px] text-slate-500">
                {data.reminders.delivered_count}/{data.reminders.sent_count} sent
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold text-slate-500">Read Rate</div>
              <div className="mt-1 text-xl font-bold text-slate-900">{data.metrics.readRatePct}%</div>
              <div className="text-[11px] text-slate-500">{data.reminders.read_count} read</div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold text-slate-500">Refill Conversion</div>
              <div className="mt-1 text-xl font-bold text-teal-800">{data.metrics.refillConversionPct}%</div>
              <div className="text-[11px] text-slate-500">Refill replies → ready</div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold text-slate-500">Missed Dose Rate</div>
              <div className="mt-1 text-xl font-bold text-amber-700">{data.metrics.missedDoseRatePct}%</div>
              <div className="text-[11px] text-slate-500">From patient replies</div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-semibold text-slate-500">Opt-Out Rate</div>
              <div className="mt-1 text-xl font-bold text-slate-900">{data.metrics.optOutRatePct}%</div>
              <div className="text-[11px] text-slate-500">
                {data.patients.opted_out_patients}/{data.patients.total_patients} patients
              </div>
            </div>
          </div>

          {/* Prescription-Triggered Onboarding Funnel (Section 5 & 9) */}
          {data.rxFunnel && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">
                    Prescription-Triggered Activation Funnel
                  </h2>
                  <p className="text-xs text-slate-500">
                    Invitations → QR Opens → Schedule Confirmed &amp; Consented (responses are
                    self-reported, not clinical proof).
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="text-xs text-slate-500">Rx Invitations</div>
                  <div className="text-lg font-bold text-slate-900">
                    {data.rxFunnel.invitations_total}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="text-xs text-slate-500">QR Opens</div>
                  <div className="text-lg font-bold text-slate-900">
                    {data.rxFunnel.qr_opens_total}
                  </div>
                </div>
                <div className="rounded-xl bg-emerald-50 p-3">
                  <div className="text-xs text-emerald-700">Activated &amp; Confirmed</div>
                  <div className="text-lg font-bold text-emerald-900">
                    {data.rxFunnel.activations_total}
                  </div>
                </div>
                <div className="rounded-xl bg-amber-50 p-3">
                  <div className="text-xs text-amber-800">Referred to Pharmacy</div>
                  <div className="text-lg font-bold text-amber-950">
                    {data.rxFunnel.referred_to_pharmacy_total}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* WhatsApp Message Cost Meter */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity className="h-5 w-5 text-teal-700" />
                <h2 className="text-base font-bold text-slate-900">
                  Monthly WhatsApp Cost Meter ({data.costMeter.month_key})
                </h2>
              </div>
              {data.costMeter.auto_paused_at || data.tenant.cost_auto_paused ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-3 py-1 text-xs font-bold text-red-800">
                  <AlertTriangle className="h-3.5 w-3.5" /> Auto-paused at cap
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-800">
                  <ShieldCheck className="h-3.5 w-3.5" /> Within monthly cap
                </span>
              )}
            </div>

            <div className="mt-4">
              <div className="mb-1 flex justify-between text-xs font-semibold text-slate-600">
                <span>
                  Spent: {formatCurrencyMinor(data.costMeter.total_cost_minor, data.tenant.currency)}
                </span>
                <span>
                  Cap: {formatCurrencyMinor(data.costMeter.cap_minor, data.tenant.currency)} ({costPct}%)
                </span>
              </div>
              <div className="h-3 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className={`h-full transition-all ${
                    costPct >= 90 ? "bg-red-600" : costPct >= 70 ? "bg-amber-500" : "bg-teal-600"
                  }`}
                  style={{ width: `${costPct}%` }}
                />
              </div>
              <div className="mt-2 flex flex-wrap gap-4 text-xs text-slate-500">
                <span>Utility messages: {data.costMeter.utility_count}</span>
                <span>Marketing messages: {data.costMeter.marketing_count}</span>
                <span>Suppressed (STOP/quiet/cap): {data.reminders.suppressed_count}</span>
                <span>Dead-letter/failed: {data.reminders.failed_count}</span>
              </div>
            </div>
          </div>

          {/* Transparent Invoices (Plan + Pass-through WhatsApp charges separately) */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5">
            <div className="mb-3 flex items-center gap-2">
              <Receipt className="h-5 w-5 text-slate-700" />
              <h2 className="text-base font-bold text-slate-900">
                Billing &amp; Pass-Through Invoices
              </h2>
            </div>
            {data.invoices.length === 0 ? (
              <p className="text-sm text-slate-500">No invoices issued yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                      <th className="py-2 pr-4">Month</th>
                      <th className="py-2 pr-4">Platform Fee</th>
                      <th className="py-2 pr-4">Evening Add-on</th>
                      <th className="py-2 pr-4">WhatsApp Pass-through</th>
                      <th className="py-2 pr-4">Total</th>
                      <th className="py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.invoices.map((inv) => (
                      <tr key={inv.id} className="border-b border-slate-100">
                        <td className="py-2.5 pr-4 font-mono font-semibold">{inv.month_key}</td>
                        <td className="py-2.5 pr-4">
                          {formatCurrencyMinor(inv.plan_fee_minor, inv.currency)}
                        </td>
                        <td className="py-2.5 pr-4">
                          {formatCurrencyMinor(inv.evening_addon_fee_minor, inv.currency)}
                        </td>
                        <td className="py-2.5 pr-4">
                          {formatCurrencyMinor(inv.message_passthrough_minor, inv.currency)} (
                          {inv.utility_messages} util / {inv.marketing_messages} mkt)
                        </td>
                        <td className="py-2.5 pr-4 font-bold">
                          {formatCurrencyMinor(inv.total_minor, inv.currency)}
                        </td>
                        <td className="py-2.5">
                          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold uppercase text-slate-700">
                            {inv.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </AppShell>
  );
}
