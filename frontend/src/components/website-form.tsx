'use client';

import Link from 'next/link';
import type { FormEvent } from 'react';
import { ApiError } from '@/lib/api';
import { INTERVALS } from '@/lib/format';
import type { Plan, Website } from '@/lib/types';
import { Alert, Button, Field, SelectField } from './ui';

export interface WebsiteInput {
  url: string;
  name: string;
  intervalMinutes: number;
}

export function WebsiteForm({
  website,
  plan,
  pending,
  error,
  onSubmit,
}: {
  website?: Website;
  plan: Plan | undefined;
  pending: boolean;
  error: Error | null;
  onSubmit: (input: WebsiteInput) => void;
}) {
  const shortest = plan?.minIntervalMinutes ?? 1440;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    onSubmit({
      url: String(data.get('url')).trim(),
      name: String(data.get('name')).trim(),
      intervalMinutes: Number(data.get('intervalMinutes')),
    });
  };
  const needsUpgrade = error instanceof ApiError && error.code.endsWith('_LIMIT');
  return (
    <form onSubmit={submit} className="space-y-4">
      {error && (
        <Alert
          action={
            needsUpgrade && (
              <Link href="/billing" className="font-semibold underline">
                See plans
              </Link>
            )
          }
        >
          {error.message}
        </Alert>
      )}
      <Field
        label="Website address"
        name="url"
        inputMode="url"
        autoCapitalize="none"
        autoComplete="url"
        placeholder="yourbusiness.com"
        defaultValue={website?.url}
        hint="It must be live and public. We check it before saving."
        required
      />
      <Field label={website ? 'Name' : 'Name (optional)'} name="name" maxLength={80} defaultValue={website?.name} required={Boolean(website)} />
      <SelectField label="Audit schedule" name="intervalMinutes" defaultValue={website?.intervalMinutes ?? 1440}>
        {INTERVALS.map(({ minutes, label }) => {
          const locked = minutes < shortest;
          return (
            <option key={minutes} value={minutes} disabled={locked && minutes !== website?.intervalMinutes}>
              {label}
              {locked ? ' (higher plan)' : ''}
            </option>
          );
        })}
      </SelectField>
      <Button type="submit" className="w-full" pending={pending}>
        {pending ? 'Checking the website' : website ? 'Save changes' : 'Add website'}
      </Button>
    </form>
  );
}
