'use client';

import { AlertCircle, Loader2, X } from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useSyncExternalStore,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import { formatDate, formatDateTime, formatRelative } from '@/lib/format';

import { buttonClass, cx, type Variant } from './shared';

export function Button({
  variant,
  pending,
  className,
  children,
  disabled,
  type = 'button',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; pending?: boolean }) {
  return (
    <button type={type} className={buttonClass(variant, className)} disabled={disabled || pending} aria-busy={pending} {...props}>
      {pending && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

const controlClass =
  'min-h-11 w-full rounded-lg border border-line bg-white px-3 text-base sm:text-sm placeholder:text-muted/70 focus-visible:outline-offset-0';

export function Field({ label, hint, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <input id={id} className={controlClass} aria-describedby={hint ? `${id}-hint` : undefined} {...props} />
      {hint && (
        <p id={`${id}-hint`} className="text-sm text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

export function SelectField({
  label,
  children,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement> & { label: string }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <select id={id} className={controlClass} {...props}>
        {children}
      </select>
    </div>
  );
}

export const Card = ({ className, children }: { className?: string; children: ReactNode }) => (
  <section className={cx('rounded-xl border border-line bg-white', className)}>{children}</section>
);

const TONES = {
  neutral: 'bg-canvas text-muted ring-line',
  brand: 'bg-brand-soft text-brand-dark ring-brand/20',
  good: 'bg-good-soft text-good-ink ring-good/25',
  warn: 'bg-warn-soft text-warn-ink ring-warn/40',
  bad: 'bg-bad-soft text-bad-ink ring-bad/25',
};
export type Tone = keyof typeof TONES;

export const Badge = ({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) => (
  <span
    className={cx(
      'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ring-1 ring-inset',
      TONES[tone],
    )}
  >
    {children}
  </span>
);

export function Alert({ tone = 'bad', children, action }: { tone?: Tone; children: ReactNode; action?: ReactNode }) {
  return (
    <div
      role={tone === 'bad' ? 'alert' : 'status'}
      className={cx(
        'flex flex-wrap items-center justify-between gap-3 rounded-lg px-4 py-3 text-sm ring-1 ring-inset',
        TONES[tone],
      )}
    >
      <div className="min-w-0 flex-1 basis-60">{children}</div>
      {action}
    </div>
  );
}

export const Skeleton = ({ className }: { className?: string }) => (
  <div className={cx('animate-pulse rounded-lg bg-line/70', className)} />
);

export function LoadingBlock({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" className="space-y-3">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-20" />
      <Skeleton className="h-20" />
      <Skeleton className="h-20" />
    </div>
  );
}

export function ErrorBlock({ error, onRetry }: { error: Error; onRetry: () => void }) {
  return (
    <Card className="flex flex-col items-start gap-3 p-6">
      <AlertCircle className="size-6 text-bad" aria-hidden />
      <div role="alert">
        <h2 className="font-semibold">This could not be loaded</h2>
        <p className="mt-1 text-sm text-muted">{error.message}</p>
      </div>
      <Button variant="secondary" onClick={onRetry}>
        Try again
      </Button>
    </Card>
  );
}

export function Modal({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (open && !dialog?.open) dialog?.showModal();
    if (!open && dialog?.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby={titleId}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl bg-white p-6 text-ink shadow-xl backdrop:bg-ink/50"
    >
      <div className="mb-4 flex items-start justify-between gap-4">
        <h2 id={titleId} className="text-lg font-bold">
          {title}
        </h2>
        <button type="button" onClick={onClose} aria-label="Close" className="-m-2 rounded-lg p-2 text-muted hover:bg-canvas">
          <X className="size-5" aria-hidden />
        </button>
      </div>
      {/* Unmounting resets any form inside. */}
      {open && children}
    </dialog>
  );
}

const noSubscription = () => () => {};
/** Dates depend on the visitor's clock and time zone, so they render in the browser only. */
export function Time({ value, mode = 'relative' }: { value: string; mode?: 'relative' | 'date' | 'datetime' }) {
  const mounted = useSyncExternalStore(noSubscription, () => true, () => false);
  if (!mounted) return <time dateTime={value}>…</time>;
  const text = { relative: formatRelative, date: formatDate, datetime: formatDateTime }[mode](value);
  return (
    <time dateTime={value} title={formatDateTime(value)}>
      {text}
    </time>
  );
}

export const scoreBand = (score: number): { label: string; tone: Tone; bar: string; track: string } =>
  score >= 80
    ? { label: 'Good', tone: 'good', bar: 'bg-good', track: 'bg-good-soft' }
    : score >= 50
      ? { label: 'Needs work', tone: 'warn', bar: 'bg-warn', track: 'bg-warn-soft' }
      : { label: 'Poor', tone: 'bad', bar: 'bg-bad', track: 'bg-bad-soft' };

export function Meter({ label, value }: { label: string; value: number }) {
  const band = scoreBand(value);
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-2 text-sm">
        <span className="font-medium">{label}</span>
        <span>
          <span className="font-semibold tabular-nums">{value}</span>
          <span className="ml-2 text-muted">{band.label}</span>
        </span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuenow={value}
        aria-valuemin={0}
        aria-valuemax={100}
        className={cx('h-2 overflow-hidden rounded-full', band.track)}
      >
        <div className={cx('h-full rounded-full', band.bar)} style={{ width: `${value}%` }} />
      </div>
    </div>
  );
}

export function Pagination({
  page,
  pageSize,
  total,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages === 1) return null;
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-3 border-t border-line p-3 text-sm">
      <Button variant="ghost" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Newer
      </Button>
      <span className="text-muted">
        {page} of {pages}
      </span>
      <Button variant="ghost" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Older
      </Button>
    </nav>
  );
}

export { Logo, buttonClass, cx } from './shared';
