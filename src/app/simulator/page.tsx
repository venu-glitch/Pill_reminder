"use client";

import React, { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Phone, Volume2, Send } from "lucide-react";

interface SimPatient {
  id: string;
  name: string;
  mobile: string;
  language: string;
  prefer_voice_note: boolean;
  status: string;
  care_consent: boolean;
}

interface SimReminder {
  id: string;
  reminder_type: string;
  status: string;
  suppression_reason: string | null;
  rendered_body: string;
  rendered_buttons: string[];
  voice_note_url: string | null;
  created_at: string;
}

interface SimData {
  tenant: { name: string; phone: string };
  patients: SimPatient[];
  selectedPatientId: string;
  reminders: SimReminder[];
  replies: Array<{ id: string; action: string; raw_text: string; received_at: string }>;
}

const BUTTON_ID_MAP: Record<string, string> = {
  YES: "yes",
  STOP: "stop",
  Taken: "taken",
  "लिया (Taken)": "taken",
  Missed: "missed",
  "छूट गया (Missed)": "missed",
  Help: "help",
  "मदद (Help)": "help",
  Refill: "refill",
  "रिफिल (Refill)": "refill",
  "Call pharmacy": "call_pharmacy",
  "फार्मेसी कॉल": "call_pharmacy",
  "Already bought": "already_bought",
  "ले ली है": "already_bought",
  Stop: "stop",
  "बंद करें (Stop)": "stop",
};

export default function SimulatorPage() {
  const [data, setData] = useState<SimData | null>(null);
  const [patientId, setPatientId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  async function load(pid?: string) {
    const qs = pid ? `?patientId=${encodeURIComponent(pid)}` : "";
    const res = await fetch(`/api/simulator${qs}`);
    if (res.ok) {
      const json: SimData = await res.json();
      setData(json);
      if (!pid && json.selectedPatientId) setPatientId(json.selectedPatientId);
    }
  }

  useEffect(() => {
    load();
  }, []);

  const currentPatient = data?.patients.find((p) => p.id === (patientId || data.selectedPatientId));

  async function trigger(reminderType: "dose_morning" | "refill_d3" | "refill_d1" | "consent_invite") {
    if (!currentPatient) return;
    setBusy(true);
    setStatusNote(null);
    try {
      const res = await fetch("/api/simulator", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "trigger_reminder",
          patientId: currentPatient.id,
          reminderType,
        }),
      });
      const json = await res.json();
      setStatusNote(
        json.status === "sent"
          ? `Sent ${reminderType} to ${currentPatient.name}`
          : `Result: ${json.status} (${json.reason || ""})`
      );
      await load(currentPatient.id);
    } finally {
      setBusy(false);
    }
  }

  async function tapButton(label: string) {
    if (!currentPatient) return;
    const buttonId = BUTTON_ID_MAP[label] || "help";
    setBusy(true);
    setStatusNote(null);
    try {
      const res = await fetch("/api/simulator", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "patient_tap",
          patientMobile: currentPatient.mobile,
          buttonId,
        }),
      });
      const json = await res.json();
      setStatusNote(`Patient tapped "${label}" -> action "${json.action || buttonId}" recorded.`);
      await load(currentPatient.id);
    } finally {
      setBusy(false);
    }
  }

  async function playVoiceNote(url: string, lang: string) {
    const audio = new Audio(url);
    audio.play().catch(() => {});
    // Also speak localized script via browser SpeechSynthesis when available (elderly 65+ UX)
    try {
      const head = await fetch(url);
      const script = decodeURIComponent(head.headers.get("X-Voice-Script") || "");
      if (script && typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(script);
        utter.lang = lang === "hi" ? "hi-IN" : "en-IN";
        window.speechSynthesis.speak(utter);
      }
    } catch {
      // WAV audio already plays
    }
  }

  return (
    <AppShell title="WhatsApp Patient Simulator (Synthetic Demo & 65+ Tap Test)">
      <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
        Patient experience: <strong>no app, no password, no typing</strong>. Max 3 big plain-word buttons + playable EN/HI voice note + one-tap Call pharmacy.
      </div>

      {statusNote && (
        <div className="mb-4 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-800">
          {statusNote}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Controls */}
        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-5">
          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase text-slate-500">
              Select Synthetic Patient
            </label>
            <select
              value={patientId}
              onChange={(e) => {
                setPatientId(e.target.value);
                load(e.target.value);
              }}
              className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-medium"
            >
              {data?.patients.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.mobile}) · {p.language.toUpperCase()} · {p.status}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-bold uppercase text-slate-500">
              Trigger WhatsApp Message
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => trigger("dose_morning")}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-teal-700 py-3 text-sm font-bold text-white hover:bg-teal-800"
            >
              <Send className="h-4 w-4" /> Send Morning Dose Summary (Taken/Missed/Help)
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => trigger("refill_d3")}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 py-3 text-sm font-bold text-white hover:bg-emerald-800"
            >
              <Send className="h-4 w-4" /> Send Refill Alert (-3 days)
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => trigger("consent_invite")}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white py-2.5 text-sm font-semibold text-slate-800"
            >
              Send Care Consent Invite (YES/STOP)
            </button>
          </div>
        </div>

        {/* Simulated WhatsApp phone screen */}
        <div className="lg:col-span-7">
          <div className="overflow-hidden rounded-3xl border-4 border-slate-800 bg-[#efeae2] shadow-lg">
            <div className="flex items-center justify-between bg-[#075e54] px-4 py-3 text-white">
              <div>
                <div className="font-bold">{data?.tenant?.name || "Pharmacy"}</div>
                <div className="text-[11px] text-emerald-100">
                  Official WhatsApp Care Service · Verified
                </div>
              </div>
              <a
                href={`tel:${data?.tenant?.phone || ""}`}
                className="flex items-center gap-1 rounded-full bg-white/15 px-3 py-1.5 text-xs font-bold"
              >
                <Phone className="h-3.5 w-3.5" /> Call Pharmacy
              </a>
            </div>

            <div className="max-h-[540px] space-y-4 overflow-y-auto p-4">
              {data?.reminders.length === 0 && (
                <div className="rounded-xl bg-white p-4 text-center text-sm text-slate-500">
                  Trigger a reminder on the left to test the patient WhatsApp view.
                </div>
              )}

              {data?.reminders.map((rem) => (
                <div
                  key={rem.id}
                  className="max-w-md rounded-2xl rounded-tl-none bg-white p-4 shadow-sm"
                >
                  <div className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
                    <span className="font-semibold uppercase">{rem.reminder_type}</span>
                    <span>
                      {rem.status}
                      {rem.suppression_reason ? ` (${rem.suppression_reason})` : ""}
                    </span>
                  </div>

                  <p className="whitespace-pre-line text-base leading-relaxed text-slate-900">
                    {rem.rendered_body}
                  </p>

                  {rem.voice_note_url && (
                    <button
                      type="button"
                      onClick={() =>
                        playVoiceNote(
                          rem.voice_note_url!,
                          currentPatient?.language || "en"
                        )
                      }
                      className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-50 py-2.5 text-sm font-bold text-emerald-900 hover:bg-emerald-100"
                    >
                      <Volume2 className="h-5 w-5" /> Play Voice Note (
                      {(currentPatient?.language || "en").toUpperCase()})
                    </button>
                  )}

                  {Array.isArray(rem.rendered_buttons) && rem.rendered_buttons.length > 0 && (
                    <div className="mt-3 grid gap-2 border-t border-slate-100 pt-3">
                      {rem.rendered_buttons.slice(0, 3).map((label) => (
                        <button
                          key={label}
                          type="button"
                          disabled={busy}
                          onClick={() => tapButton(label)}
                          className="w-full rounded-xl border-2 border-teal-600 bg-white py-3 text-base font-bold text-teal-800 hover:bg-teal-50"
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="mt-2 text-[11px] text-slate-400">
                    Call {data?.tenant?.name}: {data?.tenant?.phone} | Reply STOP anytime
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
