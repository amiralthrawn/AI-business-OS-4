import DataWorkspace from "@/components/v4/DataWorkspace";
import PageHeader from "@/components/ui/PageHeader";
import { getMe } from "@/lib/api";

export const dynamic = "force-dynamic";

// V4: Données is the commercial workspace (overview, sales, purchases,
// customers & suppliers, products). Accounting lives in /comptabilite.
export default async function DataPage({ searchParams }: { searchParams: Promise<{ tab?: string; who?: string }> }) {
  const [me, params] = await Promise.all([getMe().catch(() => null), searchParams]);
  return (
    <main className="space-y-6 p-4 sm:p-8 md:p-10">
      <PageHeader title="Données" description="Ventes, achats, clients, fournisseurs et produits. Tout est relié : un devis devient commande, livraison puis facture, et l'écriture part en Comptabilité." />
      <DataWorkspace permissions={me?.permissions} initialTab={params.tab} initialWho={params.who} />
    </main>
  );
}
