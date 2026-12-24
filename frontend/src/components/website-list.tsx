'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe, Loader2, Pause, Play, Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { intervalLabel } from '@/lib/format';
import type { Billing, Website } from '@/lib/types';
import { WebsiteForm, type WebsiteInput } from './website-form';
import { Alert, Badge, Button, Card, ErrorBlock, LoadingBlock, Modal, Time, buttonClass, scoreBand } from './ui';

type List = { websites: Website[] };
const KEY = ['websites'];

export function StatusBadge({ website }: { website: Website }) {
  if (website.openRun) {
    const label =
      website.openRun.status === 'queued' ? 'Queued' : website.openRun.phase === 'ai' ? 'Writing suggestions' : 'Auditing';
    return (
      <Badge tone="brand">
        <Loader2 className="size-3 animate-spin" aria-hidden />
        {label}
      </Badge>
    );
  }
  if (website.status === 'paused') {
    return <Badge tone="warn">{website.pausedReason === 'plan_limit' ? 'Paused by plan' : 'Paused'}</Badge>;
  }
  if (website.lastRunStatus === 'failed') return <Badge tone="bad">Last audit failed</Badge>;
  return <Badge tone="good">Active</Badge>;
}

export function useToggle(website: Website) {
  const client = useQueryClient();
  const detailKey = ['website', website.id];
  return useMutation({
    mutationFn: (status: Website['status']) =>
      api<Website>(`/websites/${website.id}`, { method: 'PATCH', body: { status } }),
    // Show the new state at once and roll back if the server refuses.
    onMutate: async (status) => {
      await Promise.all([client.cancelQueries({ queryKey: KEY }), client.cancelQueries({ queryKey: detailKey })]);
      const before = { list: client.getQueryData<List>(KEY), detail: client.getQueryData<Website>(detailKey) };
      const patch = (item: Website): Website => ({
        ...item,
        status,
        pausedReason: status === 'paused' ? 'user' : null,
      });
      client.setQueryData<List>(KEY, (list) =>
        list && { websites: list.websites.map((item) => (item.id === website.id ? patch(item) : item)) },
      );
      client.setQueryData<Website>(detailKey, (item) => item && patch(item));
      return before;
    },
    onError: (_error, _status, before) => {
      client.setQueryData(KEY, before?.list);
      client.setQueryData(detailKey, before?.detail);
    },
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: KEY }),
        client.invalidateQueries({ queryKey: detailKey }),
        client.invalidateQueries({ queryKey: ['billing'] }),
      ]),
  });
}

function Row({ website }: { website: Website }) {
  const toggle = useToggle(website);
  const paused = website.status === 'paused';
  return (
    <li className="p-4 sm:px-6">
      <div className="flex items-center gap-4">
        <Link href={`/websites/${website.id}`} className="group flex min-w-0 flex-1 items-center gap-4">
          <span className="w-14 shrink-0 text-center">
            {website.lastScore === null ? (
              <span className="text-2xl text-muted" aria-label="No score yet">
                –
              </span>
            ) : (
              <>
                <span className="block text-2xl leading-none font-bold">{website.lastScore}</span>
                <span className="text-xs text-muted">{scoreBand(website.lastScore).label}</span>
              </>
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold group-hover:text-brand">{website.name}</span>
            <span className="block truncate text-sm text-muted">{website.url.replace(/^https?:\/\/|\/$/g, '')}</span>
            <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
              <StatusBadge website={website} />
              <span>{intervalLabel(website.effectiveIntervalMinutes)}</span>
              {website.nextRunAt && !paused && (
                <span className="max-sm:hidden">
                  Next audit <Time value={website.nextRunAt} />
                </span>
              )}
            </span>
          </span>
        </Link>
        <Button
          variant="secondary"
          className="px-3"
          aria-label={`${paused ? 'Resume' : 'Pause'} ${website.name}`}
          disabled={toggle.isPending}
          onClick={() => toggle.mutate(paused ? 'active' : 'paused')}
        >
          {paused ? <Play className="size-4" aria-hidden /> : <Pause className="size-4" aria-hidden />}
          <span className="max-sm:hidden">{paused ? 'Resume' : 'Pause'}</span>
        </Button>
      </div>
      {toggle.error && (
        <div className="mt-3">
          <Alert>{toggle.error.message}</Alert>
        </div>
      )}
    </li>
  );
}

export function WebsiteList({ initial, initialBilling }: { initial?: List; initialBilling?: Billing }) {
  const client = useQueryClient();
  const [adding, setAdding] = useState(false);
  const list = useQuery({
    queryKey: KEY,
    queryFn: () => api<List>('/websites'),
    initialData: initial,
    refetchInterval: (query) => (query.state.data?.websites.some((site) => site.openRun) ? 3_000 : 60_000),
  });
  const billing = useQuery({ queryKey: ['billing'], queryFn: () => api<Billing>('/billing'), initialData: initialBilling });
  const plan = billing.data?.plans.find((item) => item.id === billing.data.effectivePlan);

  const create = useMutation({
    mutationFn: ({ name, ...input }: WebsiteInput) =>
      api<Website>('/websites', { method: 'POST', body: { ...input, ...(name ? { name } : {}) } }),
    onSuccess: (website) => {
      client.setQueryData<List>(KEY, (old) => ({ websites: [website, ...(old?.websites ?? [])] }));
      void client.invalidateQueries({ queryKey: ['billing'] });
      setAdding(false);
    },
  });

  const websites = list.data?.websites;
  const full = Boolean(plan && plan.maxWebsites !== null && websites && websites.length >= plan.maxWebsites);
  const pausedByPlan = websites?.filter((site) => site.pausedReason === 'plan_limit').length ?? 0;
  const open = () => {
    create.reset();
    setAdding(true);
  };

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Websites</h1>
          {plan && websites && (
            <p className="mt-1 text-sm text-muted">
              {plan.maxWebsites === null
                ? `${websites.length} on the ${plan.name} plan`
                : `${websites.length} added, ${plan.name} includes ${plan.maxWebsites}`}
            </p>
          )}
        </div>
        {full ? (
          <Link href="/billing" className={buttonClass()}>
            Upgrade to add more
          </Link>
        ) : (
          <Button onClick={open}>
            <Plus className="size-4" aria-hidden /> Add website
          </Button>
        )}
      </div>

      {pausedByPlan > 0 && (
        <Alert tone="warn" action={<Link href="/billing" className="font-semibold underline">See plans</Link>}>
          {pausedByPlan} website{pausedByPlan === 1 ? ' is' : 's are'} paused because of your plan&apos;s limit. Nothing was
          deleted. To choose which stays active, pause one and resume another.
        </Alert>
      )}

      {!websites ? (
        list.error ? (
          <ErrorBlock error={list.error} onRetry={() => list.refetch()} />
        ) : (
          <LoadingBlock label="Loading websites" />
        )
      ) : (
        <>
          {list.error && <Alert>Showing the last known state. {list.error.message}</Alert>}
          {websites.length === 0 && !create.isPending ? (
            <Card className="flex flex-col items-center px-6 py-14 text-center">
              <Globe className="size-8 text-brand" aria-hidden />
              <h2 className="mt-4 text-lg font-semibold">Add your first website</h2>
              <p className="mt-1 max-w-sm text-sm text-muted">
                The first audit starts right away and usually takes under a minute.
              </p>
              <Button className="mt-5" onClick={open}>
                <Plus className="size-4" aria-hidden /> Add website
              </Button>
            </Card>
          ) : (
            <Card>
              <ul className="divide-y divide-line">
                {create.isPending && (
                  <li className="flex items-center gap-4 p-4 opacity-70 sm:px-6">
                    <span className="flex w-14 justify-center">
                      <Loader2 className="size-5 animate-spin text-brand" aria-hidden />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">{create.variables.name || create.variables.url}</span>
                      <span className="text-sm text-muted">Checking that this website is live</span>
                    </span>
                  </li>
                )}
                {websites.map((website) => (
                  <Row key={website.id} website={website} />
                ))}
              </ul>
            </Card>
          )}
        </>
      )}

      <Modal open={adding} onClose={() => setAdding(false)} title="Add a website">
        <WebsiteForm plan={plan} pending={create.isPending} error={create.error} onSubmit={(input) => create.mutate(input)} />
      </Modal>
    </>
  );
}
