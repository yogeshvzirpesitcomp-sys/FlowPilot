import { Logo } from '@/components/shared';

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-10">
      <div className="mb-6">
        <Logo />
      </div>
      <div className="rounded-xl border border-line bg-white p-6 sm:p-8">{children}</div>
    </main>
  );
}
