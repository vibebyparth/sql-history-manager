import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { collapse, identifyChunks, type Row, type WordChunk } from '../diffRows';
import {
  buildProdToDevMergedSql,
  compareSchemas,
  explainSchemaObject,
  generateSyncScript,
  parseSchemaObjects,
  TYPE_GUIDE,
  type ChunkDecision,
  type CompareStatus,
  type ComparedObject,
  type ObjectDecision,
  type SchemaObjectType,
} from '../schemaCompare';
import { downloadSql } from '../util';

const STATUS_META: Record<CompareStatus, { label: string; short: string; cls: string }> = {
  missing_in_dev: { label: 'Missing in DEV/QA', short: 'Missing', cls: 'missing' },
  modified: { label: 'Modified', short: 'Modified', cls: 'modified' },
  extra_in_dev: { label: 'Extra in DEV/QA', short: 'Extra', cls: 'extra' },
  identical: { label: 'Identical', short: 'Same', cls: 'identical' },
};

const SHORT_TYPE: Record<string, string> = {
  PROCEDURE: 'PROC',
  TABLE: 'TBL',
  VIEW: 'VIEW',
  FUNCTION: 'FN',
  TRIGGER: 'TRG',
  INDEX: 'IDX',
};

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

interface UploadSlotProps {
  slotNumber: '1' | '2';
  title: string;
  badgeText: string;
  badgeVariant: 'fixed' | 'target';
  subtitle: string;
  fileName: string;
  sql: string;
  objectCount: number;
  editing: boolean;
  onToggleEdit: () => void;
  onSqlChange: (sql: string, fileName?: string) => void;
  onClear: () => void;
}

function SchemaUploadSlot({
  slotNumber,
  title,
  badgeText,
  badgeVariant,
  subtitle,
  fileName,
  sql,
  objectCount,
  editing,
  onToggleEdit,
  onSqlChange,
  onClear,
}: UploadSlotProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const readFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      onSqlChange(typeof reader.result === 'string' ? reader.result : '', file.name);
    };
    reader.readAsText(file);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) readFile(file);
  };

  return (
    <div
      className={`sc-upload-card ${badgeVariant} ${dragging ? 'dragging' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
    >
      <input
        ref={inputRef}
        type="file"
        accept=".sql,.ddl,.txt"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) readFile(f);
          e.target.value = '';
        }}
      />

      <div className="sc-upload-head">
        <div className="sc-upload-title-wrap">
          <span className="sc-slot-num">{slotNumber}</span>
          <div>
            <div className="sc-upload-title-row">
              <strong>{title}</strong>
              <span className={`sc-role-badge ${badgeVariant}`}>{badgeText}</span>
            </div>
            <div className="sc-upload-sub">{subtitle}</div>
          </div>
        </div>

        <div className="sc-upload-btns">
          <button
            type="button"
            className={`btn-sm ${!sql ? 'sc-btn-primary' : ''}`}
            onClick={() => inputRef.current?.click()}
            title="Upload .sql, .ddl, or .txt schema file"
          >
            Upload File
          </button>
          <button
            type="button"
            className={`btn-sm ${editing ? 'active' : ''}`}
            onClick={onToggleEdit}
          >
            {editing ? 'Hide SQL' : 'Paste / View SQL'}
          </button>
          {sql && (
            <button type="button" className="btn-sm sc-btn-ghost" onClick={onClear} title="Clear schema">
              Clear
            </button>
          )}
        </div>
      </div>

      {sql ? (
        <div className="sc-upload-meta">
          <span className="sc-file-pill">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <polyline points="20 6 9 17 4 12" />
            </svg>
            {fileName || 'Pasted SQL'}
          </span>
          <span className="sc-obj-count">{objectCount} object{objectCount === 1 ? '' : 's'}</span>
          <span className="sc-line-count">{sql.split(/\r?\n/).length} lines</span>
        </div>
      ) : (
        <div className="sc-dropzone" onClick={() => inputRef.current?.click()}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="17 8 12 3 7 8" />
            <line x1="12" y1="3" x2="12" y2="15" />
          </svg>
          <span>
            Drop <code>.sql</code> / <code>.ddl</code> file here or <strong>click to browse</strong>
          </span>
        </div>
      )}

      {editing && (
        <textarea
          className="sc-sql-textarea"
          value={sql}
          onChange={(e) => onSqlChange(e.target.value, fileName || 'Pasted SQL')}
          placeholder={`Paste ${title} DDL statements here (separated by GO)...`}
          spellCheck={false}
        />
      )}
    </div>
  );
}

export default function SchemaCompareView() {
  const [prodSql, setProdSql] = useState('');
  const [prodFile, setProdFile] = useState('');
  const [devSql, setDevSql] = useState('');
  const [devFile, setDevFile] = useState('');

  const [editProd, setEditProd] = useState(false);
  const [editDev, setEditDev] = useState(false);
  const [showSources, setShowSources] = useState(false);

  const [statusFilter, setStatusFilter] = useState<'all' | CompareStatus>('all');
  const [search, setSearch] = useState('');
  const [selectedKey, setSelectedKey] = useState<string>('');

  const [viewMode, setViewMode] = useState<'visual' | 'split' | 'unified'>('visual');
  const [showOverview, setShowOverview] = useState(false);
  const [changesOnly, setChangesOnly] = useState(true);
  const [ignoreWs, setIgnoreWs] = useState(false);
  const split = viewMode === 'split';

  const [objectDecisions, setObjectDecisions] = useState<Record<string, ObjectDecision>>({});
  const [chunkDecisionsByKey, setChunkDecisionsByKey] = useState<
    Record<string, Record<number, ChunkDecision>>
  >({});

  const [showSyncModal, setShowSyncModal] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const prodCount = useMemo(() => parseSchemaObjects(prodSql).length, [prodSql]);
  const devCount = useMemo(() => parseSchemaObjects(devSql).length, [devSql]);

  const hasBoth = prodSql.trim().length > 0 && devSql.trim().length > 0;

  const comparison = useMemo(() => {
    if (!hasBoth) {
      return {
        objects: [] as ComparedObject[],
        summary: { total: 0, missingInDev: 0, modified: 0, extraInDev: 0, identical: 0 },
      };
    }
    return compareSchemas(prodSql, devSql, ignoreWs);
  }, [prodSql, devSql, ignoreWs, hasBoth]);

  const filteredObjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    return comparison.objects.filter((o) => {
      if (statusFilter !== 'all' && o.status !== statusFilter) return false;
      if (q && !`${o.schema}.${o.name} ${o.type}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [comparison.objects, statusFilter, search]);

  const activeObj = useMemo(() => {
    if (filteredObjects.length === 0) return undefined;
    return filteredObjects.find((o) => o.key === selectedKey) ?? filteredObjects[0];
  }, [filteredObjects, selectedKey]);

  const activeExplanation = useMemo(
    () => (activeObj ? explainSchemaObject(activeObj) : undefined),
    [activeObj]
  );

  const typeBreakdown = useMemo(() => {
    const map = new Map<
      SchemaObjectType,
      { type: SchemaObjectType; total: number; missing: number; modified: number; extra: number; identical: number }
    >();
    for (const o of comparison.objects) {
      let entry = map.get(o.type);
      if (!entry) {
        entry = { type: o.type, total: 0, missing: 0, modified: 0, extra: 0, identical: 0 };
        map.set(o.type, entry);
      }
      entry.total++;
      if (o.status === 'missing_in_dev') entry.missing++;
      else if (o.status === 'modified') entry.modified++;
      else if (o.status === 'extra_in_dev') entry.extra++;
      else entry.identical++;
    }
    return Array.from(map.values()).sort((a, b) => b.total - a.total);
  }, [comparison.objects]);

  const activeChunks = useMemo(
    () => (activeObj ? identifyChunks(activeObj.rows) : []),
    [activeObj]
  );

  const rowToChunk = useMemo(() => {
    const map = new Map<number, number>();
    activeChunks.forEach((c) => c.rowIndices.forEach((idx) => map.set(idx, c.id)));
    return map;
  }, [activeChunks]);

  const rowToIndex = useMemo(() => {
    const map = new Map<Row, number>();
    if (activeObj) {
      activeObj.rows.forEach((r, idx) => map.set(r, idx));
    }
    return map;
  }, [activeObj]);

  const displayItems = useMemo(() => {
    if (!activeObj) return [];
    return changesOnly
      ? collapse(activeObj.rows, 3)
      : activeObj.rows.map((row) => ({ type: 'row' as const, row }));
  }, [activeObj, changesOnly]);

  const resetAllDecisions = () => {
    setObjectDecisions({});
    setChunkDecisionsByKey({});
  };

  const handleProdChange = (sql: string, file?: string) => {
    setProdSql(sql);
    if (file !== undefined) setProdFile(file);
    resetAllDecisions();
  };

  const handleDevChange = (sql: string, file?: string) => {
    setDevSql(sql);
    if (file !== undefined) setDevFile(file);
    resetAllDecisions();
  };

  const acceptAllProd = () => {
    const next: Record<string, ObjectDecision> = {};
    for (const o of comparison.objects) {
      if (o.status === 'missing_in_dev' || o.status === 'modified') {
        next[o.key] = 'accept_prod';
      } else if (o.status === 'extra_in_dev') {
        next[o.key] = 'keep_dev';
      }
    }
    setObjectDecisions(next);
    setChunkDecisionsByKey({});
  };

  const setObjectDecision = (key: string, decision: ObjectDecision) => {
    setObjectDecisions((prev) => ({ ...prev, [key]: decision }));
  };

  const setChunkDecision = (key: string, chunkId: number, decision: ChunkDecision) => {
    setObjectDecisions((prev) => {
      if (!prev[key]) return prev;
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
    setChunkDecisionsByKey((prev) => ({
      ...prev,
      [key]: { ...(prev[key] ?? {}), [chunkId]: decision },
    }));
  };

  const syncedScript = useMemo(
    () => generateSyncScript(comparison.objects, objectDecisions, chunkDecisionsByKey),
    [comparison.objects, objectDecisions, chunkDecisionsByKey]
  );

  const activeObjPreviewSql = useMemo(() => {
    if (!activeObj) return '';
    const objDec = objectDecisions[activeObj.key];
    if (objDec === 'accept_prod') return activeObj.prodSql;
    if (objDec === 'keep_dev') return activeObj.devSql;
    const cDecs = chunkDecisionsByKey[activeObj.key];
    if (cDecs && Object.keys(cDecs).length > 0) {
      return buildProdToDevMergedSql(activeObj.rows, cDecs);
    }
    return activeObj.devSql;
  }, [activeObj, objectDecisions, chunkDecisionsByKey]);

  const acceptedCount = useMemo(
    () => Object.values(objectDecisions).filter((d) => d === 'accept_prod').length,
    [objectDecisions]
  );

  const handleCopySync = async () => {
    try {
      await navigator.clipboard.writeText(syncedScript);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="sc-workspace">
      {/* Top Bar */}
      <div className={`sc-top-panel ${hasBoth && !showSources ? 'compact' : ''}`}>
        {hasBoth && !showSources ? (
          <div className="sc-compact-bar">
            <div className="sc-sources-strip">
              <button
                type="button"
                className="sc-source-chip fixed"
                onClick={() => setShowSources(true)}
                title="Change or view Prod SQL"
              >
                <span className="sc-dot fixed" />
                <strong>Prod</strong>
                <span className="sc-file-pill">{prodFile || 'Pasted SQL'}</span>
                <span className="sc-source-stats">{prodCount}</span>
              </button>
              <span className="sc-source-arrow">→</span>
              <button
                type="button"
                className="sc-source-chip target"
                onClick={() => setShowSources(true)}
                title="Change or view DEV/QA SQL"
              >
                <span className="sc-dot target" />
                <strong>DEV/QA</strong>
                <span className="sc-file-pill">{devFile || 'Pasted SQL'}</span>
                <span className="sc-source-stats">{devCount}</span>
              </button>
              <button
                type="button"
                className="btn-sm sc-btn-ghost"
                onClick={() => setShowSources(true)}
              >
                Edit SQL
              </button>
            </div>

            <div className="sc-top-actions">
              <button
                type="button"
                className={`btn-sm ${showOverview ? 'active' : 'sc-btn-ghost'}`}
                onClick={() => setShowOverview((v) => !v)}
              >
                Overview
              </button>
              <button
                type="button"
                className="btn-sm sc-btn-ghost"
                onClick={resetAllDecisions}
                disabled={acceptedCount === 0 && Object.keys(objectDecisions).length === 0 && Object.keys(chunkDecisionsByKey).length === 0}
              >
                Reset
              </button>
              <button
                type="button"
                className="btn-sm sc-btn-accept-all"
                onClick={acceptAllProd}
                disabled={comparison.summary.missingInDev + comparison.summary.modified === 0}
              >
                Accept All Prod
              </button>
              <button
                type="button"
                className="btn-sm sc-btn-primary"
                onClick={() => setShowSyncModal(true)}
              >
                Export SQL{acceptedCount > 0 ? ` (${acceptedCount})` : ''}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="sc-top-header">
              <div className="sc-title-group">
                <h2 className="sc-title">Prod → DEV/QA Schema Compare</h2>
                <p className="sc-subtitle">
                  Prod is the source of truth. Upload or paste both schemas to compare and sync DEV/QA.
                </p>
              </div>
              <div className="sc-top-actions">
                {hasBoth && (
                  <button
                    type="button"
                    className="btn-sm active"
                    onClick={() => setShowSources(false)}
                  >
                    Done
                  </button>
                )}
              </div>
            </div>

            <div className="sc-upload-grid">
              <SchemaUploadSlot
                slotNumber="1"
                title="Prod Schema"
                badgeText="Source of truth"
                badgeVariant="fixed"
                subtitle="Read-only reference"
                fileName={prodFile}
                sql={prodSql}
                objectCount={prodCount}
                editing={editProd}
                onToggleEdit={() => setEditProd((v) => !v)}
                onSqlChange={handleProdChange}
                onClear={() => handleProdChange('', '')}
              />
              <SchemaUploadSlot
                slotNumber="2"
                title="DEV/QA Schema"
                badgeText="Target"
                badgeVariant="target"
                subtitle="Receives accepted Prod changes"
                fileName={devFile}
                sql={devSql}
                objectCount={devCount}
                editing={editDev}
                onToggleEdit={() => setEditDev((v) => !v)}
                onSqlChange={handleDevChange}
                onClear={() => handleDevChange('', '')}
              />
            </div>
          </>
        )}
      </div>

      {/* Comparison Body */}
      {!hasBoth ? (
        <div className="sc-empty-state">
          <div className="sc-empty-card">
            <div className="sc-empty-icon">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                <circle cx="18" cy="18" r="3" />
                <circle cx="6" cy="6" r="3" />
                <path d="M13 6h3a2 2 0 0 1 2 2v7" />
                <line x1="6" y1="9" x2="6" y2="21" />
              </svg>
            </div>
            <h3>Compare &amp; Sync Database Schemas</h3>
            <p>
              Load both <strong>Prod</strong> and <strong>DEV/QA</strong> scripts above to inspect structural diffs and generate a clean sync script.
            </p>

            <div className="sc-readiness-row">
              <div className={`sc-readiness-pill ${prodSql.trim() ? 'ready' : ''}`}>
                <span className="sc-readiness-dot" />
                <span>Prod: {prodSql.trim() ? `${prodCount} objects ready` : 'Waiting for SQL'}</span>
              </div>
              <span className="sc-readiness-arrow">→</span>
              <div className={`sc-readiness-pill ${devSql.trim() ? 'ready' : ''}`}>
                <span className="sc-readiness-dot" />
                <span>DEV/QA: {devSql.trim() ? `${devCount} objects ready` : 'Waiting for SQL'}</span>
              </div>
            </div>

            <div className="sc-steps-row">
              <div className="sc-step-item">
                <span className="sc-step-badge">1</span>
                <span>Upload or paste DDL</span>
              </div>
              <div className="sc-step-item">
                <span className="sc-step-badge">2</span>
                <span>Review side-by-side diff</span>
              </div>
              <div className="sc-step-item">
                <span className="sc-step-badge">3</span>
                <span>Accept &amp; export sync SQL</span>
              </div>
            </div>

            <div className="sc-type-chips">
              {['Tables', 'Views', 'Procedures', 'Functions', 'Triggers', 'Indexes'].map((t) => (
                <span key={t} className="sc-type-chip">{t}</span>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="sc-compare-body">
          {/* Left Object List */}
          <aside className="sc-sidebar">
            <div className="sc-search-wrap">
              <input
                type="text"
                className="sc-search-input"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter objects..."
              />
            </div>

            <div className="sc-filter-tabs" role="tablist" aria-label="Filter by status">
              <button
                type="button"
                className={`sc-ftab ${statusFilter === 'all' ? 'active' : ''}`}
                onClick={() => setStatusFilter('all')}
              >
                <span>All</span>
                <span className="sc-ftab-count">{comparison.summary.total}</span>
              </button>
              <button
                type="button"
                className={`sc-ftab missing ${statusFilter === 'missing_in_dev' ? 'active' : ''}`}
                onClick={() => setStatusFilter('missing_in_dev')}
              >
                <span>Miss</span>
                <span className="sc-ftab-count">{comparison.summary.missingInDev}</span>
              </button>
              <button
                type="button"
                className={`sc-ftab modified ${statusFilter === 'modified' ? 'active' : ''}`}
                onClick={() => setStatusFilter('modified')}
              >
                <span>Mod</span>
                <span className="sc-ftab-count">{comparison.summary.modified}</span>
              </button>
              <button
                type="button"
                className={`sc-ftab extra ${statusFilter === 'extra_in_dev' ? 'active' : ''}`}
                onClick={() => setStatusFilter('extra_in_dev')}
              >
                <span>Extra</span>
                <span className="sc-ftab-count">{comparison.summary.extraInDev}</span>
              </button>
              <button
                type="button"
                className={`sc-ftab identical ${statusFilter === 'identical' ? 'active' : ''}`}
                onClick={() => setStatusFilter('identical')}
              >
                <span>Same</span>
                <span className="sc-ftab-count">{comparison.summary.identical}</span>
              </button>
            </div>

            <div className="sc-object-list">
              {filteredObjects.length === 0 ? (
                <div className="sc-no-results">No matching objects</div>
              ) : (
                filteredObjects.map((o) => {
                  const isActive = activeObj?.key === o.key;
                  const dec = objectDecisions[o.key];
                  const hasChunkDecs =
                    chunkDecisionsByKey[o.key] && Object.keys(chunkDecisionsByKey[o.key]).length > 0;
                  const meta = STATUS_META[o.status];
                  return (
                    <button
                      key={o.key}
                      type="button"
                      className={`sc-object-item ${isActive && !showOverview ? 'active' : ''}`}
                      onClick={() => {
                        setSelectedKey(o.key);
                        setShowOverview(false);
                      }}
                      title={`${o.schema}.${o.name} (${o.type} · ${meta.label})`}
                    >
                      <span className={`sc-dot ${meta.cls}`} aria-hidden="true" />
                      <span className="sc-obj-name">
                        {o.schema}.{o.name}
                      </span>
                      <span className="sc-obj-type">{SHORT_TYPE[o.type] ?? o.type}</span>
                      {dec === 'accept_prod' && (
                        <span className="sc-dec-mark accepted" title="Prod Accepted">✓</span>
                      )}
                      {dec === 'keep_dev' && (
                        <span className="sc-dec-mark kept" title="DEV/QA Kept">DEV</span>
                      )}
                      {!dec && hasChunkDecs && (
                        <span className="sc-dec-mark partial" title="Partial Merge">◐</span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* Right Diff / Visual Pane */}
          <main className="sc-diff-pane">
            {showOverview ? (
              <div className="sc-overview-scroll">
                <div className="sc-overview-header">
                  <div>
                    <h3>Schema Health Overview</h3>
                    <p>Visual breakdown of what differs between Prod and DEV/QA, grouped by database object type.</p>
                  </div>
                  <button type="button" className="btn-sm" onClick={() => setShowOverview(false)}>
                    Back to Inspector
                  </button>
                </div>

                <div className="sc-overview-stats">
                  <div className="sc-ov-card">
                    <span className="sc-ov-num">{comparison.summary.total}</span>
                    <span className="sc-ov-label">Total Objects</span>
                  </div>
                  <div className="sc-ov-card missing" onClick={() => { setStatusFilter('missing_in_dev'); setShowOverview(false); }}>
                    <span className="sc-ov-num">{comparison.summary.missingInDev}</span>
                    <span className="sc-ov-label">Missing in DEV/QA</span>
                  </div>
                  <div className="sc-ov-card modified" onClick={() => { setStatusFilter('modified'); setShowOverview(false); }}>
                    <span className="sc-ov-num">{comparison.summary.modified}</span>
                    <span className="sc-ov-label">Modified</span>
                  </div>
                  <div className="sc-ov-card extra" onClick={() => { setStatusFilter('extra_in_dev'); setShowOverview(false); }}>
                    <span className="sc-ov-num">{comparison.summary.extraInDev}</span>
                    <span className="sc-ov-label">Extra in DEV/QA</span>
                  </div>
                  <div className="sc-ov-card identical" onClick={() => { setStatusFilter('identical'); setShowOverview(false); }}>
                    <span className="sc-ov-num">{comparison.summary.identical}</span>
                    <span className="sc-ov-label">Identical</span>
                  </div>
                </div>

                <div className="sc-type-breakdown">
                  <h4>By Object Type</h4>
                  <div className="sc-type-rows">
                    {typeBreakdown.map((row) => {
                      const guide = TYPE_GUIDE[row.type] ?? TYPE_GUIDE.OTHER;
                      const pct = (n: number) => `${(n / Math.max(1, row.total)) * 100}%`;
                      return (
                        <div key={row.type} className="sc-type-row">
                          <div className="sc-type-row-head">
                            <div>
                              <strong>{guide.title}s</strong>
                              <span className="sc-type-row-desc"> — {guide.what}</span>
                            </div>
                            <span className="sc-type-row-total">{row.total}</span>
                          </div>
                          <div className="sc-stacked-bar" aria-label={`${guide.title} status breakdown`}>
                            {row.missing > 0 && (
                              <div className="sc-bar-seg missing" style={{ width: pct(row.missing) }} title={`${row.missing} Missing in DEV/QA`} />
                            )}
                            {row.modified > 0 && (
                              <div className="sc-bar-seg modified" style={{ width: pct(row.modified) }} title={`${row.modified} Modified`} />
                            )}
                            {row.extra > 0 && (
                              <div className="sc-bar-seg extra" style={{ width: pct(row.extra) }} title={`${row.extra} Extra in DEV/QA`} />
                            )}
                            {row.identical > 0 && (
                              <div className="sc-bar-seg identical" style={{ width: pct(row.identical) }} title={`${row.identical} Identical`} />
                            )}
                          </div>
                          <div className="sc-type-row-legend">
                            {row.missing > 0 && <span className="sc-leg missing">{row.missing} missing</span>}
                            {row.modified > 0 && <span className="sc-leg modified">{row.modified} modified</span>}
                            {row.extra > 0 && <span className="sc-leg extra">{row.extra} extra</span>}
                            {row.identical > 0 && <span className="sc-leg identical">{row.identical} same</span>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : activeObj ? (
              <>
                <div className="sc-diff-toolbar">
                  <div className="sc-diff-obj-info">
                    <strong className="sc-diff-obj-name" title={`[${activeObj.schema}].[${activeObj.name}]`}>
                      {activeObj.schema}.{activeObj.name}
                    </strong>
                    <span className="sc-diff-meta">
                      {activeObj.type} · <span className={`sc-status-text ${STATUS_META[activeObj.status].cls}`}>{STATUS_META[activeObj.status].label}</span>
                      {viewMode !== 'visual' && ` · -${activeObj.stats.removed} / +${activeObj.stats.added}`}
                    </span>
                  </div>

                  <div className="sc-diff-controls">
                    {activeObj.status !== 'identical' && (
                      <div className="sc-seg-group">
                        <button
                          type="button"
                          className={`sc-seg-btn accept ${
                            objectDecisions[activeObj.key] === 'accept_prod' ? 'active' : ''
                          }`}
                          onClick={() => setObjectDecision(activeObj.key, 'accept_prod')}
                        >
                          {activeObj.status === 'extra_in_dev' ? '✓ Drop in DEV' : '✓ Accept Prod'}
                        </button>
                        <button
                          type="button"
                          className={`sc-seg-btn ${
                            objectDecisions[activeObj.key] === 'keep_dev' ? 'active' : ''
                          }`}
                          onClick={() => setObjectDecision(activeObj.key, 'keep_dev')}
                        >
                          Keep DEV
                        </button>
                      </div>
                    )}
                    <div className="sc-seg-group" role="group" aria-label="View mode">
                      <button
                        type="button"
                        className={`sc-seg-btn icon-only ${viewMode === 'visual' ? 'active' : ''}`}
                        onClick={() => setViewMode('visual')}
                        title="Visual view (Plain-English & diagram)"
                        aria-label="Visual view"
                      >
                        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="2" y="2" width="5" height="5" rx="1" />
                          <rect x="9" y="2" width="5" height="5" rx="1" />
                          <rect x="2" y="9" width="12" height="5" rx="1" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className={`sc-seg-btn icon-only ${viewMode === 'split' ? 'active' : ''}`}
                        onClick={() => setViewMode('split')}
                        title="Split SQL diff (Side-by-side)"
                        aria-label="Split SQL diff"
                      >
                        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="2" y="2" width="12" height="12" rx="1.5" />
                          <line x1="8" y1="2" x2="8" y2="14" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className={`sc-seg-btn icon-only ${viewMode === 'unified' ? 'active' : ''}`}
                        onClick={() => setViewMode('unified')}
                        title="Unified SQL diff (Single column)"
                        aria-label="Unified SQL diff"
                      >
                        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="2" y="2" width="12" height="12" rx="1.5" />
                          <line x1="4.5" y1="5.5" x2="11.5" y2="5.5" />
                          <line x1="4.5" y1="8" x2="11.5" y2="8" />
                          <line x1="4.5" y1="10.5" x2="9" y2="10.5" />
                        </svg>
                      </button>
                    </div>
                    {viewMode !== 'visual' && (
                      <div className="sc-seg-group">
                        <button
                          type="button"
                          className={`sc-seg-btn ${changesOnly ? 'active' : ''}`}
                          onClick={() => setChangesOnly((c) => !c)}
                          title="Toggle Changes Only / Full File"
                        >
                          {changesOnly ? 'Changes' : 'Full'}
                        </button>
                        <button
                          type="button"
                          className={`sc-seg-btn ${ignoreWs ? 'active' : ''}`}
                          onClick={() => setIgnoreWs((w) => !w)}
                          title="Ignore whitespace differences"
                        >
                          Ignore WS
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {viewMode === 'visual' && activeExplanation ? (
                  <div className="sc-visual-scroll">
                    <div className="sc-visual-card">
                      <div className="sc-visual-card-head">
                        <div>
                          <div className="sc-visual-kicker">What is a {activeExplanation.typeTitle}?</div>
                          <p className="sc-visual-what">{activeExplanation.whatIsIt}</p>
                        </div>
                        <span className={`sc-priority-badge ${activeExplanation.priority}`}>
                          {activeExplanation.priorityLabel}
                        </span>
                      </div>

                      <div className="sc-visual-guidance">
                        <strong>{activeExplanation.whyHeadline}</strong>
                        <p>{activeExplanation.doINeedIt}</p>
                      </div>

                      <div className="sc-visual-env-row">
                        <div className="sc-env-box fixed">
                          <div className="sc-env-title">
                            <span className="sc-dot fixed" /> Prod (Source of truth)
                          </div>
                          <div className="sc-env-stat">
                            {activeExplanation.prodLines > 0
                              ? `Present (${activeExplanation.prodLines} lines)`
                              : 'Not in Prod'}
                          </div>
                        </div>
                        <div className="sc-env-arrow">→</div>
                        <div className="sc-env-box target">
                          <div className="sc-env-title">
                            <span className="sc-dot target" /> DEV/QA (Target)
                          </div>
                          <div className="sc-env-stat">
                            {activeExplanation.devLines > 0
                              ? `Present (${activeExplanation.devLines} lines)`
                              : 'Missing in DEV/QA'}
                          </div>
                        </div>
                      </div>

                      {activeExplanation.indexInfo && (
                        <div className="sc-visual-section">
                          <div className="sc-visual-sec-title">How this Index works</div>
                          <div className="sc-index-diagram">
                            <div className="sc-diag-node">
                              <span className="sc-diag-lbl">Table</span>
                              <strong>{activeExplanation.indexInfo.tableName}</strong>
                            </div>
                            <span className="sc-env-arrow">→</span>
                            <div className="sc-diag-node">
                              <span className="sc-diag-lbl">
                                {activeExplanation.indexInfo.isUnique ? 'Unique ' : ''}
                                {activeExplanation.indexInfo.indexKind} columns
                              </span>
                              <div className="sc-chip-list">
                                {activeExplanation.indexInfo.columns.map((col) => (
                                  <span key={col} className="sc-struct-chip">{col}</span>
                                ))}
                              </div>
                            </div>
                          </div>
                        </div>
                      )}

                      {activeExplanation.tableColumns && activeExplanation.tableColumns.length > 0 && (
                        <div className="sc-visual-section">
                          <div className="sc-visual-sec-title">
                            Columns ({activeExplanation.tableColumns.length})
                          </div>
                          <div className="sc-col-grid">
                            {activeExplanation.tableColumns.map((col) => (
                              <div key={col.name} className={`sc-col-row ${col.state}`}>
                                <span className="sc-col-name">{col.name}</span>
                                <span className="sc-col-type">{col.prodType ?? col.devType}</span>
                                <span className="sc-col-state">
                                  {col.state === 'missing_in_dev'
                                    ? 'Missing in DEV'
                                    : col.state === 'extra_in_dev'
                                      ? 'Only in DEV'
                                      : col.state === 'changed'
                                        ? `Prod: ${col.prodType} vs DEV: ${col.devType}`
                                        : 'In both'}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {activeExplanation.params && activeExplanation.params.length > 0 && (
                        <div className="sc-visual-section">
                          <div className="sc-visual-sec-title">
                            Inputs / Parameters ({activeExplanation.params.length})
                          </div>
                          <div className="sc-chip-list">
                            {activeExplanation.params.map((p) => (
                              <span key={p.name} className="sc-struct-chip">
                                <strong>{p.name}</strong> <span className="sc-chip-sub">{p.type}</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      {activeExplanation.tablesUsed && activeExplanation.tablesUsed.length > 0 && (
                        <div className="sc-visual-section">
                          <div className="sc-visual-sec-title">
                            Tables Referenced ({activeExplanation.tablesUsed.length})
                          </div>
                          <div className="sc-chip-list">
                            {activeExplanation.tablesUsed.map((t) => (
                              <span key={t} className="sc-struct-chip">{t}</span>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="sc-visual-footer-link">
                        <button
                          type="button"
                          className="btn-sm sc-btn-ghost"
                          onClick={() => setViewMode('split')}
                        >
                          Inspect raw SQL diff →
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="sc-side-headers">
                      <div className="sc-side-label fixed">
                        <span className="sc-dot fixed" /> Prod (Source of truth)
                      </div>
                      {split && (
                        <div className="sc-side-label target">
                          <span className="sc-dot target" /> DEV/QA (Target)
                        </div>
                      )}
                    </div>

                    <div className="sc-diff-scroll">
                  <table className={`diff-table ${split ? 'split' : 'unified'}`}>
                    <tbody>
                      {displayItems.map((it, idx) => {
                        if (it.type === 'gap') {
                          return (
                            <tr key={`gap-${idx}`} className="diff-gap">
                              <td colSpan={split ? 4 : 3}>
                                ⋯ {it.count} unchanged line{it.count === 1 ? '' : 's'} ⋯
                              </td>
                            </tr>
                          );
                        }

                        const r: Row = it.row;
                        const rowIdx = rowToIndex.get(r) ?? -1;
                        const chunkId = rowToChunk.get(rowIdx);
                        const isChunkStart =
                          chunkId !== undefined &&
                          activeChunks[chunkId]?.rowIndices[0] === rowIdx;
                        const chunkDecision =
                          chunkId !== undefined
                            ? chunkDecisionsByKey[activeObj.key]?.[chunkId]
                            : undefined;

                        return (
                          <Fragment key={`row-wrap-${idx}`}>
                            {isChunkStart && activeObj.status === 'modified' && (
                              <tr key={`chunk-${chunkId}`} className="sc-chunk-bar">
                                <td colSpan={split ? 4 : 3}>
                                  <div className="sc-chunk-actions">
                                    <span>Change #{chunkId + 1}</span>
                                    <button
                                      type="button"
                                      className={`btn-xs sc-btn-accept ${
                                        chunkDecision === 'accept_prod' ? 'active' : ''
                                      }`}
                                      onClick={() =>
                                        setChunkDecision(activeObj.key, chunkId, 'accept_prod')
                                      }
                                    >
                                      ✓ Accept Prod
                                    </button>
                                    <button
                                      type="button"
                                      className={`btn-xs ${
                                        chunkDecision === 'keep_dev' ? 'active' : ''
                                      }`}
                                      onClick={() =>
                                        setChunkDecision(activeObj.key, chunkId, 'keep_dev')
                                      }
                                    >
                                      Keep DEV/QA
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            )}
                            {split ? (
                              <tr key={`row-${idx}`} className="diff-row">
                                <td className={`diff-ln ${r.lt}`}>{r.ln ?? ''}</td>
                                <td className={`diff-code ${r.lt}`}>
                                  <CellContent text={r.l} words={r.lw} />
                                </td>
                                <td className={`diff-ln ${r.rt}`}>{r.rn ?? ''}</td>
                                <td className={`diff-code ${r.rt}`}>
                                  <CellContent text={r.r} words={r.rw} />
                                </td>
                              </tr>
                            ) : (
                              <>
                                {r.lt === 'del' && (
                                  <tr key={`u-l-${idx}`} className="diff-row">
                                    <td className="diff-ln del">{r.ln ?? ''}</td>
                                    <td className="diff-sign del">-</td>
                                    <td className="diff-code del">
                                      <CellContent text={r.l} words={r.lw} />
                                    </td>
                                  </tr>
                                )}
                                {r.rt === 'add' && (
                                  <tr key={`u-r-${idx}`} className="diff-row">
                                    <td className="diff-ln add">{r.rn ?? ''}</td>
                                    <td className="diff-sign add">+</td>
                                    <td className="diff-code add">
                                      <CellContent text={r.r} words={r.rw} />
                                    </td>
                                  </tr>
                                )}
                                {r.lt === 'ctx' && r.rt === 'ctx' && (
                                  <tr key={`u-c-${idx}`} className="diff-row">
                                    <td className="diff-ln ctx">{r.ln ?? ''}</td>
                                    <td className="diff-sign ctx"> </td>
                                    <td className="diff-code ctx">{r.l}</td>
                                  </tr>
                                )}
                              </>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                  </>
                )}

                <div className="sc-object-preview-bar">
                  <span className="sc-preview-label">DEV/QA Output:</span>
                  <span className="sc-preview-value">
                    {objectDecisions[activeObj.key] === 'accept_prod'
                      ? activeObj.status === 'extra_in_dev'
                        ? 'Will drop from DEV/QA to match Prod'
                        : 'Using Prod definition'
                      : objectDecisions[activeObj.key] === 'keep_dev'
                        ? 'Keeping current DEV/QA definition'
                        : activeObjPreviewSql
                          ? `${activeObjPreviewSql.split('\n').length} lines (current DEV/QA)`
                          : 'Not in DEV/QA yet'}
                  </span>
                </div>
              </>
            ) : (
              <div className="sc-no-results">Select an object from the left to inspect diff</div>
            )}
          </main>
        </div>
      )}

      {/* Synced SQL Export Modal */}
      {showSyncModal && (
        <div className="modal-backdrop" onClick={() => setShowSyncModal(false)}>
          <div className="modal-card sc-export-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Synced DEV/QA SQL (Prod Fixed → DEV/QA)</h3>
              <button type="button" className="btn-sm" onClick={() => setShowSyncModal(false)}>
                Close
              </button>
            </div>
            <p className="sc-modal-note">
              Prod Schema remains fixed. This script updates DEV/QA with all accepted Prod objects and chunks.
            </p>
            <textarea
              className="sc-export-sql"
              readOnly
              value={syncedScript || '-- No SQL output'}
              spellCheck={false}
            />
            <div className="modal-actions">
              <button type="button" className="btn-sm" onClick={handleCopySync}>
                {copied ? 'Copied!' : 'Copy SQL'}
              </button>
              <button
                type="button"
                className="btn-sm sc-btn-primary"
                onClick={() => downloadSql('dev_qa_synced_from_prod.sql', syncedScript)}
              >
                Download .sql
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
