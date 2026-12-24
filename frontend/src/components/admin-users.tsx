'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api';
import type { AdminUser, AdminUserPage } from '@/lib/types';
import { useMe } from './app-shell';
import { Alert, Badge, Button, Card, ErrorBlock, Field, LoadingBlock, Pagination, Time } from './ui';

export function AdminUsers() {
  const client = useQueryClient();
  const me = useMe().data?.user;
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const key = ['admin-users', search, page];
  const users = useQuery({
    queryKey: key,
    queryFn: () => api<AdminUserPage>(`/admin/users?${new URLSearchParams({ page: String(page), search })}`),
    placeholderData: keepPreviousData,
  });

  const toggle = useMutation({
    mutationFn: ({ id, disabled }: { id: string; disabled: boolean }) =>
      api<AdminUser>(`/admin/users/${id}`, { method: 'PATCH', body: { disabled } }),
    onMutate: async ({ id, disabled }) => {
      await client.cancelQueries({ queryKey: key });
      const before = client.getQueryData<AdminUserPage>(key);
      client.setQueryData<AdminUserPage>(key, (old) =>
        old && { ...old, users: old.users.map((user) => (user.id === id ? { ...user, disabled } : user)) },
      );
      return { key, before };
    },
    onError: (_error, _input, context) => context && client.setQueryData(context.key, context.before),
    onSettled: () => client.invalidateQueries({ queryKey: ['admin-users'] }),
  });

  return (
    <>
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Users</h1>
        <p className="mt-1 text-sm text-muted">Disabling an account logs it out everywhere and stops its audits.</p>
      </div>
      <form
        role="search"
        className="flex max-w-md items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setSearch(String(new FormData(event.currentTarget).get('search')).trim());
          setPage(1);
        }}
      >
        <div className="flex-1">
          <Field label="Search by name or email" name="search" type="search" maxLength={100} />
        </div>
        <Button type="submit" variant="secondary" className="min-h-11">
          Search
        </Button>
      </form>
      {toggle.error && <Alert>{toggle.error.message}</Alert>}
      {!users.data ? (
        users.error ? (
          <ErrorBlock error={users.error} onRetry={() => users.refetch()} />
        ) : (
          <LoadingBlock label="Loading users" />
        )
      ) : (
        <Card>
          {users.data.users.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted">No users match this search.</p>
          ) : (
            <ul className="divide-y divide-line">
              {users.data.users.map((user) => (
                <li key={user.id} className="flex flex-wrap items-center gap-x-6 gap-y-3 p-4 sm:px-6">
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="truncate font-semibold">{user.name}</p>
                    <p className="truncate text-sm text-muted">{user.email}</p>
                    <p className="mt-1 text-sm text-muted">
                      Joined <Time value={user.createdAt} mode="date" />, {user.websites} website{user.websites === 1 ? '' : 's'}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {user.role === 'admin' && <Badge tone="brand">Admin</Badge>}
                    <Badge>{user.plan[0]?.toUpperCase() + user.plan.slice(1)}</Badge>
                    {user.subscriptionStatus === 'past_due' && <Badge tone="warn">Payment failed</Badge>}
                    <Badge tone={user.disabled ? 'bad' : 'good'}>{user.disabled ? 'Disabled' : 'Enabled'}</Badge>
                  </div>
                  <Button
                    variant="secondary"
                    className="w-24"
                    aria-label={`${user.disabled ? 'Enable' : 'Disable'} ${user.email}`}
                    disabled={user.id === me?.id || toggle.isPending}
                    onClick={() => toggle.mutate({ id: user.id, disabled: !user.disabled })}
                  >
                    {user.disabled ? 'Enable' : 'Disable'}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <Pagination page={page} pageSize={users.data.pageSize} total={users.data.total} onPage={setPage} />
        </Card>
      )}
    </>
  );
}
