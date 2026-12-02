import { lazy, Suspense, useEffect, useState, useMemo } from 'react';
import { motion } from 'motion/react';
import { api } from '../api';
import type { DatabaseInfo } from '../types';
import SpotlightCard from './ui/SpotlightCard';
import BorderBeam from './ui/BorderBeam';
import SlidingNumber from './ui/SlidingNumber';
import SmoothScroll from './ui/SmoothScroll';

const Chronicle3D = lazy(() => import('./ui/Chronicle3D'));

interface Props {
  currentDb: string;
  canClose: boolean;
  onSelect: (dbName: string) => void;
  onClose?: () => void;
}

export default function DatabaseSelector({ currentDb, canClose, onSelect, onClose }: Props) {
  const [databases, setDatabases] = useState<DatabaseInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [confirmSetupDb, setConfirmSetupDb] = useState<string | null>(null);
  const [settingUpDb, setSettingUpDb] = useState<string | null>(null);
  const [setupError, setSetupError] = useState('');

  const fetchDatabases = () => {
    setLoading(true);
    setError('');
    api
      .databases()
      .then((data) => {
        setDatabases(data);
      })
      .catch((err) => {
        setError(err.message || 'Failed to load databases from SQL Server');
      })
      .finally(() => {
        setLoading(false);
      });
  };

  useEffect(() => {
    fetchDatabases();
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && canClose && onClose) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [canClose, onClose]);

  const filtered = useMemo(() => {
    const s = search.trim().toLowerCase();
    if (!s) return databases;
    return databases.filter((db) => db.name.toLowerCase().includes(s));
  }, [databases, search]);

  const handleEnableTracking = async (dbName: string) => {
    setSettingUpDb(dbName);
    setSetupError('');
    try {
      await api.setupDatabase(dbName);
      setConfirmSetupDb(null);
      onSelect(dbName);
    } catch (err) {
      setSetupError(err instanceof Error ? err.message : 'Failed to enable DDL tracking');
    } finally {
      setSettingUpDb(null);
    }
  };

  const auditedDbs = useMemo(() => filtered.filter((db) => db.hasAudit), [filtered]);
  const otherDbs = useMemo(() => filtered.filter((db) => !db.hasAudit), [filtered]);

  return (
    <motion.div
      className="db-modal-overlay"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.22 }}
    >
      <div className="db-modal-backdrop" onClick={() => canClose && onClose && onClose()} />
      <motion.div
        className="db-modal-card"
        style={{ position: 'relative' }}
        initial={{ opacity: 0, y: 20, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 12, scale: 0.97 }}
        transition={{ type: 'spring', stiffness: 320, damping: 28 }}
      >
        <BorderBeam duration={10} borderWidth={1.25} />

        {/* Header */}
        <div className="db-modal-header">
          <div className="db-modal-mascot">
            <Suspense fallback={<div style={{ width: 64, height: 64 }} />}>
              <Chronicle3D size={64} />
            </Suspense>
          </div>
          <div className="db-modal-title-group">
            <h2 className="db-modal-title">Select Database to Explore</h2>
            <p className="db-modal-subtitle">
              Choose a database to inspect DDL schema history and version timelines
            </p>
          </div>
          {canClose && onClose && (
            <button
              className="btn-icon db-modal-close"
              onClick={onClose}
              title="Close (Esc)"
              aria-label="Close"
            >
              ✕
            </button>
          )}
        </div>

        {/* Search Bar */}
        <div className="db-modal-search">
          <svg
            className="db-search-icon"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            type="text"
            className="db-search-input"
            placeholder="Search databases..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            autoFocus
          />
          {search && (
            <button className="btn-clear-search" onClick={() => setSearch('')}>
              ✕
            </button>
          )}
        </div>

        {/* Content Body with Lenis Smooth Scroll */}
        <SmoothScroll className="db-modal-body" lerp={0.14}>
          {loading && (
            <div className="db-modal-state">
              <div className="spinner" />
              <p>Connecting to SQL Server &amp; discovering databases…</p>
            </div>
          )}

          {error && (
            <div className="db-modal-error">
              <div className="db-error-content">
                <strong>Connection Error:</strong>
                <p>{error}</p>
                <span className="db-error-hint">
                  Ensure the SQL HawkEye backend server is running and SQL Server credentials in .env are correct.
                </span>
              </div>
              <button className="btn-primary" onClick={fetchDatabases}>
                Retry Connection
              </button>
            </div>
          )}

          {!loading && !error && filtered.length === 0 && (
            <div className="db-modal-empty">
              <p>No databases found matching &quot;{search}&quot;</p>
              <button className="btn-secondary" onClick={() => setSearch('')}>
                Clear Search
              </button>
            </div>
          )}

          {!loading && !error && (
            <div className="db-groups">
              {/* Audited Databases Section */}
              {auditedDbs.length > 0 && (
                <div className="db-section">
                  <div className="db-section-header">
                    <span className="db-section-title">
                      Tracked Databases (<SlidingNumber value={auditedDbs.length} />)
                    </span>
                    <span className="db-section-hint">DDL audit history active &amp; ready to explore</span>
                  </div>
                  <div className="db-grid">
                    {auditedDbs.map((db, idx) => {
                      const isCurrent = db.name === currentDb;
                      return (
                        <motion.div
                          key={db.name}
                          initial={{ opacity: 0, y: 12 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: Math.min(idx * 0.04, 0.35), type: 'spring', stiffness: 320, damping: 26 }}
                        >
                          <SpotlightCard
                            className={`db-card audited ${isCurrent ? 'current' : ''}`}
                            spotlightColor="var(--accent-subtle)"
                            onClick={() => onSelect(db.name)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => e.key === 'Enter' && onSelect(db.name)}
                          >
                            <div className="db-card-top">
                              <div className="db-card-icon">
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                  <ellipse cx="12" cy="5" rx="9" ry="3" />
                                  <path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3" />
                                  <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" />
                                </svg>
                              </div>
                              <div className="db-card-name-group">
                                <div className="db-card-name-row">
                                  <span className="db-card-name">{db.name}</span>
                                  {isCurrent && <span className="badge-current">Active</span>}
                                </div>
                                <span className="badge-audit-active">
                                  <span className="dot-green" /> Tracking Active
                                </span>
                              </div>
                            </div>

                            <div className="db-card-stats">
                              <div className="db-stat-item">
                                <span className="db-stat-value">
                                  <SlidingNumber value={db.changeCount} />
                                </span>
                                <span className="db-stat-label">Changes</span>
                              </div>
                              <div className="db-stat-divider" />
                              <div className="db-stat-item">
                                <span className="db-stat-value">
                                  <SlidingNumber value={db.objectCount} />
                                </span>
                                <span className="db-stat-label">Objects</span>
                              </div>
                            </div>

                            <div className="db-card-action">
                              <span>Explore History</span>
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <line x1="5" y1="12" x2="19" y2="12" />
                                <polyline points="12 5 19 12 12 19" />
                              </svg>
                            </div>
                          </SpotlightCard>
                        </motion.div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Other Databases Section */}
              {otherDbs.length > 0 && (
                <div className="db-section other">
                  <div className="db-section-header">
                    <span className="db-section-title">
                      Other Databases (<SlidingNumber value={otherDbs.length} />)
                    </span>
                    <span className="db-section-hint">No audit.DdlHistory table detected yet</span>
                  </div>
                  <div className="db-grid">
                    {otherDbs.map((db, idx) => {
                      const isCurrent = db.name === currentDb;
                      const isConfirming = confirmSetupDb === db.name;
                      const isSettingUp = settingUpDb === db.name;
                      const canSetup = !db.isSystem;
                      return (
                        <motion.div
                          key={db.name}
                          initial={{ opacity: 0, y: 10 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: Math.min(idx * 0.03, 0.3), type: 'spring', stiffness: 300, damping: 26 }}
                        >
                          <SpotlightCard
                            className={`db-card untracked ${isCurrent ? 'current' : ''} ${!canSetup ? 'disabled' : ''}`}
                            spotlightColor="rgba(148, 163, 184, 0.12)"
                            onClick={() => {
                              if (!canSetup || settingUpDb) return;
                              setSetupError('');
                              setConfirmSetupDb(db.name);
                            }}
                            role={canSetup ? 'button' : undefined}
                            tabIndex={canSetup ? 0 : undefined}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && canSetup && !settingUpDb) {
                                setSetupError('');
                                setConfirmSetupDb(db.name);
                              }
                            }}
                          >
                            <div className="db-card-top">
                              <div className="db-card-icon untracked">
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
                                  <ellipse cx="12" cy="5" rx="9" ry="3" />
                                  <path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3" />
                                  <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" />
                                </svg>
                              </div>
                              <div className="db-card-name-group">
                                <div className="db-card-name-row">
                                  <span className="db-card-name">{db.name}</span>
                                  {db.isSystem && <span className="badge-system">System</span>}
                                  {isCurrent && <span className="badge-current">Active</span>}
                                </div>
                                <span className="badge-untracked">Not tracking changes</span>
                              </div>
                            </div>

                            {isConfirming ? (
                              <div className="db-setup-confirm" onClick={(e) => e.stopPropagation()}>
                                <p className="db-setup-confirm-text">
                                  Creates <code>audit.DdlHistory</code>, trigger <code>trg_DdlHistory</code>, and snapshots existing objects.
                                </p>
                                {setupError && <div className="db-setup-error">{setupError}</div>}
                                <div className="db-setup-actions">
                                  <button
                                    type="button"
                                    className="btn-primary db-setup-btn"
                                    disabled={Boolean(settingUpDb)}
                                    onClick={() => handleEnableTracking(db.name)}
                                  >
                                    {isSettingUp ? 'Enabling…' : 'Confirm & Enable'}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-secondary db-setup-btn"
                                    disabled={Boolean(settingUpDb)}
                                    onClick={() => {
                                      setConfirmSetupDb(null);
                                      setSetupError('');
                                    }}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                <div className="db-card-hint">
                                  {db.isSystem
                                    ? 'System database — DDL tracking disabled'
                                    : 'Click to install audit schema, trigger & baseline'}
                                </div>

                                <div className="db-card-action">
                                  <span>{db.isSystem ? 'System DB' : 'Enable Tracking'}</span>
                                  {!db.isSystem && (
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                      <path d="M12 5v14M5 12h14" />
                                    </svg>
                                  )}
                                </div>
                              </>
                            )}
                          </SpotlightCard>
                        </motion.div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </SmoothScroll>

        {/* Footer */}
        <div className="db-modal-footer">
          <span className="db-modal-tip">
            Tip: You can switch databases anytime from the top bar once inside the app.
          </span>
          {canClose && onClose && (
            <button className="btn-secondary" onClick={onClose}>
              Cancel
            </button>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
