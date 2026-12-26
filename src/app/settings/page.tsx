"use client";

import React, { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { ShieldAlert, Lock, Unlock, Save, Megaphone, Power } from "lucide-react";

interface TenantSettings {
  id: string;
  name: string;
  phone: string;
  currency: string;
  timezone: string;
  default_morning_time: string;
  evening_reminder_addon: boolean;
  quiet_hours_enabled: boolean;
  quiet_hours_start: string;
  quiet_hours_end: string;
  kill_switch_active: boolean;
  kill_switch_reason: string | null;
  monthly_cost_cap_minor: number;
  marketing_enabled: boolean;
}

interface Campaign {
  id: string;
  title: string;
  body: string;
  status: string;
  blocked_reason: string | null;
  recipients_count: number;
  created_at: string;
}

export default function SettingsPage() {
  const [tenant, setTenant] = useState<TenantSettings | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Marketing form
  const [mktTitle, setMktTitle] = useState("");
  const [mktBody, setMktBody] = useState("");

  async function loadAll() {
    const [sRes, cRes] = await Promise.all([
      fetch("/api/settings"),
      fetch("/api/marketing/campaigns"),
    ]);
    if (sRes.ok) {
      const sJson = await sRes.json();
      setTenant(sJson.tenant);
    }
    if (cRes.ok) {
      const cJson = await cRes.json();
      setCampaigns(cJson.campaigns || []);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function saveSettings(patch: Record<string, unknown>) {
    setSaving(true);
    setToast(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const json = await res.json();
      if (res.ok) {
        setTenant(json.tenant);
        setToast("Settings saved & audited.");
      } else {
        setToast(json.error || "Failed to update settings");
      }
    } finally {
      setSaving(false);
    }
  }

  async function sendCampaign(e: React.FormEvent) {
    e.preventDefault();
    setToast(null);
    const res = await fetch("/api/marketing/campaigns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: mktTitle, body: mktBody }),
    });
    const json = await res.json();
    if (res.ok) {
      setToast(`Marketing campaign sent to ${json.sent} opted-in patients.`);
      setMktTitle("");
      setMktBody("");
    } else {
      setToast(`Blocked: ${json.error || "Guardrail violation"}`);
    }
    await loadAll();
  }

  return (
    <AppShell>
      <div className="mb-5">
        <h1 className="text-xl font-bold text-slate-900">Settings, Kill Switches &amp; Guardrails</h1>
        <p className="text-xs text-slate-500">
          White-label pharmacy branding, quiet hours, cost caps, kill switch, and locked marketing module.
        </p>
      </div>

      {toast && (
        <div className="mb-4 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm font-medium text-teal-900">
          {toast}
        </div>
      )}

      {!tenant ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Loading settings...
        </div>
      ) : (
        <div className="space-y-6">
          {/* Emergency Kill Switch */}
          <div
            className={`rounded-2xl border p-5 ${
              tenant.kill_switch_active
                ? "border-red-400 bg-red-50"
                : "border-slate-200 bg-white"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <ShieldAlert
                  className={`mt-0.5 h-6 w-6 ${
                    tenant.kill_switch_active ? "text-red-700" : "text-slate-600"
                  }`}
                />
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Pharmacy Emergency Kill Switch
                  </h2>
                  <p className="text-xs text-slate-600">
                    Instantly pauses ALL outgoing dose &amp; refill reminders for {tenant.name}.
                    Safe help auto-replies remain active. Every toggle is recorded in the immutable audit log.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  saveSettings({
                    kill_switch_active: !tenant.kill_switch_active,
                    kill_switch_reason: !tenant.kill_switch_active
                      ? "Owner emergency pause"
                      : null,
                  })
                }
                className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-white ${
                  tenant.kill_switch_active
                    ? "bg-emerald-700 hover:bg-emerald-800"
                    : "bg-red-700 hover:bg-red-800"
                }`}
              >
                <Power className="h-4 w-4" />
                {tenant.kill_switch_active ? "Resume All Sends" : "Pause All Sends"}
              </button>
            </div>
          </div>

          {/* Pharmacy & Scheduling Controls */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5">
            <h2 className="mb-4 text-base font-bold text-slate-900">
              Branding, Schedule &amp; Cost Cap
            </h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-xs font-semibold text-slate-700">
                Pharmacy Display Name
                <input
                  value={tenant.name}
                  onChange={(e) => setTenant({ ...tenant, name: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-700">
                Helpline Phone
                <input
                  value={tenant.phone}
                  onChange={(e) => setTenant({ ...tenant, phone: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-700">
                Default Morning Reminder Time ({tenant.timezone})
                <input
                  value={tenant.default_morning_time}
                  onChange={(e) =>
                    setTenant({ ...tenant, default_morning_time: e.target.value })
                  }
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-700">
                Monthly WhatsApp Cost Cap ({tenant.currency} minor units)
                <input
                  type="number"
                  value={tenant.monthly_cost_cap_minor}
                  onChange={(e) =>
                    setTenant({
                      ...tenant,
                      monthly_cost_cap_minor: Number(e.target.value),
                    })
                  }
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </label>
              <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={tenant.quiet_hours_enabled}
                  onChange={(e) =>
                    setTenant({ ...tenant, quiet_hours_enabled: e.target.checked })
                  }
                />
                Quiet Hours ({tenant.quiet_hours_start} – {tenant.quiet_hours_end})
              </label>
              <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={tenant.evening_reminder_addon}
                  onChange={(e) =>
                    setTenant({
                      ...tenant,
                      evening_reminder_addon: e.target.checked,
                    })
                  }
                />
                Paid Evening Reminder Add-on (20:00)
              </label>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() =>
                saveSettings({
                  name: tenant.name,
                  phone: tenant.phone,
                  default_morning_time: tenant.default_morning_time,
                  evening_reminder_addon: tenant.evening_reminder_addon,
                  quiet_hours_enabled: tenant.quiet_hours_enabled,
                  monthly_cost_cap_minor: tenant.monthly_cost_cap_minor,
                })
              }
              className="mt-4 inline-flex items-center gap-2 rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-teal-800"
            >
              <Save className="h-4 w-4" /> Save Settings
            </button>
          </div>

          {/* Marketing Module — Built, OFF/Locked by Default */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Megaphone className="h-5 w-5 text-slate-700" />
                <h2 className="text-base font-bold text-slate-900">
                  Marketing Module (Built, OFF / Locked by Default)
                </h2>
              </div>
              {tenant.marketing_enabled ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-900">
                  <Unlock className="h-3.5 w-3.5" /> Unlocked (Separate Consent Only)
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-3 py-1 text-xs font-bold text-slate-800">
                  <Lock className="h-3.5 w-3.5" /> Locked by Default
                </span>
              )}
            </div>
            <p className="mb-4 text-xs text-slate-600">
              Care reminders and marketing are strictly separated. When locked, any send attempt is
              blocked and written to the audit log. Even when unlocked by Platform Admin, Pill Reminder
              blocks Rx medicine names, cure claims, and care-only patients.
            </p>

            <form onSubmit={sendCampaign} className="space-y-3">
              <input
                required
                placeholder="Campaign title (e.g. Monsoon Wellness Check)"
                value={mktTitle}
                onChange={(e) => setMktTitle(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
              <textarea
                required
                rows={3}
                placeholder="Message body (No Rx medicine names or cure claims; one-tap STOP auto-attached)"
                value={mktBody}
                onChange={(e) => setMktBody(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
              <button
                type="submit"
                className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-bold text-white hover:bg-slate-800"
              >
                {tenant.marketing_enabled ? "Send to Marketing Opt-In Patients" : "Test Locked Guardrail"}
              </button>
            </form>

            {campaigns.length > 0 && (
              <div className="mt-4 space-y-2">
                <div className="text-xs font-bold uppercase text-slate-500">
                  Recent Campaign Attempts (Audited)
                </div>
                {campaigns.map((c) => (
                  <div
                    key={c.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-xs"
                  >
                    <div>
                      <span className="font-bold text-slate-900">{c.title}</span>
                      {c.blocked_reason && (
                        <span className="ml-2 text-red-700">({c.blocked_reason})</span>
                      )}
                    </div>
                    <span
                      className={`rounded-full px-2 py-0.5 font-bold uppercase ${
                        c.status === "sent"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-red-100 text-red-800"
                      }`}
                    >
                      {c.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </AppShell>
  );
}
