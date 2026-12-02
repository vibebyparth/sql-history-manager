import { getCurrentDb, getPool, sql } from '../config/db';

export interface ObjectRow {
  SchemaName: string;
  ObjectName: string;
  ObjectType: string;
  LatestVersion: number;
  ChangeCount: number;
  LastChanged: Date;
  LastLogin: string;
  IsDropped: boolean;
}

export interface HistoryRow {
  HistoryId: number;
  VersionNo: number;
  EventTime: Date;
  EventType: string;
  SchemaName: string;
  ObjectName: string;
  ObjectType: string;
  LoginName: string;
  HostName: string;
  AppName: string;
}

export interface EntryRow extends HistoryRow {
  DatabaseName: string;
  CommandText: string | null;
  ObjectDefinition: string | null;
  PrevHistoryId: number | null;
}

export interface ActivityFilter {
  top: number;
  login?: string;
  type?: string;
  search?: string;
  searchContent?: boolean;
  from?: Date;
  to?: Date;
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
  EventTime: Date;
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
  RevertedAt: Date | null;
  RevertedBy: string | null;
}

export interface DataHistoryFilter {
  schema?: string;
  table?: string;
  operation?: string;
  login?: string;
  search?: string;
  showReverted?: boolean;
  top: number;
}

export interface TableColumnMeta {
  name: string;
  dataType: string;
  isIdentity: boolean;
  isComputed: boolean;
  isRowVersion: boolean;
  isPrimaryKey: boolean;
}

export const historyRepository = {
  async listObjects(
    search: string | null,
    type: string | null,
    top: number,
    searchContent = false
  ): Promise<ObjectRow[]> {
    const pool = await getPool();
    const req = pool
      .request()
      .input('Search', sql.NVarChar(200), search)
      .input('ObjectType', sql.NVarChar(60), type)
      .input('Top', sql.Int, top);
    if (searchContent) {
      req.input('SearchContent', sql.Bit, 1);
    }
    const r = await req.execute<ObjectRow>('audit.usp_ListObjects');
    return r.recordset;
  },

  async getTimeline(schema: string, name: string): Promise<HistoryRow[]> {
    const pool = await getPool();
    if (!schema) {
      const r = await pool
        .request()
        .input('ObjectName', sql.NVarChar(128), name)
        .query<HistoryRow>(`
          SELECT HistoryId, VersionNo, EventTime, EventType, SchemaName, ObjectName, ObjectType,
                 LoginName, HostName, AppName
          FROM audit.DdlHistory
          WHERE (SchemaName IS NULL OR SchemaName = N'') AND ObjectName = @ObjectName
          ORDER BY VersionNo DESC;
        `);
      return r.recordset;
    }
    const r = await pool
      .request()
      .input('SchemaName', sql.NVarChar(128), schema)
      .input('ObjectName', sql.NVarChar(128), name)
      .execute<HistoryRow>('audit.usp_GetTimeline');
    return r.recordset;
  },

  async getActivity(f: ActivityFilter): Promise<HistoryRow[]> {
    const pool = await getPool();
    const req = pool
      .request()
      .input('Top', sql.Int, f.top)
      .input('LoginName', sql.NVarChar(128), f.login ?? null)
      .input('ObjectType', sql.NVarChar(60), f.type ?? null)
      .input('Search', sql.NVarChar(200), f.search ?? null)
      .input('From', sql.DateTime2, f.from ?? null)
      .input('To', sql.DateTime2, f.to ?? null);
    if (f.searchContent) {
      req.input('SearchContent', sql.Bit, 1);
    }
    const r = await req.execute<HistoryRow>('audit.usp_GetActivity');
    return r.recordset;
  },

  async getEntry(id: number): Promise<EntryRow | null> {
    const pool = await getPool();
    const r = await pool
      .request()
      .input('HistoryId', sql.BigInt, id)
      .execute<EntryRow>('audit.usp_GetEntry');
    return r.recordset[0] ?? null;
  },

  async getLogins(): Promise<string[]> {
    const pool = await getPool();
    const r = await pool.request().execute<{ LoginName: string }>('audit.usp_GetLogins');
    return r.recordset.map((x) => x.LoginName);
  },

  async executeDdl(schema: string, name: string, code: string): Promise<{ success: boolean; message: string }> {
    const pool = await getPool();
    await pool.request().batch(code);
    return {
      success: true,
      message: `Successfully updated ${schema}.${name}`,
    };
  },

  async setupAudit(dbName: string, batches: string[]): Promise<void> {
    const pool = await getPool(dbName);
    for (const batch of batches) {
      await pool.request().batch(batch);
    }
  },

  async executeQuery(batches: string[], maxRows: number): Promise<QueryExecutionResult> {
    const pool = await getPool();
    const database = getCurrentDb() || process.env.DB_NAME || 'master';
    const start = Date.now();
    const resultSets: QueryResultSet[] = [];
    const rowsAffected: number[] = [];

    for (const batch of batches) {
      const batchResult = await new Promise<{
        sets: QueryResultSet[];
        affected: number[];
      }>((resolve, reject) => {
        const req = pool.request();
        req.stream = true;
        const sets: QueryResultSet[] = [];
        const affected: number[] = [];
        let currentSet: QueryResultSet | null = null;
        let cancelled = false;

        req.on('recordset', (columnsMeta: Record<string, { name?: string; type?: { name?: string } | string }>) => {
          const colMeta = columnsMeta ? Object.values(columnsMeta) : [];
          const columns: QueryColumn[] = colMeta.map((c) => ({
            name: String(c.name ?? ''),
            type:
              typeof c.type === 'string'
                ? c.type
                : typeof c.type === 'function'
                  ? c.type.name
                  : c.type?.name,
          }));
          currentSet = { columns, rows: [], rowCount: 0, truncated: false };
          sets.push(currentSet);
        });

        req.on('row', (row: Record<string, unknown>) => {
          if (!currentSet) {
            currentSet = {
              columns: Object.keys(row).map((name) => ({ name })),
              rows: [],
              rowCount: 0,
              truncated: false,
            };
            sets.push(currentSet);
          }
          currentSet.rowCount++;
          if (currentSet.rows.length < maxRows) {
            const out: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(row)) {
              if (Buffer.isBuffer(v)) {
                out[k] = '0x' + v.toString('hex').toUpperCase();
              } else if (typeof v === 'bigint') {
                out[k] = v.toString();
              } else {
                out[k] = v;
              }
            }
            currentSet.rows.push(out);
          } else {
            currentSet.truncated = true;
            if (!cancelled && batches.length === 1) {
              cancelled = true;
              req.cancel();
            }
          }
        });

        req.on('rowsaffected', (n: number) => {
          if (typeof n === 'number' && n >= 0) affected.push(n);
        });

        req.on('error', (err: Error & { code?: string }) => {
          if (cancelled && (err.code === 'ECANCEL' || /cancel/i.test(err.message))) {
            return;
          }
          reject(err);
        });

        req.on('done', (doneResult?: { rowsAffected?: number[] }) => {
          if (affected.length === 0 && Array.isArray(doneResult?.rowsAffected)) {
            for (const n of doneResult.rowsAffected) {
              if (typeof n === 'number' && n >= 0) affected.push(n);
            }
          }
          resolve({ sets, affected });
        });

        req.query(batch);
      });

      rowsAffected.push(...batchResult.affected);
      resultSets.push(...batchResult.sets);
    }

    return {
      database,
      durationMs: Date.now() - start,
      resultSets,
      rowsAffected,
      totalRowsAffected: rowsAffected.reduce((sum, n) => sum + n, 0),
    };
  },

  async getSchemaMetadata(): Promise<SchemaObjectInfo[]> {
    const pool = await getPool();
    const r = await pool.request().query<{
      SchemaName: string;
      ObjectName: string;
      ObjectType: 'TABLE' | 'VIEW';
      ColumnName: string;
      DataType: string;
      IsNullable: boolean;
    }>(`
      SELECT
        s.name AS SchemaName,
        o.name AS ObjectName,
        CASE o.type WHEN 'U' THEN 'TABLE' ELSE 'VIEW' END AS ObjectType,
        c.name AS ColumnName,
        t.name AS DataType,
        c.is_nullable AS IsNullable
      FROM sys.objects o
      JOIN sys.schemas s ON s.schema_id = o.schema_id
      JOIN sys.columns c ON c.object_id = o.object_id
      JOIN sys.types t ON t.user_type_id = c.user_type_id
      WHERE o.type IN ('U', 'V') AND o.is_ms_shipped = 0
      ORDER BY s.name, o.name, c.column_id
    `);

    const map = new Map<string, SchemaObjectInfo>();
    for (const row of r.recordset) {
      const key = `${row.SchemaName}.${row.ObjectName}`;
      let entry = map.get(key);
      if (!entry) {
        entry = {
          schema: row.SchemaName,
          name: row.ObjectName,
          type: row.ObjectType,
          columns: [],
        };
        map.set(key, entry);
      }
      entry.columns.push({
        name: row.ColumnName,
        dataType: row.DataType,
        isNullable: Boolean(row.IsNullable),
      });
    }
    return Array.from(map.values());
  },

  async getProceduresMetadata(): Promise<SchemaProcedureInfo[]> {
    const pool = await getPool();
    const r = await pool.request().query<{
      SchemaName: string;
      ProcName: string;
      ParamName: string | null;
      DataType: string | null;
      IsOutput: boolean | null;
      HasDefault: boolean | null;
    }>(`
      SELECT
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
      ORDER BY s.name, o.name, p.parameter_id
    `);

    const map = new Map<string, SchemaProcedureInfo>();
    for (const row of r.recordset) {
      const key = `${row.SchemaName}.${row.ProcName}`;
      let entry = map.get(key);
      if (!entry) {
        entry = { schema: row.SchemaName, name: row.ProcName, params: [] };
        map.set(key, entry);
      }
      if (row.ParamName) {
        entry.params.push({
          name: row.ParamName,
          dataType: row.DataType || 'nvarchar',
          isOutput: Boolean(row.IsOutput),
          hasDefault: Boolean(row.HasDefault),
        });
      }
    }
    return Array.from(map.values());
  },

  async hasDataAuditInstalled(): Promise<boolean> {
    const pool = await getPool();
    const r = await pool.request().query<{ ok: number }>(
      `SELECT CASE WHEN OBJECT_ID('audit.DataHistory') IS NOT NULL
                    AND OBJECT_ID('audit.usp_GetDataHistory') IS NOT NULL
                    AND OBJECT_ID('audit.usp_EnableDataTracking') IS NOT NULL
                    AND OBJECT_ID('audit.usp_PurgeDataHistory') IS NOT NULL
                    AND OBJECT_ID('audit.IgnoredSources') IS NOT NULL
                    AND OBJECT_ID('audit.usp_RefreshDataTracking') IS NOT NULL
                    AND EXISTS (
                        SELECT 1 FROM sys.triggers t
                        JOIN sys.sql_modules m ON m.object_id = t.object_id
                        WHERE t.parent_class = 0 AND t.name = N'trg_DdlHistory'
                          AND m.definition LIKE N'%trg_AuditData_%'
                    )
                   THEN 1 ELSE 0 END AS ok`
    );
    return r.recordset[0]?.ok === 1;
  },

  async runBatchesOnCurrentDb(batches: string[]): Promise<void> {
    const pool = await getPool();
    for (const batch of batches) {
      await pool.request().batch(batch);
    }
  },

  async listTrackedTables(): Promise<TrackedTableInfo[]> {
    const pool = await getPool();
    const r = await pool.request().execute<TrackedTableInfo>('audit.usp_ListTrackedTables');
    return r.recordset;
  },

  async enableDataTracking(schema: string, table: string): Promise<void> {
    const pool = await getPool();
    await pool
      .request()
      .input('SchemaName', sql.NVarChar(128), schema)
      .input('TableName', sql.NVarChar(128), table)
      .execute('audit.usp_EnableDataTracking');
  },

  async disableDataTracking(schema: string, table: string): Promise<void> {
    const pool = await getPool();
    await pool
      .request()
      .input('SchemaName', sql.NVarChar(128), schema)
      .input('TableName', sql.NVarChar(128), table)
      .execute('audit.usp_DisableDataTracking');
  },

  async getDataHistory(f: DataHistoryFilter): Promise<DataHistoryRow[]> {
    const pool = await getPool();
    const r = await pool
      .request()
      .input('SchemaName', sql.NVarChar(128), f.schema ?? null)
      .input('TableName', sql.NVarChar(128), f.table ?? null)
      .input('Operation', sql.NVarChar(10), f.operation ?? null)
      .input('LoginName', sql.NVarChar(128), f.login ?? null)
      .input('Search', sql.NVarChar(200), f.search ?? null)
      .input('ShowReverted', sql.Bit, f.showReverted === false ? 0 : 1)
      .input('Top', sql.Int, f.top)
      .execute<DataHistoryRow>('audit.usp_GetDataHistory');
    return r.recordset;
  },

  async getDataHistoryById(id: number): Promise<DataHistoryRow | null> {
    const pool = await getPool();
    const r = await pool
      .request()
      .input('Id', sql.BigInt, id)
      .query<DataHistoryRow>(
        `SELECT DataHistoryId, CAST(BatchId AS NVARCHAR(36)) AS BatchId, EventTime, Operation,
                SchemaName, TableName, PrimaryKeyJson, OldRowJson, NewRowJson,
                LoginName, HostName, AppName, IsReverted, RevertedAt, RevertedBy
         FROM audit.DataHistory WHERE DataHistoryId = @Id`
      );
    return r.recordset[0] ?? null;
  },

  async getDataHistoryByBatch(batchId: string): Promise<DataHistoryRow[]> {
    const pool = await getPool();
    const r = await pool
      .request()
      .input('BatchId', sql.UniqueIdentifier, batchId)
      .query<DataHistoryRow>(
        `SELECT DataHistoryId, CAST(BatchId AS NVARCHAR(36)) AS BatchId, EventTime, Operation,
                SchemaName, TableName, PrimaryKeyJson, OldRowJson, NewRowJson,
                LoginName, HostName, AppName, IsReverted, RevertedAt, RevertedBy
         FROM audit.DataHistory
         WHERE BatchId = @BatchId AND IsReverted = 0
         ORDER BY DataHistoryId DESC`
      );
    return r.recordset;
  },

  async getTableColumnsMeta(schema: string, table: string): Promise<TableColumnMeta[]> {
    const pool = await getPool();
    const r = await pool
      .request()
      .input('SchemaName', sql.NVarChar(128), schema)
      .input('TableName', sql.NVarChar(128), table)
      .query<{
        name: string;
        dataType: string;
        isIdentity: boolean;
        isComputed: boolean;
        systemTypeId: number;
        isPrimaryKey: boolean;
      }>(`
        SELECT
          c.name,
          t.name AS dataType,
          c.is_identity AS isIdentity,
          c.is_computed AS isComputed,
          c.system_type_id AS systemTypeId,
          CAST(CASE WHEN pk.column_id IS NOT NULL THEN 1 ELSE 0 END AS BIT) AS isPrimaryKey
        FROM sys.columns c
        JOIN sys.types t ON t.user_type_id = c.user_type_id
        JOIN sys.tables tb ON tb.object_id = c.object_id
        JOIN sys.schemas s ON s.schema_id = tb.schema_id
        LEFT JOIN (
          SELECT ic.object_id, ic.column_id
          FROM sys.indexes ix
          JOIN sys.index_columns ic ON ic.object_id = ix.object_id AND ic.index_id = ix.index_id
          WHERE ix.is_primary_key = 1
        ) pk ON pk.object_id = c.object_id AND pk.column_id = c.column_id
        WHERE s.name = @SchemaName AND tb.name = @TableName
        ORDER BY c.column_id
      `);
    return r.recordset.map((c) => ({
      name: c.name,
      dataType: c.dataType,
      isIdentity: Boolean(c.isIdentity),
      isComputed: Boolean(c.isComputed),
      isRowVersion: c.systemTypeId === 189 || c.dataType === 'timestamp' || c.dataType === 'rowversion',
      isPrimaryKey: Boolean(c.isPrimaryKey),
    }));
  },

  async executeRevertStatements(
    statements: Array<{
      dataHistoryId: number;
      sqlText: string;
      params: Array<{ name: string; value: unknown; dataType: string }>;
    }>
  ): Promise<number> {
    const pool = await getPool();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      let revertedCount = 0;
      for (const stmt of statements) {
        const req = bindTypedParams(new sql.Request(tx), stmt.params);
        const res = await req.query(stmt.sqlText);
        const affected = res.rowsAffected.reduce((sum, n) => sum + (n > 0 ? n : 0), 0);
        if (affected === 0) {
          throw new Error(
            `REVERT_CONFLICT: Row for DataHistoryId #${stmt.dataHistoryId} could not be matched (it may have been deleted or modified).`
          );
        }

        await new sql.Request(tx)
          .input('Id', sql.BigInt, stmt.dataHistoryId)
          .query(
            `UPDATE audit.DataHistory
             SET IsReverted = 1, RevertedAt = SYSDATETIME(), RevertedBy = ORIGINAL_LOGIN()
             WHERE DataHistoryId = @Id`
          );
        revertedCount++;
      }
      await tx.commit();
      return revertedCount;
    } catch (err) {
      await tx.rollback().catch(() => undefined);
      throw err;
    }
  },

  async executeRowMutation(
    sqlText: string,
    params: Array<{ name: string; value: unknown; dataType: string }>
  ): Promise<number> {
    const pool = await getPool();
    const req = bindTypedParams(pool.request(), params);
    const res = await req.query(sqlText);
    return res.rowsAffected.reduce((sum, n) => sum + (n > 0 ? n : 0), 0);
  },

  async purgeDataHistory(olderThanDays: number, onlyReverted: boolean): Promise<number> {
    const pool = await getPool();
    const r = await pool
      .request()
      .input('OlderThanDays', sql.Int, olderThanDays)
      .input('OnlyReverted', sql.Bit, onlyReverted ? 1 : 0)
      .execute<{ DeletedCount: number }>('audit.usp_PurgeDataHistory');
    return r.recordset[0]?.DeletedCount ?? 0;
  },

  async resetAllHistory(): Promise<{ ddlDeleted: number; dataDeleted: number }> {
    const pool = await getPool();
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      const r = await new sql.Request(tx).query<{ ddlDeleted: number; dataDeleted: number }>(`
        DECLARE @ddl INT = 0, @data INT = 0;
        IF OBJECT_ID('audit.DataHistory', 'U') IS NOT NULL
        BEGIN
          DELETE FROM audit.DataHistory;
          SET @data = @@ROWCOUNT;
        END
        IF OBJECT_ID('audit.DdlHistory', 'U') IS NOT NULL
        BEGIN
          DELETE FROM audit.DdlHistory;
          SET @ddl = @@ROWCOUNT;
        END
        SELECT @ddl AS ddlDeleted, @data AS dataDeleted;
      `);
      await tx.commit();
      return r.recordset[0] ?? { ddlDeleted: 0, dataDeleted: 0 };
    } catch (err) {
      try {
        await tx.rollback();
      } catch {
        /* ignore */
      }
      throw err;
    }
  },

  async listIgnoredSources(): Promise<{
    rules: Array<{ ruleType: 'APP' | 'LOGIN' | 'HOST'; pattern: string }>;
    suggestions: { apps: string[]; logins: string[]; hosts: string[] };
  }> {
    const pool = await getPool();
    const rulesRes = await pool.request().query<{
      RuleType: 'APP' | 'LOGIN' | 'HOST';
      Pattern: string;
    }>(
      `IF OBJECT_ID('audit.IgnoredSources', 'U') IS NOT NULL
         SELECT RuleType, Pattern FROM audit.IgnoredSources ORDER BY RuleType, Pattern;`
    );
    const sugRes = await pool.request().query<{
      Kind: 'APP' | 'LOGIN' | 'HOST';
      Val: string;
    }>(
      `SELECT DISTINCT Kind, Val FROM (
         SELECT 'APP' AS Kind, AppName AS Val FROM audit.DdlHistory WHERE AppName IS NOT NULL AND AppName <> N''
         UNION
         SELECT 'LOGIN', LoginName FROM audit.DdlHistory WHERE LoginName IS NOT NULL AND LoginName <> N''
         UNION
         SELECT 'HOST', HostName FROM audit.DdlHistory WHERE HostName IS NOT NULL AND HostName <> N''
         UNION
         SELECT 'APP', AppName FROM audit.DataHistory WHERE AppName IS NOT NULL AND AppName <> N''
         UNION
         SELECT 'LOGIN', LoginName FROM audit.DataHistory WHERE LoginName IS NOT NULL AND LoginName <> N''
         UNION
         SELECT 'HOST', HostName FROM audit.DataHistory WHERE HostName IS NOT NULL AND HostName <> N''
       ) s
       ORDER BY Kind, Val;`
    );
    const apps: string[] = [];
    const logins: string[] = [];
    const hosts: string[] = [];
    for (const row of sugRes.recordset ?? []) {
      if (row.Kind === 'APP') apps.push(row.Val);
      else if (row.Kind === 'LOGIN') logins.push(row.Val);
      else if (row.Kind === 'HOST') hosts.push(row.Val);
    }
    return {
      rules: (rulesRes.recordset ?? []).map((r) => ({ ruleType: r.RuleType, pattern: r.Pattern })),
      suggestions: { apps, logins, hosts },
    };
  },

  async addIgnoredSource(ruleType: 'APP' | 'LOGIN' | 'HOST', pattern: string): Promise<void> {
    const pool = await getPool();
    await pool
      .request()
      .input('RuleType', sql.NVarChar(20), ruleType)
      .input('Pattern', sql.NVarChar(128), pattern)
      .query(
        `IF NOT EXISTS (SELECT 1 FROM audit.IgnoredSources WHERE RuleType = @RuleType AND Pattern = @Pattern)
           INSERT INTO audit.IgnoredSources (RuleType, Pattern) VALUES (@RuleType, @Pattern);`
      );
  },

  async removeIgnoredSource(ruleType: 'APP' | 'LOGIN' | 'HOST', pattern: string): Promise<void> {
    const pool = await getPool();
    await pool
      .request()
      .input('RuleType', sql.NVarChar(20), ruleType)
      .input('Pattern', sql.NVarChar(128), pattern)
      .query(`DELETE FROM audit.IgnoredSources WHERE RuleType = @RuleType AND Pattern = @Pattern;`);
  },
};

function bindTypedParams(
  req: sql.Request,
  params: Array<{ name: string; value: unknown; dataType: string }>
): sql.Request {
  for (const p of params) {
    const dt = p.dataType.toLowerCase();
    if (p.value === null || p.value === undefined) {
      req.input(p.name, null);
    } else if ((dt === 'binary' || dt === 'varbinary') && typeof p.value === 'string') {
      const buf = /^0x[0-9a-f]*$/i.test(p.value)
        ? Buffer.from(p.value.slice(2), 'hex')
        : Buffer.from(p.value, 'base64');
      req.input(p.name, sql.VarBinary, buf);
    } else if (
      (dt === 'date' || dt === 'datetime' || dt === 'datetime2' || dt === 'smalldatetime') &&
      typeof p.value === 'string'
    ) {
      // Pass TZ-less SQL/ISO date strings directly so SQL Server parses wall-clock time without UTC shift
      if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(p.value)) {
        const parsed = new Date(p.value);
        req.input(p.name, isNaN(parsed.getTime()) ? p.value : parsed);
      } else {
        req.input(p.name, p.value);
      }
    } else if (dt === 'uniqueidentifier' && typeof p.value === 'string') {
      req.input(p.name, sql.UniqueIdentifier, p.value);
    } else {
      req.input(p.name, p.value);
    }
  }
  return req;
}
