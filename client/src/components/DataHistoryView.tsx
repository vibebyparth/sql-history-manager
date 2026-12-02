import { useMemo, useState } from 'react';
import { api } from '../api';
import type { DataHistoryRow } from '../types';
import { fmt } from '../util';
import type { DataBatchGroup } from './DataHistorySidebar';

interface Props {
  batch: DataBatchGroup;
  onReverted: () => void;
  onClose: () => void;
}

function parseJsonObj(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function formatVal(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export default function DataHistoryView({ batch, onReverted, onClose }: Props) {
  const [confirmBatch, setConfirmBatch] = useState(false);
  const [confirmRowId, setConfirmRowId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | 'batch' | null>(null);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const pendingCount = useMemo(
    () => batch.rows.filter((r) => !r.IsReverted).length,
    [batch.rows]
  );

  const handleRevertBatch = async () => {
    setBusyId('batch');
    setError('');
    setSuccessMsg('');
    try {
      const res = await api.revertDataBatch(batch.batchId);
      setConfirmBatch(false);
      setSuccessMsg(res.message);
      onReverted();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to revert batch');
    } finally {
      setBusyId(null);
    }
  };

  const handleRevertRow = async (row: DataHistoryRow) => {
    setBusyId(row.DataHistoryId);
    setError('');
    setSuccessMsg('');
    try {
      const res = await api.revertDataRow(row.DataHistoryId);
      setConfirmRowId(null);
      setSuccessMsg(res.message);
      onReverted();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to revert row');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="dh-view">
      <div className="dh-header">
        <div className="dh-header-left">
          <button
            type="button"
            className="dh-back-btn"
            onClick={onClose}
            title="Back to SQL Query Editor"
          >
            ← Query Editor
          </button>
          <span className={`dh-op-badge ${batch.operation.toLowerCase()}`}>{batch.operation}</span>
          <h2 className="dh-object-name">
            <span className="schema-prefix">{batch.schema}.</span>
            {batch.table}
          </h2>
          <span className="dh-meta-chip">
            {batch.rows.length} row{batch.rows.length === 1 ? '' : 's'}
          </span>
          {pendingCount === 0 && <span className="dh-reverted-pill">All Reverted</span>}
        </div>

        <div className="dh-header-actions">
          {pendingCount > 0 && !confirmBatch && (
            <button
              type="button"
              className="dh-btn-revert"
              onClick={() => setConfirmBatch(true)}
              disabled={busyId !== null}
            >
              Revert {pendingCount > 1 ? `All (${pendingCount} rows)` : 'Operation'}
            </button>
          )}
          {confirmBatch && (
            <div className="dh-confirm-inline">
              <span>
                {batch.operation === 'DELETE'
                  ? `Re-insert ${pendingCount} deleted row(s)?`
                  : `Restore ${pendingCount} row(s) to previous values?`}
              </span>
              <button
                type="button"
                className="dh-btn-revert"
                onClick={handleRevertBatch}
                disabled={busyId !== null}
              >
                {busyId === 'batch' ? 'Reverting…' : 'Confirm Revert'}
              </button>
              <button
                type="button"
                className="dh-btn-secondary"
                onClick={() => setConfirmBatch(false)}
                disabled={busyId !== null}
              >
                Cancel
              </button>
            </div>
          )}
          <button type="button" className="btn-icon" onClick={onClose} title="Close">
            ✕
          </button>
        </div>
      </div>

      <div className="dh-submeta">
        <span>Time: <b>{fmt(batch.eventTime)}</b></span>
        <span>•</span>
        <span>Login: <b>{batch.loginName || 'unknown'}</b></span>
        {batch.rows[0]?.HostName && (
          <>
            <span>•</span>
            <span>Host: <b>{batch.rows[0].HostName}</b></span>
          </>
        )}
        {batch.rows[0]?.AppName && (
          <>
            <span>•</span>
            <span>App: <b>{batch.rows[0].AppName}</b></span>
          </>
        )}
      </div>

      {error && <div className="error-box pad">{error}</div>}
      {successMsg && <div className="dh-success-box">{successMsg}</div>}

      <div className="dh-rows-list">
        {batch.rows.map((row, idx) => {
          const oldObj = parseJsonObj(row.OldRowJson);
          const newObj = parseJsonObj(row.NewRowJson);
          const pkObj = parseJsonObj(row.PrimaryKeyJson);
          const pkKeys = Object.keys(pkObj);
          const allCols = Array.from(new Set([...Object.keys(oldObj), ...Object.keys(newObj)]));

          return (
            <div key={row.DataHistoryId} className={`dh-row-card ${row.IsReverted ? 'reverted' : ''}`}>
              <div className="dh-row-card-header">
                <div className="dh-row-title">
                  <span className="dh-row-id">#{row.DataHistoryId}</span>
                  {pkKeys.length > 0 ? (
                    <span className="dh-pk-summary">
                      {pkKeys.map((k) => `${k} = ${formatVal(pkObj[k])}`).join(', ')}
                    </span>
                  ) : (
                    <span className="dh-pk-summary">Row {idx + 1}</span>
                  )}
                  {row.IsReverted && (
                    <span className="dh-reverted-pill">
                      Reverted {row.RevertedAt ? fmt(row.RevertedAt) : ''}
                    </span>
                  )}
                </div>

                {!row.IsReverted && (
                  <div className="dh-row-actions">
                    {confirmRowId === row.DataHistoryId ? (
                      <>
                        <button
                          type="button"
                          className="btn-action primary small"
                          onClick={() => handleRevertRow(row)}
                          disabled={busyId !== null}
                        >
                          {busyId === row.DataHistoryId ? 'Reverting…' : 'Confirm'}
                        </button>
                        <button
                          type="button"
                          className="btn-action small"
                          onClick={() => setConfirmRowId(null)}
                          disabled={busyId !== null}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn-action small"
                        onClick={() => setConfirmRowId(row.DataHistoryId)}
                        disabled={busyId !== null}
                      >
                        Revert Row
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className="dh-diff-table-wrap">
                <table className="dh-diff-table">
                  <thead>
                    <tr>
                      <th>Column</th>
                      <th>Before (Old)</th>
                      <th>{row.Operation === 'DELETE' ? 'Status' : 'After (New)'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allCols.map((col) => {
                      const oldVal = formatVal(oldObj[col]);
                      const newVal = row.Operation === 'DELETE' ? 'DELETED' : formatVal(newObj[col]);
                      const changed = row.Operation === 'DELETE' || oldVal !== newVal;
                      return (
                        <tr key={col} className={changed ? 'changed' : ''}>
                          <td className="dh-col-name">{col}</td>
                          <td className={`dh-val-old ${oldObj[col] === null ? 'is-null' : ''}`}>
                            {oldVal}
                          </td>
                          <td
                            className={`dh-val-new ${
                              row.Operation === 'DELETE'
                                ? 'is-deleted'
                                : newObj[col] === null
                                ? 'is-null'
                                : ''
                            }`}
                          >
                            {newVal}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
