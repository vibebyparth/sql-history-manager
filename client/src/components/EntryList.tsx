import { lazy, Suspense } from 'react';
import { motion } from 'motion/react';
import type { HistoryRow } from '../types';
import { eventClass, fmt, fmtRelative, typeIcon } from '../util';

const Chronicle3D = lazy(() => import('./ui/Chronicle3D'));

interface Props {
  rows: HistoryRow[];
  showObject: boolean;
  activeId?: number;
  basket: number[];
  onOpen: (id: number, fullScreen?: boolean) => void;
  onToggle: (id: number) => void;
}

export default function EntryList({
  rows,
  showObject,
  activeId,
  basket,
  onOpen,
  onToggle,
}: Props) {
  if (!rows.length) {
    return (
      <div className="list-empty-state">
        <Suspense fallback={<div style={{ width: 116, height: 116 }} />}>
          <Chronicle3D size={116} />
        </Suspense>
        <span>No DDL crimes recorded yet, nya~</span>
      </div>
    );
  }

  return (
    <ul className="entry-log">
      {rows.map((r, idx) => {
        const isSelected = basket.includes(r.HistoryId);
        const isActive = r.HistoryId === activeId;
        return (
          <motion.li
            key={r.HistoryId}
            className={`entry-item ${isActive ? 'active' : ''} ${isSelected ? 'basket-selected' : ''}`}
            initial={idx < 16 ? { opacity: 0, y: 6 } : false}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: Math.min(idx * 0.02, 0.25), duration: 0.2 }}
          >
            <div className="compare-checkbox-wrapper" title="Tick any two entries to compare">
              <input
                type="checkbox"
                checked={isSelected}
                onChange={() => onToggle(r.HistoryId)}
                aria-label={`Select rev #${r.HistoryId} for comparison`}
              />
            </div>

            <div
              className="entry-content"
              onClick={() => onOpen(r.HistoryId)}
              onDoubleClick={() => onOpen(r.HistoryId, true)}
              title="Click to inspect, double-click for fullscreen"
            >
              <div className="entry-top">
                {showObject && (
                  <span className="entry-obj-badge">
                    <span className={`ti t-${r.ObjectType}`}>{typeIcon(r.ObjectType)}</span>
                    <span className="schema-part">{r.SchemaName}.</span>
                    <b className="obj-name-part">{r.ObjectName}</b>
                  </span>
                )}
                <span className={`ev ${eventClass(r.EventType)}`}>
                  {r.EventType.replace(/_/g, ' ')}
                </span>
                <span className="ver-badge">v{r.VersionNo}</span>
                <span className="id-badge">#{r.HistoryId}</span>
              </div>

              <div className="entry-meta">
                <span className="meta-author">{r.LoginName}</span>
                <span className="meta-divider">•</span>
                <span className="meta-time" title={fmt(r.EventTime)}>
                  {fmtRelative(r.EventTime)}
                </span>
                {r.HostName && (
                  <>
                    <span className="meta-divider">•</span>
                    <span className="meta-host">{r.HostName}</span>
                  </>
                )}
              </div>
            </div>
          </motion.li>
        );
      })}
    </ul>
  );
}
