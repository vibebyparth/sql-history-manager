import { useState } from 'react';

interface InteractiveGridProps {
  className?: string;
}

/**
 * Inspira-UI inspired interactive dot-grid with subtle pointer-following aurora glow.
 */
export default function InteractiveGrid({ className = '' }: InteractiveGridProps) {
  const [pointer, setPointer] = useState({ x: 50, y: 40 });

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    setPointer({
      x: ((e.clientX - rect.left) / rect.width) * 100,
      y: ((e.clientY - rect.top) / rect.height) * 100,
    });
  };

  return (
    <div className={`interactive-grid-bg ${className}`} onMouseMove={handleMouseMove} aria-hidden="true">
      <div className="interactive-grid-dots" />
      <div
        className="interactive-grid-aurora"
        style={{
          background: `radial-gradient(520px circle at ${pointer.x}% ${pointer.y}%, rgba(59, 130, 246, 0.14), rgba(16, 185, 129, 0.05) 45%, transparent 75%)`,
        }}
      />
    </div>
  );
}
