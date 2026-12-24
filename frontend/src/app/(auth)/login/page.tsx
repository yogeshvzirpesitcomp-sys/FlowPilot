import type { Metadata } from 'next';
import { LoginForm } from '@/components/auth-forms';
import { safeNext } from '@/lib/format';

export const metadata: Metadata = { title: 'Log in' };

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const { next, reset } = await searchParams;
  return <LoginForm next={safeNext(next)} wasReset={reset === '1'} />;
}
