import DataWorkspace from "@/components/v4/DataWorkspace";
import PageHeader from "@/components/ui/PageHeader";
import { getMe } from "@/lib/api";

export const dynamic = "force-dynamic";

// V4: the Données tab is a workspace of spreadsheet views (overview, sales,
// purchases, customers, suppliers, product listing, accounting, history).
export default async function DataPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const [me, params] = await Promise.all([getMe().catch(() => null), searchParams]);
  return (
    <main className="space-y-6 p-4 sm:p-8 md:p-10">
      <PageHeader title="Données" description="Ventes, achats, clients, fournisseurs, produits et comptabilité, en vues tableur. Tout est relié : un devis devient commande, livraison, facture, puis écriture comptable." />
      <DataWorkspace permissions={me?.permissions} initialTab={params.tab} />
    </main>
  );
}
