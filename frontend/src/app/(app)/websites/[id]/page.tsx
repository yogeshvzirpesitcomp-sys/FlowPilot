import type { Metadata } from 'next';
import { WebsiteDetail } from '@/components/website-detail';
import { serverApi } from '@/lib/server-api';
import type { RunPage, Website } from '@/lib/types';

export const metadata: Metadata = { title: 'Website' };

export default async function WebsitePage({ params }: PageProps<'/websites/[id]'>) {
  const { id } = await params;
  const safeId = encodeURIComponent(id);
  const [website, runs] = await Promise.all([
    serverApi<Website>(`/websites/${safeId}`),
    serverApi<RunPage>(`/websites/${safeId}/runs?page=1`),
  ]);
  return <WebsiteDetail id={safeId} initialWebsite={website} initialRuns={runs} />;
}
