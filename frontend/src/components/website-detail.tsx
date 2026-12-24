'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink, Pause, Pencil, Play, RefreshCw, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { formatDateTime, intervalLabel } from '@/lib/format';
import type { Billing, RunDetail, RunPage, RunSummary, Website } from '@/lib/types';
import { RunReport } from './run-report';
import { WebsiteForm, type WebsiteInput } from './website-form';
import { StatusBadge, useToggle } from './website-list';
import { Alert, Badge, Button, Card, ErrorBlock, LoadingBlock, Modal, Pagination, Time, cx } from './ui';

const POLL_MS = 3_000;
const TRIGGERS = { schedule: 'Scheduled', manual: 'Run by you', created: 'First audit' };

function RunBadge({ run }: { run: RunSummary }) {
  if (run.status === 'failed') return <Badge tone="bad">Failed</Badge>;
  if (run.status === 'succeeded') return <Badge tone="good">Done</Badge>;
  if (run.retryAt) return <Badge tone="warn">Will retry</Badge>;
  return <Badge tone="brand">{run.status === 'queued' ? 'Queued' : 'Running'}</Badge>;
}

export function WebsiteDetail({
  id,
  initialWebsite,
  initialRuns,
}: {
  id: string;
  initialWebsite?: Website;
  initialRuns?: RunPage;
}) {
  const website = useQuery({
    queryKey: ['website', id],
    queryFn: () => api<Website>(`/websites/${id}`),
    initialData: initialWebsite,
    refetchInterval: (query) => (query.state.data?.openRun ? POLL_MS : 60_000),
  });
  if (!website.data) {
    if (!website.error) return <LoadingBlock label="Loading website" />;
    if (website.error instanceof ApiError && website.error.status === 404) {
      return (
        <Card className="p-8">
          <h1 className="text-lg font-semibold">Website not found</h1>
          <p className="mt-1 text-sm text-muted">It may have been deleted.</p>
          <Link href="/websites" className="mt-4 inline-block text-sm font-semibold text-brand hover:underline">
            Back to websites
          </Link>
        </Card>
      );
    }
    return <ErrorBlock error={website.error} onRetry={() => website.refetch()} />;
  }
  return <Loaded website={website.data} initialRuns={initialRuns} />;
}

function Loaded({ website, initialRuns }: { website: Website; initialRuns?: RunPage }) {
  const client = useQueryClient();
  const router = useRouter();
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'edit' | 'delete' | null>(null);
  const path = `/websites/${website.id}`;
  const busy = website.openRun !== null;

  const billing = useQuery({ queryKey: ['billing'], queryFn: () => api<Billing>('/billing') });
  const plan = billing.data?.plans.find((item) => item.id === billing.data.effectivePlan);

  const runs = useQuery({
    queryKey: ['runs', website.id, page],
    queryFn: () => api<RunPage>(`${path}/runs?page=${page}`),
    initialData: page === 1 ? initialRuns : undefined,
    refetchInterval: busy ? POLL_MS : false,
  });
  const selectedId = picked ?? runs.data?.runs[0]?.id ?? null;
  const run = useQuery({
    queryKey: ['run', selectedId],
    queryFn: () => api<RunDetail>(`/runs/${selectedId}`),
    enabled: selectedId !== null,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'queued' || status === 'running' ? POLL_MS : false;
    },
  });

  // When an audit starts or ends, history and the open report are out of date.
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current === busy) return;
    wasBusy.current = busy;
    void client.invalidateQueries({ queryKey: ['runs', website.id] });
    void client.invalidateQueries({ queryKey: ['run'] });
  }, [busy, client, website.id]);

  const saved = (next: Website) => {
    client.setQueryData(['website', website.id], next);
    void client.invalidateQueries({ queryKey: ['websites'] });
  };
  const toggle = useToggle(website);
  const runNow = useMutation({
    mutationFn: () => api<Website>(`${path}/run`, { method: 'POST' }),
    onSuccess: (next) => {
      saved(next);
      setPicked(null);
      setPage(1);
    },
  });
  const edit = useMutation({
    mutationFn: (input: WebsiteInput) => {
      // Send changes only: an unchanged schedule above the current plan stays valid.
      const body = Object.fromEntries(
        Object.entries(input).filter(([key, value]) => website[key as keyof WebsiteInput] !== value),
      );
      return api<Website>(path, { method: 'PATCH', body });
    },
    onSuccess: (next) => {
      saved(next);
      setDialog(null);
    },
  });
  const remove = useMutation({
    mutationFn: () => api(path, { method: 'DELETE' }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['websites'] });
      router.push('/websites');
    },
  });

  const paused = website.status === 'paused';
  const retryAt =
    runNow.error instanceof ApiError
      ? (runNow.error.details as { availableAt?: string } | undefined)?.availableAt
      : undefined;

  return (
    <>
      <div>
        <Link href="/websites" className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted hover:text-ink">
          <ArrowLeft className="size-4" aria-hidden /> Websites
        </Link>
        <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 max-w-full">
            <h1 className="flex flex-wrap items-center gap-3 text-2xl font-bold tracking-tight">
              <span className="min-w-0 break-words">{website.name}</span>
              <StatusBadge website={website} />
            </h1>
            <a
              href={website.url}
              target="_blank"
              rel="noreferrer"
              className="mt-1 inline-flex max-w-full items-center gap-1.5 text-sm text-brand hover:underline"
            >
              <span className="truncate">{website.url}</span>
              <ExternalLink className="size-3.5 shrink-0" aria-hidden />
            </a>
            <p className="mt-1 text-sm text-muted">
              {intervalLabel(website.effectiveIntervalMinutes)}
              {website.effectiveIntervalMinutes !== website.intervalMinutes && ' (limited by your plan)'}
              {website.nextRunAt && (
                <>
                  , next audit <Time value={website.nextRunAt} />
                </>
              )}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button className="max-sm:px-3" onClick={() => runNow.mutate()} pending={runNow.isPending} disabled={busy || paused}>
              <RefreshCw className="size-4" aria-hidden /> Run now
            </Button>
            <Button variant="secondary" className="max-sm:px-3" disabled={toggle.isPending} onClick={() => toggle.mutate(paused ? 'active' : 'paused')}>
              {paused ? <Play className="size-4" aria-hidden /> : <Pause className="size-4" aria-hidden />}
              {paused ? 'Resume' : 'Pause'}
            </Button>
            <Button variant="secondary" className="px-3" aria-label="Edit website" onClick={() => (edit.reset(), setDialog('edit'))}>
              <Pencil className="size-4" aria-hidden />
            </Button>
            <Button variant="secondary" className="px-3" aria-label="Delete website" onClick={() => (remove.reset(), setDialog('delete'))}>
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </div>
        </div>
      </div>

      {toggle.error && <Alert>{toggle.error.message}</Alert>}
      {runNow.error && (
        <Alert>
          {runNow.error.message}
          {retryAt && ` You can run it again from ${formatDateTime(retryAt)}.`}
        </Alert>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <Card>
          <h2 className="border-b border-line px-4 py-3 text-sm font-semibold">Run history</h2>
          {runs.data ? (
            runs.data.runs.length ? (
              <>
                <ul className="max-h-72 divide-y divide-line overflow-y-auto lg:max-h-[36rem]">
                  {runs.data.runs.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        aria-current={item.id === selectedId}
                        onClick={() => setPicked(item.id)}
                        className={cx(
                          'flex w-full items-center justify-between gap-3 px-4 py-3 text-left -outline-offset-2',
                          item.id === selectedId ? 'bg-brand-soft' : 'hover:bg-canvas',
                        )}
                      >
                        <span>
                          <span className="block text-sm font-medium">
                            <Time value={item.createdAt} mode="datetime" />
                          </span>
                          <span className="text-xs text-muted">{TRIGGERS[item.trigger]}</span>
                        </span>
                        <span className="flex items-center gap-2">
                          {item.score !== null && <span className="text-sm font-bold tabular-nums">{item.score}</span>}
                          <RunBadge run={item} />
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                <Pagination page={page} pageSize={runs.data.pageSize} total={runs.data.total} onPage={(next) => (setPage(next), setPicked(null))} />
              </>
            ) : (
              <p className="p-4 text-sm text-muted">No audits yet. The first one starts on the next schedule.</p>
            )
          ) : runs.error ? (
            <div className="p-4 text-sm">
              <p role="alert">{runs.error.message}</p>
              <Button variant="secondary" className="mt-3" onClick={() => runs.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <div className="p-4">
              <LoadingBlock label="Loading run history" />
            </div>
          )}
        </Card>

        <div className="min-w-0 space-y-6">
          {run.data ? (
            <RunReport run={run.data} />
          ) : run.error ? (
            <ErrorBlock error={run.error} onRetry={() => run.refetch()} />
          ) : selectedId || !runs.data ? (
            <LoadingBlock label="Loading report" />
          ) : (
            <Card className="p-8 text-sm text-muted">The report appears here after the first audit.</Card>
          )}
        </div>
      </div>

      <Modal open={dialog === 'edit'} onClose={() => setDialog(null)} title="Edit website">
        <WebsiteForm website={website} plan={plan} pending={edit.isPending} error={edit.error} onSubmit={(input) => edit.mutate(input)} />
      </Modal>
      <Modal open={dialog === 'delete'} onClose={() => setDialog(null)} title={`Delete ${website.name}?`}>
        <div className="space-y-4">
          <p className="text-sm text-muted">Its run history, reports and suggestions are deleted too. This cannot be undone.</p>
          {remove.error && <Alert>{remove.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDialog(null)}>
              Keep website
            </Button>
            <Button variant="danger" pending={remove.isPending} onClick={() => remove.mutate()}>
              Delete website
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
