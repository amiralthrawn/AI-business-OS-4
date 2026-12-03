import DataHub from "@/components/data/DataHub";
import PageHeader from "@/components/ui/PageHeader";
import { getMe } from "@/lib/api";

export const dynamic = "force-dynamic";

// Every detailed screen behind one search box (formerly the "Tous les écrans" tab).
export default async function ScreensPage() {
  const me = await getMe().catch(() => null);
  return (
    <main className="space-y-6 p-4 sm:p-8 md:p-10">
      <PageHeader title="Tous les écrans" description="Les écrans détaillés de l'application, avec une recherche." />
      <DataHub permissions={me?.permissions} />
    </main>
  );
}
