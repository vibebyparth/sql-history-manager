import type { ReactNode } from 'react';

interface ShimmerTextProps {
  children: ReactNode;
  className?: string;
}

/**
 * Inspira-UI / Animate-UI inspired subtle metallic shimmer text.
 */
export default function ShimmerText({ children, className = '' }: ShimmerTextProps) {
  return <span className={`shimmer-text ${className}`}>{children}</span>;
}
