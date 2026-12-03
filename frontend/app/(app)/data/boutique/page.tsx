import Link from "next/link";
import PageHeader from "@/components/ui/PageHeader";
import ShopManager from "@/components/v4/ShopManager";
import { getCompany } from "@/lib/api";

export const dynamic = "force-dynamic";

export default async function ShopAdminPage() {
  const company = await getCompany().catch(() => null);
  return (
    <main className="space-y-6 p-4 sm:p-8 md:p-10">
      <Link href="/data?tab=listing" className="text-[12.5px] text-text-soft hover:underline">← Données · Listing produits</Link>
      <PageHeader title="Boutique en ligne" description="Les listes de stock de vos fournisseurs alimentent la base ; vous choisissez ce qui s'affiche sur votre site, avec la disponibilité réelle." />
      <ShopManager companyId={company?.id ?? null} />
    </main>
  );
}
