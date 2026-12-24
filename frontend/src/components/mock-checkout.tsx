'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { formatPrice } from '@/lib/format';
import type { Billing, PlanId } from '@/lib/types';
import { Alert, Button, Card, ErrorBlock, LoadingBlock } from './ui';

const CARDS = [
  { value: 'success', number: '4242 4242 4242 4242', label: 'Payment succeeds' },
  { value: 'declined', number: '4000 0000 0000 0002', label: 'Card is declined' },
] as const;

export function MockCheckout({ session }: { session: string }) {
  const [card, setCard] = useState<(typeof CARDS)[number]['value']>('success');
  const path = `/billing/mock/checkout/${encodeURIComponent(session)}`;
  const checkout = useQuery({
    queryKey: ['mock-checkout', session],
    queryFn: () => api<{ plan: PlanId; status: 'open' | 'paid' }>(path),
    enabled: session !== '',
  });
  const billing = useQuery({ queryKey: ['billing'], queryFn: () => api<Billing>('/billing') });
  const pay = useMutation({
    mutationFn: () => api(`${path}/pay`, { method: 'POST', body: { card } }),
    onSuccess: () => window.location.assign('/billing?checkout=success'),
  });

  const error = checkout.error ?? billing.error;
  if (error || !session) {
    return (
      <ErrorBlock
        error={error ?? new Error('This checkout link is incomplete.')}
        onRetry={() => void Promise.all([checkout.refetch(), billing.refetch()])}
      />
    );
  }
  if (!checkout.data || !billing.data) return <LoadingBlock label="Loading checkout" />;
  const plan = billing.data.plans.find((item) => item.id === checkout.data.plan);
  if (!plan) return null;
  if (checkout.data.status === 'paid') {
    return (
      <Alert tone="good" action={<Link href="/billing" className="font-semibold underline">Back to billing</Link>}>
        This checkout is already paid.
      </Alert>
    );
  }

  return (
    <Card className="mx-auto max-w-md p-6">
      <h1 className="text-xl font-bold">Test checkout</h1>
      <p className="mt-1 text-sm text-muted">This stands in for a payment gateway. No money moves.</p>
      <div className="my-5 flex items-baseline justify-between border-y border-line py-4">
        <span className="font-medium">FlowPilot {plan.name}</span>
        <span className="font-bold">{formatPrice(plan.priceCents)} / month</span>
      </div>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          pay.mutate();
        }}
      >
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">Test card</legend>
          {CARDS.map(({ value, number, label }) => (
            <label key={value} className="flex cursor-pointer items-center gap-3 rounded-lg border border-line p-3 has-checked:border-brand has-checked:bg-brand-soft">
              <input type="radio" name="card" checked={card === value} onChange={() => setCard(value)} className="size-4 accent-brand" />
              <span>
                <span className="block text-sm font-semibold tabular-nums">{number}</span>
                <span className="text-sm text-muted">{label}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {pay.error && <Alert>{pay.error.message}</Alert>}
        <Button type="submit" className="w-full" pending={pay.isPending || pay.isSuccess}>
          Pay {formatPrice(plan.priceCents)}
        </Button>
        <Link href="/billing?checkout=cancelled" className="block text-center text-sm font-semibold text-muted hover:text-ink">
          Cancel
        </Link>
      </form>
    </Card>
  );
}
