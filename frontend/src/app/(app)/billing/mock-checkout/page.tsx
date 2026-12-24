import type { Metadata } from 'next';
import { MockCheckout } from '@/components/mock-checkout';

export const metadata: Metadata = { title: 'Test checkout' };

export default async function MockCheckoutPage({ searchParams }: PageProps<'/billing/mock-checkout'>) {
  const { session } = await searchParams;
  return <MockCheckout session={typeof session === 'string' ? session : ''} />;
}
