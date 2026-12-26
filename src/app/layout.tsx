import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pill Reminder — Pharmacy WhatsApp Pill & Refill Reminders",
  description:
    "White-label WhatsApp pill & refill reminder platform for pharmacies and hospitals (India first, Dubai-ready).",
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
