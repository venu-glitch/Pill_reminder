import { AppShell } from "@/components/AppShell";

export default function PlatformAdminPage() {
  return (
    <AppShell title="Platform Admin">
      <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
        Platform admin console loaded. Tenant billing, template approvals, system health, and global audit search will be populated in Milestone 5.
      </div>
    </AppShell>
  );
}
