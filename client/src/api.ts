import type {
  Entry,
  HistoryRow,
  ObjectRow,
  DatabaseInfo,
  QueryExecutionResult,
  SchemaObjectInfo,
  SchemaProcedureInfo,
  TrackedTableInfo,
  DataHistoryRow,
} from './types';

let currentDb = localStorage.getItem('sql_chronicle_active_db') || '';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (currentDb) {
    headers['X-Database-Name'] = currentDb;
  }
  const r = await fetch(url, { ...init, headers });
  if (!r.ok) {
    let msg = r.statusText;
    try {
      msg = (await r.json()).error || msg;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  return r.json();
}

function get<T>(url: string): Promise<T> {
  return requestJson<T>(url);
}

function post<T>(url: string, body: unknown): Promise<T> {
  return requestJson<T>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function del<T>(url: string): Promise<T> {
  return requestJson<T>(url, { method: 'DELETE' });
}

const qs = (o: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  Object.entries(o).forEach(([k, v]) => v !== undefined && v !== '' && p.set(k, String(v)));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const api = {
  setDatabase: (db: string) => {
    currentDb = db;
    if (db) {
      localStorage.setItem('sql_chronicle_active_db', db);
    } else {
      localStorage.removeItem('sql_chronicle_active_db');
    }
  },
  getDatabase: () => currentDb,
  databases: () => get<DatabaseInfo[]>('/api/databases'),
  setupDatabase: (dbName: string) =>
    post<{ success: boolean; database: string; message: string }>(
      `/api/databases/${encodeURIComponent(dbName)}/setup`,
      {}
    ),
  objects: (search: string, type: string, searchContent?: boolean) =>
    get<ObjectRow[]>(
      `/api/objects${qs({ search, type, searchContent: searchContent ? '1' : undefined })}`
    ),
  timeline: (schema: string, name: string) =>
    get<HistoryRow[]>(
      schema
        ? `/api/objects/${encodeURIComponent(schema)}/${encodeURIComponent(name)}/timeline`
        : `/api/objects/${encodeURIComponent(name)}/timeline`
    ),
  activity: (f: {
    login?: string;
    type?: string;
    search?: string;
    searchContent?: boolean;
    from?: string;
    to?: string;
    top?: number;
  }) =>
    get<HistoryRow[]>(
      `/api/activity${qs({
        ...f,
        searchContent: f.searchContent ? '1' : undefined,
        top: f.top ?? 200,
      })}`
    ),
  entry: (id: number) => get<Entry>(`/api/entries/${id}`),
  logins: () => get<string[]>('/api/logins'),
  executeDdl: (schema: string, name: string, sql: string) =>
    post<{ success: boolean; message: string }>('/api/objects/execute', { schema, name, sql }),
  executeQuery: (sql: string, maxRows = 500) =>
    post<QueryExecutionResult>('/api/query/execute', { sql, maxRows }),
  querySchema: () => get<SchemaObjectInfo[]>('/api/query/schema'),
  queryProcedures: () => get<SchemaProcedureInfo[]>('/api/query/procedures'),
  trackedTables: () => get<TrackedTableInfo[]>('/api/data-history/tables'),
  enableDataTracking: (schema: string, table: string) =>
    post<{ success: boolean; message: string }>('/api/data-history/tables/enable', { schema, table }),
  disableDataTracking: (schema: string, table: string) =>
    post<{ success: boolean; message: string }>('/api/data-history/tables/disable', { schema, table }),
  enableAllDataTracking: () =>
    post<{ success: boolean; enabledCount: number; totalTables: number }>('/api/data-history/tables/enable-all', {}),
  dataHistory: (f: {
    schema?: string;
    table?: string;
    operation?: string;
    search?: string;
    showReverted?: boolean;
    top?: number;
  }) =>
    get<DataHistoryRow[]>(
      `/api/data-history${qs({
        schema: f.schema,
        table: f.table,
        operation: f.operation,
        search: f.search,
        showReverted: f.showReverted === false ? '0' : '1',
        top: f.top ?? 200,
      })}`
    ),
  revertDataRow: (id: number) =>
    post<{ success: boolean; revertedCount: number; message: string }>(`/api/data-history/${id}/revert`, {}),
  revertDataBatch: (batchId: string) =>
    post<{ success: boolean; revertedCount: number; message: string }>(
      `/api/data-history/batch/${encodeURIComponent(batchId)}/revert`,
      {}
    ),
  mutateGridRow: (payload: {
    action: 'insert' | 'update' | 'delete';
    schema: string;
    table: string;
    row: Record<string, unknown>;
    column?: string;
    newValue?: unknown;
  }) =>
    post<{ success: boolean; affected: number; message: string }>('/api/query/mutate-row', payload),
  purgeDataHistory: (olderThanDays = 30, onlyReverted = true) =>
    post<{ success: boolean; deletedCount: number; message: string }>('/api/data-history/purge', {
      olderThanDays,
      onlyReverted,
    }),
  resetAllHistory: () =>
    post<{ success: boolean; ddlDeleted: number; dataDeleted: number; message: string }>(
      '/api/history/reset',
      {}
    ),
  ignoredSources: () =>
    get<{
      rules: Array<{ ruleType: 'APP' | 'LOGIN' | 'HOST'; pattern: string }>;
      suggestions: { apps: string[]; logins: string[]; hosts: string[] };
    }>('/api/ignored-sources'),
  addIgnoredSource: (ruleType: 'APP' | 'LOGIN' | 'HOST', pattern: string) =>
    post<{ success: boolean; ruleType: 'APP' | 'LOGIN' | 'HOST'; pattern: string }>(
      '/api/ignored-sources',
      { ruleType, pattern }
    ),
  removeIgnoredSource: (ruleType: 'APP' | 'LOGIN' | 'HOST', pattern: string) =>
    del<{ success: boolean; ruleType: 'APP' | 'LOGIN' | 'HOST'; pattern: string }>(
      `/api/ignored-sources?ruleType=${encodeURIComponent(ruleType)}&pattern=${encodeURIComponent(pattern)}`
    ),
};
