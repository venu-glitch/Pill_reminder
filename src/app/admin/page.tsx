"use client";

import React, { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { ShieldAlert, Lock, Unlock, Activity } from "lucide-react";

interface AdminTenant {
  id: string;
  slug: string;
  name: string;
  country_code: string;
  currency: string;
  timezone: string;
  kill_switch_active: boolean;
  marketing_enabled: boolean;
  evening_reminder_addon: boolean;
  monthly_cost_cap_minor: number;
  cost_auto_paused: boolean;
  patient_count: number;
  dlq_count: number;
}

interface Heartbeat {
  worker_id: string;
  last_heartbeat_at: string;
  jobs_processed: number;
  dead_letter_count: number;
  status: string;
}

export default function PlatformAdminPage() {
  const [tenants, setTenants] = useState<AdminTenant[]>([]);
  const [heartbeats, setHeartbeats] = useState<Heartbeat[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  async function loadAdmin() {
    const res = await fetch("/api/admin/tenants");
    if (!res.ok) {
      setError("Platform Admin role required to access this console.");
      return;
    }
    const json = await res.json();
    setTenants(json.tenants || []);
    setHeartbeats(json.heartbeats || []);
  }

  useEffect(() => {
    loadAdmin();
  }, []);

  async function updateTenant(tenantId: string, patch: Record<string, unknown>) {
    setToast(null);
    const res = await fetch("/api/admin/tenants", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId, ...patch }),
    });
    if (res.ok) {
      setToast("Tenant control updated & audited.");
      await loadAdmin();
    } else {
      setToast("Update failed.");
    }
  }

  return (
    <AppShell>
      <div className="mb-5">
        <h1 className="text-xl font-bold text-slate-900">Platform Admin Console</h1>
        <p className="text-xs text-slate-500">
          Cross-tenant safety controls, marketing lock governance, kill switches, and scheduler heartbeats.
        </p>
      </div>

      {error && (
        <div className="mb-4 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      )}
      {toast && (
        <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900">
          {toast}
        </div>
      )}

      {/* Scheduler Heartbeats */}
      <div className="mb-6 rounded-2xl border border-slate-200 bg-white p-5">
        <div className="mb-3 flex items-center gap-2">
          <Activity className="h-5 w-5 text-teal-700" />
          <h2 className="text-base font-bold text-slate-900">Scheduler Heartbeats</h2>
        </div>
        {heartbeats.length === 0 ? (
          <p className="text-xs text-slate-500">
            No worker heartbeat recorded yet. Start worker via <code>npm run worker</code>.
          </p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {heartbeats.map((hb) => (
              <div
                key={hb.worker_id}
                className="rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs"
              >
                <div className="font-mono font-bold text-slate-900">{hb.worker_id}</div>
                <div className="text-slate-600">
                  Last beat: {new Date(hb.last_heartbeat_at).toLocaleString()} · Jobs:{" "}
                  {hb.jobs_processed} · DLQ: {hb.dead_letter_count}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Tenant Controls */}
      <div className="space-y-3">
        {tenants.map((t) => (
          <div
            key={t.id}
            className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 sm:flex-row sm:items-center"
          >
            <div>
              <div className="flex items-center gap-2">
                <span className="font-bold text-slate-900">{t.name}</span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700">
                  {t.slug} ({t.country_code} · {t.currency})
                </span>
              </div>
              <div className="mt-1 text-xs text-slate-500">
                Patients: {t.patient_count} · DLQ: {t.dlq_count} · TZ: {t.timezone}
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  updateTenant(t.id, { killSwitchActive: !t.kill_switch_active })
                }
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold text-white ${
                  t.kill_switch_active ? "bg-emerald-700" : "bg-red-700"
                }`}
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                {t.kill_switch_active ? "Clear Kill Switch" : "Activate Kill Switch"}
              </button>

              <button
                type="button"
                onClick={() =>
                  updateTenant(t.id, { marketingEnabled: !t.marketing_enabled })
                }
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 hover:bg-slate-50"
              >
                {t.marketing_enabled ? (
                  <>
                    <Lock className="h-3.5 w-3.5" /> Lock Marketing
                  </>
                ) : (
                  <>
                    <Unlock className="h-3.5 w-3.5" /> Unlock Marketing
                  </>
                )}
              </button>
            </div>
          </div>
        ))}
      </div>
    </AppShell>
  );
}
