import Link from "next/link";
import PageHeader from "@/components/ui/PageHeader";
import QuoteAssistant from "@/components/v4/QuoteAssistant";

export default async function AssistedQuotePage({ searchParams }: { searchParams: Promise<{ customer?: string; request?: string }> }) {
  const sp = await searchParams;
  return (
    <main className="space-y-6 p-4 sm:p-8 md:p-10">
      <Link href="/data?tab=sales" className="text-[12.5px] text-text-soft hover:underline">← Données · Ventes</Link>
      <PageHeader
        title="Nouveau devis"
        description="Choisissez le client : ses demandes reçues par e-mail, téléphone ou message apparaissent avec leur source. L'IA les lit, ou vous saisissez vous-même, et elle vous conseille à chaque étape (prix d'achat, marge, stock, distributeurs, encours)."
      />
      <QuoteAssistant key={`${sp.customer ?? ""}-${sp.request ?? ""}`} initialCustomer={sp.customer} initialRequest={sp.request} />
    </main>
  );
}
