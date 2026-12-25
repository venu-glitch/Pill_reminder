"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { formatCurrencyMinor } from "@/lib/schedule-math";
import {
  Phone,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Pill,
  UserPlus,
} from "lucide-react";

interface TaskRow {
  id: string;
  task_type: "refill" | "help" | "missed_dose" | "qr_enrol";
  status: string;
  summary: string;
  patient_name: string;
  patient_mobile: string;
  patient_language: string;
  medicine_name: string | null;
  quantity: number | null;
  estimated_value_minor: number;
  created_at: string;
}

interface TodayData {
  tenant: {
    name: string;
    currency: string;
    kill_switch_active: boolean;
    cost_auto_paused: boolean;
  };
  kpis: {
    refillsDue: number;
    helpRequests: number;
    missedDoses: number;
    revenueRecoveredMinor: number;
    currency: string;
  };
  tasks: TaskRow[];
}

export default function TodayPage() {
  const [data, setData] = useState<TodayData | null>(null);
  const [filter, setFilter] = useState<string>("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  async function loadToday() {
    const res = await fetch("/api/tasks?status=open");
    if (res.ok) {
      setData(await res.json());
    }
  }

  useEffect(() => {
    loadToday();
  }, []);

  async function actOnTask(task: TaskRow, action: "done" | "confirm_ready" | "call") {
    setBusyId(task.id);
    setToast(null);
    try {
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (res.ok) {
        if (action === "confirm_ready") {
          setToast(
            json.notificationSent
              ? `Refill confirmed ready for ${task.patient_name}. Patient notified on WhatsApp & revenue recorded.`
              : `Refill confirmed ready for ${task.patient_name} & revenue recorded (WhatsApp notification not delivered${json.notificationReason ? `: ${json.notificationReason}` : ""}).`
          );
        } else if (action === "call") {
          if (json.telHref) {
            window.location.href = json.telHref;
          }
          setToast(`Call logged for ${task.patient_name} (${task.patient_mobile}).`);
        } else {
          setToast(`Marked done for ${task.patient_name}.`);
        }
        await loadToday();
      } else {
        setToast(json.error || "Action failed");
      }
    } finally {
      setBusyId(null);
    }
  }

  const filteredTasks =
    data?.tasks.filter((t) => filter === "all" || t.task_type === filter) || [];

  return (
    <AppShell>
      {/* Top header + fast enrol CTA */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Today</h1>
          <p className="text-xs text-slate-500">
            Zero extra daily work — only tasks that need staff action appear here.
          </p>
        </div>
        <Link
          href="/add-patient"
          className="flex items-center gap-2 rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-teal-800"
        >
          <UserPlus className="h-4 w-4" /> Add patient (30s)
        </Link>
      </div>

      {data?.tenant?.kill_switch_active && (
        <div className="mb-4 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800">
          KILL SWITCH ACTIVE: Outgoing reminders are paused for this pharmacy. Manage in Settings.
        </div>
      )}
      {data?.tenant?.cost_auto_paused && (
        <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-800">
          MONTHLY MESSAGE CAP REACHED: Reminders auto-paused. Increase cap in Settings to resume.
        </div>
      )}
      {toast && (
        <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900">
          {toast}
        </div>
      )}

      {/* Strictly the 4 PRD home KPIs — no vanity charts */}
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <button
          type="button"
          onClick={() => setFilter(filter === "refill" ? "all" : "refill")}
          className={`rounded-2xl border p-4 text-left transition ${
            filter === "refill"
              ? "border-teal-600 bg-teal-50"
              : "border-slate-200 bg-white hover:border-teal-300"
          }`}
        >
          <div className="text-xs font-semibold text-slate-500">Refills due</div>
          <div className="mt-1 text-2xl font-bold text-teal-800">
            {data?.kpis.refillsDue ?? "—"}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setFilter(filter === "help" ? "all" : "help")}
          className={`rounded-2xl border p-4 text-left transition ${
            filter === "help"
              ? "border-red-500 bg-red-50"
              : "border-slate-200 bg-white hover:border-red-300"
          }`}
        >
          <div className="text-xs font-semibold text-slate-500">Help requests</div>
          <div className="mt-1 text-2xl font-bold text-red-700">
            {data?.kpis.helpRequests ?? "—"}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setFilter(filter === "missed_dose" ? "all" : "missed_dose")}
          className={`rounded-2xl border p-4 text-left transition ${
            filter === "missed_dose"
              ? "border-amber-500 bg-amber-50"
              : "border-slate-200 bg-white hover:border-amber-300"
          }`}
        >
          <div className="text-xs font-semibold text-slate-500">Missed doses</div>
          <div className="mt-1 text-2xl font-bold text-amber-700">
            {data?.kpis.missedDoses ?? "—"}
          </div>
        </button>

        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
          <div className="text-xs font-semibold text-emerald-800">Revenue recovered</div>
          <div className="mt-1 text-2xl font-bold text-emerald-900">
            {data
              ? formatCurrencyMinor(
                  data.kpis.revenueRecoveredMinor,
                  data.kpis.currency
                )
              : "—"}
          </div>
        </div>
      </div>

      {/* Filter pills */}
      <div className="mb-4 flex items-center justify-between">
        <div className="flex flex-wrap gap-1.5">
          {[
            { id: "all", label: "All tasks" },
            { id: "refill", label: "Refills" },
            { id: "help", label: "Help" },
            { id: "missed_dose", label: "Missed doses" },
          ].map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`rounded-full px-3 py-1 text-xs font-semibold ${
                filter === f.id
                  ? "bg-slate-900 text-white"
                  : "bg-white text-slate-600 border border-slate-200"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={loadToday}
          className="flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-800"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {/* Actionable Task Inbox */}
      <div className="space-y-3">
        {!data ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
            Loading Today&apos;s tasks...
          </div>
        ) : filteredTasks.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
            All caught up! No open tasks right now.
          </div>
        ) : (
          filteredTasks.map((task) => (
            <div
              key={task.id}
              className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase ${
                      task.task_type === "help"
                        ? "bg-red-100 text-red-800"
                        : task.task_type === "refill"
                        ? "bg-teal-100 text-teal-800"
                        : "bg-amber-100 text-amber-800"
                    }`}
                  >
                    {task.task_type === "help" && <AlertTriangle className="h-3 w-3" />}
                    {task.task_type === "refill" && <Pill className="h-3 w-3" />}
                    {task.task_type.replace("_", " ")}
                  </span>
                  <span className="font-bold text-slate-900">{task.patient_name}</span>
                  <span className="font-mono text-xs text-slate-500">
                    {task.patient_mobile}
                  </span>
                </div>
                <div className="text-sm text-slate-700">{task.summary}</div>
                {task.task_type === "refill" && task.estimated_value_minor > 0 && (
                  <div className="text-xs font-semibold text-emerald-700">
                    Est. refill value:{" "}
                    {formatCurrencyMinor(
                      task.estimated_value_minor,
                      data.kpis.currency
                    )}
                  </div>
                )}
              </div>

              <div className="flex shrink-0 gap-2">
                {task.task_type === "refill" ? (
                  <button
                    type="button"
                    disabled={busyId === task.id}
                    onClick={() => actOnTask(task, "confirm_ready")}
                    className="flex items-center gap-1.5 rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-teal-800 disabled:opacity-60"
                  >
                    <CheckCircle2 className="h-4 w-4" /> Confirm Ready
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busyId === task.id}
                    onClick={() => actOnTask(task, "done")}
                    className="flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white hover:bg-slate-800 disabled:opacity-60"
                  >
                    <CheckCircle2 className="h-4 w-4" /> Done
                  </button>
                )}

                <button
                  type="button"
                  disabled={busyId === task.id}
                  onClick={() => actOnTask(task, "call")}
                  className="flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
                >
                  <Phone className="h-4 w-4 text-teal-700" /> Call
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </AppShell>
  );
}
