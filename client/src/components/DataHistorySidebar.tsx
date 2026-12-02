import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { DataHistoryRow, TrackedTableInfo } from '../types';
import { fmtRelative } from '../util';
import SlidingNumber from './ui/SlidingNumber';
import SmoothScroll from './ui/SmoothScroll';

export interface DataBatchGroup {
  batchId: string;
  operation: 'UPDATE' | 'DELETE';
  schema: string;
  table: string;
  eventTime: string;
  loginName: string | null;
  rows: DataHistoryRow[];
  allReverted: boolean;
}

interface Props {
  activeBatchId?: string;
  onSelectBatch: (batch: DataBatchGroup) => void;
  onDataLoaded?: (batches: DataBatchGroup[]) => void;
  refreshTick?: number;
}

export default function DataHistorySidebar({
  activeBatchId,
  onSelectBatch,
  onDataLoaded,
  refreshTick,
}: Props) {
  const [tables, setTables] = useState<TrackedTableInfo[]>([]);
  const [showTables, setShowTables] = useState(false);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const [enablingAll, setEnablingAll] = useState(false);

  const [rows, setRows] = useState<DataHistoryRow[]>([]);
  const [operation, setOperation] = useState<string>('');
  const [search, setSearch] = useState('');
  const [showReverted, setShowReverted] = useState(true);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [purging, setPurging] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [localTick, setLocalTick] = useState(0);

  const loadTables = () => {
    api
      .trackedTables()
      .then(setTables)
      .catch(() => undefined);
  };

  useEffect(() => {
    loadTables();
  }, [refreshTick, localTick]);

  useEffect(() => {
    setLoading(true);
    const t = setTimeout(() => {
      api
        .dataHistory({
          operation: operation || undefined,
          search: search || undefined,
          showReverted,
        })
        .then((data) => {
          setRows(data);
          setErr('');
        })
        .catch((e) => setErr(e.message || 'Failed to load data history'))
        .finally(() => setLoading(false));
    }, 180);
    return () => clearTimeout(t);
  }, [operation, search, showReverted, refreshTick, localTick]);

  const batches = useMemo<DataBatchGroup[]>(() => {
    const map = new Map<string, DataBatchGroup>();
    for (const r of rows) {
      let g = map.get(r.BatchId);
      if (!g) {
        g = {
          batchId: r.BatchId,
          operation: r.Operation,
          schema: r.SchemaName,
          table: r.TableName,
          eventTime: r.EventTime,
          loginName: r.LoginName,
          rows: [],
          allReverted: true,
        };
        map.set(r.BatchId, g);
      }
      g.rows.push(r);
      if (!r.IsReverted) g.allReverted = false;
    }
    return Array.from(map.values());
  }, [rows]);

  useEffect(() => {
    onDataLoaded?.(batches);
  }, [batches, onDataLoaded]);

  const trackedCount = useMemo(() => tables.filter((t) => t.IsTracked).length, [tables]);

  const handleToggleTable = async (t: TrackedTableInfo) => {
    const key = `${t.SchemaName}.${t.TableName}`;
    setTogglingKey(key);
    setErr('');
    try {
      if (t.IsTracked) {
        await api.disableDataTracking(t.SchemaName, t.TableName);
      } else {
        await api.enableDataTracking(t.SchemaName, t.TableName);
      }
      loadTables();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to toggle tracking');
    } finally {
      setTogglingKey(null);
    }
  };

  const handleEnableAll = async () => {
    setEnablingAll(true);
    setErr('');
    try {
      await api.enableAllDataTracking();
      loadTables();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to enable tracking');
    } finally {
      setEnablingAll(false);
    }
  };

  const handlePurgeReverted = async () => {
    setPurging(true);
    setErr('');
    try {
      await api.purgeDataHistory(0, true);
      setConfirmPurge(false);
      setLocalTick((t) => t + 1);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to purge data history');
    } finally {
      setPurging(false);
    }
  };

  return (
    <div className="activity-pane data-history-sidebar">
      {/* Tracked Tables Manager */}
      <div className="dh-tracking-bar">
        <button
          type="button"
          className="dh-tracking-toggle"
          onClick={() => setShowTables((v) => !v)}
        >
          <span>
            Tracked Tables: <b>{trackedCount}</b>/{tables.length}
          </span>
          <span className="dh-caret">{showTables ? '▲' : '▼'}</span>
        </button>
        {trackedCount < tables.length && (
          <button
            type="button"
            className="btn-text-reset"
            onClick={handleEnableAll}
            disabled={enablingAll}
            title="Enable UPDATE/DELETE tracking on all user tables"
          >
            {enablingAll ? 'Enabling…' : 'Enable All'}
          </button>
        )}
      </div>

      {showTables && (
        <div className="dh-tables-drawer">
          {tables.length === 0 ? (
            <div className="dh-empty-hint">No user tables found.</div>
          ) : (
            tables.map((t) => {
              const key = `${t.SchemaName}.${t.TableName}`;
              const busy = togglingKey === key;
              return (
                <div key={key} className="dh-table-row">
                  <div className="dh-table-name" title={`${key}${t.HasPrimaryKey ? '' : ' (No PK)'}`}>
                    <span className="schema-prefix">{t.SchemaName}.</span>
                    <span>{t.TableName}</span>
                    {t.HistoryCount > 0 && <span className="dh-count-pill">{t.HistoryCount}</span>}
                  </div>
                  <button
                    type="button"
                    className={`dh-track-btn ${t.IsTracked ? 'on' : ''}`}
                    onClick={() => handleToggleTable(t)}
                    disabled={busy}
                  >
                    {busy ? '…' : t.IsTracked ? 'Tracked' : 'Track'}
                  </button>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Filters */}
      <div className="filters-container col">
        <div className="search-row">
          <div className="search-box">
            <input
              placeholder="Filter by table or row data…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="input-search"
            />
            {search && (
              <button className="btn-clear-search" onClick={() => setSearch('')} title="Clear search">
                ✕
              </button>
            )}
          </div>
        </div>
        <div className="filter-row">
          <select
            value={operation}
            onChange={(e) => setOperation(e.target.value)}
            className="select-type"
          >
            <option value="">All operations</option>
            <option value="UPDATE">UPDATEs</option>
            <option value="DELETE">DELETEs</option>
          </select>
          <label className="dh-check-label">
            <input
              type="checkbox"
              checked={showReverted}
              onChange={(e) => setShowReverted(e.target.checked)}
            />
            <span>Show reverted</span>
          </label>
        </div>
      </div>

      <div className="list-status-bar">
        <span>
          {loading ? (
            'Loading data history…'
          ) : (
            <>
              <SlidingNumber value={batches.length} /> operation{batches.length === 1 ? '' : 's'}
            </>
          )}
        </span>
        {rows.some((r) => r.IsReverted) && !confirmPurge && (
          <button
            type="button"
            className="btn-text-reset"
            onClick={() => setConfirmPurge(true)}
            title="Delete reverted rows from audit.DataHistory"
          >
            Purge Reverted
          </button>
        )}
        {confirmPurge && (
          <span style={{ display: 'inline-flex', gap: 6 }}>
            <button
              type="button"
              className="btn-text-reset"
              style={{ color: 'var(--del-fg)' }}
              onClick={handlePurgeReverted}
              disabled={purging}
            >
              {purging ? 'Purging…' : 'Confirm'}
            </button>
            <button
              type="button"
              className="btn-text-reset"
              onClick={() => setConfirmPurge(false)}
              disabled={purging}
            >
              Cancel
            </button>
          </span>
        )}
      </div>

      {err && <div className="error-box pad">{err}</div>}

      <SmoothScroll className="activity-scroll" lerp={0.15}>
        {batches.length === 0 && !loading ? (
          <div className="dh-empty-state">
            <p>No UPDATE or DELETE operations logged yet.</p>
            <p className="dh-empty-sub">
              Enable tracking on tables above, then run an UPDATE or DELETE to record row history.
            </p>
          </div>
        ) : (
          <div className="dh-batch-list">
            {batches.map((b) => {
              const active = b.batchId === activeBatchId;
              return (
                <button
                  key={b.batchId}
                  type="button"
                  className={`dh-batch-item ${active ? 'active' : ''} ${b.allReverted ? 'reverted' : ''}`}
                  onClick={() => onSelectBatch(b)}
                >
                  <div className="dh-batch-top">
                    <span className={`dh-op-badge ${b.operation.toLowerCase()}`}>{b.operation}</span>
                    <span className="dh-batch-table" title={`${b.schema}.${b.table}`}>
                      <span className="schema-prefix">{b.schema}.</span>
                      {b.table}
                    </span>
                    {b.allReverted && <span className="dh-reverted-pill">Reverted</span>}
                  </div>
                  <div className="dh-batch-meta">
                    <span>
                      {b.rows.length} row{b.rows.length === 1 ? '' : 's'}
                    </span>
                    <span>•</span>
                    <span className="dh-meta-login">{b.loginName || 'unknown'}</span>
                    <span>•</span>
                    <span>{fmtRelative(b.eventTime)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </SmoothScroll>
    </div>
  );
}
