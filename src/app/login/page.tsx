"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Phone, KeyRound, ShieldCheck } from "lucide-react";

const DEMO_ACCOUNTS = [
  { label: "Hyderabad Owner (INR)", mobile: "+919000000001" },
  { label: "Hyderabad Pharmacist", mobile: "+919000000002" },
  { label: "Dubai Owner (AED)", mobile: "+971500000001" },
  { label: "Platform Admin", mobile: "+919999900000" },
];

export default function LoginPage() {
  const router = useRouter();
  const [mobile, setMobile] = useState("+919000000001");
  const [otp, setOtp] = useState("");
  const [step, setStep] = useState<"mobile" | "otp">("mobile");
  const [demoOtpHint, setDemoOtpHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleRequestOtp(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/auth/request-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mobile }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not send OTP");
        return;
      }
      setDemoOtpHint(data.demoOtp || null);
      if (data.demoOtp) setOtp(data.demoOtp);
      setStep("otp");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyOtp(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/auth/verify-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mobile, code: otp }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Invalid OTP");
        return;
      }
      if (data.user?.role === "platform_admin") {
        router.replace("/admin");
      } else {
        router.replace("/");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-teal-700 text-lg font-bold text-white">
            PR
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">Pill Reminder</h1>
            <p className="text-xs text-slate-500">
              Staff OTP Login · No password to forget
            </p>
          </div>
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </div>
        )}

        {step === "mobile" ? (
          <form onSubmit={handleRequestOtp} className="space-y-4">
            <div>
              <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                Staff Mobile Number
              </label>
              <div className="relative">
                <Phone className="absolute left-3 top-3.5 h-4 w-4 text-slate-400" />
                <input
                  type="tel"
                  required
                  value={mobile}
                  onChange={(e) => setMobile(e.target.value)}
                  placeholder="+919000000001"
                  className="w-full rounded-xl border border-slate-300 py-3 pl-10 pr-4 text-base font-medium focus:border-teal-600 focus:outline-none"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-xl bg-teal-700 py-3.5 text-base font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {busy ? "Sending OTP..." : "Send 6-Digit OTP"}
            </button>
          </form>
        ) : (
          <form onSubmit={handleVerifyOtp} className="space-y-4">
            {demoOtpHint && (
              <div className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-900">
                Synthetic demo mode OTP: <strong className="font-mono text-sm">{demoOtpHint}</strong>
              </div>
            )}
            <div>
              <label className="mb-1.5 block text-sm font-semibold text-slate-700">
                Enter OTP sent to {mobile}
              </label>
              <div className="relative">
                <KeyRound className="absolute left-3 top-3.5 h-4 w-4 text-slate-400" />
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={otp}
                  onChange={(e) => setOtp(e.target.value)}
                  placeholder="123456"
                  className="w-full rounded-xl border border-slate-300 py-3 pl-10 pr-4 font-mono text-lg tracking-widest focus:border-teal-600 focus:outline-none"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-xl bg-teal-700 py-3.5 text-base font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
            >
              {busy ? "Verifying..." : "Verify & Sign In"}
            </button>
            <button
              type="button"
              onClick={() => {
                setStep("mobile");
                setOtp("");
                setDemoOtpHint(null);
              }}
              className="w-full py-2 text-xs font-medium text-slate-500 hover:text-slate-700"
            >
              Change mobile number
            </button>
          </form>
        )}

        <div className="mt-6 border-t border-slate-100 pt-4">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-500">
            <ShieldCheck className="h-3.5 w-3.5 text-teal-600" />
            Synthetic Demo Accounts (no real patient data)
          </div>
          <div className="grid grid-cols-2 gap-2">
            {DEMO_ACCOUNTS.map((acc) => (
              <button
                key={acc.mobile}
                type="button"
                onClick={() => {
                  setMobile(acc.mobile);
                  setStep("mobile");
                  setDemoOtpHint(null);
                  setError(null);
                }}
                className="rounded-lg border border-slate-200 px-2.5 py-2 text-left text-xs hover:border-teal-500 hover:bg-teal-50"
              >
                <div className="font-semibold text-slate-800">{acc.label}</div>
                <div className="font-mono text-[11px] text-slate-500">{acc.mobile}</div>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
