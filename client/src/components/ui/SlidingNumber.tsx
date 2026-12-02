import { useEffect, useState } from 'react';
import { animate, useMotionValue } from 'motion/react';

interface SlidingNumberProps {
  value: number;
  className?: string;
  formatLocale?: boolean;
}

/**
 * Animate-UI inspired spring-animated numeric counter.
 */
export default function SlidingNumber({ value, className = '', formatLocale = true }: SlidingNumberProps) {
  const motionVal = useMotionValue(value);
  const [display, setDisplay] = useState(value);

  useEffect(() => {
    const controls = animate(motionVal, value, {
      type: 'spring',
      stiffness: 180,
      damping: 24,
      mass: 0.7,
      onUpdate: (latest) => setDisplay(Math.round(latest)),
    });
    return () => controls.stop();
  }, [value, motionVal]);

  return <span className={`sliding-number ${className}`}>{formatLocale ? display.toLocaleString() : display}</span>;
}
