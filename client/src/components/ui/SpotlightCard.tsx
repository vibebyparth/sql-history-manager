import { useRef, useState, type ReactNode, type HTMLAttributes } from 'react';
import { motion } from 'motion/react';

interface SpotlightCardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  spotlightColor?: string;
  hoverLift?: boolean;
}

/**
 * Inspira-UI inspired pointer-tracking radial spotlight card with Motion spring feedback.
 */
export default function SpotlightCard({
  children,
  className = '',
  spotlightColor = 'rgba(59, 130, 246, 0.16)',
  hoverLift = true,
  onMouseMove,
  onMouseEnter,
  onMouseLeave,
  ...rest
}: SpotlightCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const [opacity, setOpacity] = useState(0);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = cardRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      setPos({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    }
    onMouseMove?.(e);
  };

  return (
    <motion.div
      ref={cardRef}
      className={`spotlight-card ${className}`}
      whileHover={hoverLift ? { y: -3, transition: { type: 'spring', stiffness: 420, damping: 28 } } : undefined}
      whileTap={hoverLift ? { scale: 0.985 } : undefined}
      onMouseMove={handleMouseMove}
      onMouseEnter={(e) => {
        setOpacity(1);
        onMouseEnter?.(e);
      }}
      onMouseLeave={(e) => {
        setOpacity(0);
        onMouseLeave?.(e);
      }}
      {...(rest as Record<string, unknown>)}
    >
      <div
        className="spotlight-glow"
        aria-hidden="true"
        style={{
          opacity,
          background: `radial-gradient(280px circle at ${pos.x}px ${pos.y}px, ${spotlightColor}, transparent 75%)`,
        }}
      />
      {children}
    </motion.div>
  );
}
