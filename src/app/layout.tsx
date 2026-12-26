import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pill Reminder — Pharmacy Prescription-Triggered Medication Reminders",
  description:
    "White-label prescription-triggered medication reminder platform for pharmacies (Canada, UAE & India).",
  manifest: "/manifest.json",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-50 text-slate-900">{children}</body>
    </html>
  );
}
