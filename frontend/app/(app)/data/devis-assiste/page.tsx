import Link from "next/link";
import PageHeader from "@/components/ui/PageHeader";
import QuoteAssistant from "@/components/v4/QuoteAssistant";

export default function AssistedQuotePage() {
  return (
    <main className="space-y-6 p-4 sm:p-8 md:p-10">
      <Link href="/data?tab=sales" className="text-[12.5px] text-text-soft hover:underline">← Données · Ventes</Link>
      <PageHeader
        title="Devis assisté par l'IA"
        description="Collez la demande du client : l'IA retrouve les produits, le meilleur prix d'achat, le stock et les distributeurs de chaque marque, propose vos prix à la marge cible, puis interroge les fournisseurs pour ce qui manque."
      />
      <QuoteAssistant />
    </main>
  );
}
