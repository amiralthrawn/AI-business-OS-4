import AppShell from "@/components/layout/AppShell";
import Link from "next/link";
import { GUEST_EMAIL_DOMAIN, getCompany, getMe, getPendingApprovalCount, getUsers } from "@/lib/api";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const [company, pending, me, users] = await Promise.all([
    getCompany().catch(() => null),
    getPendingApprovalCount().catch(() => ({ count: 0 })),
    getMe().catch(() => null),
    getUsers().catch(() => []),
  ]);
  const pendingCount = pending.count;

  return (
    <AppShell companyName={company?.name ?? null} pendingCount={pendingCount} me={me} users={users}>
      {me?.profile?.email?.endsWith(GUEST_EMAIL_DOMAIN) && (
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-border bg-accent-soft px-4 py-2 text-[12.5px]">
          <span className="text-text">Vous êtes en accès libre : cet espace n&apos;est lié qu&apos;à ce navigateur.</span>
          <Link href="/signup" className="font-semibold text-accent-strong hover:underline">Créer mon compte pour le garder</Link>
        </div>
      )}
      {children}
    </AppShell>
  );
}
