"use client";

import React, { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Search, Pause, Play, Ban, Download, Trash2, Users } from "lucide-react";

interface PatientRow {
  id: string;
  name: string;
  mobile: string;
  language: string;
  prefer_voice_note: boolean;
  status: "active" | "paused" | "opted_out" | "pending_consent";
  care_consent: boolean;
  marketing_consent: boolean;
  active_schedules: number;
  next_run_out_date: string | null;
}

interface PatientDetail {
  patient: PatientRow;
  schedules: Array<{
    id: string;
    medicine_name: string;
    quantity: number;
    times_per_day: number;
    run_out_date: string;
    status: string;
    consecutive_missed: number;
  }>;
  caregivers: Array<{
    id: string;
    name: string;
    mobile: string;
    refill_only: boolean;
    revoked_at: string | null;
  }>;
  consents: Array<{
    id: string;
    consent_type: string;
    status: string;
    text_version: string;
    created_at: string;
  }>;
}

export default function PatientsPage() {
  const [query, setQuery] = useState("");
  const [patients, setPatients] = useState<PatientRow[]>([]);
  const [selected, setSelected] = useState<PatientDetail | null>(null);
  const [loading, setLoading] = useState(true);

  async function loadPatients(q = query) {
    setLoading(true);
    try {
      const res = await fetch(`/api/patients?q=${encodeURIComponent(q)}`);
      if (res.ok) {
        const data = await res.json();
        setPatients(data.patients || []);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadPatients("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function openDetail(id: string) {
    const res = await fetch(`/api/patients/${id}`);
    if (res.ok) {
      setSelected(await res.json());
    }
  }

  async function updateStatus(id: string, status: "active" | "paused" | "opted_out") {
    const res = await fetch(`/api/patients/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      await loadPatients();
      await openDetail(id);
    }
  }

  async function revokeCaregiver(patientId: string, caregiverId: string) {
    const res = await fetch(`/api/patients/${patientId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revokeCaregiverId: caregiverId }),
    });
    if (res.ok) await openDetail(patientId);
  }

  async function deletePatient(id: string) {
    if (!confirm("Permanently delete this patient and their schedules?")) return;
    const res = await fetch(`/api/patients/${id}`, { method: "DELETE" });
    if (res.ok) {
      setSelected(null);
      await loadPatients();
    }
  }

  return (
    <AppShell title="Patients">
      <div className="mb-4 flex gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3.5 top-3.5 h-4 w-4 text-slate-400" />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              loadPatients(e.target.value);
            }}
            placeholder="Search by mobile number or name..."
            className="w-full rounded-xl border border-slate-300 bg-white py-3 pl-10 pr-4 text-sm focus:border-teal-600 focus:outline-none"
          />
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {loading ? (
              <div className="p-6 text-center text-sm text-slate-500">Loading patients...</div>
            ) : patients.length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500">No patients found.</div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {patients.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => openDetail(p.id)}
                      className={`flex w-full items-center justify-between px-4 py-3.5 text-left transition hover:bg-slate-50 ${
                        selected?.patient.id === p.id ? "bg-teal-50/60" : ""
                      }`}
                    >
                      <div>
                        <div className="font-semibold text-slate-900">{p.name}</div>
                        <div className="font-mono text-xs text-slate-500">
                          {p.mobile} · {p.language.toUpperCase()}
                          {p.prefer_voice_note ? " · Voice" : ""}
                        </div>
                      </div>
                      <div className="text-right">
                        <span
                          className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                            p.status === "active"
                              ? "bg-emerald-100 text-emerald-800"
                              : p.status === "opted_out"
                              ? "bg-red-100 text-red-800"
                              : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {p.status}
                        </span>
                        {p.next_run_out_date && (
                          <div className="mt-1 text-[11px] text-slate-500">
                            Next refill: {String(p.next_run_out_date).slice(0, 10)}
                          </div>
                        )}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="lg:col-span-5">
          {selected ? (
            <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
              <div className="flex items-start justify-between">
                <div>
                  <h2 className="text-lg font-bold text-slate-900">
                    {selected.patient.name}
                  </h2>
                  <div className="font-mono text-xs text-slate-500">
                    {selected.patient.mobile}
                  </div>
                </div>
                <div className="flex gap-1.5">
                  {selected.patient.status === "active" ? (
                    <button
                      type="button"
                      onClick={() => updateStatus(selected.patient.id, "paused")}
                      className="flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-800"
                    >
                      <Pause className="h-3.5 w-3.5" /> Pause
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => updateStatus(selected.patient.id, "active")}
                      className="flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-800"
                    >
                      <Play className="h-3.5 w-3.5" /> Resume
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => updateStatus(selected.patient.id, "opted_out")}
                    className="flex items-center gap-1 rounded-lg border border-red-300 bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700"
                  >
                    <Ban className="h-3.5 w-3.5" /> Stop
                  </button>
                </div>
              </div>

              <div>
                <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                  Verified Schedules
                </h3>
                <div className="space-y-2">
                  {selected.schedules.map((s) => (
                    <div
                      key={s.id}
                      className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm"
                    >
                      <div className="font-semibold text-slate-900">
                        {s.medicine_name}
                      </div>
                      <div className="text-xs text-slate-600">
                        Qty {s.quantity} · {s.times_per_day}/day · Run-out:{" "}
                        <strong>{String(s.run_out_date).slice(0, 10)}</strong> · {s.status}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {selected.caregivers.length > 0 && (
                <div>
                  <h3 className="mb-2 flex items-center gap-1 text-xs font-bold uppercase tracking-wider text-slate-500">
                    <Users className="h-3.5 w-3.5" /> Caregiver (Refill Only)
                  </h3>
                  {selected.caregivers.map((cg) => (
                    <div
                      key={cg.id}
                      className="flex items-center justify-between rounded-xl border border-slate-200 p-2.5 text-xs"
                    >
                      <div>
                        <div className="font-semibold">{cg.name}</div>
                        <div className="font-mono text-slate-500">{cg.mobile}</div>
                      </div>
                      {cg.revoked_at ? (
                        <span className="text-red-600">Revoked</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => revokeCaregiver(selected.patient.id, cg.id)}
                          className="rounded-md border border-red-200 px-2 py-1 text-red-700 hover:bg-red-50"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div>
                <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                  Consent Ledger (Immutable)
                </h3>
                <div className="max-h-36 space-y-1.5 overflow-y-auto">
                  {selected.consents.map((c) => (
                    <div
                      key={c.id}
                      className="flex items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs"
                    >
                      <span>
                        <strong>{c.consent_type}</strong> · {c.status} ({c.text_version})
                      </span>
                      <span className="text-slate-500">
                        {new Date(c.created_at).toLocaleDateString()}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex gap-2 border-t border-slate-100 pt-3">
                <a
                  href={`/api/patients/${selected.patient.id}/export`}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-300 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" /> Export Data
                </a>
                <button
                  type="button"
                  onClick={() => deletePatient(selected.patient.id)}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-red-200 py-2 text-xs font-semibold text-red-700 hover:bg-red-50"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete Patient
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
              Tap a patient to view schedules, consent ledger, caregiver, or pause/stop.
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
