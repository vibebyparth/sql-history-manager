import type { CSSProperties } from 'react';

interface BorderBeamProps {
  duration?: number;
  colorFrom?: string;
  colorTo?: string;
  borderWidth?: number;
  className?: string;
}

/**
 * Inspira-UI inspired animated light beam tracing the perimeter of its relative parent.
 */
export default function BorderBeam({
  duration = 7,
  colorFrom = 'var(--accent)',
  colorTo = 'var(--accent-hover)',
  borderWidth = 1.5,
  className = '',
}: BorderBeamProps) {
  const style = {
    '--beam-duration': `${duration}s`,
    '--beam-from': colorFrom,
    '--beam-to': colorTo,
    '--beam-width': `${borderWidth}px`,
  } as CSSProperties;

  return <span className={`border-beam ${className}`} style={style} aria-hidden="true" />;
}
