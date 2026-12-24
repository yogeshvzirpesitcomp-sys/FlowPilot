import type { Metadata } from 'next';
import { BillingView } from '@/components/billing-view';
import { serverApi } from '@/lib/server-api';
import type { Billing } from '@/lib/types';

export const metadata: Metadata = { title: 'Billing' };

export default async function BillingPage({ searchParams }: PageProps<'/billing'>) {
  const { checkout, session_id: sessionId, welcome } = await searchParams;
  return (
    <BillingView
      initial={await serverApi<Billing>('/billing')}
      checkout={checkout === 'success' || checkout === 'cancelled' ? checkout : null}
      sessionId={typeof sessionId === 'string' ? sessionId : undefined}
      welcome={welcome === '1'}
    />
  );
}
