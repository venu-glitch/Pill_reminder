"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { QrCode, Receipt, ExternalLink, ShieldAlert, CheckCircle2 } from "lucide-react";

interface EnrolmentRow {
  id: string;
  token: string;
  rx_reference: string;
  source: string;
  patient_name: string | null;
  patient_mobile: string | null;
  status: string;
  created_at: string;
  activated_at: string | null;
}

export default function RxEnrolPage() {
  const [rxReference, setRxReference] = useState(`RX-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`);
  const [source, setSource] = useState<"qr_manual" | "receipt_handoff" | "pos_api">("receipt_handoff");
  const [patientName, setPatientName] = useState("");
  const [patientMobile, setPatientMobile] = useState("");
  const [medicineName, setMedicineName] = useState("Metformin 500mg");
  const [prescribedDirections, setPrescribedDirections] = useState(
    "Take 1 tablet by mouth twice daily with meals for 30 days"
  );
  const [quantity, setQuantity] = useState("60");
  const [timesPerDay, setTimesPerDay] = useState("2");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generated, setGenerated] = useState<{
    activationPath: string;
    activationUrl: string;
    qrDataUrl: string;
    receiptCopy: string;
    rxReference: string;
    pharmacyName: string;
  } | null>(null);
  const [recent, setRecent] = useState<EnrolmentRow[]>([]);

  async function loadRecent() {
    const res = await fetch("/api/prescriptions/enrol");
    if (res.ok) {
      const data = await res.json();
      setRecent(data.enrolments || []);
    }
  }

  useEffect(() => {
    loadRecent();
  }, []);

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/prescriptions/enrol", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rxReference,
          source,
          patientName: patientName || undefined,
          patientMobile: patientMobile || undefined,
          medicines: [
            {
              name: medicineName,
              prescribedDirections,
              quantity: Number(quantity) || undefined,
              timesPerDay: Number(timesPerDay) || undefined,
            },
          ],
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Failed to create prescription trigger");
        return;
      }
      setGenerated({
        activationPath: data.activationPath,
        activationUrl: data.activationUrl,
        qrDataUrl: data.qrDataUrl,
        receiptCopy: data.receiptCopy,
        rxReference: data.enrolment.rx_reference,
        pharmacyName: data.tenant?.name || "Pharmacy",
      });
      setRxReference(`RX-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`);
      loadRecent();
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell title="Prescription Billing Trigger (QR & Link)">
      <div className="mb-4 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-xs text-teal-900">
        <strong>Medication Safety Rule:</strong> Enter the exact dispensing directions from the
        pharmacy prescription record. Pill Reminder never infers or guesses dose schedules from a
        medicine name. If directions are missing or unclear, the patient page refers back to your
        pharmacist.
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <form
          onSubmit={handleGenerate}
          className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
        >
          <div className="flex items-center gap-2 text-base font-bold text-slate-900">
            <Receipt className="h-5 w-5 text-teal-700" />
            Trigger on Prescription Billing
          </div>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Bill / Rx Reference *
              </label>
              <input
                required
                value={rxReference}
                onChange={(e) => setRxReference(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Integration Mode
              </label>
              <select
                value={source}
                onChange={(e) => setSource(e.target.value as "qr_manual" | "receipt_handoff" | "pos_api")}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="qr_manual">QR + Manual Confirmation (Fastest MVP)</option>
                <option value="receipt_handoff">Receipt / Billing Handoff Token</option>
                <option value="pos_api">Pharmacy Software API</option>
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Patient Name (optional)
              </label>
              <input
                placeholder="Patient can confirm on QR page"
                value={patientName}
                onChange={(e) => setPatientName(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Patient Mobile (optional)
              </label>
              <input
                placeholder="+14165550101 / +97150..."
                value={patientMobile}
                onChange={(e) => setPatientMobile(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Dispensed Medicine Name *
            </label>
            <input
              required
              value={medicineName}
              onChange={(e) => setMedicineName(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Exact Prescribed Directions (from dispensing record)
            </label>
            <textarea
              rows={2}
              placeholder="Leave blank to test 'missing directions -> refer to pharmacy' safety block"
              value={prescribedDirections}
              onChange={(e) => setPrescribedDirections(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Dispensed Quantity
              </label>
              <input
                type="number"
                min={1}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Times / Day (per label)
              </label>
              <input
                type="number"
                min={1}
                max={6}
                step="0.5"
                value={timesPerDay}
                onChange={(e) => setTimesPerDay(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-3 text-sm font-bold text-white hover:bg-teal-800 disabled:opacity-50"
          >
            <QrCode className="h-4 w-4" />
            {busy ? "Generating..." : "Generate Receipt QR & Activation Link"}
          </button>
        </form>

        <div className="space-y-4">
          {generated ? (
            <div className="rounded-2xl border-2 border-teal-600 bg-white p-5 text-center shadow-sm">
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-teal-700">
                {generated.pharmacyName} · {generated.rxReference}
              </div>
              <h2 className="mb-3 text-base font-bold text-slate-900">
                “{generated.receiptCopy}”
              </h2>
              <img
                src={generated.qrDataUrl}
                alt="Prescription reminder activation QR"
                className="mx-auto mb-3 h-52 w-52 rounded-xl border border-slate-200 p-2"
              />
              <div className="mb-4 break-all rounded-lg bg-slate-50 px-3 py-2 font-mono text-xs text-slate-600">
                {generated.activationUrl}
              </div>
              <Link
                href={generated.activationPath}
                target="_blank"
                className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
              >
                <ExternalLink className="h-4 w-4" />
                Open Patient Activation Page
              </Link>
            </div>
          ) : (
            <div className="flex h-64 flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-500">
              <QrCode className="mb-2 h-8 w-8 text-slate-400" />
              Generate a prescription billing trigger to print the receipt QR or open the patient
              onboarding flow.
            </div>
          )}

          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <h3 className="mb-3 text-sm font-bold text-slate-900">
              Recent Prescription Invitations ({recent.length})
            </h3>
            <div className="divide-y divide-slate-100 text-xs">
              {recent.length === 0 ? (
                <div className="py-4 text-center text-slate-400">No prescription triggers yet.</div>
              ) : (
                recent.slice(0, 8).map((r) => (
                  <div key={r.id} className="flex items-center justify-between py-2.5">
                    <div>
                      <div className="font-mono font-semibold text-slate-900">{r.rx_reference}</div>
                      <div className="text-slate-500">
                        {r.patient_name || "Walk-in patient"} · {r.source}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold ${
                          r.status === "activated"
                            ? "bg-emerald-100 text-emerald-800"
                            : r.status === "referred_to_pharmacy"
                            ? "bg-red-100 text-red-800"
                            : r.status === "qr_opened"
                            ? "bg-amber-100 text-amber-800"
                            : "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {r.status === "activated" && <CheckCircle2 className="h-3 w-3" />}
                        {r.status === "referred_to_pharmacy" && <ShieldAlert className="h-3 w-3" />}
                        {r.status}
                      </span>
                      {r.status !== "activated" && (
                        <Link
                          href={`/activate/${r.token}`}
                          target="_blank"
                          className="text-teal-700 hover:underline"
                        >
                          Open
                        </Link>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
