'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { formatPrice, planFeatures } from '@/lib/format';
import type { Billing, Plan } from '@/lib/types';
import { Alert, Badge, Button, Card, ErrorBlock, LoadingBlock, Modal, Time, cx } from './ui';

const KEY = ['billing'];

function useBillingAction<Input = void>(
  request: (input: Input) => Promise<Billing | { url: string | null; billing?: Billing }>,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: (result) => {
      if ('url' in result) {
        if (result.url) return window.location.assign(result.url);
        if (result.billing) client.setQueryData(KEY, result.billing);
      } else {
        client.setQueryData(KEY, result);
      }
      // The plan badge and paused websites follow from the subscription.
      void client.invalidateQueries({ queryKey: ['me'] });
      void client.invalidateQueries({ queryKey: ['websites'] });
      void client.invalidateQueries({ queryKey: ['website'] });
    },
  });
}

export function BillingView({
  initial,
  checkout,
  sessionId,
  welcome,
}: {
  initial?: Billing;
  checkout: 'success' | 'cancelled' | null;
  sessionId?: string;
  welcome: boolean;
}) {
  const [confirming, setConfirming] = useState<Plan | null>(null);
  const billing = useQuery({ queryKey: KEY, queryFn: () => api<Billing>('/billing'), initialData: initial });

  const post = <T,>(path: string, body?: unknown) => api<T>(`/billing${path}`, { method: 'POST', body });
  const sync = useBillingAction(() => post<Billing>('/sync', { sessionId }));
  const select = useBillingAction((plan: string) => post<{ url: string | null; billing: Billing }>('/select-plan', { plan }));
  const cancel = useBillingAction((immediately: boolean) => post<Billing>('/cancel', { immediately }));
  const resume = useBillingAction(() => post<Billing>('/resume'));
  const settle = useBillingAction(() => post<{ url: string | null }>('/settle-payment'));
  const renewal = useBillingAction((outcome: 'success' | 'failed') => post<Billing>('/mock/renewal', { outcome }));

  // Back from checkout: ask the gateway directly in case its webhook is still on the way.
  const synced = useRef(false);
  const syncNow = sync.mutate;
  useEffect(() => {
    if (checkout !== 'success' || synced.current) return;
    synced.current = true;
    syncNow();
  }, [checkout, syncNow]);

  if (!billing.data) {
    return billing.error ? (
      <ErrorBlock error={billing.error} onRetry={() => billing.refetch()} />
    ) : (
      <LoadingBlock label="Loading billing" />
    );
  }

  const { plans, subscription, effectivePlan, websites, provider } = billing.data;
  const live = subscription.status === 'active' || subscription.status === 'past_due';
  const currentId = live ? subscription.plan : 'free';
  const current = plans.find((plan) => plan.id === currentId) as Plan;
  const error = [select, cancel, resume, settle, renewal, sync].find((action) => action.error)?.error;
  const busy = [select, cancel, resume, settle, renewal].some((action) => action.isPending);

  const choose = (plan: Plan) => {
    if (plan.priceCents < current.priceCents) return setConfirming(plan);
    select.mutate(plan.id);
  };
  const overLimit = (plan: Plan) => (plan.maxWebsites === null ? 0 : Math.max(0, websites.active - plan.maxWebsites));

  return (
    <>
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Billing and plan</h1>
        <p className="mt-1 text-sm text-muted">
          {provider === 'stripe'
            ? 'Stripe test mode. Pay with card 4242 4242 4242 4242, any future date and any CVC.'
            : 'Test payments. No real card is needed or accepted.'}
        </p>
      </div>

      {welcome && currentId === 'free' && (
        <Alert tone="brand" action={<Link href="/websites" className="font-semibold underline">Continue with Free</Link>}>
          Your account is ready on the Free plan. Upgrade for AI suggestions and more frequent audits.
        </Alert>
      )}
      {checkout === 'success' &&
        (sync.isPending ? (
          <Alert tone="brand">Confirming your payment.</Alert>
        ) : (
          currentId !== 'free' && (
            <Alert tone="good" action={<Link href="/websites" className="font-semibold underline">Go to websites</Link>}>
              Payment received. You are on the {current.name} plan.
            </Alert>
          )
        ))}
      {checkout === 'cancelled' && <Alert tone="neutral">Checkout was cancelled. Nothing was charged.</Alert>}
      {error && <Alert>{error.message}</Alert>}

      {subscription.status === 'past_due' && (
        <Alert
          tone="bad"
          action={
            provider === 'stripe' && (
              <Button variant="danger" pending={settle.isPending} onClick={() => settle.mutate()}>
                Pay invoice
              </Button>
            )
          }
        >
          {effectivePlan === 'free' ? (
            'Your last payment failed and the grace period is over, so Free limits apply until it is paid.'
          ) : (
            <>
              Your last payment failed. {current.name} features stay on until{' '}
              {subscription.graceUntil && <Time value={subscription.graceUntil} mode="date" />}.
            </>
          )}
        </Alert>
      )}

      <Card className="flex flex-wrap items-center justify-between gap-4 p-6">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold">
            {current.name} plan
            {subscription.cancelAtPeriodEnd && <Badge tone="warn">Ends soon</Badge>}
          </h2>
          <p className="mt-1 text-sm text-muted">
            {websites.active} active of {websites.total} website{websites.total === 1 ? '' : 's'}
            {live && subscription.currentPeriodEnd && (
              <>
                . {subscription.cancelAtPeriodEnd ? 'Switches to Free on' : 'Renews on'}{' '}
                <Time value={subscription.currentPeriodEnd} mode="date" />
              </>
            )}
          </p>
        </div>
        {live && subscription.cancelAtPeriodEnd && (
          <Button variant="secondary" pending={resume.isPending} disabled={busy} onClick={() => resume.mutate()}>
            Keep {current.name}
          </Button>
        )}
      </Card>

      <div className="grid gap-4 md:grid-cols-3">
        {plans.map((plan) => {
          const isCurrent = plan.id === currentId;
          const ending = plan.id === 'free' && subscription.cancelAtPeriodEnd;
          return (
            <section
              key={plan.id}
              aria-label={`${plan.name} plan`}
              className={cx('flex flex-col rounded-xl border bg-white p-6', isCurrent ? 'border-brand ring-1 ring-brand' : 'border-line')}
            >
              <h2 className="font-semibold">{plan.name}</h2>
              <p className="mt-2 text-3xl font-extrabold tracking-tight">
                {formatPrice(plan.priceCents)}
                <span className="text-sm font-medium tracking-normal text-muted"> / month</span>
              </p>
              <ul className="mt-4 mb-6 space-y-2 text-sm">
                {planFeatures(plan).map((feature) => (
                  <li key={feature} className="flex gap-2">
                    <Check className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
                    {feature}
                  </li>
                ))}
              </ul>
              <Button
                className="mt-auto"
                variant={plan.priceCents > current.priceCents ? 'primary' : 'secondary'}
                disabled={isCurrent || busy || sync.isPending}
                pending={select.isPending && select.variables === plan.id}
                onClick={() => choose(plan)}
              >
                {isCurrent
                  ? 'Current plan'
                  : ending
                    ? 'End now'
                    : `${plan.priceCents > current.priceCents ? 'Upgrade' : 'Downgrade'} to ${plan.name}`}
              </Button>
            </section>
          );
        })}
      </div>

      {provider === 'mock' && live && (
        <Card className="p-6">
          <h2 className="font-semibold">Test gateway</h2>
          <p className="mt-1 text-sm text-muted">
            Sends the signed webhook a real gateway would send when the next payment is due.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="secondary" disabled={busy} onClick={() => renewal.mutate('success')}>
              Simulate paid renewal
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => renewal.mutate('failed')}>
              Simulate failed payment
            </Button>
          </div>
        </Card>
      )}

      <Modal open={confirming !== null} onClose={() => setConfirming(null)} title={`Downgrade to ${confirming?.name}?`}>
        {confirming && (
          <div className="space-y-4 text-sm">
            {overLimit(confirming) > 0 ? (
              <p>
                {confirming.name} includes {confirming.maxWebsites} website{confirming.maxWebsites === 1 ? '' : 's'}. The
                ones you added first stay active and {overLimit(confirming)} will be paused. Nothing is deleted, and paused
                websites resume if you upgrade again.
              </p>
            ) : (
              <p>All your websites stay active.</p>
            )}
            <p className="text-muted">Schedules that are too frequent for {confirming.name} slow down to its shortest one.</p>
            <div className="flex flex-col gap-2">
              {confirming.id === 'free' ? (
                <>
                  {!subscription.cancelAtPeriodEnd && (
                    <Button onClick={() => (setConfirming(null), cancel.mutate(false))}>
                      <span>
                        Downgrade on{' '}
                        {subscription.currentPeriodEnd && <Time value={subscription.currentPeriodEnd} mode="date" />}
                      </span>
                    </Button>
                  )}
                  <Button variant="secondary" onClick={() => (setConfirming(null), cancel.mutate(true))}>
                    Downgrade now
                  </Button>
                </>
              ) : (
                <Button onClick={() => (setConfirming(null), select.mutate(confirming.id))}>Downgrade now</Button>
              )}
              <Button variant="ghost" onClick={() => setConfirming(null)}>
                Keep {current.name}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
