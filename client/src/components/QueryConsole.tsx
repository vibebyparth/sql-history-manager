import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { api } from '../api';
import type {
  QueryExecutionResult,
  QueryResultSet,
  SchemaColumnInfo,
  SchemaObjectInfo,
  SchemaProcedureInfo,
} from '../types';
import {
  buildSqlFromState,
  FILTER_OPERATORS,
  parseSqlToState,
  type FilterOperator,
  type QueryBuilderState,
  type QueryFilterRule,
  type QuerySortRule,
} from '../sqlBuilder';
import SlidingNumber from './ui/SlidingNumber';
import BorderBeam from './ui/BorderBeam';
import {
  buildExcelXml,
  buildInsertStatements,
  buildMarkdownTable,
  buildSqlInList,
  formatCellText,
  tryPrettyFormat,
} from '../queryGridUtils';
import {
  analyzeSqlError,
  analyzeSqlSyntax,
  getAutocompleteItems,
  type AutocompleteItem,
} from '../sqlSuggestions';
import { convertNaturalLanguageToSql } from '../nlToSql';
import DataHistorySidebar, { type DataBatchGroup } from './DataHistorySidebar';
import DataHistoryView from './DataHistoryView';

interface Props {
  currentDb: string;
  sidebarOpen?: boolean;
  fullScreen?: boolean;
  onToggleFullScreen?: () => void;
  onClose?: () => void;
  onDataOrDdlChange?: () => void;
  resetTick?: number;
}

interface QueryHistoryItem {
  id: number;
  sql: string;
  db: string;
  at: string;
  durationMs: number;
  rows: number;
}

const DRAFT_KEY = 'sql_chronicle_query_draft';
const HISTORY_KEY = 'sql_chronicle_query_history';

const SNIPPETS: { label: string; sql: string }[] = [
  {
    label: 'List User Tables',
    sql: `SELECT\n  s.name AS SchemaName,\n  t.name AS TableName,\n  t.create_date AS CreatedAt,\n  t.modify_date AS ModifiedAt\nFROM sys.tables t\nJOIN sys.schemas s ON s.schema_id = t.schema_id\nORDER BY s.name, t.name;`,
  },
  {
    label: 'Table Row Counts',
    sql: `SELECT\n  s.name AS SchemaName,\n  t.name AS TableName,\n  SUM(p.rows) AS [RowCount]\nFROM sys.tables t\nJOIN sys.schemas s ON s.schema_id = t.schema_id\nJOIN sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0, 1)\nGROUP BY s.name, t.name\nORDER BY [RowCount] DESC, s.name, t.name;`,
  },
  {
    label: 'Recent DDL Audit',
    sql: `SELECT TOP 50 *\nFROM [audit].[DdlHistory]\nORDER BY [HistoryId] DESC;`,
  },
  {
    label: 'Views & Routines',
    sql: `SELECT\n  ROUTINE_SCHEMA AS SchemaName,\n  ROUTINE_NAME AS ObjectName,\n  ROUTINE_TYPE AS ObjectType,\n  LAST_ALTERED AS LastAltered\nFROM INFORMATION_SCHEMA.ROUTINES\nORDER BY ROUTINE_TYPE, ROUTINE_SCHEMA, ROUTINE_NAME;`,
  },
];

const EMPTY_BUILDER: QueryBuilderState = {
  schema: 'dbo',
  table: '',
  distinct: false,
  top: 100,
  columns: [],
  search: '',
  filters: [],
  sorts: [],
};

function formatCellValue(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  const s = typeof val === 'object' ? JSON.stringify(val) : String(val);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function makeUid(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export default function QueryConsole({
  currentDb,
  sidebarOpen = true,
  fullScreen = false,
  onToggleFullScreen,
  onClose,
  onDataOrDdlChange,
  resetTick = 0,
}: Props) {
  const [sql, setSql] = useState<string>(
    () => localStorage.getItem(DRAFT_KEY) || SNIPPETS[2].sql
  );
  const [builder, setBuilder] = useState<QueryBuilderState>(() => {
    const initial = localStorage.getItem(DRAFT_KEY) || SNIPPETS[2].sql;
    const parsed = parseSqlToState(initial);
    return parsed.supported && parsed.state ? parsed.state : EMPTY_BUILDER;
  });
  const [syncStatus, setSyncStatus] = useState<'synced' | 'custom'>(() => {
    const initial = localStorage.getItem(DRAFT_KEY) || SNIPPETS[2].sql;
    return parseSqlToState(initial).supported ? 'synced' : 'custom';
  });

  const [schemaObjects, setSchemaObjects] = useState<SchemaObjectInfo[]>([]);
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [schemaError, setSchemaError] = useState('');
  const [procedures, setProcedures] = useState<SchemaProcedureInfo[]>([]);
  const [showSpRunner, setShowSpRunner] = useState(false);
  const [spSearch, setSpSearch] = useState('');
  const [selectedSp, setSelectedSp] = useState<SchemaProcedureInfo | null>(null);
  const [spParamValues, setSpParamValues] = useState<Record<string, string>>({});
  const [assistTab, setAssistTab] = useState<'filters' | 'english' | 'off'>('filters');
  const [showTablePicker, setShowTablePicker] = useState(false);
  const [tableSearch, setTableSearch] = useState('');
  const [tableTypeFilter, setTableTypeFilter] = useState<'ALL' | 'TABLE' | 'VIEW'>('ALL');
  const [historySearch, setHistorySearch] = useState('');
  const [expandedHistoryTables, setExpandedHistoryTables] = useState<Record<string, boolean>>({});
  const [explorerTab, setExplorerTab] = useState<'queries' | 'data'>('queries');
  const [dataBatches, setDataBatches] = useState<DataBatchGroup[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [selectedBatchFallback, setSelectedBatchFallback] = useState<DataBatchGroup | null>(null);
  const [dataHistoryTick, setDataHistoryTick] = useState(0);
  const [editingCell, setEditingCell] = useState<{
    schema: string;
    table: string;
    col: string;
    row: Record<string, unknown>;
    draft: string;
    isNull: boolean;
  } | null>(null);
  const [deletingRow, setDeletingRow] = useState<{
    schema: string;
    table: string;
    row: Record<string, unknown>;
  } | null>(null);
  const [insertingRow, setInsertingRow] = useState<{
    schema: string;
    table: string;
    columns: SchemaColumnInfo[];
    values: Record<string, string>;
    nulls: Record<string, boolean>;
    included: Record<string, boolean>;
  } | null>(null);
  const [mutatingRow, setMutatingRow] = useState(false);
  const [showColPicker, setShowColPicker] = useState(false);
  const [autoRun, setAutoRun] = useState(false);

  const [maxRows, setMaxRows] = useState<number>(500);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<QueryExecutionResult | null>(null);
  const [activeTab, setActiveTab] = useState<number>(0);
  const [rowFilter, setRowFilter] = useState('');
  const [gridSort, setGridSort] = useState<{ col: string; dir: 'ASC' | 'DESC' } | null>(null);
  const [columnOrder, setColumnOrder] = useState<string[] | null>(null);
  const [colWidths, setColWidths] = useState<Record<string, number>>({});
  const [pinnedCols, setPinnedCols] = useState<string[]>([]);
  const [hiddenCols, setHiddenCols] = useState<string[]>([]);
  const [wrapCells, setWrapCells] = useState(false);
  const [selectedRow, setSelectedRow] = useState<{
    index: number;
    row: Record<string, unknown>;
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<
    | { kind: 'header'; x: number; y: number; col: string }
    | { kind: 'cell'; x: number; y: number; col: string; value: unknown; row: Record<string, unknown> }
    | null
  >(null);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const [nlPrompt, setNlPrompt] = useState('');
  const [nlError, setNlError] = useState('');
  const [acState, setAcState] = useState<{
    prefix: string;
    items: AutocompleteItem[];
    index: number;
    top: number;
    left: number;
  } | null>(null);
  const [dragState, setDragState] = useState<{
    col: string;
    type?: string;
    startX: number;
    x: number;
    y: number;
    active: boolean;
  } | null>(null);
  const draggedCol = dragState?.active ? dragState.col : null;
  const thRefs = useRef<Record<string, HTMLTableCellElement | null>>({});
  const orderedColsRef = useRef<typeof orderedColumns>([]);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const [selectionLines, setSelectionLines] = useState<{ start: number; end: number } | null>(null);
  const anchorLineRef = useRef<number | null>(null);
  const [copiedSql, setCopiedSql] = useState(false);
  const [copiedData, setCopiedData] = useState(false);
  const [inspectedCell, setInspectedCell] = useState<{ col: string; value: string } | null>(null);
  const [history, setHistory] = useState<QueryHistoryItem[]>(() => {
    try {
      const raw = localStorage.getItem(HISTORY_KEY);
      return raw ? (JSON.parse(raw) as QueryHistoryItem[]) : [];
    } catch {
      return [];
    }
  });

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const autoRunTimerRef = useRef<number | null>(null);
  const tablePickerRef = useRef<HTMLDivElement | null>(null);
  const tableSearchInputRef = useRef<HTMLInputElement | null>(null);
  const colPickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!resetTick) return;
    setHistory([]);
    setResult(null);
    setDataHistoryTick((t) => t + 1);
  }, [resetTick]);

  useEffect(() => {
    if (!showColPicker) return;
    const onDocMouseDown = (e: MouseEvent) => {
      if (colPickerRef.current && !colPickerRef.current.contains(e.target as Node)) {
        setShowColPicker(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowColPicker(false);
    };
    document.addEventListener('mousedown', onDocMouseDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [showColPicker]);

  useEffect(() => {
    if (!showTablePicker) return;
    requestAnimationFrame(() => tableSearchInputRef.current?.focus());
    const onDocMouseDown = (e: MouseEvent) => {
      if (tablePickerRef.current && !tablePickerRef.current.contains(e.target as Node)) {
        setShowTablePicker(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowTablePicker(false);
    };
    document.addEventListener('mousedown', onDocMouseDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [showTablePicker]);

  // Load schema tables/views & columns for current database (with fallback to /api/query/execute)
  const loadSchema = async () => {
    setSchemaLoading(true);
    setSchemaError('');
    try {
      let objs: SchemaObjectInfo[] = [];
      try {
        objs = await api.querySchema();
      } catch {
        // Fallback via executeQuery in case backend hasn't been restarted for /api/query/schema
        const res = await api.executeQuery(
          `SELECT
            s.name AS SchemaName,
            o.name AS ObjectName,
            CASE WHEN o.type = 'U' THEN 'TABLE' ELSE 'VIEW' END AS ObjectType,
            c.name AS ColumnName,
            t.name AS DataType,
            c.is_nullable AS IsNullable
          FROM sys.objects o
          JOIN sys.schemas s ON s.schema_id = o.schema_id
          JOIN sys.columns c ON c.object_id = o.object_id
          JOIN sys.types t ON t.user_type_id = c.user_type_id
          WHERE o.type IN ('U', 'V') AND o.is_ms_shipped = 0
          ORDER BY s.name, o.name, c.column_id`,
          2000
        );
        const rows = res.resultSets[0]?.rows ?? [];
        const map = new Map<string, SchemaObjectInfo>();
        for (const r of rows) {
          const schema = String(r.SchemaName ?? 'dbo');
          const name = String(r.ObjectName ?? '');
          const type = r.ObjectType === 'VIEW' ? 'VIEW' : 'TABLE';
          const key = `${schema}.${name}`;
          let entry = map.get(key);
          if (!entry) {
            entry = { schema, name, type, columns: [] };
            map.set(key, entry);
          }
          if (r.ColumnName) {
            entry.columns.push({
              name: String(r.ColumnName),
              dataType: String(r.DataType ?? 'unknown'),
              isNullable: Boolean(r.IsNullable),
            });
          }
        }
        objs = Array.from(map.values());
      }
      setSchemaObjects(objs);
      if (!builder.table && objs.length > 0 && !sql.trim()) {
        const first = objs[0];
        const nextState: QueryBuilderState = {
          ...EMPTY_BUILDER,
          schema: first.schema,
          table: first.name,
        };
        setBuilder(nextState);
        setSyncStatus('synced');
        setSql(buildSqlFromState(nextState, first.columns));
      }
    } catch (err) {
      setSchemaObjects([]);
      setSchemaError(err instanceof Error ? err.message : 'Failed to load tables');
    } finally {
      setSchemaLoading(false);
    }
  };

  const loadProcedures = async () => {
    try {
      let procs: SchemaProcedureInfo[] = [];
      try {
        procs = await api.queryProcedures();
      } catch {
        const res = await api.executeQuery(
          `SELECT
            s.name AS SchemaName,
            o.name AS ProcName,
            p.name AS ParamName,
            t.name AS DataType,
            p.is_output AS IsOutput,
            p.has_default_value AS HasDefault
          FROM sys.objects o
          JOIN sys.schemas s ON s.schema_id = o.schema_id
          LEFT JOIN sys.parameters p ON p.object_id = o.object_id AND p.parameter_id > 0
          LEFT JOIN sys.types t ON t.user_type_id = p.user_type_id
          WHERE o.type = 'P' AND o.is_ms_shipped = 0
          ORDER BY s.name, o.name, p.parameter_id`,
          2000
        );
        const rows = res.resultSets[0]?.rows ?? [];
        const map = new Map<string, SchemaProcedureInfo>();
        for (const r of rows) {
          const schema = String(r.SchemaName ?? 'dbo');
          const name = String(r.ProcName ?? '');
          const key = `${schema}.${name}`;
          let entry = map.get(key);
          if (!entry) {
            entry = { schema, name, params: [] };
            map.set(key, entry);
          }
          if (r.ParamName) {
            entry.params.push({
              name: String(r.ParamName),
              dataType: String(r.DataType ?? 'nvarchar'),
              isOutput: Boolean(r.IsOutput),
              hasDefault: Boolean(r.HasDefault),
            });
          }
        }
        procs = Array.from(map.values());
      }
      setProcedures(procs);
    } catch {
      setProcedures([]);
    }
  };

  useEffect(() => {
    setResult(null);
    setError('');
    setInspectedCell(null);
    setSelectedSp(null);
    setSpParamValues({});
    loadSchema();
    loadProcedures();
  }, [currentDb]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      localStorage.setItem(DRAFT_KEY, sql);
    }, 300);
    return () => window.clearTimeout(t);
  }, [sql]);

  const currentTableObj = useMemo(
    () =>
      schemaObjects.find(
        (o) =>
          o.schema.toLowerCase() === (builder.schema || 'dbo').toLowerCase() &&
          o.name.toLowerCase() === builder.table.toLowerCase()
      ) || null,
    [schemaObjects, builder.schema, builder.table]
  );

  const activeResultSet: QueryResultSet | null =
    result && activeTab >= 0 && activeTab < result.resultSets.length
      ? result.resultSets[activeTab]
      : null;

  const availableColumns: SchemaColumnInfo[] = useMemo(() => {
    const base = currentTableObj?.columns ?? [];
    const seen = new Set(base.map((c) => c.name.toLowerCase()));
    const extra: SchemaColumnInfo[] = [];

    // Fallback to result set columns if schema metadata isn't loaded or table is a view/synonym
    if (activeResultSet) {
      for (const rc of activeResultSet.columns) {
        if (rc.name && !seen.has(rc.name.toLowerCase())) {
          seen.add(rc.name.toLowerCase());
          extra.push({ name: rc.name, dataType: rc.type || 'unknown', isNullable: true });
        }
      }
    }

    for (const col of [
      ...builder.columns,
      ...builder.filters.map((f) => f.column),
      ...builder.sorts.map((s) => s.column),
    ]) {
      if (col && !seen.has(col.toLowerCase())) {
        seen.add(col.toLowerCase());
        extra.push({ name: col, dataType: 'unknown', isNullable: true });
      }
    }
    return [...base, ...extra];
  }, [currentTableObj, activeResultSet, builder.columns, builder.filters, builder.sorts]);

  const scheduleAutoRun = (sqlToRun: string) => {
    if (!autoRun || !sqlToRun.trim()) return;
    if (autoRunTimerRef.current) window.clearTimeout(autoRunTimerRef.current);
    autoRunTimerRef.current = window.setTimeout(() => {
      runQueryText(sqlToRun);
    }, 450);
  };

  /** Visual Builder -> SQL Editor (never nest setState inside another setState updater) */
  const applyBuilderChange = (
    updater: (prev: QueryBuilderState) => QueryBuilderState,
    overrideCols?: SchemaColumnInfo[]
  ) => {
    const next = updater(builder);
    setBuilder(next);
    const cols = overrideCols ?? availableColumns;
    const generated = buildSqlFromState(next, cols);
    if (generated) {
      setSql(generated);
      setSyncStatus('synced');
      scheduleAutoRun(generated);
    }
  };

  /** SQL Editor -> Visual Builder */
  const syncFromSql = (nextSql: string) => {
    setSql(nextSql);
    const parsed = parseSqlToState(nextSql);
    if (parsed.supported && parsed.state) {
      setBuilder(parsed.state);
      setSyncStatus('synced');
    } else {
      setSyncStatus('custom');
    }
  };

  const lineCount = useMemo(() => Math.max(1, sql.split('\n').length), [sql]);

  const syncScroll = () => {
    if (textareaRef.current && gutterRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  const getLineBounds = (text: string) => {
    const lines = text.split('\n');
    const bounds: { start: number; end: number }[] = [];
    let pos = 0;
    for (let i = 0; i < lines.length; i++) {
      const start = pos;
      const end = pos + lines[i].length;
      bounds.push({ start, end });
      pos = end + 1;
    }
    return bounds;
  };

  const updateSelectionState = () => {
    const el = textareaRef.current;
    if (!el) return;
    const hasSel = el.selectionStart !== el.selectionEnd;
    setHasSelection(hasSel);
    if (!hasSel) {
      setSelectionLines(null);
      return;
    }
    const startLine = el.value.slice(0, el.selectionStart).split('\n').length - 1;
    const endOffset = el.selectionEnd > el.selectionStart && el.value[el.selectionEnd - 1] === '\n'
      ? el.selectionEnd - 1
      : el.selectionEnd;
    const endLine = el.value.slice(0, endOffset).split('\n').length - 1;
    setSelectionLines({ start: startLine, end: endLine });
  };

  const selectLineRange = (fromLine: number, toLine: number) => {
    const el = textareaRef.current;
    if (!el) return;
    const bounds = getLineBounds(el.value);
    if (!bounds.length) return;
    const lo = Math.max(0, Math.min(fromLine, toLine));
    const hi = Math.min(bounds.length - 1, Math.max(fromLine, toLine));
    el.focus();
    el.setSelectionRange(bounds[lo].start, bounds[hi].end);
    setHasSelection(bounds[lo].start !== bounds[hi].end);
    setSelectionLines({ start: lo, end: hi });
  };

  const selectStatementBlock = (lineIdx: number) => {
    const lines = sql.split('\n');
    if (lineIdx < 0 || lineIdx >= lines.length) return;
    const isBoundary = (l: string) => l.trim() === '' || /^\s*GO\s*$/i.test(l);
    let lo = lineIdx;
    let hi = lineIdx;
    while (lo > 0 && !isBoundary(lines[lo - 1]) && !lines[lo - 1].trimEnd().endsWith(';')) {
      lo--;
    }
    while (hi < lines.length - 1 && !isBoundary(lines[hi + 1]) && !lines[hi].trimEnd().endsWith(';')) {
      hi++;
    }
    anchorLineRef.current = lo;
    selectLineRange(lo, hi);
  };

  const clearSelection = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.selectionEnd, el.selectionEnd);
    setHasSelection(false);
    setSelectionLines(null);
  };

  const getExecutableSql = (): string => {
    const el = textareaRef.current;
    if (el && el.selectionStart !== el.selectionEnd) {
      const selected = el.value.slice(el.selectionStart, el.selectionEnd).trim();
      if (selected) return selected;
    }
    return sql.trim();
  };

  const runQueryText = async (queryText: string) => {
    if (!queryText || running) return;

    // Also sync visual builder from executed SQL so executed queries always reflect in filters
    const parsed = parseSqlToState(queryText);
    if (parsed.supported && parsed.state) {
      setBuilder(parsed.state);
      setSyncStatus('synced');
    } else {
      setSyncStatus('custom');
    }

    setRunning(true);
    setShowColPicker(false);
    setShowTablePicker(false);
    setError('');
    setRowFilter('');
    setGridSort(null);
    setColumnOrder(null);
    setColWidths({});
    setPinnedCols([]);
    setHiddenCols([]);
    setSelectedRow(null);
    setInspectedCell(null);

    try {
      const res = await api.executeQuery(queryText, maxRows);
      setResult(res);
      setActiveTab(res.resultSets.length > 0 ? 0 : -1);

      const totalRows = res.resultSets.reduce((acc, rs) => acc + rs.rowCount, 0);
      const item: QueryHistoryItem = {
        id: Date.now(),
        sql: queryText,
        db: res.database,
        at: new Date().toLocaleTimeString(),
        durationMs: res.durationMs,
        rows: res.resultSets.length > 0 ? totalRows : res.totalRowsAffected,
      };
      setHistory((prev) => {
        const next = [
          item,
          ...prev.filter(
            (h) => !(h.sql === queryText && h.db.toLowerCase() === res.database.toLowerCase())
          ),
        ].slice(0, 60);
        queueMicrotask(() => localStorage.setItem(HISTORY_KEY, JSON.stringify(next)));
        return next;
      });

      if (res.totalRowsAffected > 0 || /\b(UPDATE|DELETE)\b/i.test(queryText)) {
        setDataHistoryTick((t) => t + 1);
      }
      if (
        res.totalRowsAffected > 0 ||
        /\b(UPDATE|DELETE|INSERT|CREATE|ALTER|DROP|EXEC)\b/i.test(queryText)
      ) {
        onDataOrDdlChange?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Query execution failed');
      setResult(null);
    } finally {
      setRunning(false);
    }
  };

  const runQuery = () => runQueryText(getExecutableSql());

  const diagnostics = useMemo(
    () => analyzeSqlSyntax(sql, schemaObjects, availableColumns),
    [sql, schemaObjects, availableColumns]
  );

  const errorHint = useMemo(
    () => (error ? analyzeSqlError(error, schemaObjects, availableColumns) : null),
    [error, schemaObjects, availableColumns]
  );

  const triggerAutocomplete = (text: string, cursorPos: number, force = false) => {
    const before = text.slice(0, cursorPos);
    const { prefix, items } = getAutocompleteItems(before, schemaObjects, availableColumns);
    const cleanLen = prefix.replace(/^\[/, '').length;
    if ((force || cleanLen >= 2) && items.length > 0) {
      const linesBefore = before.split('\n');
      const lineIdx = linesBefore.length - 1;
      const colIdx = linesBefore[lineIdx].length;
      const el = textareaRef.current;
      const scrollTop = el?.scrollTop ?? 0;
      const scrollLeft = el?.scrollLeft ?? 0;
      const editorH = el?.clientHeight ?? 155;
      const top = Math.max(30, Math.min(editorH - 4, 12 + (lineIdx + 1) * 19.4 - scrollTop + 4));
      const left = Math.max(54, Math.min(440, 60 + colIdx * 7.5 - scrollLeft));
      setAcState({ prefix, items, index: 0, top, left });
    } else {
      setAcState(null);
    }
  };

  const applyAutocompleteItem = (item: AutocompleteItem) => {
    const el = textareaRef.current;
    if (!el || !acState) return;
    const pos = el.selectionStart ?? sql.length;
    const start = pos - acState.prefix.length;
    const hasCustomOffset = item.cursorOffset !== undefined;
    const next = hasCustomOffset
      ? sql.slice(0, start) + item.insertText + sql.slice(pos)
      : sql.slice(0, start) + item.insertText + ' ' + sql.slice(pos);
    const nextPos = hasCustomOffset
      ? start + item.cursorOffset!
      : start + item.insertText.length + 1;
    setAcState(null);
    syncFromSql(next);
    requestAnimationFrame(() => {
      el.focus();
      el.selectionStart = el.selectionEnd = nextPos;
    });
  };

  const handleConvertNl = (andRun = false) => {
    if (!nlPrompt.trim()) return;
    const res = convertNaturalLanguageToSql(
      nlPrompt,
      schemaObjects,
      builder.table ? { schema: builder.schema || 'dbo', name: builder.table } : undefined
    );
    if (!res) {
      setNlError('Could not detect a table name. Mention a table like "from Customers".');
      return;
    }
    setNlError('');
    syncFromSql(res.sql);
    showToast(res.explanation);
    if (andRun) {
      runQueryText(res.sql);
    }
  };

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.ctrlKey && e.code === 'Space') {
      e.preventDefault();
      triggerAutocomplete(sql, e.currentTarget.selectionStart ?? sql.length, true);
      return;
    }
    if (acState && acState.items.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setAcState((p) => (p ? { ...p, index: (p.index + 1) % p.items.length } : null));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setAcState((p) =>
          p ? { ...p, index: (p.index - 1 + p.items.length) % p.items.length } : null
        );
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        applyAutocompleteItem(acState.items[acState.index] ?? acState.items[0]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setAcState(null);
        return;
      }
    }
    if (((e.ctrlKey || e.metaKey) && e.key === 'Enter') || e.key === 'F5') {
      e.preventDefault();
      setAcState(null);
      runQuery();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      const el = e.currentTarget;
      const curLine = el.value.slice(0, el.selectionStart).split('\n').length - 1;
      if (selectionLines && selectionLines.start <= curLine && curLine <= selectionLines.end) {
        const nextEnd = Math.min(sql.split('\n').length - 1, selectionLines.end + 1);
        selectLineRange(selectionLines.start, nextEnd);
      } else {
        anchorLineRef.current = curLine;
        selectLineRange(curLine, curLine);
      }
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = sql.slice(0, start) + '  ' + sql.slice(end);
      syncFromSql(next);
      requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = start + 2;
      });
    }
  };

  const handleSelectTable = (fullKey: string) => {
    if (!fullKey) return;
    const found = schemaObjects.find((o) => `${o.schema}.${o.name}` === fullKey);
    if (!found) return;
    setShowTablePicker(false);
    setTableSearch('');
    setShowColPicker(false);
    applyBuilderChange(
      () => ({
        ...EMPTY_BUILDER,
        schema: found.schema,
        table: found.name,
        top: builder.top ?? 100,
      }),
      found.columns
    );
  };

  const dbHistory = useMemo(() => {
    if (!currentDb) return history;
    const target = currentDb.toLowerCase();
    return history.filter((h) => h.db.toLowerCase() === target);
  }, [history, currentDb]);

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return dbHistory;
    return dbHistory.filter((h) => h.sql.toLowerCase().includes(q));
  }, [dbHistory, historySearch]);

  const historyGroups = useMemo(() => {
    const map = new Map<string, QueryHistoryItem[]>();
    for (const item of filteredHistory) {
      let tableKey = 'Custom Queries';
      const parsed = parseSqlToState(item.sql);
      if (parsed.supported && parsed.state?.table) {
        tableKey = `${parsed.state.schema || 'dbo'}.${parsed.state.table}`;
      } else {
        const m = item.sql.match(
          /\bFROM\s+(?:(\[[^\]]+\]|[A-Za-z_@#][A-Za-z0-9_@#$]*)\s*\.\s*)?(\[[^\]]+\]|[A-Za-z_@#][A-Za-z0-9_@#$]*)/i
        );
        if (m) {
          const s = m[1] ? m[1].replace(/^\[|\]$/g, '') : 'dbo';
          const t = m[2].replace(/^\[|\]$/g, '');
          tableKey = `${s}.${t}`;
        }
      }
      const list = map.get(tableKey);
      if (list) list.push(item);
      else map.set(tableKey, [item]);
    }
    return Array.from(map.entries()).map(([tableKey, items]) => ({ tableKey, items }));
  }, [filteredHistory]);

  const filteredSchemaObjects = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    return schemaObjects.filter((o) => {
      if (tableTypeFilter !== 'ALL' && o.type !== tableTypeFilter) return false;
      if (!q) return true;
      return `${o.schema}.${o.name}`.toLowerCase().includes(q);
    });
  }, [schemaObjects, tableSearch, tableTypeFilter]);

  const toggleColumn = (colName: string) => {
    applyBuilderChange((prev) => {
      const exists = prev.columns.includes(colName);
      const nextCols = exists
        ? prev.columns.filter((c) => c !== colName)
        : [...prev.columns, colName];
      return { ...prev, columns: nextCols };
    });
  };

  const addFilterRule = () => {
    const defaultCol = availableColumns[0]?.name || '';
    const rule: QueryFilterRule = {
      id: makeUid('f'),
      combinator: 'AND',
      column: defaultCol,
      operator: '=',
      value: '',
    };
    applyBuilderChange((prev) => ({ ...prev, filters: [...prev.filters, rule] }));
  };

  const updateFilterRule = (id: string, patch: Partial<QueryFilterRule>) => {
    applyBuilderChange((prev) => ({
      ...prev,
      filters: prev.filters.map((f) => (f.id === id ? { ...f, ...patch } : f)),
    }));
  };

  const removeFilterRule = (id: string) => {
    applyBuilderChange((prev) => ({
      ...prev,
      filters: prev.filters.filter((f) => f.id !== id),
    }));
  };

  const addSortRule = () => {
    const defaultCol = availableColumns[0]?.name || '';
    const rule: QuerySortRule = {
      id: makeUid('s'),
      column: defaultCol,
      direction: 'ASC',
    };
    applyBuilderChange((prev) => ({ ...prev, sorts: [...prev.sorts, rule] }));
  };

  const updateSortRule = (id: string, patch: Partial<QuerySortRule>) => {
    setGridSort(null);
    applyBuilderChange((prev) => ({
      ...prev,
      sorts: prev.sorts.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    }));
  };

  const removeSortRule = (id: string) => {
    setGridSort(null);
    applyBuilderChange((prev) => ({
      ...prev,
      sorts: prev.sorts.filter((s) => s.id !== id),
    }));
  };

  const handleHeaderSort = (colName: string) => {
    const currentDir =
      gridSort?.col.toLowerCase() === colName.toLowerCase()
        ? gridSort.dir
        : syncStatus === 'synced'
          ? builder.sorts.find((s) => s.column.toLowerCase() === colName.toLowerCase())?.direction
          : undefined;
    const nextDir: 'ASC' | 'DESC' | null =
      !currentDir ? 'ASC' : currentDir === 'ASC' ? 'DESC' : null;

    // Immediately sort displayed output rows client-side
    setGridSort(nextDir ? { col: colName, dir: nextDir } : null);

    // Also keep SQL ORDER BY & Filter Bar synced without forcing a re-execute
    if (syncStatus === 'synced' && builder.table) {
      const nextState: QueryBuilderState = {
        ...builder,
        sorts: nextDir ? [{ id: makeUid('s'), column: colName, direction: nextDir }] : [],
      };
      setBuilder(nextState);
      const generated = buildSqlFromState(nextState, availableColumns);
      if (generated) setSql(generated);
    }
  };

  const displayedRows = useMemo(() => {
    if (!activeResultSet) return [];
    const q = rowFilter.trim().toLowerCase();
    let rows = q
      ? activeResultSet.rows.filter((row) =>
          activeResultSet.columns.some((col) =>
            formatCellValue(row[col.name]).toLowerCase().includes(q)
          )
        )
      : activeResultSet.rows;

    const activeSorts = gridSort
      ? [{ col: gridSort.col, dir: gridSort.dir }]
      : syncStatus === 'synced' && builder.sorts.length > 0
        ? builder.sorts.filter((s) => s.column).map((s) => ({ col: s.column, dir: s.direction }))
        : [];

    if (activeSorts.length > 0) {
      rows = [...rows].sort((a, b) => {
        for (const { col, dir } of activeSorts) {
          const av = a[col];
          const bv = b[col];
          if (av === bv) continue;
          if (av === null || av === undefined) return 1;
          if (bv === null || bv === undefined) return -1;
          const cmp =
            typeof av === 'number' && typeof bv === 'number'
              ? av - bv
              : String(av).localeCompare(String(bv));
          if (cmp !== 0) return dir === 'ASC' ? cmp : -cmp;
        }
        return 0;
      });
    }
    return rows;
  }, [activeResultSet, rowFilter, gridSort, syncStatus, builder.sorts]);

  const orderedColumns = useMemo(() => {
    if (!activeResultSet) return [];
    if (!columnOrder) return activeResultSet.columns;
    const byName = new Map(activeResultSet.columns.map((c) => [c.name, c]));
    const ordered = columnOrder
      .map((name) => byName.get(name))
      .filter((c): c is NonNullable<typeof c> => Boolean(c));
    for (const c of activeResultSet.columns) {
      if (!columnOrder.includes(c.name)) ordered.push(c);
    }
    return ordered;
  }, [activeResultSet, columnOrder]);

  orderedColsRef.current = orderedColumns;

  const reorderColumn = (fromCol: string, toCol: string) => {
    if (!fromCol || fromCol === toCol) return;
    const names = orderedColsRef.current.map((c) => c.name);
    const fromIdx = names.indexOf(fromCol);
    const toIdx = names.indexOf(toCol);
    if (fromIdx === -1 || toIdx === -1) return;
    const next = [...names];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setColumnOrder(next);
  };

  const [visibleRowLimit, setVisibleRowLimit] = useState(200);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    setVisibleRowLimit(200);
  }, [activeResultSet, rowFilter, gridSort]);

  const startHeaderPointerDrag = (
    e: React.PointerEvent<HTMLTableCellElement>,
    colName: string,
    colType?: string
  ) => {
    if (e.button !== 0 || !colName) return;
    dragCleanupRef.current?.();
    const startX = e.clientX;
    let isActive = false;

    const onMove = (ev: PointerEvent) => {
      if (!isActive && Math.abs(ev.clientX - startX) > 5) {
        isActive = true;
        document.body.style.userSelect = 'none';
      }
      setDragState({
        col: colName,
        type: colType,
        startX,
        x: ev.clientX,
        y: ev.clientY,
        active: isActive,
      });
      if (isActive) {
        for (const c of orderedColsRef.current) {
          if (c.name === colName) continue;
          const el = thRefs.current[c.name];
          if (!el) continue;
          const r = el.getBoundingClientRect();
          if (ev.clientX >= r.left && ev.clientX <= r.right) {
            reorderColumn(colName, c.name);
            break;
          }
        }
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      document.body.style.userSelect = '';
      dragCleanupRef.current = null;
    };

    const onUp = () => {
      cleanup();
      setDragState(null);
      if (!isActive) {
        handleHeaderSort(colName);
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg((curr) => (curr === msg ? '' : curr)), 2000);
  };

  useEffect(() => {
    if (!contextMenu && !showExportMenu) return;
    const onDown = (e: MouseEvent) => {
      setContextMenu(null);
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setShowExportMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
        setShowExportMenu(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu, showExportMenu]);

  const visibleColumns = useMemo(() => {
    const filtered = orderedColumns.filter((c) => !hiddenCols.includes(c.name));
    if (pinnedCols.length === 0) return filtered;
    const pinned = filtered.filter((c) => pinnedCols.includes(c.name));
    const rest = filtered.filter((c) => !pinnedCols.includes(c.name));
    return [...pinned, ...rest];
  }, [orderedColumns, hiddenCols, pinnedCols]);

  const pinnedLeftOffsets = useMemo(() => {
    const map: Record<string, number> = {};
    let left = 44; // # index column width
    for (const col of visibleColumns) {
      if (!pinnedCols.includes(col.name)) break;
      map[col.name] = left;
      left += colWidths[col.name] ?? 150;
    }
    return map;
  }, [visibleColumns, pinnedCols, colWidths]);

  const startColumnResize = (e: React.PointerEvent, colName: string) => {
    e.stopPropagation();
    e.preventDefault();
    dragCleanupRef.current?.();
    const startX = e.clientX;
    const thEl = thRefs.current[colName];
    const startW = colWidths[colName] ?? (thEl ? Math.round(thEl.getBoundingClientRect().width) : 150);
    let rafId = 0;
    let pendingW = startW;

    const onMove = (ev: PointerEvent) => {
      pendingW = Math.max(70, Math.min(680, startW + (ev.clientX - startX)));
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          setColWidths((prev) => ({ ...prev, [colName]: pendingW }));
        });
      }
    };
    const cleanup = () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      document.body.style.userSelect = '';
      dragCleanupRef.current = null;
    };
    dragCleanupRef.current = cleanup;
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const quickFilterByCell = (colName: string, op: FilterOperator, val: unknown) => {
    const isNull = val === null || val === undefined;
    const rule: QueryFilterRule = {
      id: makeUid('f'),
      combinator: 'AND',
      column: colName,
      operator: isNull ? (op === '!=' ? 'IS NOT NULL' : 'IS NULL') : op,
      value: isNull ? '' : formatCellText(val),
    };
    if (builder.table) {
      applyBuilderChange((prev) => ({ ...prev, filters: [...prev.filters, rule] }));
      showToast(`Added filter: ${colName} ${rule.operator}`);
    } else {
      setRowFilter(isNull ? '' : formatCellText(val));
      showToast(`Filtered grid by "${formatCellText(val)}"`);
    }
  };

  const handleCopySql = async () => {
    await navigator.clipboard.writeText(sql);
    setCopiedSql(true);
    setTimeout(() => setCopiedSql(false), 1800);
  };

  const handleCopyJson = async () => {
    if (!activeResultSet) return;
    const projected = displayedRows.map((row) => {
      const obj: Record<string, unknown> = {};
      for (const col of visibleColumns) obj[col.name] = row[col.name];
      return obj;
    });
    await navigator.clipboard.writeText(JSON.stringify(projected, null, 2));
    setCopiedData(true);
    showToast('Copied JSON');
    setTimeout(() => setCopiedData(false), 1800);
  };

  const handleExportCsv = () => {
    if (!activeResultSet) return;
    const header = visibleColumns.map((c) => escapeCsvCell(c.name)).join(',');
    const body = displayedRows.map((row) =>
      visibleColumns.map((c) => escapeCsvCell(row[c.name])).join(',')
    );
    const csv = [header, ...body].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${currentDb || 'query'}_result_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setShowExportMenu(false);
  };

  const handleExportExcel = () => {
    if (!activeResultSet) return;
    const xml = buildExcelXml(visibleColumns, displayedRows, builder.table || 'QueryResult');
    const blob = new Blob([xml], { type: 'application/vnd.ms-excel' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${currentDb || 'query'}_result_${Date.now()}.xls`;
    a.click();
    URL.revokeObjectURL(url);
    setShowExportMenu(false);
    showToast('Exported Excel (.xls)');
  };

  const handleCopyMarkdown = async () => {
    if (!activeResultSet) return;
    await navigator.clipboard.writeText(buildMarkdownTable(visibleColumns, displayedRows));
    setShowExportMenu(false);
    showToast('Copied Markdown table');
  };

  const handleCopyInserts = async (rowsSubset?: Record<string, unknown>[]) => {
    if (!activeResultSet) return;
    const target = selectedTableKey ? `[${builder.schema || 'dbo'}].[${builder.table}]` : '[dbo].[TableName]';
    const sqlText = buildInsertStatements(target, visibleColumns, rowsSubset ?? displayedRows);
    await navigator.clipboard.writeText(sqlText);
    setShowExportMenu(false);
    showToast('Copied SQL INSERT script');
  };

  const highlightTerm = rowFilter.trim() || (syncStatus === 'synced' ? builder.search.trim() : '');
  const renderHighlighted = (text: string) => {
    if (!highlightTerm) return text;
    const idx = text.toLowerCase().indexOf(highlightTerm.toLowerCase());
    if (idx === -1) return text;
    const end = idx + highlightTerm.length;
    return (
      <>
        {text.slice(0, idx)}
        <mark className="query-match-mark">{text.slice(idx, end)}</mark>
        {text.slice(end)}
      </>
    );
  };

  const filteredProcedures = useMemo(() => {
    const q = spSearch.trim().toLowerCase();
    if (!q) return procedures;
    return procedures.filter((p) => `${p.schema}.${p.name}`.toLowerCase().includes(q));
  }, [procedures, spSearch]);

  const buildSpExecSql = (sp: SchemaProcedureInfo, vals: Record<string, string>): string => {
    const target = `[${sp.schema}].[${sp.name}]`;
    const numTypes = new Set([
      'int', 'bigint', 'smallint', 'tinyint', 'decimal', 'numeric', 'float', 'real', 'money', 'bit',
    ]);
    const args: string[] = [];
    for (const p of sp.params) {
      if (p.isOutput) continue;
      const raw = (vals[p.name] ?? '').trim();
      if (!raw) {
        if (!p.hasDefault) args.push(`${p.name} = NULL`);
        continue;
      }
      const isNum = numTypes.has(p.dataType.toLowerCase()) && /^-?\d+(\.\d+)?$/.test(raw);
      const formatted = isNum ? raw : `N'${raw.replace(/'/g, "''")}'`;
      args.push(`${p.name} = ${formatted}`);
    }
    return args.length > 0 ? `EXEC ${target}\n  ${args.join(',\n  ')};` : `EXEC ${target};`;
  };

  const selectedTableKey = builder.table ? `${builder.schema || 'dbo'}.${builder.table}` : '';
  const editableTargetTable = useMemo(() => {
    let schema = builder.schema || 'dbo';
    let table = builder.table;
    if (!table && !/\bJOIN\b/i.test(sql)) {
      const m = sql.match(
        /\bFROM\s+(?:\[?([A-Za-z_@#][A-Za-z0-9_@#$]*)\]?\s*\.\s*)?\[?([A-Za-z_@#][A-Za-z0-9_@#$]*)\]?/i
      );
      if (m) {
        schema = m[1] || 'dbo';
        table = m[2];
      }
    }
    if (!table) return null;
    const found = schemaObjects.find(
      (o) =>
        o.type === 'TABLE' &&
        o.schema.toLowerCase() === schema.toLowerCase() &&
        o.name.toLowerCase() === table.toLowerCase()
    );
    return found ? { schema: found.schema, table: found.name } : null;
  }, [builder.schema, builder.table, sql, schemaObjects]);

  const handleConfirmEditCell = async () => {
    if (!editingCell) return;
    setMutatingRow(true);
    setError('');
    try {
      const res = await api.mutateGridRow({
        action: 'update',
        schema: editingCell.schema,
        table: editingCell.table,
        row: editingCell.row,
        column: editingCell.col,
        newValue: editingCell.isNull ? null : editingCell.draft,
      });
      setEditingCell(null);
      setDataHistoryTick((t) => t + 1);
      onDataOrDdlChange?.();
      showToast(res.message);
      await runQueryText(getExecutableSql());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to update cell');
    } finally {
      setMutatingRow(false);
    }
  };

  const handleConfirmDeleteRow = async () => {
    if (!deletingRow) return;
    setMutatingRow(true);
    setError('');
    try {
      const res = await api.mutateGridRow({
        action: 'delete',
        schema: deletingRow.schema,
        table: deletingRow.table,
        row: deletingRow.row,
      });
      setDeletingRow(null);
      setDataHistoryTick((t) => t + 1);
      onDataOrDdlChange?.();
      showToast(res.message);
      await runQueryText(getExecutableSql());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to delete row');
    } finally {
      setMutatingRow(false);
    }
  };

  const openInsertRowModal = () => {
    if (!editableTargetTable) return;
    const obj = schemaObjects.find(
      (o) =>
        o.type === 'TABLE' &&
        o.schema === editableTargetTable.schema &&
        o.name === editableTargetTable.table
    );
    if (!obj) return;
    const values: Record<string, string> = {};
    const nulls: Record<string, boolean> = {};
    const included: Record<string, boolean> = {};
    for (const c of obj.columns) {
      values[c.name] = '';
      nulls[c.name] = c.isNullable;
      included[c.name] = !c.isNullable;
    }
    setInsertingRow({
      schema: obj.schema,
      table: obj.name,
      columns: obj.columns,
      values,
      nulls,
      included,
    });
  };

  const handleConfirmInsertRow = async () => {
    if (!insertingRow) return;
    setMutatingRow(true);
    setError('');
    try {
      const row: Record<string, unknown> = {};
      for (const c of insertingRow.columns) {
        if (!insertingRow.included[c.name]) continue;
        row[c.name] = insertingRow.nulls[c.name] ? null : insertingRow.values[c.name] ?? '';
      }
      const res = await api.mutateGridRow({
        action: 'insert',
        schema: insertingRow.schema,
        table: insertingRow.table,
        row,
      });
      setInsertingRow(null);
      onDataOrDdlChange?.();
      showToast(res.message);
      await runQueryText(getExecutableSql());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to insert row');
    } finally {
      setMutatingRow(false);
    }
  };
  const activeDataBatch = selectedBatchId
    ? dataBatches.find((b) => b.batchId === selectedBatchId) ??
      (selectedBatchFallback?.batchId === selectedBatchId ? selectedBatchFallback : null)
    : null;

  return (
    <div className={`query-workspace ${fullScreen ? 'fullscreen' : ''}`}>
      {/* Left Query / Data History Sidebar (collapsible with Ctrl+B / sidebar toggle) */}
      <AnimatePresence initial={false}>
        {sidebarOpen && !fullScreen && (
          <motion.aside
            className="query-explorer-aside"
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: 300, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={{ duration: 0.42, ease: [0.16, 1, 0.3, 1] }}
          >
            <div className="query-explorer-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={explorerTab === 'queries'}
                className={`query-explorer-tab ${explorerTab === 'queries' ? 'active' : ''}`}
                onClick={() => setExplorerTab('queries')}
              >
                Query History
                <span className="query-explorer-count">{dbHistory.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={explorerTab === 'data'}
                className={`query-explorer-tab ${explorerTab === 'data' ? 'active' : ''}`}
                onClick={() => setExplorerTab('data')}
              >
                Data History
                {dataBatches.length > 0 && (
                  <span className="query-explorer-count">{dataBatches.length}</span>
                )}
              </button>
            </div>

            {explorerTab === 'data' ? (
              <DataHistorySidebar
                key={currentDb}
                activeBatchId={selectedBatchId ?? undefined}
                onSelectBatch={(batch) => {
                  setSelectedBatchFallback(batch);
                  setSelectedBatchId(batch.batchId);
                }}
                onDataLoaded={setDataBatches}
                refreshTick={dataHistoryTick}
              />
            ) : (
              <>
            <div className="query-explorer-head">
              <span className="query-explorer-title">Executed Queries</span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                {dbHistory.length > 0 && (
                  <button
                    type="button"
                    className="btn-text-reset"
                    onClick={() => {
                      const target = currentDb.toLowerCase();
                      const next = currentDb
                        ? history.filter((h) => h.db.toLowerCase() !== target)
                        : [];
                      setHistory(next);
                      localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="query-explorer-controls">
              <div className="search-box">
                <input
                  type="text"
                  className="input-search"
                  placeholder="Search executed queries…"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                />
                {historySearch && (
                  <button
                    type="button"
                    className="btn-clear-search"
                    onClick={() => setHistorySearch('')}
                    title="Clear search"
                  >
                    ✕
                  </button>
                )}
              </div>
            </div>

            <div className="query-explorer-list">
              {historyGroups.length === 0 ? (
                <div className="qb-table-empty">
                  {dbHistory.length === 0
                    ? `No queries executed on ${currentDb || 'this database'} yet.`
                    : `No queries matching "${historySearch}"`}
                </div>
              ) : (
                historyGroups.map((group) => {
                  const isOpen =
                    Boolean(historySearch.trim()) ||
                    Boolean(expandedHistoryTables[group.tableKey]);
                  return (
                    <div key={group.tableKey} className="query-history-group">
                      <button
                        type="button"
                        className={`query-history-table-btn ${isOpen ? 'open' : ''}`}
                        onClick={() =>
                          setExpandedHistoryTables((prev) => ({
                            ...prev,
                            [group.tableKey]: !prev[group.tableKey],
                          }))
                        }
                      >
                        <span className="query-history-caret">{isOpen ? '▾' : '▸'}</span>
                        <span className="query-history-table-name">{group.tableKey}</span>
                        <span className="query-explorer-count">{group.items.length}</span>
                      </button>

                      {isOpen && (
                        <div className="query-history-group-items">
                          {group.items.map((h) => (
                            <button
                              key={h.id}
                              type="button"
                              className={`query-history-side-item ${
                                sql.trim() === h.sql.trim() ? 'active' : ''
                              }`}
                              onClick={() => {
                                syncFromSql(h.sql);
                                textareaRef.current?.focus();
                              }}
                              title={h.sql}
                            >
                              <code className="query-history-side-sql">
                                {h.sql.replace(/\s+/g, ' ')}
                              </code>
                              <span className="query-history-side-meta">
                                <span>{h.rows} rows</span>
                                <span>{h.durationMs}ms</span>
                                <span>{h.at}</span>
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
              </>
            )}
          </motion.aside>
        )}
      </AnimatePresence>

      {activeDataBatch ? (
        <div className="query-console">
          <DataHistoryView
            key={`d-${activeDataBatch.batchId}`}
            batch={activeDataBatch}
            onReverted={() => setDataHistoryTick((t) => t + 1)}
            onClose={() => setSelectedBatchId(null)}
          />
        </div>
      ) : (
      <div className="query-console">
      {/* Single-Row Clean Toolbar */}
      <div className="query-header">
        <div className="query-header-left">
          <div className="query-title-badge">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <ellipse cx="12" cy="5" rx="9" ry="3" />
              <path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3" />
              <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" />
            </svg>
            <span>{selectedTableKey || 'SQL Query'}</span>
          </div>
          <span
            className={`query-sync-pill ${syncStatus}`}
            title={
              syncStatus === 'synced'
                ? 'Filters and SQL editor are synced bidirectionally'
                : 'Complex/custom SQL — visual builder paused'
            }
          >
            {syncStatus === 'synced' ? '⇄ Synced' : 'Custom SQL'}
          </span>
        </div>

        <div className="query-header-actions">
          <div className="qc-assist-tabs" role="tablist" aria-label="Query assistant">
            <button
              type="button"
              role="tab"
              aria-selected={assistTab === 'filters'}
              className={`qc-assist-tab ${assistTab === 'filters' ? 'active' : ''}`}
              onClick={() => setAssistTab((v) => (v === 'filters' ? 'off' : 'filters'))}
              title="Toggle Visual Filters & Sort"
            >
              {assistTab === 'filters' && (
                <motion.span layoutId="qc-assist-pill" className="qc-assist-pill" transition={{ type: 'spring', stiffness: 450, damping: 32 }} />
              )}
              <span style={{ position: 'relative', zIndex: 1, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
                </svg>
                <span>Filters</span>
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={assistTab === 'english'}
              className={`qc-assist-tab ${assistTab === 'english' ? 'active' : ''}`}
              onClick={() => setAssistTab((v) => (v === 'english' ? 'off' : 'english'))}
              title="Ask in plain English to generate SQL"
            >
              {assistTab === 'english' && (
                <motion.span layoutId="qc-assist-pill" className="qc-assist-pill" transition={{ type: 'spring', stiffness: 450, damping: 32 }} />
              )}
              <span style={{ position: 'relative', zIndex: 1, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
                </svg>
                <span>Ask English</span>
              </span>
            </button>
          </div>

          <button
            type="button"
            className={`btn-action ${showSpRunner ? 'active' : ''}`}
            onClick={() => setShowSpRunner(true)}
            title="Search and execute Stored Procedures"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="16 18 22 12 16 6" />
              <polyline points="8 6 2 12 8 18" />
            </svg>
            <span>Stored Proc ({procedures.length})</span>
          </button>

          <select
            className="query-select"
            value=""
            onChange={(e) => {
              const found = SNIPPETS.find((s) => s.label === e.target.value);
              if (found) syncFromSql(found.sql);
            }}
            title="Load a starter SQL query"
          >
            <option value="" disabled>
              Snippets…
            </option>
            {SNIPPETS.map((s) => (
              <option key={s.label} value={s.label}>
                {s.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            className={`btn-action ${copiedSql ? 'copied' : ''}`}
            onClick={handleCopySql}
            disabled={!sql.trim()}
          >
            {copiedSql ? '✓ Copied' : 'Copy'}
          </button>

          <button
            type="button"
            className="btn-action"
            onClick={() => {
              setSql('');
              setBuilder(EMPTY_BUILDER);
              setSyncStatus('synced');
              setResult(null);
              setError('');
              textareaRef.current?.focus();
            }}
            disabled={!sql && !result && !error}
          >
            Clear
          </button>

          <button
            type="button"
            className="btn-run-query"
            onClick={runQuery}
            disabled={running || !sql.trim()}
            title="Run query (Ctrl+Enter or F5)"
          >
            {running ? (
              <>
                <span className="spinner small" />
                <span>Running…</span>
              </>
            ) : (
              <>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                  <polygon points="5 3 19 12 5 21 5 3" />
                </svg>
                <span>{hasSelection ? 'Run Selection' : 'Run Query'}</span>
              </>
            )}
          </button>

          {onToggleFullScreen && (
            <button
              type="button"
              className="btn-icon btn-fullscreen"
              onClick={onToggleFullScreen}
              title={fullScreen ? 'Exit full screen (Esc)' : 'Full screen'}
            >
              ⤢
            </button>
          )}
          {onClose && (
            <button
              type="button"
              className="btn-icon btn-close-diff"
              onClick={onClose}
              title="Back to DDL History"
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {/* Unified Assistant Card: either Filters & Sort OR Ask in English */}
      {assistTab !== 'off' && (
        <div className="query-builder-panel">
          {assistTab === 'english' ? (
            <div className="query-nl-inline">
              <span className="query-nl-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
                </svg>
                <span>Plain English</span>
              </span>
              <input
                type="text"
                className="query-nl-input"
                placeholder='e.g. "company list from Customers where name starts with acme"'
                value={nlPrompt}
                onChange={(e) => {
                  setNlPrompt(e.target.value);
                  if (nlError) setNlError('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleConvertNl(e.ctrlKey || e.metaKey);
                  }
                }}
              />
              {nlError && <span className="query-nl-err">{nlError}</span>}
              <button
                type="button"
                className="btn-action"
                onClick={() => handleConvertNl(false)}
                disabled={!nlPrompt.trim()}
                title="Convert plain English to SQL (Enter)"
              >
                Convert
              </button>
              <button
                type="button"
                className="btn-action query-nl-run-btn"
                onClick={() => handleConvertNl(true)}
                disabled={!nlPrompt.trim() || running}
                title="Convert to SQL and execute (Ctrl+Enter)"
              >
                Convert &amp; Run
              </button>
            </div>
          ) : (
            <>
          <div className="qb-row qb-compact-row">
            <div className="qb-table-picker-wrap" ref={tablePickerRef}>
              <button
                type="button"
                className="btn-action qb-table-trigger"
                onClick={() => setShowTablePicker((v) => !v)}
                disabled={schemaLoading}
                title="Search and select a table or view"
              >
                <span className="qb-table-trigger-text">
                  {schemaLoading
                    ? 'Loading tables…'
                    : selectedTableKey || 'Select table / view…'}
                </span>
                {currentTableObj && (
                  <span className="query-col-type">{currentTableObj.type}</span>
                )}
                <span className="qb-caret">▾</span>
              </button>

              {showTablePicker && (
                <div className="qb-table-popover">
                  <div className="qb-table-search-row">
                    <input
                      ref={tableSearchInputRef}
                      type="text"
                      className="query-filter-input qb-table-search-input"
                      placeholder="Search table or view name…"
                      value={tableSearch}
                      onChange={(e) => setTableSearch(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && filteredSchemaObjects.length > 0) {
                          e.preventDefault();
                          const first = filteredSchemaObjects[0];
                          handleSelectTable(`${first.schema}.${first.name}`);
                        }
                      }}
                    />
                    {tableSearch && (
                      <button
                        type="button"
                        className="btn-icon qb-remove-btn"
                        onClick={() => setTableSearch('')}
                        title="Clear search"
                      >
                        ✕
                      </button>
                    )}
                  </div>

                  <div className="query-explorer-types">
                    {(['ALL', 'TABLE', 'VIEW'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        className={`query-type-pill ${tableTypeFilter === t ? 'active' : ''}`}
                        onClick={() => setTableTypeFilter(t)}
                      >
                        {t === 'ALL' ? 'All' : t === 'TABLE' ? 'Tables' : 'Views'}
                      </button>
                    ))}
                  </div>

                  <div className="qb-table-list">
                    {schemaLoading ? (
                      <div className="qb-table-empty">Loading tables…</div>
                    ) : filteredSchemaObjects.length === 0 ? (
                      <div className="qb-table-empty">
                        {schemaError ? (
                          <>
                            <div>{schemaError}</div>
                            <button type="button" className="btn-text-reset" onClick={loadSchema}>
                              Retry
                            </button>
                          </>
                        ) : schemaObjects.length === 0 ? (
                          <>
                            <div>No tables loaded for this database.</div>
                            <button type="button" className="btn-text-reset" onClick={loadSchema}>
                              Reload
                            </button>
                          </>
                        ) : (
                          `No tables matching "${tableSearch}"`
                        )}
                      </div>
                    ) : (
                      filteredSchemaObjects.map((o) => {
                        const key = `${o.schema}.${o.name}`;
                        const active = key.toLowerCase() === selectedTableKey.toLowerCase();
                        return (
                          <button
                            key={key}
                            type="button"
                            className={`qb-table-item ${active ? 'active' : ''}`}
                            onClick={() => handleSelectTable(key)}
                          >
                            <span className="qb-table-item-name">
                              <span className="qb-table-schema">{o.schema}.</span>
                              {o.name}
                            </span>
                            <span className="qb-table-item-meta">
                              <span className="query-col-type">{o.type}</span>
                              <span className="qb-table-cols">{o.columns.length} cols</span>
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="qb-col-picker-wrap" ref={colPickerRef}>
              <button
                type="button"
                className="btn-action qb-col-btn"
                onClick={() => setShowColPicker((v) => !v)}
                disabled={!builder.table}
                title="Select columns"
              >
                {builder.columns.length === 0
                  ? `Cols: * (${availableColumns.length})`
                  : `Cols: ${builder.columns.length} selected`}
              </button>
              {showColPicker && availableColumns.length > 0 && (
                <div className="qb-col-popover">
                  <div className="qb-col-popover-head">
                    <button
                      type="button"
                      className="btn-text-reset"
                      onClick={() => applyBuilderChange((p) => ({ ...p, columns: [] }))}
                    >
                      All (*)
                    </button>
                    <button
                      type="button"
                      className="btn-text-reset"
                      onClick={() => setShowColPicker(false)}
                    >
                      Done
                    </button>
                  </div>
                  <div className="qb-col-list">
                    {availableColumns.map((c) => {
                      const checked = builder.columns.includes(c.name);
                      return (
                        <label key={c.name} className="qb-col-item">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleColumn(c.name)}
                          />
                          <span className="qb-col-name">{c.name}</span>
                          <span className="query-col-type">{c.dataType}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <select
              className="query-select"
              value={builder.top ?? ''}
              onChange={(e) => {
                const val = e.target.value ? Number(e.target.value) : null;
                if (val && val > maxRows) setMaxRows(val);
                applyBuilderChange((p) => ({ ...p, top: val }));
              }}
              disabled={!builder.table}
              title="Row limit (TOP N)"
            >
              <option value="50">TOP 50</option>
              <option value="100">TOP 100</option>
              <option value="500">TOP 500</option>
              <option value="1000">TOP 1,000</option>
              <option value="2000">TOP 2,000</option>
              <option value="">All rows</option>
            </select>

            <button
              type="button"
              className={`btn-action qb-toggle-pill ${builder.distinct ? 'active' : ''}`}
              onClick={() => applyBuilderChange((p) => ({ ...p, distinct: !p.distinct }))}
              disabled={!builder.table}
              title="Toggle SELECT DISTINCT"
            >
              DISTINCT
            </button>

            <input
              type="text"
              className="query-filter-input qb-search-inline"
              placeholder="Search across columns…"
              value={builder.search}
              onChange={(e) => applyBuilderChange((p) => ({ ...p, search: e.target.value }))}
              disabled={!builder.table}
            />

            <button
              type="button"
              className="btn-action"
              onClick={addFilterRule}
              disabled={!builder.table}
            >
              + Filter{builder.filters.length > 0 ? ` (${builder.filters.length})` : ''}
            </button>

            <button
              type="button"
              className="btn-action"
              onClick={addSortRule}
              disabled={!builder.table}
            >
              + Sort{builder.sorts.length > 0 ? ` (${builder.sorts.length})` : ''}
            </button>

            {(builder.filters.length > 0 || builder.sorts.length > 0 || builder.search) && (
              <button
                type="button"
                className="btn-text-reset"
                onClick={() =>
                  applyBuilderChange((p) => ({ ...p, filters: [], sorts: [], search: '' }))
                }
              >
                Reset
              </button>
            )}

            <label className="qb-autorun" title="Automatically execute query when filters change">
              <input
                type="checkbox"
                checked={autoRun}
                onChange={(e) => setAutoRun(e.target.checked)}
              />
              <span>Auto-run</span>
            </label>
          </div>

          {builder.filters.length > 0 && (
            <div className="qb-rules-list">
              {builder.filters.map((f, idx) => {
                const opMeta = FILTER_OPERATORS.find((o) => o.value === f.operator);
                const needsVal = opMeta?.needsValue ?? true;
                return (
                  <div key={f.id} className="qb-rule-row">
                    {idx === 0 ? (
                      <span className="qb-where-kw">WHERE</span>
                    ) : (
                      <select
                        className="query-select qb-comb-select"
                        value={f.combinator}
                        onChange={(e) =>
                          updateFilterRule(f.id, {
                            combinator: e.target.value as 'AND' | 'OR',
                          })
                        }
                      >
                        <option value="AND">AND</option>
                        <option value="OR">OR</option>
                      </select>
                    )}

                    {availableColumns.length > 0 ? (
                      <select
                        className="query-select qb-col-select"
                        value={f.column}
                        onChange={(e) => updateFilterRule(f.id, { column: e.target.value })}
                      >
                        {!f.column && <option value="">Column…</option>}
                        {availableColumns.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name} ({c.dataType})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        className="query-filter-input qb-col-select"
                        placeholder="Column name…"
                        value={f.column}
                        onChange={(e) => updateFilterRule(f.id, { column: e.target.value })}
                      />
                    )}

                    <select
                      className="query-select qb-op-select"
                      value={f.operator}
                      onChange={(e) =>
                        updateFilterRule(f.id, {
                          operator: e.target.value as FilterOperator,
                        })
                      }
                    >
                      {FILTER_OPERATORS.map((op) => (
                        <option key={op.value} value={op.value}>
                          {op.label}
                        </option>
                      ))}
                    </select>

                    {needsVal && (
                      <input
                        type="text"
                        className="query-filter-input qb-val-input"
                        placeholder={
                          f.operator === 'IN' || f.operator === 'NOT IN'
                            ? 'val1, val2, val3'
                            : f.operator === 'BETWEEN'
                              ? 'From value'
                              : 'Value…'
                        }
                        value={f.value}
                        onChange={(e) => updateFilterRule(f.id, { value: e.target.value })}
                      />
                    )}

                    {f.operator === 'BETWEEN' && (
                      <>
                        <span className="qb-between-and">AND</span>
                        <input
                          type="text"
                          className="query-filter-input qb-val-input"
                          placeholder="To value"
                          value={f.valueTo ?? ''}
                          onChange={(e) => updateFilterRule(f.id, { valueTo: e.target.value })}
                        />
                      </>
                    )}

                    <button
                      type="button"
                      className="btn-icon qb-remove-btn"
                      onClick={() => removeFilterRule(f.id)}
                      title="Remove filter"
                    >
                      ✕
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {builder.sorts.length > 0 && (
            <div className="qb-sort-chips">
              <span className="qb-where-kw">ORDER</span>
              {builder.sorts.map((s) => (
                <div key={s.id} className="qb-sort-chip">
                  {availableColumns.length > 0 ? (
                    <select
                      className="query-select"
                      value={s.column}
                      onChange={(e) => updateSortRule(s.id, { column: e.target.value })}
                    >
                      {!s.column && <option value="">Column…</option>}
                      {availableColumns.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      className="query-filter-input"
                      placeholder="Column…"
                      value={s.column}
                      onChange={(e) => updateSortRule(s.id, { column: e.target.value })}
                    />
                  )}
                  <select
                    className="query-select"
                    value={s.direction}
                    onChange={(e) =>
                      updateSortRule(s.id, {
                        direction: e.target.value as 'ASC' | 'DESC',
                      })
                    }
                  >
                    <option value="ASC">ASC ↑</option>
                    <option value="DESC">DESC ↓</option>
                  </select>
                  <button
                    type="button"
                    className="btn-icon qb-remove-btn"
                    onClick={() => removeSortRule(s.id)}
                    title="Remove sort"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}
            </>
          )}
        </div>
      )}

      {/* SQL Editor */}
      <div className="query-editor-pane">
        <div className="query-gutter" ref={gutterRef}>
          {Array.from({ length: lineCount }, (_, i) => {
            const isSel = selectionLines !== null && i >= selectionLines.start && i <= selectionLines.end;
            return (
              <div
                key={i}
                className={`query-gutter-line ${isSel ? 'selected' : ''}`}
                title="Click to select line • Shift+Click for range • Double-click for block"
                onMouseDown={(e) => {
                  e.preventDefault();
                  if (e.shiftKey && anchorLineRef.current !== null) {
                    selectLineRange(anchorLineRef.current, i);
                  } else {
                    anchorLineRef.current = i;
                    selectLineRange(i, i);
                  }
                }}
                onDoubleClick={(e) => {
                  e.preventDefault();
                  selectStatementBlock(i);
                }}
              >
                {i + 1}
              </div>
            );
          })}
        </div>
        <textarea
          ref={textareaRef}
          className="query-textarea"
          value={sql}
          onChange={(e) => {
            const val = e.target.value;
            syncFromSql(val);
            triggerAutocomplete(val, e.target.selectionStart ?? val.length);
          }}
          onBlur={() => window.setTimeout(() => setAcState(null), 150)}
          onScroll={syncScroll}
          onKeyDown={handleEditorKeyDown}
          onSelect={updateSelectionState}
          onKeyUp={updateSelectionState}
          onMouseUp={updateSelectionState}
          spellCheck={false}
          placeholder="Write any T-SQL query here… (Ctrl+Space for suggestions, Ctrl+Enter to run)"
          aria-label="SQL Query Editor"
        />

        {acState && acState.items.length > 0 && (
          <div
            className="query-ac-popover"
            style={{ top: `${acState.top}px`, left: `${acState.left}px` }}
            role="listbox"
            aria-label="SQL suggestions"
          >
            <div className="query-ac-head">
              <span>Suggestions</span>
              <span>Tab to insert • Esc to close</span>
            </div>
            {acState.items.map((item, idx) => (
              <button
                key={`${item.kind}-${item.label}`}
                type="button"
                className={`query-ac-item ${idx === acState.index ? 'active' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyAutocompleteItem(item);
                }}
              >
                <span className={`query-ac-kind ${item.kind}`}>{item.kind}</span>
                <span className="query-ac-label">{item.label}</span>
                {item.detail && <span className="query-col-type">{item.detail}</span>}
              </button>
            ))}
          </div>
        )}

        {(hasSelection || lineCount > 1) && (
          <div className="query-selection-bar">
            {hasSelection && selectionLines ? (
              <>
                <span className="query-sel-info">
                  {selectionLines.start === selectionLines.end
                    ? `Line ${selectionLines.start + 1} selected`
                    : `Lines ${selectionLines.start + 1}–${selectionLines.end + 1} selected`}
                </span>
                <button
                  type="button"
                  className="query-sel-clear"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    clearSelection();
                  }}
                  title="Clear selection"
                  aria-label="Clear selection"
                >
                  ✕
                </button>
              </>
            ) : (
              <button
                type="button"
                className="query-sel-hint"
                onMouseDown={(e) => {
                  e.preventDefault();
                  const el = textareaRef.current;
                  const cur = el ? el.value.slice(0, el.selectionStart).split('\n').length - 1 : 0;
                  anchorLineRef.current = cur;
                  selectLineRange(cur, cur);
                }}
                title="Select current line (Ctrl+L) or click any line number in the gutter"
              >
                Select Line (Ctrl+L)
              </button>
            )}
          </div>
        )}
      </div>

      {/* Live SQL Syntax Diagnostics & 1-Click Fixes */}
      {diagnostics.length > 0 && (
        <div className="query-diagnostics-bar">
          {diagnostics.slice(0, 3).map((d) => (
            <div key={d.id} className={`query-diag-item ${d.severity}`}>
              <span className="query-diag-icon">
                {d.severity === 'error' ? '⚠' : '💡'}
              </span>
              <span className="query-diag-msg">{d.message}</span>
              {d.applyFix && d.fixLabel && (
                <button
                  type="button"
                  className="query-diag-fix-btn"
                  onClick={() => {
                    const fixed = d.applyFix!(sql);
                    syncFromSql(fixed);
                    textareaRef.current?.focus();
                  }}
                >
                  {d.fixLabel}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Results Area */}
      <div className="query-results-pane">
        {error && (
          <div className="query-error-wrap">
            <div className="error-box">
              <div>
                <strong>SQL Error:</strong> {error}
              </div>
              {errorHint?.applyFix && errorHint.fixLabel && (
                <div className="query-error-hint-row">
                  <span>💡 {errorHint.message}</span>
                  <button
                    type="button"
                    className="query-diag-fix-btn"
                    onClick={() => {
                      const fixed = errorHint.applyFix!(sql);
                      syncFromSql(fixed);
                      setError('');
                      textareaRef.current?.focus();
                    }}
                  >
                    {errorHint.fixLabel}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {!error && !result && !running && (
          <div className="query-empty-state">
            <p>
              Use the <b>Filters &amp; Sort</b> builder above or write any T-SQL query against{' '}
              <b>{currentDb || 'master'}</b> — both stay synced automatically.
            </p>
            <div className="query-quick-chips">
              {SNIPPETS.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  className="query-chip-btn"
                  onClick={() => syncFromSql(s.sql)}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {!error && result && (
          <>
            <div className="query-results-bar">
              <div className="query-results-tabs">
                {result.resultSets.map((rs, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className={`query-result-tab ${activeTab === idx ? 'active' : ''}`}
                    onClick={() => setActiveTab(idx)}
                  >
                    Result {idx + 1}{' '}
                    <span className="query-tab-count">
                      (<SlidingNumber value={rs.rowCount} />
                      {rs.truncated ? '+' : ''})
                    </span>
                  </button>
                ))}
                <button
                  type="button"
                  className={`query-result-tab ${activeTab === -1 ? 'active' : ''}`}
                  onClick={() => setActiveTab(-1)}
                >
                  Messages
                </button>
              </div>

              <div className="query-results-meta">
                {toastMsg && <span className="query-toast-pill">{toastMsg}</span>}
                <span className="query-status-badge">✓ {result.durationMs} ms</span>
                {activeResultSet && (
                  <>
                    <input
                      type="text"
                      className="query-filter-input"
                      placeholder="Filter result rows…"
                      value={rowFilter}
                      onChange={(e) => setRowFilter(e.target.value)}
                    />
                    <button
                      type="button"
                      className={`btn-action ${wrapCells ? 'active' : ''}`}
                      onClick={() => setWrapCells((v) => !v)}
                      title="Toggle multi-line cell wrapping"
                    >
                      Wrap
                    </button>
                    {hiddenCols.length > 0 && (
                      <button
                        type="button"
                        className="btn-action"
                        onClick={() => setHiddenCols([])}
                        title="Show all hidden columns"
                      >
                        Show Hidden ({hiddenCols.length})
                      </button>
                    )}
                    <AnimatePresence>
                      {(columnOrder || pinnedCols.length > 0 || Object.keys(colWidths).length > 0) && (
                        <motion.button
                          type="button"
                          className="btn-action"
                          initial={{ opacity: 0, scale: 0.9 }}
                          animate={{ opacity: 1, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.9 }}
                          transition={{ duration: 0.15 }}
                          onClick={() => {
                            setColumnOrder(null);
                            setPinnedCols([]);
                            setColWidths({});
                            setHiddenCols([]);
                          }}
                          title="Reset column order, pins, and widths"
                        >
                          Reset Cols
                        </motion.button>
                      )}
                    </AnimatePresence>

                    <div className="query-export-wrap" ref={exportMenuRef}>
                      <button
                        type="button"
                        className={`btn-action ${copiedData ? 'copied' : ''}`}
                        onClick={() => setShowExportMenu((v) => !v)}
                        disabled={displayedRows.length === 0}
                      >
                        {copiedData ? '✓ Copied' : 'Export ▾'}
                      </button>
                      {showExportMenu && (
                        <div className="query-export-menu">
                          <button type="button" onClick={handleExportCsv}>
                            Export CSV (.csv)
                          </button>
                          <button type="button" onClick={handleExportExcel}>
                            Export Excel (.xls)
                          </button>
                          <button type="button" onClick={() => { handleCopyJson(); setShowExportMenu(false); }}>
                            Copy JSON
                          </button>
                          <button type="button" onClick={handleCopyMarkdown}>
                            Copy Markdown Table
                          </button>
                          <button type="button" onClick={() => handleCopyInserts()}>
                            Copy SQL INSERTs
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                )}
                {editableTargetTable && (
                  <button
                    type="button"
                    className="query-tool-btn"
                    onClick={openInsertRowModal}
                    title={`Insert new row into ${editableTargetTable.schema}.${editableTargetTable.table}`}
                  >
                    + Insert Row
                  </button>
                )}
              </div>
            </div>

            {activeResultSet?.truncated && (
              <div className="query-truncation-banner">
                Showing first {activeResultSet.rows.length} of {activeResultSet.rowCount} rows. Increase row limit or add <code>TOP</code> / <code>WHERE</code> to narrow results.
              </div>
            )}

            {inspectedCell && (
              <div className="query-cell-inspector">
                <span className="query-cell-col">{inspectedCell.col}:</span>
                <code className="query-cell-val">{inspectedCell.value}</code>
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => setInspectedCell(null)}
                  title="Close inspector"
                >
                  ✕
                </button>
              </div>
            )}

            {activeTab === -1 ? (
              <div className="query-messages-view">
                <div className="query-msg-line success">
                  ✓ Command(s) completed successfully on <b>{result.database}</b> in {result.durationMs} ms.
                </div>
                <div className="query-msg-line">
                  Result sets returned: <b>{result.resultSets.length}</b>
                </div>
                <div className="query-msg-line">
                  Total rows affected: <b>{result.totalRowsAffected}</b>
                </div>
              </div>
            ) : activeResultSet ? (
              activeResultSet.columns.length === 0 ? (
                <div className="query-empty-state">
                  <p>Result set returned 0 columns.</p>
                </div>
              ) : (
                <div className="query-grid-split">
                <div className="query-table-wrap">
                  <table className={`query-table ${wrapCells ? 'wrap-cells' : ''}`}>
                    <thead>
                      <tr>
                        <th className="query-th-idx query-th-sticky-idx" title="Click any # cell to inspect row">#</th>
                        {visibleColumns.map((col, idx) => {
                          const activeBuilderSort =
                            syncStatus === 'synced'
                              ? builder.sorts.find(
                                  (s) => s.column.toLowerCase() === col.name.toLowerCase()
                                )?.direction
                              : undefined;
                          const sortDir =
                            activeBuilderSort ??
                            (gridSort?.col === col.name ? gridSort.dir : undefined);
                          const isDragging = draggedCol === col.name;
                          const isPinned = pinnedCols.includes(col.name);
                          const width = colWidths[col.name];

                          return (
                            <th
                              key={col.name || idx}
                              ref={(el) => {
                                if (col.name) thRefs.current[col.name] = el;
                              }}
                              style={{
                                width: width ? `${width}px` : undefined,
                                minWidth: width ? `${width}px` : undefined,
                                maxWidth: width ? `${width}px` : undefined,
                                left: isPinned ? `${pinnedLeftOffsets[col.name]}px` : undefined,
                              }}
                              onPointerDown={(e) => startHeaderPointerDrag(e, col.name, col.type)}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                setContextMenu({ kind: 'header', x: e.clientX, y: e.clientY, col: col.name });
                              }}
                              className={`query-th-sortable query-th-draggable ${
                                isDragging ? 'dragging' : ''
                              } ${isPinned ? 'pinned' : ''}`}
                              title="Click to sort • Drag to reorder • Right-click for Pin/Hide"
                            >
                              <motion.div
                                layout
                                layoutId={col.name ? `qcol-${col.name}` : undefined}
                                transition={{ type: 'spring', stiffness: 500, damping: 35 }}
                                className="query-th-inner"
                              >
                                <span className="query-drag-grip" aria-hidden="true">⋮⋮</span>
                                {isPinned && (
                                  <span className="query-pin-badge" title="Pinned">
                                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                      <line x1="12" y1="17" x2="12" y2="22" />
                                      <path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z" />
                                    </svg>
                                  </span>
                                )}
                                <span>{col.name || `(col ${idx + 1})`}</span>
                                {col.type && <span className="query-col-type">{col.type}</span>}
                                {sortDir && (
                                  <span className="query-sort-ind">
                                    {sortDir === 'ASC' ? '▲' : '▼'}
                                  </span>
                                )}
                              </motion.div>
                              <span
                                className="query-col-resizer"
                                onPointerDown={(e) => startColumnResize(e, col.name)}
                                title="Drag to resize column"
                              />
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {displayedRows.length === 0 ? (
                        <tr>
                          <td colSpan={visibleColumns.length + 1} className="query-no-rows">
                            {rowFilter ? 'No rows match the current filter.' : '0 rows returned.'}
                          </td>
                        </tr>
                      ) : (
                        <>
                        {displayedRows.slice(0, visibleRowLimit).map((row, rIdx) => (
                          <tr
                            key={rIdx}
                            className={selectedRow?.index === rIdx ? 'row-selected' : ''}
                          >
                            <td
                              className="query-td-idx query-td-sticky-idx"
                              onClick={() => setSelectedRow({ index: rIdx, row })}
                              title="Click to inspect full row"
                            >
                              {rIdx + 1}
                            </td>
                            {visibleColumns.map((col, cIdx) => {
                              const raw = row[col.name];
                              const isNull = raw === null || raw === undefined;
                              const isNum = typeof raw === 'number';
                              const isBool = typeof raw === 'boolean';
                              const text = formatCellText(raw);
                              const isPinned = pinnedCols.includes(col.name);
                              const width = colWidths[col.name];
                              return (
                                <td
                                  key={col.name || cIdx}
                                  style={{
                                    width: width ? `${width}px` : undefined,
                                    minWidth: width ? `${width}px` : undefined,
                                    maxWidth: width ? `${width}px` : undefined,
                                    left: isPinned ? `${pinnedLeftOffsets[col.name]}px` : undefined,
                                  }}
                                  className={`${isNum ? 'num' : ''} ${isNull ? 'is-null' : ''} ${
                                    draggedCol === col.name ? 'col-dragging-cell' : ''
                                  } ${isPinned ? 'pinned' : ''}`}
                                  title="Alt+Click to filter • Right-click for options"
                                  onClick={(e) => {
                                    if (e.altKey) {
                                      e.preventDefault();
                                      quickFilterByCell(col.name, '=', raw);
                                      return;
                                    }
                                    if (!isNull && text.length > 60) {
                                      setInspectedCell({ col: col.name, value: text });
                                    }
                                  }}
                                  onContextMenu={(e) => {
                                    e.preventDefault();
                                    setContextMenu({
                                      kind: 'cell',
                                      x: e.clientX,
                                      y: e.clientY,
                                      col: col.name,
                                      value: raw,
                                      row,
                                    });
                                  }}
                                >
                                  {isNull ? (
                                    <span className="null-pill">NULL</span>
                                  ) : isBool ? (
                                    <span className={`bool-pill ${raw ? 'true' : 'false'}`}>
                                      {String(raw)}
                                    </span>
                                  ) : (
                                    renderHighlighted(text)
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                        {displayedRows.length > visibleRowLimit && (
                          <tr>
                            <td colSpan={visibleColumns.length + 1} className="query-no-rows">
                              <button
                                type="button"
                                className="btn-action small"
                                onClick={() => setVisibleRowLimit((l) => l + 200)}
                              >
                                Show 200 more ({displayedRows.length - visibleRowLimit} remaining)
                              </button>
                            </td>
                          </tr>
                        )}
                        </>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Row Detail Drawer with JSON/XML Pretty Formatting */}
                <AnimatePresence>
                  {selectedRow && (
                    <motion.aside
                      className="query-row-drawer"
                      initial={{ width: 0, opacity: 0 }}
                      animate={{ width: 340, opacity: 1 }}
                      exit={{ width: 0, opacity: 0 }}
                      transition={{ type: 'spring', stiffness: 360, damping: 32 }}
                    >
                      <div className="query-row-drawer-head">
                        <span>Row #{selectedRow.index + 1}</span>
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button
                            type="button"
                            className="btn-action"
                            onClick={async () => {
                              await navigator.clipboard.writeText(
                                JSON.stringify(selectedRow.row, null, 2)
                              );
                              showToast('Copied row JSON');
                            }}
                          >
                            JSON
                          </button>
                          <button
                            type="button"
                            className="btn-action"
                            onClick={() => handleCopyInserts([selectedRow.row])}
                          >
                            INSERT
                          </button>
                          <button
                            type="button"
                            className="btn-icon"
                            onClick={() => setSelectedRow(null)}
                            title="Close drawer"
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                      <div className="query-row-drawer-body">
                        {orderedColumns.map((col) => {
                          const raw = selectedRow.row[col.name];
                          const text = formatCellText(raw);
                          const pretty =
                            raw !== null && raw !== undefined ? tryPrettyFormat(text) : null;
                          return (
                            <div key={col.name} className="query-drawer-field">
                              <div className="query-drawer-field-head">
                                <span className="query-drawer-col">{col.name}</span>
                                <button
                                  type="button"
                                  className="btn-text-reset"
                                  onClick={async () => {
                                    await navigator.clipboard.writeText(text);
                                    showToast(`Copied ${col.name}`);
                                  }}
                                >
                                  Copy
                                </button>
                              </div>
                              {pretty ? (
                                <pre className="query-drawer-pre">{pretty.text}</pre>
                              ) : (
                                <div className="query-drawer-val">{text}</div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </motion.aside>
                  )}
                </AnimatePresence>
                </div>
              )
            ) : null}
          </>
        )}
      </div>
      </div>
      )}

      {/* Context Menu for Columns & Cells */}
      {contextMenu && (
        <div
          className="query-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {contextMenu.kind === 'header' ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setPinnedCols((prev) =>
                    prev.includes(contextMenu.col)
                      ? prev.filter((c) => c !== contextMenu.col)
                      : [...prev, contextMenu.col]
                  );
                  setContextMenu(null);
                }}
              >
                {pinnedCols.includes(contextMenu.col) ? 'Unpin Column' : 'Pin Column to Left'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setHiddenCols((prev) => [...prev, contextMenu.col]);
                  setContextMenu(null);
                }}
              >
                Hide Column
              </button>
              <button
                type="button"
                onClick={async () => {
                  const inList = buildSqlInList(displayedRows, contextMenu.col);
                  await navigator.clipboard.writeText(inList);
                  setContextMenu(null);
                  showToast('Copied SQL IN (...) list');
                }}
              >
                Copy Values as IN (...)
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(formatCellText(contextMenu.value));
                  setContextMenu(null);
                  showToast('Copied cell value');
                }}
              >
                Copy Cell Value
              </button>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(JSON.stringify(contextMenu.row, null, 2));
                  setContextMenu(null);
                  showToast('Copied row JSON');
                }}
              >
                Copy Row as JSON
              </button>
              <button
                type="button"
                onClick={() => {
                  handleCopyInserts([contextMenu.row]);
                  setContextMenu(null);
                }}
              >
                Copy Row as SQL INSERT
              </button>
              <div className="query-ctx-sep" />
              <button
                type="button"
                onClick={() => {
                  quickFilterByCell(contextMenu.col, '=', contextMenu.value);
                  setContextMenu(null);
                }}
              >
                Filter: {contextMenu.col} = {formatCellText(contextMenu.value).slice(0, 18)}
              </button>
              <button
                type="button"
                onClick={() => {
                  quickFilterByCell(contextMenu.col, '!=', contextMenu.value);
                  setContextMenu(null);
                }}
              >
                Filter: {contextMenu.col} != {formatCellText(contextMenu.value).slice(0, 18)}
              </button>
              {editableTargetTable && (
                <>
                  <div className="query-ctx-sep" />
                  <button
                    type="button"
                    onClick={() => {
                      const isNull = contextMenu.value === null || contextMenu.value === undefined;
                      setEditingCell({
                        schema: editableTargetTable.schema,
                        table: editableTargetTable.table,
                        col: contextMenu.col,
                        row: contextMenu.row,
                        draft: isNull ? '' : formatCellText(contextMenu.value),
                        isNull,
                      });
                      setContextMenu(null);
                    }}
                  >
                    Edit Cell ({contextMenu.col})…
                  </button>
                  <button
                    type="button"
                    style={{ color: 'var(--del-fg)' }}
                    onClick={() => {
                      setDeletingRow({
                        schema: editableTargetTable.schema,
                        table: editableTargetTable.table,
                        row: contextMenu.row,
                      });
                      setContextMenu(null);
                    }}
                  >
                    Delete Row…
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}

      {/* Inline Cell Edit Modal */}
      {editingCell && (
        <div className="db-modal-overlay" style={{ zIndex: 120 }}>
          <div className="db-modal-backdrop" onClick={() => !mutatingRow && setEditingCell(null)} />
          <div className="dh-mutate-modal">
            <h3>
              Edit <code>{editingCell.schema}.{editingCell.table}</code> — <code>{editingCell.col}</code>
            </h3>
            <label className="dh-check-label" style={{ marginBottom: 8 }}>
              <input
                type="checkbox"
                checked={editingCell.isNull}
                onChange={(e) => setEditingCell((c) => (c ? { ...c, isNull: e.target.checked } : null))}
              />
              <span>Set value to NULL</span>
            </label>
            <input
              type="text"
              className="input-search"
              value={editingCell.draft}
              disabled={editingCell.isNull || mutatingRow}
              onChange={(e) => setEditingCell((c) => (c ? { ...c, draft: e.target.value } : null))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !mutatingRow) handleConfirmEditCell();
                if (e.key === 'Escape' && !mutatingRow) setEditingCell(null);
              }}
              autoFocus
            />
            <div className="dh-mutate-actions">
              <button
                type="button"
                className="dh-btn-secondary"
                onClick={() => setEditingCell(null)}
                disabled={mutatingRow}
              >
                Cancel
              </button>
              <button
                type="button"
                className="dh-btn-revert"
                onClick={handleConfirmEditCell}
                disabled={mutatingRow}
              >
                {mutatingRow ? 'Updating…' : 'Save Update'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Inline Row Delete Confirm Modal */}
      {deletingRow && (
        <div className="db-modal-overlay" style={{ zIndex: 120 }}>
          <div className="db-modal-backdrop" onClick={() => !mutatingRow && setDeletingRow(null)} />
          <div className="dh-mutate-modal">
            <h3>
              Delete row from <code>{deletingRow.schema}.{deletingRow.table}</code>?
            </h3>
            <p className="dh-mutate-note">
              If data tracking is enabled on this table, you can revert this deletion from the Data History tab.
            </p>
            <div className="dh-mutate-actions">
              <button
                type="button"
                className="dh-btn-secondary"
                onClick={() => setDeletingRow(null)}
                disabled={mutatingRow}
              >
                Cancel
              </button>
              <button
                type="button"
                className="dh-btn-revert"
                style={{ background: 'var(--del-fg)' }}
                onClick={handleConfirmDeleteRow}
                disabled={mutatingRow}
              >
                {mutatingRow ? 'Deleting…' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Inline Row Insert Modal */}
      {insertingRow && (
        <div className="db-modal-overlay" style={{ zIndex: 120 }}>
          <div className="db-modal-backdrop" onClick={() => !mutatingRow && setInsertingRow(null)} />
          <div className="dh-mutate-modal" style={{ width: 'min(540px, 94vw)', maxHeight: '82vh', overflow: 'hidden' }}>
            <h3>
              Insert Row into <code>{insertingRow.schema}.{insertingRow.table}</code>
            </h3>
            <p className="dh-mutate-note">
              Tick columns to include (leave identity/default columns unticked).
            </p>
            <div style={{ overflowY: 'auto', maxHeight: '52vh', display: 'flex', flexDirection: 'column', gap: 8, paddingRight: 4 }}>
              {insertingRow.columns.map((c) => {
                const inc = Boolean(insertingRow.included[c.name]);
                const isNull = Boolean(insertingRow.nulls[c.name]);
                return (
                  <div key={c.name} style={{ display: 'grid', gridTemplateColumns: '18px 1fr 56px 1.2fr', alignItems: 'center', gap: 8, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={inc}
                      onChange={(e) =>
                        setInsertingRow((prev) =>
                          prev ? { ...prev, included: { ...prev.included, [c.name]: e.target.checked } } : null
                        )
                      }
                    />
                    <span title={c.dataType} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      <b>{c.name}</b> <span style={{ color: 'var(--text-dim)' }}>({c.dataType})</span>
                    </span>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--text-muted)' }}>
                      <input
                        type="checkbox"
                        checked={isNull}
                        disabled={!inc || !c.isNullable}
                        onChange={(e) =>
                          setInsertingRow((prev) =>
                            prev ? { ...prev, nulls: { ...prev.nulls, [c.name]: e.target.checked } } : null
                          )
                        }
                      />
                      NULL
                    </label>
                    <input
                      type="text"
                      className="input-search"
                      disabled={!inc || isNull || mutatingRow}
                      value={insertingRow.values[c.name] ?? ''}
                      placeholder={inc ? (isNull ? 'NULL' : 'value') : 'default / identity'}
                      onChange={(e) =>
                        setInsertingRow((prev) =>
                          prev ? { ...prev, values: { ...prev.values, [c.name]: e.target.value } } : null
                        )
                      }
                    />
                  </div>
                );
              })}
            </div>
            <div className="dh-mutate-actions">
              <button
                type="button"
                className="dh-btn-secondary"
                onClick={() => setInsertingRow(null)}
                disabled={mutatingRow}
              >
                Cancel
              </button>
              <button
                type="button"
                className="dh-btn-revert"
                onClick={handleConfirmInsertRow}
                disabled={mutatingRow}
              >
                {mutatingRow ? 'Inserting…' : 'Insert Row'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Stored Procedure Runner Modal (Clean Overlay with BorderBeam) */}
      <AnimatePresence>
        {showSpRunner && (
          <motion.div
            className="db-modal-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
          >
            <div className="db-modal-backdrop" onClick={() => setShowSpRunner(false)} />
            <motion.div
              className="query-sp-modal"
              initial={{ opacity: 0, y: 16, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.97 }}
              transition={{ type: 'spring', stiffness: 340, damping: 28 }}
            >
              <BorderBeam duration={10} borderWidth={1.25} />
              <div className="query-sp-modal-header">
                <div className="query-title-badge">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="16 18 22 12 16 6" />
                    <polyline points="8 6 2 12 8 18" />
                  </svg>
                  <span>Stored Procedure Runner</span>
                  <span className="query-explorer-count">{procedures.length}</span>
                </div>
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => setShowSpRunner(false)}
                  title="Close (Esc)"
                >
                  ✕
                </button>
              </div>

              <div className="query-sp-modal-body">
                <div className="query-sp-left">
                  <input
                    type="text"
                    className="query-filter-input"
                    style={{ width: '100%' }}
                    placeholder="Search stored procedure…"
                    value={spSearch}
                    onChange={(e) => setSpSearch(e.target.value)}
                    autoFocus
                  />
                  <div className="query-sp-list">
                    {filteredProcedures.length === 0 ? (
                      <div className="qb-table-empty">
                        {procedures.length === 0
                          ? 'No stored procedures found in this database.'
                          : `No procedures matching "${spSearch}"`}
                      </div>
                    ) : (
                      filteredProcedures.map((sp) => {
                        const key = `${sp.schema}.${sp.name}`;
                        const active =
                          selectedSp && `${selectedSp.schema}.${selectedSp.name}` === key;
                        return (
                          <button
                            key={key}
                            type="button"
                            className={`qb-table-item ${active ? 'active' : ''}`}
                            onClick={() => {
                              setSelectedSp(sp);
                              setSpParamValues({});
                            }}
                          >
                            <span className="qb-table-item-name">
                              <span className="qb-table-schema">{sp.schema}.</span>
                              {sp.name}
                            </span>
                            <span className="query-col-type">{sp.params.length}p</span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>

                <div className="query-sp-right">
                  {!selectedSp ? (
                    <div className="qb-table-empty">
                      Select a stored procedure on the left to enter parameters and execute.
                    </div>
                  ) : (
                    <>
                      <div className="query-sp-head">
                        <span className="query-sp-title">
                          {selectedSp.schema}.{selectedSp.name}
                        </span>
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button
                            type="button"
                            className="btn-action"
                            onClick={() => {
                              const execSql = buildSpExecSql(selectedSp, spParamValues);
                              syncFromSql(execSql);
                              setShowSpRunner(false);
                            }}
                          >
                            Insert EXEC
                          </button>
                          <button
                            type="button"
                            className="btn-run-query"
                            onClick={() => {
                              const execSql = buildSpExecSql(selectedSp, spParamValues);
                              syncFromSql(execSql);
                              setShowSpRunner(false);
                              runQueryText(execSql);
                            }}
                            disabled={running}
                          >
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                              <polygon points="5 3 19 12 5 21 5 3" />
                            </svg>
                            <span>Execute SP</span>
                          </button>
                        </div>
                      </div>

                      {selectedSp.params.length === 0 ? (
                        <div className="query-sp-noparams">
                          This stored procedure takes no parameters. Click <b>Execute SP</b> to run.
                        </div>
                      ) : (
                        <div className="query-sp-params">
                          {selectedSp.params.map((p) => (
                            <div key={p.name} className="query-sp-param-row">
                              <label className="query-sp-param-label">
                                <span>{p.name}</span>
                                <span className="query-col-type">{p.dataType}</span>
                                {p.isOutput && <span className="query-col-type">OUT</span>}
                              </label>
                              <input
                                type="text"
                                className="query-filter-input query-sp-param-input"
                                placeholder={
                                  p.hasDefault ? 'Default (leave blank)' : 'NULL (leave blank)'
                                }
                                value={spParamValues[p.name] ?? ''}
                                onChange={(e) =>
                                  setSpParamValues((prev) => ({
                                    ...prev,
                                    [p.name]: e.target.value,
                                  }))
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    const execSql = buildSpExecSql(selectedSp, spParamValues);
                                    syncFromSql(execSql);
                                    setShowSpRunner(false);
                                    runQueryText(execSql);
                                  }
                                }}
                              />
                            </div>
                          ))}
                        </div>
                      )}

                      <pre className="query-sp-preview">
                        {buildSpExecSql(selectedSp, spParamValues)}
                      </pre>
                    </>
                  )}
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Smooth Motion Floating Drag Pill */}
      <AnimatePresence>
        {dragState?.active && (
          <motion.div
            className="query-drag-ghost"
            initial={{ scale: 0.92, opacity: 0 }}
            animate={{ scale: 1.05, opacity: 1 }}
            exit={{ scale: 0.9, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 520, damping: 30 }}
            style={{ left: dragState.x, top: dragState.y }}
          >
            <span className="query-drag-grip">⋮⋮</span>
            <span>{dragState.col}</span>
            {dragState.type && <span className="query-col-type">{dragState.type}</span>}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
