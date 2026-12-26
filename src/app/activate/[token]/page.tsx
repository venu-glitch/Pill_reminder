"use client";

import React, { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { ShieldCheck, AlertTriangle, CheckCircle2, Phone, Lock, Bell } from "lucide-react";

interface ActivationData {
  enrolment: {
    id: string;
    rxReference: string;
    patientName: string | null;
    patientMobile: string | null;
    medicines: Array<{
      name: string;
      prescribedDirections: string;
      quantity?: number | null;
      timesPerDay?: number | null;
    }>;
    status: string;
    hasMissingDirections: boolean;
  };
  pharmacy: {
    name: string;
    sponsorName: string | null;
    phone: string;
    countryCode: string;
    timezone: string;
    brandColor: string;
    whatsappPolicyApproved: boolean;
    allowedChannels: string[];
    quietHoursStart: string;
    quietHoursEnd: string;
  };
}

export default function PatientActivatePage() {
  const params = useParams<{ token: string }>();
  const token = params?.token || "";

  const [data, setData] = useState<ActivationData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [doneState, setDoneState] = useState<{
    type: "activated" | "referred";
    message: string;
  } | null>(null);

  const [patientName, setPatientName] = useState("");
  const [patientMobile, setPatientMobile] = useState("");
  const [preferredChannel, setPreferredChannel] = useState<"whatsapp" | "sms" | "pwa_web_push">("sms");
  const [time1, setTime1] = useState("08:00");
  const [time2, setTime2] = useState("20:00");
  const [includeSecondTime, setIncludeSecondTime] = useState(false);
  const [hideMedicineName, setHideMedicineName] = useState(true);
  const [refillPromptsEnabled, setRefillPromptsEnabled] = useState(false);
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    fetch(`/api/activate/${token}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || "Invalid activation link");
        setData(j);
        setPatientName(j.enrolment.patientName || "");
        setPatientMobile(j.enrolment.patientMobile || "");
        setPreferredChannel(j.pharmacy.whatsappPolicyApproved ? "whatsapp" : "sms");
        const tpd = j.enrolment.medicines?.[0]?.timesPerDay;
        if (tpd && tpd >= 2) setIncludeSecondTime(true);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load link"))
      .finally(() => setLoading(false));
  }, [token]);

  async function handleActivate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const confirmedTimes = includeSecondTime ? [time1, time2] : [time1];
      const res = await fetch(`/api/activate/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "confirm_and_activate",
          patientName,
          patientMobile,
          preferredChannel,
          confirmedTimes,
          timezone: data?.pharmacy.timezone,
          hideMedicineNameInAlerts: hideMedicineName,
          refillPromptsEnabled,
          consentAccepted,
        }),
      });
      const j = await res.json();
      if (!res.ok) {
        setError(j.error || "Activation failed");
        return;
      }
      setDoneState({
        type: "activated",
        message: `Reminders activated via ${j.channel.toUpperCase()}. You can reply Taken, Remind me later, I need help, Pause, or STOP at any time.`,
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleReferToPharmacy() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/activate/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "refer_to_pharmacy",
          patientName,
          patientMobile,
          reason: "Patient requested pharmacist clarification on prescription directions",
        }),
      });
      const j = await res.json();
      if (!res.ok) {
        setError(j.error || "Could not notify pharmacy");
        return;
      }
      setDoneState({
        type: "referred",
        message: j.message,
      });
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        Loading your prescription reminder setup...
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="max-w-md rounded-2xl border border-red-200 bg-white p-6 text-center shadow-sm">
          <AlertTriangle className="mx-auto mb-2 h-8 w-8 text-red-600" />
          <h1 className="text-lg font-bold text-slate-900">Activation Link Unavailable</h1>
          <p className="mt-1 text-sm text-slate-600">{error || "Link not found or expired."}</p>
        </div>
      </div>
    );
  }

  const { enrolment, pharmacy } = data;

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-8">
      <div className="mx-auto max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-5 border-b border-slate-100 pb-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-teal-700">
            Free Medication Reminders · Sponsored by {pharmacy.sponsorName || pharmacy.name}
          </div>
          <h1 className="mt-1 text-xl font-bold text-slate-900">{pharmacy.name}</h1>
          <p className="mt-1 text-xs text-slate-500">
            Prescription Ref: <span className="font-mono font-semibold">{enrolment.rxReference}</span> ·
            Pharmacy Phone: {pharmacy.phone}
          </p>
        </div>

        {doneState ? (
          <div
            className={`rounded-xl border p-5 text-center ${
              doneState.type === "activated"
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-amber-200 bg-amber-50 text-amber-900"
            }`}
          >
            {doneState.type === "activated" ? (
              <CheckCircle2 className="mx-auto mb-2 h-9 w-9 text-emerald-600" />
            ) : (
              <Phone className="mx-auto mb-2 h-9 w-9 text-amber-600" />
            )}
            <h2 className="text-base font-bold">
              {doneState.type === "activated"
                ? "Your Medication Reminders Are Active"
                : "Referred Back to Your Pharmacy"}
            </h2>
            <p className="mt-2 text-sm">{doneState.message}</p>
          </div>
        ) : (
          <form onSubmit={handleActivate} className="space-y-5">
            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                {error}
              </div>
            )}

            {/* Step 1: Review exact dispensed prescription directions */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-600">
                1. Review Prescribed Directions (From Pharmacy Record)
              </div>
              {enrolment.medicines.map((m, idx) => (
                <div key={idx} className="rounded-lg bg-white p-3 shadow-xs">
                  <div className="font-bold text-slate-900">{m.name}</div>
                  {m.prescribedDirections ? (
                    <p className="mt-1 text-sm text-slate-700">{m.prescribedDirections}</p>
                  ) : (
                    <div className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-red-700">
                      <AlertTriangle className="h-4 w-4" />
                      Directions missing — this service never guesses doses. Please contact your
                      pharmacy.
                    </div>
                  )}
                </div>
              ))}
              <button
                type="button"
                disabled={busy}
                onClick={handleReferToPharmacy}
                className="mt-3 text-xs font-semibold text-amber-800 underline hover:text-amber-900"
              >
                Directions unclear or missing? Ask {pharmacy.name} instead
              </button>
            </div>

            {!enrolment.hasMissingDirections && (
              <>
                {/* Step 2: Patient identity & channel choice */}
                <div className="space-y-3">
                  <div className="text-xs font-bold uppercase tracking-wide text-slate-600">
                    2. Confirm Your Details & Reminder Channel
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <input
                      required
                      placeholder="Your name"
                      value={patientName}
                      onChange={(e) => setPatientName(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                    <input
                      required
                      placeholder="Mobile number (+1 / +971 / +91)"
                      value={patientMobile}
                      onChange={(e) => setPatientMobile(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>

                  <div className="grid gap-2 sm:grid-cols-3">
                    <button
                      type="button"
                      disabled={!pharmacy.whatsappPolicyApproved}
                      onClick={() => setPreferredChannel("whatsapp")}
                      className={`rounded-xl border px-3 py-2 text-xs font-semibold ${
                        preferredChannel === "whatsapp"
                          ? "border-teal-700 bg-teal-50 text-teal-900"
                          : "border-slate-200 text-slate-700"
                      } disabled:cursor-not-allowed disabled:opacity-40`}
                    >
                      WhatsApp {!pharmacy.whatsappPolicyApproved && "(Pending approval)"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreferredChannel("sms")}
                      className={`rounded-xl border px-3 py-2 text-xs font-semibold ${
                        preferredChannel === "sms"
                          ? "border-teal-700 bg-teal-50 text-teal-900"
                          : "border-slate-200 text-slate-700"
                      }`}
                    >
                      SMS Text
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreferredChannel("pwa_web_push")}
                      className={`rounded-xl border px-3 py-2 text-xs font-semibold ${
                        preferredChannel === "pwa_web_push"
                          ? "border-teal-700 bg-teal-50 text-teal-900"
                          : "border-slate-200 text-slate-700"
                      }`}
                    >
                      Web Push (PWA)
                    </button>
                  </div>
                </div>

                {/* Step 3: Confirm schedule times & privacy preferences */}
                <div className="space-y-3">
                  <div className="text-xs font-bold uppercase tracking-wide text-slate-600">
                    3. Confirm Reminder Time(s) & Privacy ({pharmacy.timezone})
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                      <Bell className="h-3.5 w-3.5 text-teal-700" />
                      Dose 1:
                      <input
                        type="time"
                        value={time1}
                        onChange={(e) => setTime1(e.target.value)}
                        className="rounded-lg border border-slate-300 px-2 py-1 text-sm"
                      />
                    </label>
                    <label className="flex items-center gap-1.5 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={includeSecondTime}
                        onChange={(e) => setIncludeSecondTime(e.target.checked)}
                      />
                      Add 2nd daily reminder
                    </label>
                    {includeSecondTime && (
                      <input
                        type="time"
                        value={time2}
                        onChange={(e) => setTime2(e.target.value)}
                        className="rounded-lg border border-slate-300 px-2 py-1 text-sm"
                      />
                    )}
                  </div>

                  <label className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={hideMedicineName}
                      onChange={(e) => setHideMedicineName(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      <strong className="inline-flex items-center gap-1">
                        <Lock className="h-3 w-3" /> Lock-screen privacy (Recommended):
                      </strong>{" "}
                      Send neutral reminders (“You have a medication reminder scheduled for now”)
                      without showing sensitive medicine names on your lock screen.
                    </span>
                  </label>

                  <label className="flex items-start gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={refillPromptsEnabled}
                      onChange={(e) => setRefillPromptsEnabled(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      Optional: Also send separate refill reminders before my course ends.
                    </span>
                  </label>
                </div>

                {/* Step 4: Active Privacy Notice Consent */}
                <label className="flex items-start gap-2 rounded-xl border border-teal-200 bg-teal-50 p-3 text-xs text-teal-950">
                  <input
                    required
                    type="checkbox"
                    checked={consentAccepted}
                    onChange={(e) => setConsentAccepted(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    <strong>Privacy & Consent:</strong> I actively consent to receive medication
                    reminders from <strong>{pharmacy.name}</strong> on my chosen channel. I
                    understand this is a reminder service only — not medical advice — and I can
                    reply <strong>Pause</strong> or <strong>STOP</strong> anytime.
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={busy || !consentAccepted}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-3 text-sm font-bold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  <ShieldCheck className="h-4 w-4" />
                  {busy ? "Activating..." : "Confirm Schedule & Activate Reminders"}
                </button>
              </>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
