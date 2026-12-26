"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  CheckSquare,
  UserPlus,
  Users,
  BarChart3,
  Settings,
  ShieldCheck,
  LogOut,
  MessageSquare,
  QrCode,
} from "lucide-react";

export interface ClientUser {
  id: string;
  tenantId: string | null;
  mobile: string;
  name: string;
  role: "owner" | "staff" | "read_only" | "platform_admin";
  tenantName?: string;
  tenantCurrency?: string;
  tenantTimezone?: string;
}

const NAV_ITEMS = [
  { href: "/", label: "Today", icon: CheckSquare },
  { href: "/rx-enrol", label: "Rx Trigger", icon: QrCode },
  { href: "/add-patient", label: "Add patient", icon: UserPlus },
  { href: "/patients", label: "Patients", icon: Users },
  { href: "/reports", label: "Reports", icon: BarChart3 },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function AppShell({
  children,
  title,
}: {
  children: React.ReactNode;
  title?: string;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<ClientUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    fetch("/api/auth/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active) return;
        if (!data?.user) {
          router.replace("/login");
        } else {
          setUser(data.user);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [router]);

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
  }

  if (loading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div className="text-sm font-medium text-slate-500">Loading Pill Reminder...</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 pb-20 md:pb-8">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal-700 font-bold text-white">
              PR
            </div>
            <div>
              <div className="text-sm font-bold text-slate-900 leading-tight">
                {user.tenantName || "Pill Reminder"}
              </div>
              <div className="text-xs text-slate-500">
                {user.name} · <span className="uppercase">{user.role}</span>
              </div>
            </div>
          </div>

          <nav className="hidden md:flex items-center gap-1">
            {user.role !== "platform_admin" &&
              NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = pathname === item.href;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                      active
                        ? "bg-teal-50 text-teal-800"
                        : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    {item.label}
                  </Link>
                );
              })}
            {user.role === "platform_admin" && (
              <Link
                href="/admin"
                className={`flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                  pathname === "/admin"
                    ? "bg-teal-50 text-teal-800"
                    : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                <ShieldCheck className="h-4 w-4" />
                Platform Admin
              </Link>
            )}
            <Link
              href="/simulator"
              className={`flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition ${
                pathname === "/simulator"
                  ? "bg-emerald-50 text-emerald-800"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <MessageSquare className="h-4 w-4" />
              WhatsApp Demo
            </Link>
          </nav>

          <button
            onClick={handleLogout}
            className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
          >
            <LogOut className="h-3.5 w-3.5" />
            Logout
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6">
        {title && (
          <h1 className="mb-5 text-xl font-bold text-slate-900">{title}</h1>
        )}
        {children}
      </main>

      {/* Mobile bottom bar for cheap Android phones */}
      {user.role !== "platform_admin" && (
        <nav className="fixed bottom-0 left-0 right-0 z-30 flex border-t border-slate-200 bg-white md:hidden">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex flex-1 flex-col items-center justify-center py-2 text-[11px] font-medium ${
                  active ? "text-teal-700" : "text-slate-500"
                }`}
              >
                <Icon className="h-5 w-5 mb-0.5" />
                {item.label}
              </Link>
            );
          })}
        </nav>
      )}
    </div>
  );
}
