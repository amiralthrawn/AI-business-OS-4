import Link from "next/link";
import AccountingWorkspace from "@/components/accounting/AccountingWorkspace";
import FinanceSection from "@/components/accounting/FinanceSection";
import TransactionsSection from "@/components/accounting/TransactionsSection";
import DirectionContent from "@/components/direction/DirectionContent";
import PageHeader from "@/components/ui/PageHeader";

export const dynamic = "force-dynamic";

const TABS = [
  { key: "synthese", label: "Synthèse" },
  { key: "journaux", label: "Journaux" },
  { key: "balance", label: "Balance & grand livre" },
  { key: "tva", label: "TVA" },
  { key: "tiers", label: "Clients & fournisseurs" },
  { key: "banque", label: "Banque & trésorerie" },
  { key: "transactions", label: "Transactions" },
  { key: "exports", label: "Exports" },
] as const;
type TabKey = (typeof TABS)[number]["key"];

// Comptabilité: everything accounting in one place. Entries are kept from the
// documents (Ventes/Achats); imported files feed Synthèse and Transactions.
export default async function AccountingPage({ searchParams }: { searchParams: Promise<{ tab?: string; sub?: string; account?: string; journal?: string }> }) {
  const sp = await searchParams;
  const known = TABS.some((t) => t.key === sp.tab);
  const tab: TabKey = known ? (sp.tab as TabKey) : "synthese";
  return (
    <main className="space-y-6 p-4 sm:p-8 md:p-10">
      <PageHeader title="Comptabilité" description="Tenue automatiquement à partir de vos factures, avoirs et paiements : journaux, balance, TVA, tiers, banque et exports pour votre expert-comptable." />
      <nav className="-mx-1 flex gap-1 overflow-x-auto border-b border-border pb-px">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={`/comptabilite?tab=${t.key}`}
            className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-[13.5px] font-semibold ${t.key === tab ? "border-accent text-text" : "border-transparent text-text-soft hover:text-text"}`}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {sp.tab && !known && (
        <p className="rounded-xl bg-warning-soft px-4 py-2.5 text-[13px] text-warning">L&apos;onglet « {sp.tab} » n&apos;existe pas : voici la synthèse.</p>
      )}
      {tab === "transactions" ? (
        <TransactionsSection embedded />
      ) : (
        <AccountingWorkspace view={tab} journal={sp.journal} />
      )}
      {tab === "synthese" && (
        <section className="space-y-4 border-t border-border pt-6">
          <h2 className="text-[16px] font-semibold">Analyse financière (fichiers importés)</h2>
          <FinanceSection embedded />
        </section>
      )}
      {tab === "banque" && (
        <section className="space-y-4 border-t border-border pt-6">
          <h2 className="text-[16px] font-semibold">Trésorerie, comptes et prévisions</h2>
          <DirectionContent embedded base="/comptabilite?tab=banque&sub=" sp={{ tab: sp.sub, account: sp.account }} />
        </section>
      )}
    </main>
  );
}
