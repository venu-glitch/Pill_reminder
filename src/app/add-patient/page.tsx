"use client";

import React, { useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { calculateRunOut } from "@/lib/schedule-math";
import { QrCode, CheckCircle2, Plus, Trash2, Volume2 } from "lucide-react";

interface MedicineOption {
  id: string;
  name: string;
  default_quantity: number;
  default_times_per_day: number;
  unit_price_minor: number;
}

interface MedEntry {
  name: string;
  quantity: number;
  timesPerDay: number;
}

export default function AddPatientPage() {
  const [mobile, setMobile] = useState("");
  const [name, setName] = useState("");
  const [language, setLanguage] = useState<"en" | "hi">("en");
  const [preferVoiceNote, setPreferVoiceNote] = useState(false);
  const [meds, setMeds] = useState<MedEntry[]>([
    { name: "", quantity: 30, timesPerDay: 1 },
  ]);
  const [catalog, setCatalog] = useState<MedicineOption[]>([]);
  const [showCaregiver, setShowCaregiver] = useState(false);
  const [caregiverName, setCaregiverName] = useState("");
  const [caregiverMobile, setCaregiverMobile] = useState("");
  const [marketingConsent, setMarketingConsent] = useState(false); // ALWAYS unticked by default
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [qrModal, setQrModal] = useState<{
    qrDataUrl: string;
    whatsappUrl: string;
    pharmacyName: string;
    startText: string;
  } | null>(null);

  useEffect(() => {
    fetch("/api/medicines")
      .then((r) => (r.ok ? r.json() : { medicines: [] }))
      .then((d) => setCatalog(d.medicines || []))
      .catch(() => {});
  }, []);

  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);

  const previewCalc = useMemo(() => {
    const first = meds[0];
    if (!first || first.quantity <= 0 || first.timesPerDay <= 0) return null;
    try {
      return calculateRunOut(todayIso, first.quantity, first.timesPerDay);
    } catch {
      return null;
    }
  }, [meds, todayIso]);

  function selectCatalogMed(idx: number, medName: string) {
    const found = catalog.find((c) => c.name.toLowerCase() === medName.toLowerCase());
    setMeds((prev) =>
      prev.map((m, i) =>
        i === idx
          ? {
              name: medName,
              quantity: found ? found.default_quantity : m.quantity,
              timesPerDay: found ? Number(found.default_times_per_day) : m.timesPerDay,
            }
          : m
      )
    );
  }

  async function openQrPoster() {
    const res = await fetch("/api/enrolment-qr");
    if (res.ok) {
      setQrModal(await res.json());
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setBusy(true);
    try {
      const payload = {
        mobile,
        name,
        language,
        preferVoiceNote,
        marketingConsent,
        medicines: meds.filter((m) => m.name.trim().length > 0),
        ...(showCaregiver && caregiverName && caregiverMobile
          ? {
              caregiver: {
                name: caregiverName,
                mobile: caregiverMobile,
                language,
              },
            }
          : {}),
      };
      const res = await fetch("/api/patients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not enrol patient");
        return;
      }
      setSuccessMsg(
        `Enrolled ${data.patient.name}. WhatsApp YES/STOP consent invite queued.`
      );
      setMobile("");
      setName("");
      setMeds([{ name: "", quantity: 30, timesPerDay: 1 }]);
      setCaregiverName("");
      setCaregiverMobile("");
      setShowCaregiver(false);
      setMarketingConsent(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell title="Add patient (under 30 seconds)">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-600">
          4 fields at billing. Run-out and refill alerts (-3 / -1 / +2 days) are auto-calculated.
        </p>
        <button
          type="button"
          onClick={openQrPoster}
          className="flex items-center gap-2 rounded-xl border border-teal-700 bg-white px-4 py-2 text-sm font-semibold text-teal-800 hover:bg-teal-50"
        >
          <QrCode className="h-4 w-4" />
          Counter QR Poster
        </button>
      </div>

      {error && (
        <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {successMsg && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
          <CheckCircle2 className="h-5 w-5 shrink-0" />
          {successMsg}
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
      >
        {/* Field 1 & 2: Mobile + Name */}
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-sm font-semibold text-slate-800">
              1. Patient WhatsApp Mobile *
            </label>
            <input
              type="tel"
              required
              autoFocus
              value={mobile}
              onChange={(e) => setMobile(e.target.value)}
              placeholder="+91 90000 12345"
              className="w-full rounded-xl border border-slate-300 px-4 py-3 text-base font-medium focus:border-teal-600 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-sm font-semibold text-slate-800">
              2. Patient Name *
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Ramesh Rao"
              className="w-full rounded-xl border border-slate-300 px-4 py-3 text-base font-medium focus:border-teal-600 focus:outline-none"
            />
          </div>
        </div>

        {/* Field 3 & 4: Medicine + Quantity + Times/day */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <label className="text-sm font-semibold text-slate-800">
              3 &amp; 4. Medicine, Quantity &amp; Times/Day *
            </label>
            <button
              type="button"
              onClick={() =>
                setMeds((prev) => [...prev, { name: "", quantity: 30, timesPerDay: 1 }])
              }
              className="flex items-center gap-1 rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200"
            >
              <Plus className="h-3.5 w-3.5" /> Add another medicine
            </button>
          </div>

          <datalist id="pillloop-medicines-list">
            {catalog.map((m) => (
              <option key={m.id} value={m.name} />
            ))}
          </datalist>

          {meds.map((med, idx) => (
            <div
              key={idx}
              className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 md:grid-cols-12"
            >
              <div className="md:col-span-6">
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  Medicine Name (autocomplete)
                </label>
                <input
                  type="text"
                  list="pillloop-medicines-list"
                  required
                  value={med.name}
                  onChange={(e) => selectCatalogMed(idx, e.target.value)}
                  placeholder="Start typing e.g. Metformin 500mg"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-base font-medium focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div className="md:col-span-3">
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  Quantity (tablets/units)
                </label>
                <input
                  type="number"
                  min={1}
                  max={365}
                  required
                  value={med.quantity}
                  onChange={(e) =>
                    setMeds((prev) =>
                      prev.map((m, i) =>
                        i === idx ? { ...m, quantity: Number(e.target.value) } : m
                      )
                    )
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-base font-medium"
                />
              </div>
              <div className="md:col-span-2">
                <label className="mb-1 block text-xs font-medium text-slate-600">
                  Times/day
                </label>
                <select
                  value={med.timesPerDay}
                  onChange={(e) =>
                    setMeds((prev) =>
                      prev.map((m, i) =>
                        i === idx ? { ...m, timesPerDay: Number(e.target.value) } : m
                      )
                    )
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-base font-medium"
                >
                  <option value={1}>1 / day</option>
                  <option value={2}>2 / day</option>
                  <option value={3}>3 / day</option>
                  <option value={0.5}>Every 2 days (0.5/day)</option>
                  <option value={0.25}>Every 4 days (0.25/day)</option>
                  <option value={0.14}>Weekly</option>
                </select>
              </div>
              <div className="flex items-end md:col-span-1">
                {meds.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setMeds((prev) => prev.filter((_, i) => i !== idx))}
                    className="rounded-lg p-2.5 text-red-600 hover:bg-red-50"
                    aria-label="Remove medicine"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* Auto-calculated Run-Out Preview */}
        {previewCalc && (
          <div className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-900">
            <div className="font-semibold">
              Auto-calculated schedule (defaults: 8:00 AM daily, quiet hours ON):
            </div>
            <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-xs">
              <span>
                Run-out date: <strong>{previewCalc.runOutDate}</strong> ({previewCalc.durationDays} days)
              </span>
              <span>
                Refill alerts: <strong>{previewCalc.refillD3Date}</strong> (-3d),{" "}
                <strong>{previewCalc.refillD1Date}</strong> (-1d),{" "}
                <strong>{previewCalc.refillOverdue2Date}</strong> (+2d)
              </span>
            </div>
          </div>
        )}

        {/* Patient language & elderly voice note option */}
        <div className="flex flex-wrap items-center gap-4 border-t border-slate-100 pt-4">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-slate-700">Language:</span>
            <button
              type="button"
              onClick={() => setLanguage("en")}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
                language === "en"
                  ? "bg-teal-700 text-white"
                  : "border border-slate-300 bg-white text-slate-700"
              }`}
            >
              English
            </button>
            <button
              type="button"
              onClick={() => setLanguage("hi")}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
                language === "hi"
                  ? "bg-teal-700 text-white"
                  : "border border-slate-300 bg-white text-slate-700"
              }`}
            >
              हिन्दी (Hindi)
            </button>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
            <input
              type="checkbox"
              checked={preferVoiceNote}
              onChange={(e) => setPreferVoiceNote(e.target.checked)}
              className="h-4 w-4 rounded accent-teal-700"
            />
            <Volume2 className="h-4 w-4 text-teal-700" />
            Include voice note (elderly / low-literacy)
          </label>

          <button
            type="button"
            onClick={() => setShowCaregiver((s) => !s)}
            className="text-sm font-semibold text-teal-700 hover:underline"
          >
            {showCaregiver ? "Hide caregiver" : "+ Add family caregiver (refill alerts only)"}
          </button>
        </div>

        {showCaregiver && (
          <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 md:grid-cols-2">
            <input
              type="text"
              value={caregiverName}
              onChange={(e) => setCaregiverName(e.target.value)}
              placeholder="Caregiver Name (e.g. Son / Daughter)"
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            />
            <input
              type="tel"
              value={caregiverMobile}
              onChange={(e) => setCaregiverMobile(e.target.value)}
              placeholder="Caregiver WhatsApp Mobile"
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            />
          </div>
        )}

        {/* Separate unticked marketing consent (never bundled with care) */}
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
          <label className="flex cursor-pointer items-start gap-2.5 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={marketingConsent}
              onChange={(e) => setMarketingConsent(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded accent-teal-700"
            />
            <span>
              <strong>Optional separate marketing consent (unticked by default):</strong>{" "}
              Patient separately agrees to receive future non-Rx pharmacy updates if the pharmacy enables marketing. Care reminders do NOT require this.
            </span>
          </label>
        </div>

        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-xl bg-teal-700 py-4 text-base font-bold text-white shadow-sm hover:bg-teal-800 disabled:opacity-60"
        >
          {busy ? "Enrolling..." : "Enrol Patient & Send WhatsApp YES Invite"}
        </button>
      </form>

      {qrModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 text-center shadow-xl">
            <h2 className="text-lg font-bold text-slate-900">{qrModal.pharmacyName}</h2>
            <p className="mt-1 text-xs text-slate-600">
              Scan to start WhatsApp medicine &amp; refill reminders. No app needed.
            </p>
            <img
              src={qrModal.qrDataUrl}
              alt="WhatsApp Enrolment QR Code"
              className="mx-auto my-4 h-56 w-56 rounded-xl border border-slate-200"
            />
            <div className="rounded-lg bg-slate-100 px-3 py-2 font-mono text-xs text-slate-700">
              {qrModal.startText}
            </div>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => {
                  const w = window.open("", "_blank", "width=480,height=640");
                  if (!w) return;
                  const safeName = qrModal.pharmacyName.replace(/</g, "&lt;");
                  const safeStart = qrModal.startText.replace(/</g, "&lt;");
                  w.document.write(
                    `<html><head><title>${safeName} QR Poster</title><style>body{font-family:sans-serif;text-align:center;padding:32px}img{width:280px;height:280px;margin:16px auto;display:block}</style></head><body><h1>${safeName}</h1><p>Scan to start WhatsApp medicine &amp; refill reminders. No app needed.</p><img src="${qrModal.qrDataUrl}" /><p><code>${safeStart}</code></p></body></html>`
                  );
                  w.document.close();
                  w.focus();
                  w.print();
                }}
                className="flex-1 rounded-xl bg-teal-700 py-2.5 text-sm font-semibold text-white"
              >
                Print Poster
              </button>
              <button
                type="button"
                onClick={() => setQrModal(null)}
                className="flex-1 rounded-xl border border-slate-300 py-2.5 text-sm font-semibold text-slate-700"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
