'use client';

import { ErrorBlock } from '@/components/ui';

export default function AppError({ error, reset }: { error: Error; reset: () => void }) {
  return <ErrorBlock error={new Error(error.message || 'Something went wrong on this page.')} onRetry={reset} />;
}
