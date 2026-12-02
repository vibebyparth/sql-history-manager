import { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { motion } from 'motion/react';
import { api } from '../api';
import type { Entry } from '../types';
import { buildRows, collapse, stats, buildMergedSql, ensureCreateOrAlter, isRestorableRoutine, type Row, type WordChunk } from '../diffRows';
import { downloadSql, eventClass, fmt, fmtRelative, typeIcon } from '../util';
import SlidingNumber from './ui/SlidingNumber';
import SmoothScroll from './ui/SmoothScroll';

interface ChangeChunk {
  id: number;
  startIndex: number;
  endIndex: number;
  startLine: number;
  added: number;
  removed: number;
}

const textOf = (e: Entry | null) => (e ? e.ObjectDefinition ?? e.CommandText ?? '' : '');
const label = (e: Entry | null) =>
  e ? `${e.SchemaName}.${e.ObjectName} v${e.VersionNo}` : '(Initial creation)';

interface Props {
  /** left = older / base, right = newer. rightId required; leftId null => diff against previous version */
  leftId: number | null;
  rightId: number;
  mode: 'show' | 'compare';
  fullScreen?: boolean;
  onToggleFullScreen?: () => void;
  onClose?: () => void;
  onExecuted?: () => void;
}

function CellContent({ text, words }: { text?: string; words?: WordChunk[] }) {
  if (!text) return null;
  if (!words || words.length === 0) return <>{text}</>;
  return (
    <>
      {words.map((w, idx) =>
        w.kind === 'same' ? (
          <span key={idx}>{w.value}</span>
        ) : (
          <mark key={idx} className={`word-${w.kind}`}>
            {w.value}
          </mark>
        )
      )}
    </>
  );
}

export default function DiffView({
  leftId,
  rightId,
  mode,
  fullScreen = false,
  onToggleFullScreen,
  onClose,
  onExecuted,
}: Props) {
  const [left, setLeft] = useState<Entry | null>(null);
  const [right, setRight] = useState<Entry | null>(null);
  const [latestVersionNo, setLatestVersionNo] = useState<number | null>(null);
  const [chunkDecisions, setChunkDecisions] = useState<Record<number, 'accept' | 'reject'>>({});
  const [showExecuteModal, setShowExecuteModal] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [executeResult, setExecuteResult] = useState<{ success?: boolean; error?: string; message?: string } | null>(null);
  const [previewCopied, setPreviewCopied] = useState(false);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  const [split, setSplit] = useState(true);
  const [changesOnly, setChangesOnly] = useState(true);
  const [ignoreWs, setIgnoreWs] = useState(false);
  const [useCmd, setUseCmd] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let dead = false;
    setLoading(true);
    setErr('');
    setChunkDecisions({});
    (async () => {
      try {
        const [r, explicitLeft] = await Promise.all([
          api.entry(rightId),
          mode === 'compare' && leftId ? api.entry(leftId) : Promise.resolve(null),
        ]);

        const [l, tl] = await Promise.all([
          mode === 'compare'
            ? Promise.resolve(explicitLeft)
            : r.PrevHistoryId
              ? api.entry(r.PrevHistoryId)
              : Promise.resolve(null),
          api.timeline(r.SchemaName, r.ObjectName).catch(() => []),
        ]);

        if (!dead) {
          setLatestVersionNo(tl.length > 0 ? tl[0].VersionNo : r.VersionNo);
          setRight(r);
          setLeft(l);
        }
      } catch (e) {
        if (!dead) setErr(e instanceof Error ? e.message : String(e));
      } finally {
        if (!dead) setLoading(false);
      }
    })();
    return () => {
      dead = true;
    };
  }, [leftId, rightId, mode]);

  const pick = (e: Entry | null) => (useCmd ? e?.CommandText ?? '' : textOf(e));
  const rows = useMemo(
    () => (right ? buildRows(pick(left), pick(right), ignoreWs) : []),
    [left, right, ignoreWs, useCmd]
  );
  const st = useMemo(() => stats(rows), [rows]);
  const items = useMemo(
    () => (changesOnly ? collapse(rows, 3) : rows.map((row) => ({ type: 'row' as const, row }))),
    [rows, changesOnly]
  );

  // Group contiguous changes into navigable chunks/hunks
  const changeChunks = useMemo<ChangeChunk[]>(() => {
    const chunks: ChangeChunk[] = [];
    let inChunk = false;
    let chunkStart = 0;
    let startLine = 1;
    let added = 0;
    let removed = 0;

    items.forEach((it, idx) => {
      const isChange = it.type === 'row' && (it.row.lt === 'del' || it.row.rt === 'add');
      if (isChange && it.type === 'row') {
        if (!inChunk) {
          inChunk = true;
          chunkStart = idx;
          startLine = it.row.rn || it.row.ln || 1;
          added = 0;
          removed = 0;
        }
        if (it.row.rt === 'add') added++;
        if (it.row.lt === 'del') removed++;
      } else {
        if (inChunk) {
          chunks.push({
            id: chunks.length,
            startIndex: chunkStart,
            endIndex: idx - 1,
            startLine,
            added,
            removed,
          });
          inChunk = false;
        }
      }
    });

    if (inChunk) {
      chunks.push({
        id: chunks.length,
        startIndex: chunkStart,
        endIndex: items.length - 1,
        startLine,
        added,
        removed,
      });
    }

    return chunks;
  }, [items]);

  // Lookup maps for fast per-item rendering
  const { chunkMap, chunkStartMap } = useMemo(() => {
    const cMap = new Map<number, number>();
    const cStartMap = new Map<number, number>();
    changeChunks.forEach((c) => {
      cStartMap.set(c.startIndex, c.id);
      for (let i = c.startIndex; i <= c.endIndex; i++) {
        cMap.set(i, c.id);
      }
    });
    return { chunkMap: cMap, chunkStartMap: cStartMap };
  }, [changeChunks]);

  const isComparingWithLatest = useMemo(() => {
    if (!right || latestVersionNo === null) return false;
    if (!isRestorableRoutine(right.ObjectType)) return false;
    if (mode === 'compare' && left) {
      return right.VersionNo === latestVersionNo && left.VersionNo < right.VersionNo;
    }
    if (mode === 'show') {
      return right.VersionNo === latestVersionNo && !!right.PrevHistoryId;
    }
    return false;
  }, [mode, left, right, latestVersionNo]);

  const canRestoreVersion = useMemo(() => {
    if (mode !== 'show' || !right || latestVersionNo === null) return false;
    if (!isRestorableRoutine(right.ObjectType)) return false;
    if (right.VersionNo >= latestVersionNo) return false;
    if ((right.EventType || '').toUpperCase().startsWith('DROP_')) return false;
    return textOf(right).trim().length > 0;
  }, [mode, right, latestVersionNo]);

  const toggleChunkDecision = (chunkId: number, decision: 'accept' | 'reject') => {
    setChunkDecisions((prev) => ({ ...prev, [chunkId]: decision }));
  };

  const handleAcceptAll = () => {
    setChunkDecisions({});
  };

  const handleRejectAll = () => {
    const all: Record<number, 'reject'> = {};
    changeChunks.forEach((c) => {
      all[c.id] = 'reject';
    });
    setChunkDecisions(all);
  };

  const rejectedCount = useMemo(() => {
    return Object.values(chunkDecisions).filter((d) => d === 'reject').length;
  }, [chunkDecisions]);
  const acceptedCount = changeChunks.length - rejectedCount;

  const finalSql = useMemo(() => {
    if (!right) return '';
    if (isComparingWithLatest) {
      return ensureCreateOrAlter(buildMergedSql(rows, chunkDecisions));
    }
    if (canRestoreVersion) {
      return ensureCreateOrAlter(textOf(right));
    }
    return '';
  }, [isComparingWithLatest, canRestoreVersion, right, rows, chunkDecisions]);

  const handleCopyPreview = () => {
    if (!finalSql) return;
    navigator.clipboard.writeText(finalSql).then(() => {
      setPreviewCopied(true);
      setTimeout(() => setPreviewCopied(false), 2000);
    });
  };

  const handleExecuteDdl = async () => {
    if (!right || !finalSql) return;
    setExecuting(true);
    setExecuteResult(null);
    try {
      const res = await api.executeDdl(right.SchemaName, right.ObjectName, finalSql);
      setExecuteResult({ success: true, message: res.message || 'Updated successfully' });
      if (onExecuted) {
        onExecuted();
      }
    } catch (e: unknown) {
      setExecuteResult({
        success: false,
        error: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setExecuting(false);
    }
  };

  const [currentChunkIndex, setCurrentChunkIndex] = useState<number>(-1);
  const viewerRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const isDraggingRuler = useRef(false);

  const [viewportCover, setViewportCover] = useState<{ topPercent: number; heightPercent: number }>({
    topPercent: 0,
    heightPercent: 100,
  });

  const updateViewportCover = useCallback(() => {
    const el = viewerRef.current;
    if (!el) return;
    const { scrollTop, scrollHeight, clientHeight } = el;
    if (scrollHeight <= clientHeight || scrollHeight === 0) {
      setViewportCover({ topPercent: 0, heightPercent: 100 });
      return;
    }
    const topPct = (scrollTop / scrollHeight) * 100;
    const heightPct = Math.max((clientHeight / scrollHeight) * 100, 3.5);
    setViewportCover({
      topPercent: Math.min(topPct, 100 - heightPct),
      heightPercent: heightPct,
    });

    // Update active chunk indicator based on current scroll position (Scroll Spy)
    if (changeChunks.length > 0) {
      const targetCenter = scrollTop + clientHeight * 0.35;
      let activeIdx = -1;
      for (let i = 0; i < changeChunks.length; i++) {
        const chunkEl = document.getElementById(`diff-chunk-${changeChunks[i].id}`);
        if (chunkEl) {
          const top = chunkEl.offsetTop;
          const bottom = top + chunkEl.offsetHeight;
          if (top <= targetCenter && bottom >= scrollTop) {
            activeIdx = i;
            break;
          }
        }
      }
      if (activeIdx !== -1 && activeIdx !== currentChunkIndex) {
        setCurrentChunkIndex(activeIdx);
      }
    }
  }, [changeChunks, currentChunkIndex]);

  const handleScroll = () => {
    requestAnimationFrame(updateViewportCover);
  };

  useEffect(() => {
    updateViewportCover();
    window.addEventListener('resize', updateViewportCover);
    return () => window.removeEventListener('resize', updateViewportCover);
  }, [items, updateViewportCover]);

  const scrollFromRulerY = useCallback((clientY: number) => {
    const ruler = rulerRef.current;
    const viewer = viewerRef.current;
    if (!ruler || !viewer) return;
    const rect = ruler.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    const targetScrollTop = ratio * viewer.scrollHeight - viewer.clientHeight / 2;
    viewer.scrollTo({ top: Math.max(0, targetScrollTop), behavior: 'auto' });
  }, []);

  const handleRulerMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    isDraggingRuler.current = true;
    scrollFromRulerY(e.clientY);

    const onMouseMove = (ev: MouseEvent) => {
      if (isDraggingRuler.current) {
        scrollFromRulerY(ev.clientY);
      }
    };
    const onMouseUp = () => {
      isDraggingRuler.current = false;
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const jumpToChunk = useCallback(
    (idx: number) => {
      if (idx < 0 || idx >= changeChunks.length) return;
      setCurrentChunkIndex(idx);
      const chunk = changeChunks[idx];
      requestAnimationFrame(() => {
        const el = document.getElementById(`diff-chunk-${chunk.id}`);
        if (el && viewerRef.current) {
          const viewer = viewerRef.current;
          const viewerRect = viewer.getBoundingClientRect();
          const elRect = el.getBoundingClientRect();
          const targetScroll =
            viewer.scrollTop + (elRect.top - viewerRect.top) - viewer.clientHeight * 0.28;
          viewer.scrollTo({ top: Math.max(0, targetScroll), behavior: 'smooth' });
        }
      });
    },
    [changeChunks]
  );

  const jumpNext = useCallback(() => {
    if (changeChunks.length === 0) return;
    const nextIdx = currentChunkIndex < changeChunks.length - 1 ? currentChunkIndex + 1 : 0;
    jumpToChunk(nextIdx);
  }, [changeChunks, currentChunkIndex, jumpToChunk]);

  const jumpPrev = useCallback(() => {
    if (changeChunks.length === 0) return;
    const prevIdx = currentChunkIndex > 0 ? currentChunkIndex - 1 : changeChunks.length - 1;
    jumpToChunk(prevIdx);
  }, [changeChunks, currentChunkIndex, jumpToChunk]);

  // Keyboard navigation for jumping: N = next, P = prev, Alt+Up/Down
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

      if (e.key === 'n' || e.key === 'N' || (e.altKey && e.key === 'ArrowDown')) {
        e.preventDefault();
        jumpNext();
      } else if (e.key === 'p' || e.key === 'P' || (e.altKey && e.key === 'ArrowUp')) {
        e.preventDefault();
        jumpPrev();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [jumpNext, jumpPrev]);

  const autoJumpedKeyRef = useRef<string>('');

  // Auto-jump to first change only when opening a diff (not when toggling Changes only)
  useEffect(() => {
    const key = `${mode}:${leftId ?? 'prev'}:${rightId}`;
    if (changeChunks.length > 0 && autoJumpedKeyRef.current !== key) {
      autoJumpedKeyRef.current = key;
      setCurrentChunkIndex(0);
      const timer = setTimeout(() => {
        const el = document.getElementById('diff-chunk-0');
        const viewer = viewerRef.current;
        if (el && viewer) {
          const viewerRect = viewer.getBoundingClientRect();
          const elRect = el.getBoundingClientRect();
          const targetScroll = viewer.scrollTop + (elRect.top - viewerRect.top) - viewer.clientHeight * 0.28;
          viewer.scrollTo({ top: Math.max(0, targetScroll), behavior: 'auto' });
        }
      }, 120);
      return () => clearTimeout(timer);
    } else if (changeChunks.length === 0) {
      setCurrentChunkIndex(-1);
    }
  }, [changeChunks, leftId, rightId, mode]);

  const handleCopy = () => {
    if (!right) return;
    navigator.clipboard.writeText(pick(right)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  const handleDownload = () => {
    if (!right) return;
    const name = `${right.SchemaName}.${right.ObjectName}_v${right.VersionNo}.sql`;
    downloadSql(name, pick(right));
  };

  if (loading) {
    return (
      <div className={`diff-placeholder ${fullScreen ? 'is-fullscreen' : ''}`}>
        <div className="spinner" />
        <div className="muted">Loading comparison history…</div>
      </div>
    );
  }

  if (err) {
    return (
      <div className={`diff-error-box pad ${fullScreen ? 'is-fullscreen' : ''}`}>
        <div className="error-title">Failed to load entry</div>
        <div className="error-detail">{err}</div>
        {onClose && (
          <button className="btn-action" onClick={onClose} style={{ marginTop: 10 }}>
            Back to Dashboard
          </button>
        )}
      </div>
    );
  }

  if (!right) return null;

  const identical = rows.length > 0 && st.added === 0 && st.removed === 0;
  const isDifferentObject =
    mode === 'compare' && left && (left.SchemaName !== right.SchemaName || left.ObjectName !== right.ObjectName);

  return (
    <motion.div
      className={`diff-container ${fullScreen ? 'is-fullscreen' : ''}`}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
    >
      <div className="diff-head">
        <div className="diff-title-row">
          <div className="diff-target">
            <span className={`badge-mode ${mode}`}>{mode === 'show' ? 'commit' : 'compare'}</span>

            {isDifferentObject ? (
              <span className="diff-obj-title diff-cross-objects">
                <span className="obj-tag">
                  <span className={`ti t-${left!.ObjectType}`}>{typeIcon(left!.ObjectType)}</span>
                  {left!.SchemaName}.{left!.ObjectName}
                  <span className="version-pill">v{left!.VersionNo}</span>
                </span>
                <span className="diff-arrow">→</span>
                <span className="obj-tag">
                  <span className={`ti t-${right.ObjectType}`}>{typeIcon(right.ObjectType)}</span>
                  {right.SchemaName}.{right.ObjectName}
                  <span className="version-pill">v{right.VersionNo}</span>
                </span>
              </span>
            ) : (
              <>
                <span className={`ti t-${right.ObjectType}`}>{typeIcon(right.ObjectType)}</span>
                <span className="diff-obj-title">
                  {right.SchemaName}.{right.ObjectName}
                </span>
                {mode === 'compare' && left ? (
                  <span className="version-range-pill">
                    v{left.VersionNo} → v{right.VersionNo}
                  </span>
                ) : (
                  <span className="version-pill">v{right.VersionNo}</span>
                )}
              </>
            )}

            <span className={`ev ${eventClass(right.EventType)}`}>{right.EventType.replace(/_/g, ' ')}</span>
          </div>

          <div className="diff-actions">
            <button
              className={`btn-action ${copied ? 'copied' : ''}`}
              onClick={handleCopy}
              title="Copy current code to clipboard"
            >
              {copied ? '✓ Copied' : 'Copy SQL'}
            </button>
            <button className="btn-action" onClick={handleDownload} title="Download .sql file">
              Download .sql
            </button>
            {onToggleFullScreen && (
              <button
                className="btn-action btn-fullscreen"
                onClick={onToggleFullScreen}
                title={fullScreen ? 'Exit Full Screen (Esc)' : 'Expand to Full Screen for maximum width'}
              >
                {fullScreen ? (
                  <>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <polyline points="4 14 10 14 10 20" />
                      <polyline points="20 10 14 10 14 4" />
                      <line x1="14" y1="10" x2="21" y2="3" />
                      <line x1="3" y1="21" x2="10" y2="14" />
                    </svg>
                    <span>Exit Fullscreen</span>
                  </>
                ) : (
                  <>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <polyline points="15 3 21 3 21 9" />
                      <polyline points="9 21 3 21 3 15" />
                      <line x1="21" y1="3" x2="14" y2="10" />
                      <line x1="3" y1="21" x2="10" y2="14" />
                    </svg>
                    <span>Fullscreen</span>
                  </>
                )}
              </button>
            )}
            {onClose && (
              <button className="btn-action btn-close-diff" onClick={onClose} title="Close comparison view">
                ✕ Close
              </button>
            )}
          </div>
        </div>

        <div className="diff-metadata-row">
          <span className="meta-author">
            <span className="avatar-initial">{right.LoginName.slice(0, 2).toUpperCase()}</span>
            <b>{right.LoginName}</b>
          </span>
          <span className="meta-divider">•</span>
          <span className="meta-time" title={fmt(right.EventTime)}>
            {fmtRelative(right.EventTime)} ({fmt(right.EventTime)})
          </span>
          {(right.HostName || right.AppName) && (
            <>
              <span className="meta-divider">•</span>
              <span className="meta-app">
                {right.HostName} {right.AppName ? `via ${right.AppName}` : ''}
              </span>
            </>
          )}
          {mode === 'compare' && left && (
            <>
              <span className="meta-divider">•</span>
              <span className="meta-base">
                Base: {label(left)} by {left.LoginName} ({fmtRelative(left.EventTime)})
              </span>
            </>
          )}
        </div>

        <div className="toolbar">
          <div className="stats-badges">
            <span className="stat add">+<SlidingNumber value={st.added} /></span>
            <span className="stat del">−<SlidingNumber value={st.removed} /></span>
          </div>

          <div className="toolbar-controls">
            <div className="segmented-control" role="group" aria-label="Diff layout">
              <button
                type="button"
                className={`segmented-btn ${split ? 'active' : ''}`}
                onClick={() => setSplit(true)}
              >
                {split && (
                  <motion.span
                    layoutId="diff-split-mode"
                    className="segmented-pill"
                    transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                  />
                )}
                Split
              </button>
              <button
                type="button"
                className={`segmented-btn ${!split ? 'active' : ''}`}
                onClick={() => setSplit(false)}
              >
                {!split && (
                  <motion.span
                    layoutId="diff-split-mode"
                    className="segmented-pill"
                    transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                  />
                )}
                Unified
              </button>
            </div>
            <label className="toggle-btn">
              <input type="checkbox" checked={changesOnly} onChange={(e) => setChangesOnly(e.target.checked)} />
              <span>Changes only (context 3)</span>
            </label>
            <label className="toggle-btn">
              <input type="checkbox" checked={ignoreWs} onChange={(e) => setIgnoreWs(e.target.checked)} />
              <span>Ignore whitespace</span>
            </label>
            <label className="toggle-btn">
              <input type="checkbox" checked={useCmd} onChange={(e) => setUseCmd(e.target.checked)} />
              <span>Raw command text</span>
            </label>
          </div>

          <div className="toolbar-spacer" />

          {/* Compare with latest: Accept/Reject Bulk & Execute Controls */}
          {isComparingWithLatest && changeChunks.length > 0 && (
            <div className="diff-merge-toolbar-group">
              <div className="chunk-bulk-actions">
                <button
                  type="button"
                  className="btn-bulk-decision accept"
                  onClick={handleAcceptAll}
                  title="Accept all changes from latest version"
                >
                  ✓ Accept All
                </button>
                <button
                  type="button"
                  className="btn-bulk-decision reject"
                  onClick={handleRejectAll}
                  title="Reject all changes (revert whole proc to base version)"
                >
                  ↶ Revert All
                </button>
              </div>

              <button
                type="button"
                className="btn-execute-direct"
                onClick={() => {
                  setExecuteResult(null);
                  setShowExecuteModal(true);
                }}
                title="Review merged script and execute update on SQL Server"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                  <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                </svg>
                <span>Execute on DB</span>
                {rejectedCount > 0 && <span className="exec-badge-count">{rejectedCount} reverted</span>}
              </button>
            </div>
          )}

          {canRestoreVersion && (
            <div className="diff-merge-toolbar-group">
              <button
                type="button"
                className="btn-execute-direct btn-restore-direct"
                onClick={() => {
                  setExecuteResult(null);
                  setShowExecuteModal(true);
                }}
                title={`Restore ${right.SchemaName}.${right.ObjectName} to v${right.VersionNo} (latest is v${latestVersionNo})`}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <polyline points="1 4 1 10 7 10" />
                  <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
                </svg>
                <span>Restore v{right.VersionNo}</span>
              </button>
            </div>
          )}

          {/* Direct Jump to Changes Navigation (Right Side) */}
          {changeChunks.length > 0 ? (
            <div className="diff-jump-group">
              <div className="diff-jump-info">
                <span className="diff-jump-text">
                  Change <b><SlidingNumber value={currentChunkIndex >= 0 ? currentChunkIndex + 1 : 1} /></b> of <b>{changeChunks.length}</b>
                </span>
                {changeChunks[currentChunkIndex >= 0 ? currentChunkIndex : 0] && (
                  <span className="diff-jump-badge">
                    Line {changeChunks[currentChunkIndex >= 0 ? currentChunkIndex : 0].startLine}
                  </span>
                )}
              </div>

              <div className="diff-jump-btn-pair">
                <button
                  className="btn-diff-nav"
                  onClick={jumpPrev}
                  title="Previous change (P or Alt+Up)"
                  aria-label="Previous change"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                    <polyline points="18 15 12 9 6 15" />
                  </svg>
                </button>
                <button
                  className="btn-diff-nav"
                  onClick={jumpNext}
                  title="Next change (N or Alt+Down)"
                  aria-label="Next change"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </button>
              </div>

              {changeChunks.length > 1 && (
                <select
                  className="diff-jump-select"
                  value={currentChunkIndex >= 0 ? currentChunkIndex : 0}
                  onChange={(e) => jumpToChunk(Number(e.target.value))}
                  title="Direct jump to specific change"
                >
                  {changeChunks.map((c, idx) => (
                    <option key={c.id} value={idx}>
                      #{idx + 1} at Line {c.startLine} (+{c.added} −{c.removed})
                    </option>
                  ))}
                </select>
              )}
            </div>
          ) : (
            <span className="diff-no-changes">No differences</span>
          )}
        </div>
      </div>

      {identical && (
        <div className="diff-identical-banner">
          <span className="identical-icon">✓</span>
          <div>
            <b>Identical content</b>
            <div className="muted">No code differences detected between these two versions.</div>
          </div>
        </div>
      )}

      {split && (
        <div className="diff-split-header">
          <div className="split-col-header left">
            <span className="col-ver-tag">v{left?.VersionNo ?? 1}</span>
            <span className="col-title">{label(left)}</span>
            <span className="col-date">{left ? fmtRelative(left.EventTime) : ''}</span>
          </div>
          <div className="split-col-gutter-spacer" />
          <div className="split-col-header right">
            <span className="col-ver-tag latest">v{right.VersionNo}</span>
            <span className="col-title">{right.SchemaName}.{right.ObjectName}</span>
            <span className="col-date">{fmtRelative(right.EventTime)}</span>
          </div>
          <div className="split-col-ruler-spacer" />
        </div>
      )}

      <div className="diff-body-wrapper">
        <SmoothScroll className="code-viewer" ref={viewerRef} onScroll={handleScroll} lerp={0.16} showProgress>
          {items.map((it, i) => {
            if (it.type === 'gap') {
              return (
                <div key={i} className="gap-bar">
                  <span className="gap-dots">⋯</span>
                  <span>{it.count} unchanged lines folded</span>
                  <span className="gap-dots">⋯</span>
                </div>
              );
            }

            const chunkId = chunkMap.get(i);
            const isChunkStart = chunkStartMap.get(i);
            const isActive = chunkId !== undefined && chunkId === currentChunkIndex;
            const isRejected = chunkId !== undefined && chunkDecisions[chunkId] === 'reject';

            return (
              <div key={i} className="diff-row-wrapper">
                {isComparingWithLatest && isChunkStart !== undefined && (
                  <div
                    className={`chunk-decision-bar ${
                      chunkDecisions[isChunkStart] === 'reject' ? 'decision-rejected' : 'decision-accepted'
                    }`}
                  >
                    <div className="chunk-decision-info">
                      <span className="chunk-pill-num">Change #{isChunkStart + 1}</span>
                      {chunkDecisions[isChunkStart] === 'reject' ? (
                        <span className="chunk-status-note rejected">
                          Reverting to v{left?.VersionNo} ({changeChunks[isChunkStart]?.removed || 0} base lines restored)
                        </span>
                      ) : (
                        <span className="chunk-status-note accepted">
                          Accepting latest v{right.VersionNo} (+{changeChunks[isChunkStart]?.added || 0} lines)
                        </span>
                      )}
                    </div>
                    <div className="chunk-action-btns">
                      <button
                        type="button"
                        className={`btn-chunk-toggle accept ${
                          chunkDecisions[isChunkStart] !== 'reject' ? 'active' : ''
                        }`}
                        onClick={() => toggleChunkDecision(isChunkStart, 'accept')}
                      >
                        ✓ Accept Latest
                      </button>
                      <button
                        type="button"
                        className={`btn-chunk-toggle reject ${
                          chunkDecisions[isChunkStart] === 'reject' ? 'active' : ''
                        }`}
                        onClick={() => toggleChunkDecision(isChunkStart, 'reject')}
                      >
                        ↶ Reject (Revert)
                      </button>
                    </div>
                  </div>
                )}

                {split ? (
                  <div
                    id={isChunkStart !== undefined ? `diff-chunk-${isChunkStart}` : undefined}
                    className={`line split ${isActive ? 'active-chunk-line' : ''} ${
                      isChunkStart !== undefined && isActive ? 'active-chunk-start' : ''
                    } ${isRejected ? 'chunk-is-rejected' : ''} ${chunkId !== undefined ? 'is-chunk-row' : ''}`}
                  >
                    <span className="no">{it.row.ln ?? ''}</span>
                    <pre className={`cell ${it.row.lt}`}>
                      <CellContent text={it.row.l} words={it.row.lw} />
                    </pre>

                    {/* Central Gutter with Android Studio connecting polygon and chevrons */}
                    <div
                      className={`center-gutter ${
                        chunkId !== undefined
                          ? it.row.lt !== 'none' && it.row.rt !== 'none'
                            ? 'in-chunk mod'
                            : it.row.rt === 'add'
                            ? 'in-chunk add-only'
                            : 'in-chunk del-only'
                          : ''
                      } ${isChunkStart !== undefined ? 'chunk-start' : ''}`}
                    >
                      {isComparingWithLatest && isChunkStart !== undefined && (
                        <button
                          type="button"
                          className={`btn-gutter-transfer ${
                            chunkDecisions[isChunkStart] === 'reject' ? 'rejected' : 'accepted'
                          }`}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleChunkDecision(
                              isChunkStart,
                              chunkDecisions[isChunkStart] === 'reject' ? 'accept' : 'reject'
                            );
                          }}
                          title={
                            chunkDecisions[isChunkStart] === 'reject'
                              ? `Portion #${isChunkStart + 1} is reverted. Click to accept latest (»)`
                              : `Click to revert Portion #${isChunkStart + 1} (↶)`
                          }
                        >
                          {chunkDecisions[isChunkStart] === 'reject' ? '↶' : '»'}
                        </button>
                      )}
                    </div>

                    <span className="no">{it.row.rn ?? ''}</span>
                    <pre className={`cell ${it.row.rt}`}>
                      <CellContent text={it.row.r} words={it.row.rw} />
                    </pre>
                  </div>
                ) : (
                  <UnifiedRow
                    id={isChunkStart !== undefined ? `diff-chunk-${isChunkStart}` : undefined}
                    row={it.row}
                    isActive={isActive}
                    isStart={isChunkStart !== undefined && isActive}
                    isRejected={isRejected}
                  />
                )}
              </div>
            );
          })}
        </SmoothScroll>

        {/* Android Studio Overview Ruler (Minimap on Scrollbar Track) */}
        {changeChunks.length > 0 && (
          <div
            className="diff-overview-ruler"
            ref={rulerRef}
            onMouseDown={handleRulerMouseDown}
            title="Overview Ruler: Click or drag to jump across change portions"
          >
            <div className="ruler-track">
              {changeChunks.map((chunk) => {
                const topPct = items.length > 0 ? (chunk.startIndex / items.length) * 100 : 0;
                const heightPct =
                  items.length > 0
                    ? Math.max(((chunk.endIndex - chunk.startIndex + 1) / items.length) * 100, 1.2)
                    : 1.2;
                const isCurrent = chunk.id === currentChunkIndex;
                const isRejected = chunkDecisions[chunk.id] === 'reject';

                let chunkClass = 'ruler-mark-mod';
                if (chunk.added > 0 && chunk.removed === 0) chunkClass = 'ruler-mark-add';
                else if (chunk.removed > 0 && chunk.added === 0) chunkClass = 'ruler-mark-del';

                return (
                  <div
                    key={chunk.id}
                    className={`ruler-mark ${chunkClass} ${isCurrent ? 'active' : ''} ${
                      isRejected ? 'rejected' : ''
                    }`}
                    style={{ top: `${topPct}%`, height: `${heightPct}%` }}
                    onClick={(e) => {
                      e.stopPropagation();
                      jumpToChunk(chunk.id);
                    }}
                    title={`Portion #${chunk.id + 1} (Line ${chunk.startLine}): +${chunk.added} −${chunk.removed}`}
                  />
                );
              })}

              {/* Viewport Cover Slider (moves while scrolling, covering the active portion) */}
              <div
                className="ruler-viewport-cover"
                style={{
                  top: `${viewportCover.topPercent}%`,
                  height: `${viewportCover.heightPercent}%`,
                }}
              />
            </div>
          </div>
        )}
      </div>

      {showExecuteModal && (
        <div className="exec-modal-backdrop" onClick={() => !executing && setShowExecuteModal(false)}>
          <div className="exec-modal-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="exec-modal-header">
              <div className="exec-header-title">
                <span className="exec-icon">⚡</span>
                <div>
                  <h3>
                    {canRestoreVersion
                      ? `Restore ${right.SchemaName}.${right.ObjectName} to v${right.VersionNo}`
                      : 'Execute & Update Stored Procedure'}
                  </h3>
                  <p className="exec-target-sub">
                    Target: <b>{api.getDatabase() || 'Default'}</b> • <b>{right.SchemaName}.{right.ObjectName}</b>
                  </p>
                </div>
              </div>
              {!executing && (
                <button className="exec-btn-close" onClick={() => setShowExecuteModal(false)} title="Close modal">
                  ✕
                </button>
              )}
            </div>

            <div className="exec-modal-body">
              {canRestoreVersion ? (
                <div className="exec-summary-grid">
                  <div className="exec-summary-item">
                    <span className="exec-sum-label">Restore Version</span>
                    <span className="exec-sum-val status-orange">v{right.VersionNo}</span>
                  </div>
                  <div className="exec-summary-item">
                    <span className="exec-sum-label">Current Latest</span>
                    <span className="exec-sum-val">v{latestVersionNo}</span>
                  </div>
                  <div className="exec-summary-item">
                    <span className="exec-sum-label">Author</span>
                    <span className="exec-sum-val">{right.LoginName}</span>
                  </div>
                  <div className="exec-summary-item">
                    <span className="exec-sum-label">Mode</span>
                    <span className="exec-sum-val status-green">CREATE OR ALTER</span>
                  </div>
                </div>
              ) : (
                <div className="exec-summary-grid">
                  <div className="exec-summary-item">
                    <span className="exec-sum-label">Latest Version</span>
                    <span className="exec-sum-val">v{right.VersionNo}</span>
                  </div>
                  <div className="exec-summary-item">
                    <span className="exec-sum-label">Comparing With</span>
                    <span className="exec-sum-val">v{left?.VersionNo ?? '(initial)'}</span>
                  </div>
                  <div className="exec-summary-item">
                    <span className="exec-sum-label">Accepted Changes</span>
                    <span className="exec-sum-val status-green">
                      {acceptedCount} of {changeChunks.length}
                    </span>
                  </div>
                  <div className="exec-summary-item">
                    <span className="exec-sum-label">Reverted Changes</span>
                    <span className="exec-sum-val status-orange">{rejectedCount}</span>
                  </div>
                </div>
              )}

              {executeResult?.success && (
                <div className="exec-feedback success">
                  <span className="feedback-icon">✓</span>
                  <div>
                    <strong>Procedure executed successfully!</strong>
                    <p>{executeResult.message}</p>
                    <p className="sub-hint">
                      The database has updated the stored procedure and recorded a new audit history record.
                    </p>
                  </div>
                </div>
              )}

              {executeResult?.error && (
                <div className="exec-feedback error">
                  <span className="feedback-icon">⚠</span>
                  <div>
                    <strong>Execution failed</strong>
                    <pre className="exec-err-text">{executeResult.error}</pre>
                  </div>
                </div>
              )}

              {!executeResult?.success && (
                <div className="exec-preview-section">
                  <div className="exec-preview-header">
                    <span>
                      Executable SQL Script (<code>CREATE OR ALTER</code>)
                    </span>
                    <div className="exec-preview-actions">
                      <span className="preview-line-count">{finalSql.split('\n').length} lines</span>
                      <button type="button" className="btn-preview-copy" onClick={handleCopyPreview}>
                        {previewCopied ? '✓ Copied' : 'Copy SQL'}
                      </button>
                    </div>
                  </div>
                  <pre className="exec-preview-code">
                    <code>{finalSql}</code>
                  </pre>
                </div>
              )}
            </div>

            <div className="exec-modal-footer">
              {executeResult?.success ? (
                <button
                  type="button"
                  className="btn-exec-confirm success"
                  onClick={() => {
                    setShowExecuteModal(false);
                    onClose?.();
                  }}
                >
                  Close & View Updated Object
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn-exec-cancel"
                    disabled={executing}
                    onClick={() => setShowExecuteModal(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn-exec-confirm"
                    disabled={executing}
                    onClick={handleExecuteDdl}
                  >
                    {executing ? (
                      <>
                        <span className="spinner small" />
                        <span>Executing on SQL Server…</span>
                      </>
                    ) : (
                      <>
                        <span>{canRestoreVersion ? `Confirm & Restore v${right.VersionNo}` : 'Confirm & Execute Update'}</span>
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.4"
                        >
                          <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                        </svg>
                      </>
                    )}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </motion.div>
  );
}

function UnifiedRow({
  id,
  row,
  isActive,
  isStart,
  isRejected,
}: {
  id?: string;
  row: Row;
  isActive?: boolean;
  isStart?: boolean;
  isRejected?: boolean;
}) {
  const lineClass = `line uni ${isActive ? 'active-chunk-line' : ''} ${
    isStart ? 'active-chunk-start' : ''
  } ${isRejected ? 'chunk-is-rejected' : ''}`;
  return (
    <div id={id} className="uni-row-group">
      {row.lt === 'del' && (
        <div className={lineClass}>
          <span className="no">{row.ln}</span>
          <span className="no" />
          <pre className="cell del">
            <span className="diff-sign">−</span>
            <CellContent text={row.l} words={row.lw} />
          </pre>
        </div>
      )}
      {row.rt === 'add' && (
        <div className={lineClass}>
          <span className="no" />
          <span className="no">{row.rn}</span>
          <pre className="cell add">
            <span className="diff-sign">+</span>
            <CellContent text={row.r} words={row.rw} />
          </pre>
        </div>
      )}
      {row.lt === 'ctx' && (
        <div className={lineClass}>
          <span className="no">{row.ln}</span>
          <span className="no">{row.rn}</span>
          <pre className="cell ctx">
            <span className="diff-sign"> </span>
            {row.l}
          </pre>
        </div>
      )}
    </div>
  );
}
