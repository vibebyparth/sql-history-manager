export interface DatabaseInfo {
  name: string;
  isSystem: boolean;
  hasAudit: boolean;
  changeCount: number;
  objectCount: number;
}

export interface ObjectRow {
  SchemaName: string;
  ObjectName: string;
  ObjectType: string;
  LatestVersion: number;
  ChangeCount: number;
  LastChanged: string;
  LastLogin: string;
  IsDropped: boolean;
}

export interface HistoryRow {
  HistoryId: number;
  VersionNo: number;
  EventTime: string;
  EventType: string;
  SchemaName: string;
  ObjectName: string;
  ObjectType: string;
  LoginName: string;
  HostName: string;
  AppName: string;
}

export interface Entry extends HistoryRow {
  DatabaseName: string;
  CommandText: string | null;
  ObjectDefinition: string | null;
  PrevHistoryId: number | null;
}

export interface QueryColumn {
  name: string;
  type?: string;
}

export interface QueryResultSet {
  columns: QueryColumn[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
}

export interface QueryExecutionResult {
  database: string;
  durationMs: number;
  resultSets: QueryResultSet[];
  rowsAffected: number[];
  totalRowsAffected: number;
}

export interface SchemaColumnInfo {
  name: string;
  dataType: string;
  isNullable: boolean;
}

export interface SchemaObjectInfo {
  schema: string;
  name: string;
  type: 'TABLE' | 'VIEW';
  columns: SchemaColumnInfo[];
}

export interface ProcParamInfo {
  name: string;
  dataType: string;
  isOutput: boolean;
  hasDefault: boolean;
}

export interface SchemaProcedureInfo {
  schema: string;
  name: string;
  params: ProcParamInfo[];
}

export interface TrackedTableInfo {
  SchemaName: string;
  TableName: string;
  IsTracked: boolean;
  HasPrimaryKey: boolean;
  HistoryCount: number;
}

export interface DataHistoryRow {
  DataHistoryId: number;
  BatchId: string;
  EventTime: string;
  Operation: 'UPDATE' | 'DELETE';
  SchemaName: string;
  TableName: string;
  PrimaryKeyJson: string | null;
  OldRowJson: string | null;
  NewRowJson: string | null;
  LoginName: string | null;
  HostName: string | null;
  AppName: string | null;
  IsReverted: boolean;
  RevertedAt: string | null;
  RevertedBy: string | null;
}

export type View =
  | { kind: 'empty' }
  | { kind: 'show'; id: number }
  | { kind: 'compare'; a: number; b: number }
  | { kind: 'query' }
  | { kind: 'schema_compare' };
