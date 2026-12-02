import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';

export type ThemeId =
  | 'system'
  | 'obsidian'
  | 'porcelain'
  | 'midnight'
  | 'emerald'
  | 'amber'
  | 'sand';

export interface ThemeOption {
  id: ThemeId;
  label: string;
  mode: 'Auto' | 'Dark' | 'Light';
  colors: [string, string, string]; // [bg, panel, accent]
}

export const THEMES: ThemeOption[] = [
  { id: 'system', label: "Chef's Special", mode: 'Auto', colors: ['#0f0c10', '#fbf8f9', '#f43f5e'] },
  { id: 'obsidian', label: 'Night Forest', mode: 'Dark', colors: ['#070d0a', '#0d1712', '#16a34a'] },
  { id: 'midnight', label: 'Blue Lagoon', mode: 'Dark', colors: ['#061318', '#0b1d24', '#06b6d4'] },
  { id: 'emerald', label: 'Mint Mojito', mode: 'Dark', colors: ['#090e0c', '#101815', '#10b981'] },
  { id: 'amber', label: 'Masala Chai', mode: 'Dark', colors: ['#121110', '#1a1816', '#f59e0b'] },
  { id: 'porcelain', label: 'Vanilla Lassi', mode: 'Light', colors: ['#f6f7f9', '#ffffff', '#4f46e5'] },
  { id: 'sand', label: 'Cutting Chai', mode: 'Light', colors: ['#f7f4ee', '#fffdf9', '#b45309'] },
];

interface ThemePickerProps {
  theme: ThemeId;
  onChange: (theme: ThemeId) => void;
}

export default function ThemePicker({ theme, onChange }: ThemePickerProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  const current = THEMES.find((t) => t.id === theme) ?? THEMES[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="theme-picker-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`theme-trigger-btn ${open ? 'open' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="Choose color theme"
        aria-expanded={open}
        aria-haspopup="listbox"
      >
        <span
          className="theme-swatch-dot"
          style={{
            background: `linear-gradient(135deg, ${current.colors[0]} 45%, ${current.colors[2]} 55%)`,
          }}
        />
        <span className="theme-trigger-label">{current.label}</span>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            className="theme-popover"
            role="listbox"
            aria-label="Color themes"
            initial={{ opacity: 0, y: 6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.97 }}
            transition={{ type: 'spring', stiffness: 420, damping: 30 }}
          >
            <div className="theme-popover-header">
              <span>Appearance</span>
              <span className="theme-popover-hint">{THEMES.length} themes</span>
            </div>
            <div className="theme-options-list">
              {THEMES.map((t) => {
                const active = t.id === theme;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={`theme-option ${active ? 'active' : ''}`}
                    onClick={() => {
                      onChange(t.id);
                      setOpen(false);
                    }}
                  >
                    {active && (
                      <motion.span
                        layoutId="active-theme-bg"
                        className="theme-option-active-bg"
                        transition={{ type: 'spring', stiffness: 440, damping: 32 }}
                      />
                    )}
                    <span className="theme-swatch-pair" aria-hidden="true">
                      <span className="swatch-chip" style={{ background: t.colors[0] }} />
                      <span className="swatch-chip" style={{ background: t.colors[1] }} />
                      <span className="swatch-chip accent" style={{ background: t.colors[2] }} />
                    </span>
                    <span className="theme-option-name">{t.label}</span>
                    <span className="theme-option-mode">{t.mode}</span>
                  </button>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
