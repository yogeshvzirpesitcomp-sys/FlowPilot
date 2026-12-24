import type { Metadata } from 'next';
import { AdminUsers } from '@/components/admin-users';

export const metadata: Metadata = { title: 'Admin' };

export default function AdminPage() {
  return <AdminUsers />;
}
