'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { CreditCard, Globe, LogOut, Users } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { api } from '@/lib/api';
import type { User } from '@/lib/types';
import { Alert, Badge, Logo, cx } from './ui';

export const useMe = (initial?: { user: User }) =>
  useQuery({ queryKey: ['me'], queryFn: () => api<{ user: User }>('/auth/me'), initialData: initial });

const PLAN_NAMES = { free: 'Free', pro: 'Pro', business: 'Business' };

export function AppShell({ initial, children }: { initial?: { user: User }; children: ReactNode }) {
  const pathname = usePathname();
  const me = useMe(initial);
  const user = me.data?.user;
  const logout = useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST' }),
    onSuccess: () => window.location.assign('/login'),
  });
  const links = [
    { href: '/websites', label: 'Websites', icon: Globe },
    { href: '/billing', label: 'Billing', icon: CreditCard },
    ...(user?.role === 'admin' ? [{ href: '/admin', label: 'Admin', icon: Users }] : []),
  ];

  return (
    <div className="min-h-dvh pb-20 sm:pb-0">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-6">
          <Logo href="/websites" />
          {/* Bottom bar on phones, inline on larger screens. */}
          <nav
            aria-label="Main"
            className="fixed inset-x-0 bottom-0 z-10 flex border-t border-line bg-white pb-[env(safe-area-inset-bottom)] sm:static sm:gap-1 sm:border-0 sm:pb-0"
          >
            {links.map(({ href, label, icon: Icon }) => {
              const current = pathname.startsWith(href);
              return (
                <Link
                  key={href}
                  href={href}
                  aria-current={current ? 'page' : undefined}
                  className={cx(
                    'flex flex-1 flex-col items-center gap-1 px-3 py-2 text-xs font-semibold sm:flex-row sm:gap-2 sm:rounded-lg sm:text-sm',
                    current ? 'text-brand sm:bg-brand-soft' : 'text-muted hover:text-ink',
                  )}
                >
                  <Icon className="size-5 sm:size-4" aria-hidden />
                  {label}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto flex min-w-0 items-center gap-3">
            {user && (
              <>
                <span className="hidden truncate text-sm text-muted md:block">{user.email}</span>
                <Badge tone={user.plan === 'free' ? 'neutral' : 'brand'}>{PLAN_NAMES[user.plan]}</Badge>
              </>
            )}
            <button
              type="button"
              onClick={() => logout.mutate()}
              disabled={logout.isPending}
              className="inline-flex min-h-10 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-muted hover:bg-canvas hover:text-ink"
            >
              <LogOut className="size-4" aria-hidden />
              <span className="max-sm:sr-only">Log out</span>
            </button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6 sm:py-10">
        {logout.error && <Alert>{logout.error.message}</Alert>}
        {children}
      </main>
    </div>
  );
}
