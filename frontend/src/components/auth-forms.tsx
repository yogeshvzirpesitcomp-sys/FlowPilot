'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState, type FormEvent, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { Alert, Button, Field } from './ui';

const read = (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
};

const Heading = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="mb-6">
    <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
    {children && <p className="mt-1.5 text-sm text-muted">{children}</p>}
  </div>
);
const linkClass = 'font-semibold text-brand hover:underline';

function useSignIn(path: '/auth/login' | '/auth/signup', next: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: Record<string, string>) => api(path, { method: 'POST', body }),
    onSuccess: () => {
      client.clear(); // Nothing from a previous account may survive.
      window.location.assign(next);
    },
  });
}

export function LoginForm({ next, wasReset }: { next: string; wasReset: boolean }) {
  const login = useSignIn('/auth/login', next);
  return (
    <form method="post" onSubmit={(event) => login.mutate(read(event))} className="space-y-4">
      <Heading title="Log in" />
      {wasReset && <Alert tone="good">Your password was changed. Log in with the new one.</Alert>}
      {login.error && <Alert>{login.error.message}</Alert>}
      <Field label="Email" name="email" type="email" autoComplete="email" required />
      <Field label="Password" name="password" type="password" autoComplete="current-password" required />
      <Button type="submit" className="w-full" pending={login.isPending || login.isSuccess}>
        Log in
      </Button>
      <div className="flex flex-wrap justify-between gap-2 text-sm">
        <Link href="/forgot-password" className={linkClass}>
          Forgot password?
        </Link>
        <Link href="/signup" className={linkClass}>
          Create an account
        </Link>
      </div>
    </form>
  );
}

export function SignupForm({ next }: { next: string }) {
  const signup = useSignIn('/auth/signup', next);
  return (
    <form method="post" onSubmit={(event) => signup.mutate(read(event))} className="space-y-4">
      <Heading title="Create your account">Start on the Free plan. No card needed.</Heading>
      {signup.error && <Alert>{signup.error.message}</Alert>}
      <Field label="Name" name="name" autoComplete="name" maxLength={80} required />
      <Field label="Email" name="email" type="email" autoComplete="email" required />
      <Field label="Password" name="password" type="password" autoComplete="new-password" minLength={8} hint="At least 8 characters." required />
      <Button type="submit" className="w-full" pending={signup.isPending || signup.isSuccess}>
        Sign up
      </Button>
      <p className="text-sm text-muted">
        Already have an account?{' '}
        <Link href="/login" className={linkClass}>
          Log in
        </Link>
      </p>
    </form>
  );
}

export function ForgotForm() {
  const request = useMutation({
    mutationFn: (body: Record<string, string>) => api('/auth/forgot-password', { method: 'POST', body }),
  });
  if (request.isSuccess) {
    return (
      <div>
        <Heading title="Check your email">
          If an account exists for that address, a reset link is on its way. It works once and expires in 30 minutes.
        </Heading>
        <Link href="/login" className={linkClass}>
          Back to login
        </Link>
      </div>
    );
  }
  return (
    <form method="post" onSubmit={(event) => request.mutate(read(event))} className="space-y-4">
      <Heading title="Reset your password">Enter your email and we will send you a link.</Heading>
      {request.error && <Alert>{request.error.message}</Alert>}
      <Field label="Email" name="email" type="email" autoComplete="email" required />
      <Button type="submit" className="w-full" pending={request.isPending}>
        Send reset link
      </Button>
      <Link href="/login" className={`${linkClass} inline-block text-sm`}>
        Back to login
      </Link>
    </form>
  );
}

export function ResetForm() {
  const [mismatch, setMismatch] = useState(false);
  const reset = useMutation({
    mutationFn: (password: string) =>
      api('/auth/reset-password', {
        method: 'POST',
        body: { token: new URLSearchParams(window.location.hash.slice(1)).get('token') || 'missing', password },
      }),
    onSuccess: () => window.location.assign('/login?reset=1'),
  });
  return (
    <form
      method="post"
      className="space-y-4"
      onSubmit={(event) => {
        const { password = '', confirm } = read(event);
        setMismatch(password !== confirm);
        if (password === confirm) reset.mutate(password);
      }}
    >
      <Heading title="Choose a new password">This logs you out on every device.</Heading>
      {mismatch && <Alert>The two passwords do not match.</Alert>}
      {!mismatch && reset.error && (
        <Alert
          action={
            <Link href="/forgot-password" className="font-semibold underline">
              Get a new link
            </Link>
          }
        >
          {reset.error.message}
        </Alert>
      )}
      <Field label="New password" name="password" type="password" autoComplete="new-password" minLength={8} hint="At least 8 characters." required />
      <Field label="Repeat new password" name="confirm" type="password" autoComplete="new-password" required />
      <Button type="submit" className="w-full" pending={reset.isPending || reset.isSuccess}>
        Change password
      </Button>
    </form>
  );
}
