'use client';

import { cn } from '@/lib/utils';

export function FormError({
  message,
  className,
  id,
}: {
  message?: string;
  className?: string;
  id?: string;
}) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className={cn('text-xs text-rust', className)}>
      {message}
    </p>
  );
}
