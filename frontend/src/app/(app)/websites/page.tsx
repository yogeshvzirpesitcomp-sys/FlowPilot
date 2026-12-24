import type { Metadata } from 'next';
import { WebsiteList } from '@/components/website-list';
import { serverApi } from '@/lib/server-api';
import type { Billing, Website } from '@/lib/types';

export const metadata: Metadata = { title: 'Websites' };

export default async function WebsitesPage() {
  const [websites, billing] = await Promise.all([
    serverApi<{ websites: Website[] }>('/websites'),
    serverApi<Billing>('/billing'),
  ]);
  return <WebsiteList initial={websites} initialBilling={billing} />;
}
