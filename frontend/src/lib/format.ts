import type { Plan } from './types';

export const INTERVALS = [
  { minutes: 15, label: 'Every 15 minutes' },
  { minutes: 60, label: 'Every hour' },
  { minutes: 360, label: 'Every 6 hours' },
  { minutes: 720, label: 'Every 12 hours' },
  { minutes: 1440, label: 'Every day' },
  { minutes: 10080, label: 'Every week' },
];
export const intervalLabel = (minutes: number) =>
  INTERVALS.find((option) => option.minutes === minutes)?.label ?? `Every ${minutes} minutes`;

export const formatDate = (value: string) =>
  new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
export const formatDateTime = (value: string) =>
  new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
export function formatRelative(value: string) {
  const seconds = (new Date(value).getTime() - Date.now()) / 1000;
  const abs = Math.abs(seconds);
  if (abs < 60) return seconds > 0 ? 'in a moment' : 'just now';
  if (abs < 3600) return relative.format(Math.round(seconds / 60), 'minute');
  if (abs < 86_400) return relative.format(Math.round(seconds / 3600), 'hour');
  return relative.format(Math.round(seconds / 86_400), 'day');
}

export const formatPrice = (cents: number) => `$${cents / 100}`;

export const planFeatures = (plan: Plan) => [
  plan.maxWebsites === null
    ? 'Unlimited websites'
    : `${plan.maxWebsites} website${plan.maxWebsites === 1 ? '' : 's'}`,
  `Audits as often as ${intervalLabel(plan.minIntervalMinutes).toLowerCase()}`,
  plan.aiSuggestions ? 'AI suggestions after each audit' : 'Audit report only',
  ...(plan.queuePriority > 0 ? ['Priority in the audit queue'] : []),
];

/** Only allows paths on this site, so ?next= cannot send people elsewhere. */
export const safeNext = (value: string | string[] | undefined) =>
  typeof value === 'string' && /^\/(?![/\\])/.test(value) ? value : '/websites';
