import Link from 'next/link';

export const cx = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' ');

const VARIANTS = {
  primary: 'bg-brand text-white hover:bg-brand-dark',
  secondary: 'border border-line bg-white text-ink hover:bg-canvas',
  ghost: 'text-muted hover:bg-canvas hover:text-ink',
  danger: 'bg-bad-ink text-white hover:bg-bad-ink/90',
};
export type Variant = keyof typeof VARIANTS;
export const buttonClass = (variant: Variant = 'primary', extra = '') =>
  cx(
    'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60',
    VARIANTS[variant],
    extra,
  );

export const Logo = ({ href = '/' }: { href?: string }) => (
  <Link href={href} className="inline-flex items-center gap-2 text-lg font-extrabold tracking-tight">
    <svg viewBox="0 0 24 24" className="size-6 text-brand" aria-hidden>
      <path d="M21.5 2.5 2.5 10l7.2 3.1L21.5 2.5Z" fill="currentColor" />
      <path d="M21.5 2.5 9.7 13.1l1.9 8.4 9.9-19Z" fill="currentColor" opacity=".55" />
    </svg>
    FlowPilot
  </Link>
);
