import { AppShell } from '@/components/app-shell';
import { serverApi } from '@/lib/server-api';
import type { User } from '@/lib/types';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  return <AppShell initial={await serverApi<{ user: User }>('/auth/me')}>{children}</AppShell>;
}
