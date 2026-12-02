import { useEffect } from 'react';
import { motion } from 'motion/react';
import BorderBeam from './ui/BorderBeam';
import InteractiveGrid from './ui/InteractiveGrid';
import Chronicle3D from './ui/Chronicle3D';

interface Props {
  fading: boolean;
  onDismiss: () => void;
}

export default function SplashScreen({ fading, onDismiss }: Props) {
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter') {
        onDismiss();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onDismiss]);

  return (
    <motion.div
      className={`splash-overlay ${fading ? 'fading-out' : ''}`}
      onClick={onDismiss}
      title="Click anywhere to skip"
      initial={{ opacity: 0 }}
      animate={{ opacity: fading ? 0 : 1 }}
      transition={{ duration: 0.35, ease: 'easeOut' }}
    >
      <InteractiveGrid />
      <div className="splash-ambient-glow" />

      <motion.div
        className="splash-container"
        initial={{ opacity: 0, y: 18, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 260, damping: 24 }}
      >
        {/* Animated Brand Emblem */}
        <motion.div
          className="splash-logo-wrapper"
          initial={{ scale: 0.72, rotate: -8 }}
          animate={{ scale: 1, rotate: 0 }}
          transition={{ type: 'spring', stiffness: 280, damping: 20, delay: 0.08 }}
        >
          <div className="splash-pulse-ring" />
          <div className="splash-pulse-ring secondary" />
          <div className="splash-logo-core" style={{ position: 'relative', overflow: 'hidden' }}>
            <BorderBeam duration={5} colorFrom="var(--accent)" colorTo="var(--accent-hover)" borderWidth={1.75} />
            <Chronicle3D size={112} />
          </div>
        </motion.div>

        {/* Brand Name */}
        <motion.div
          className="splash-typography"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.18, duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
        >
          <h1 className="splash-title">
            SQL <span className="title-gradient">HAWKEYE</span>
          </h1>
          <p className="splash-subtitle">Schema Audit &amp; Time Machine</p>
        </motion.div>

        {/* Animated Progress Bar */}
        <motion.div
          className="splash-loader-track"
          initial={{ opacity: 0, scaleX: 0.8 }}
          animate={{ opacity: 1, scaleX: 1 }}
          transition={{ delay: 0.25, duration: 0.35 }}
        >
          <div className="splash-loader-bar" />
        </motion.div>

        {/* Status ticker */}
        <motion.div
          className="splash-meta"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.35, duration: 0.4 }}
        >
          <span className="splash-status-dot" />
          <span className="splash-status-text">Initializing schema telemetry…</span>
        </motion.div>

        <span className="splash-skip-hint">Press Esc or click anywhere to skip</span>
      </motion.div>
    </motion.div>
  );
}
