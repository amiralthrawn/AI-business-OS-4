import DirectionContent from "@/components/direction/DirectionContent";

export const dynamic = "force-dynamic";

export default async function DirectionPage({ searchParams }: { searchParams: Promise<{ tab?: string; account?: string }> }) {
  return <DirectionContent sp={await searchParams} />;
}
