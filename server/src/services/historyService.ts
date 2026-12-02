import fs from 'node:fs';
import path from 'node:path';
import {
  historyRepository,
  ActivityFilter,
  DataHistoryRow,
  TableColumnMeta,
} from '../repositories/historyRepository';
import { listDatabases, DatabaseInfo, getCurrentDb } from '../config/db';

const SYSTEM_DBS = new Set(['master', 'model', 'msdb', 'tempdb']);
const installedDataAuditDbs = new Set<string>();
const pendingDataAuditInstalls = new Map<string, Promise<void>>();

/** Split a T-SQL script containing GO batch separators into executable batches. */
export function splitSqlBatches(sqlText: string): string[] {
  return sqlText
    .replace(/\r\n/g, '\n')
    .split(/^[ \t]*GO[ \t]*(?:--.*)?$/gim)
    .map((b) => b.trim())
    .filter(Boolean);
}

function resolveSqlScript(relPath: string): string {
  const roots = [
    path.resolve(__dirname, '../../..'),
    path.resolve(__dirname, '../..'),
    process.cwd(),
    path.resolve(process.cwd(), '..'),
  ];
  for (const root of roots) {
    const candidate = path.join(root, relPath);
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new HttpError(500, `Setup script not found: ${relPath}`);
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max);

const str = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t : null;
};

const date = (v: unknown): Date | undefined => {
  const s = str(v);
  if (!s) return undefined;
  const d = new Date(s);
  if (isNaN(d.getTime())) throw new HttpError(400, `Invalid date: ${s}`);
  return d;
};

const boolFlag = (v: unknown): boolean => v === true || v === 'true' || v === '1';

/** Strip leading SQL line/block comments (including nested block comments) and whitespace. */
function stripLeadingSqlComments(sqlText: string): string {
  let s = sqlText.trimStart();
  while (s.length > 0) {
    if (s.startsWith('--')) {
      const nl = s.indexOf('\n');
      s = nl === -1 ? '' : s.slice(nl + 1).trimStart();
    } else if (s.startsWith('/*')) {
      let depth = 1;
      let i = 2;
      while (i < s.length && depth > 0) {
        if (s[i] === '/' && s[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (s[i] === '*' && s[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      s = depth > 0 ? '' : s.slice(i).trimStart();
    } else {
      break;
    }
  }
  return s;
}

/** Validate that executeDdl only runs a single CREATE OR ALTER / ALTER routine targeting schema.name. */
export function validateExecuteDdlSql(schema: string, name: string, code: string): void {
  if (/^[ \t]*GO[ \t]*(?:--.*)?$/im.test(code)) {
    throw new HttpError(400, 'Multi-batch GO statements are not allowed in DDL execution');
  }
  const body = stripLeadingSqlComments(code);
  const m = body.match(
    /^(?:CREATE\s+OR\s+ALTER|ALTER)\s+(PROCEDURE|PROC|VIEW|FUNCTION|TRIGGER)\s+(?:(\[[^\]]+\]|[A-Za-z_@#][A-Za-z0-9_@#$]*)\s*\.\s*)?(\[[^\]]+\]|[A-Za-z_@#][A-Za-z0-9_@#$]*)/i
  );
  if (!m) {
    throw new HttpError(
      400,
      'Only single CREATE OR ALTER / ALTER statements for PROCEDURE, VIEW, FUNCTION, or TRIGGER are allowed'
    );
  }
  // Views cannot contain multiple semicolon-separated statements; reject trailing SQL after ';'
  if (m[1].toUpperCase() === 'VIEW') {
    const withoutStrings = body.replace(/'(?:''|[^'])*'/g, "''");
    const semiIdx = withoutStrings.indexOf(';');
    if (semiIdx !== -1 && stripLeadingSqlComments(withoutStrings.slice(semiIdx + 1)).length > 0) {
      throw new HttpError(400, 'Multiple statements are not allowed in VIEW execution');
    }
  }
  const unbracket = (ident: string) => ident.replace(/^\[|\]$/g, '').toLowerCase();
  const targetSchema = m[2] ? unbracket(m[2]) : 'dbo';
  const targetName = unbracket(m[3]);
  if (targetSchema !== schema.toLowerCase() || targetName !== name.toLowerCase()) {
    throw new HttpError(
      400,
      `SQL target '${targetSchema}.${targetName}' does not match '${schema}.${name}'`
    );
  }
}

export const historyService = {
  listObjects(q: Record<string, unknown>) {
    const top = clamp(Number(q.top) || 300, 1, 1000);
    return historyRepository.listObjects(str(q.search), str(q.type), top, boolFlag(q.searchContent));
  },

  getTimeline(schema: string, name: string) {
    if (!name) throw new HttpError(400, 'name is required');
    return historyRepository.getTimeline(schema ?? '', name);
  },

  getActivity(q: Record<string, unknown>) {
    const f: ActivityFilter = {
      top: clamp(Number(q.top) || 100, 1, 1000),
      login: str(q.login) ?? undefined,
      type: str(q.type) ?? undefined,
      search: str(q.search) ?? undefined,
      searchContent: boolFlag(q.searchContent),
      from: date(q.from),
      to: date(q.to),
    };
    return historyRepository.getActivity(f);
  },

  async getEntry(id: number) {
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid id');
    const e = await historyRepository.getEntry(id);
    if (!e) throw new HttpError(404, 'Entry not found');
    return e;
  },

  getLogins() {
    return historyRepository.getLogins();
  },

  listDatabases(): Promise<DatabaseInfo[]> {
    return listDatabases();
  },

  async setupDatabase(dbName: unknown): Promise<{ success: boolean; database: string; message: string }> {
    const name = str(dbName);
    if (!name) throw new HttpError(400, 'Database name is required');
    if (SYSTEM_DBS.has(name.toLowerCase())) {
      throw new HttpError(400, `Cannot install DDL tracking on system database '${name}'`);
    }

    const dbs = await listDatabases();
    if (!dbs.some((d) => d.name === name)) {
      throw new HttpError(404, `Database '${name}' not found or not online`);
    }

    const ddlScript = fs.readFileSync(resolveSqlScript('DdlHistory.sql'), 'utf8');
    const procsScript = fs.readFileSync(resolveSqlScript('sql/02_viewer_procs.sql'), 'utf8');
    const batches = [...splitSqlBatches(ddlScript), ...splitSqlBatches(procsScript)];

    await historyRepository.setupAudit(name, batches);
    return {
      success: true,
      database: name,
      message: `DDL tracking enabled on ${name}`,
    };
  },

  async executeDdl(schema: unknown, name: unknown, sqlText: unknown) {
    if (process.env.READ_ONLY === 'true') {
      throw new HttpError(403, 'DDL execution is disabled in READ_ONLY mode');
    }
    const s = str(schema);
    const n = str(name);
    const code = str(sqlText);
    if (!s || !n) throw new HttpError(400, 'schema and name are required');
    if (!code) throw new HttpError(400, 'sql is required');
    validateExecuteDdlSql(s, n, code);
    return historyRepository.executeDdl(s, n, code);
  },

  async executeQuery(sqlText: unknown, maxRowsRaw?: unknown) {
    const code = str(sqlText);
    if (!code) throw new HttpError(400, 'sql is required');

    const batches = splitSqlBatches(code).filter((b) => stripLeadingSqlComments(b).length > 0);
    if (batches.length === 0) throw new HttpError(400, 'sql is required');

    if (process.env.READ_ONLY === 'true') {
      for (const batch of batches) {
        const body = stripLeadingSqlComments(batch);
        if (!/^(?:SELECT|WITH)\b/i.test(body)) {
          throw new HttpError(403, 'Only SELECT/WITH queries are allowed in READ_ONLY mode');
        }
      }
    }

    const parsedMax = Number(maxRowsRaw);
    const maxRows = clamp(Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : 500, 1, 2000);
    return historyRepository.executeQuery(batches, maxRows);
  },

  getSchemaMetadata() {
    return historyRepository.getSchemaMetadata();
  },

  getProceduresMetadata() {
    return historyRepository.getProceduresMetadata();
  },

  async ensureDataAudit() {
    const dbKey = getCurrentDb() || process.env.DB_NAME || 'master';
    if (installedDataAuditDbs.has(dbKey)) return;

    let pending = pendingDataAuditInstalls.get(dbKey);
    if (!pending) {
      pending = (async () => {
        const installed = await historyRepository.hasDataAuditInstalled();
        if (!installed) {
          const ddlScript = fs.readFileSync(resolveSqlScript('DdlHistory.sql'), 'utf8');
          const procsScript = fs.readFileSync(resolveSqlScript('sql/02_viewer_procs.sql'), 'utf8');
          const batches = [...splitSqlBatches(ddlScript), ...splitSqlBatches(procsScript)];
          await historyRepository.runBatchesOnCurrentDb(batches);
        }
        const envSeeds: Array<['APP' | 'LOGIN' | 'HOST', string]> = [
          ['APP', process.env.IGNORED_APPS ?? ''],
          ['LOGIN', process.env.IGNORED_LOGINS ?? ''],
          ['HOST', process.env.IGNORED_HOSTS ?? ''],
        ];
        for (const [ruleType, raw] of envSeeds) {
          for (const pattern of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
            await historyRepository.addIgnoredSource(ruleType, pattern);
          }
        }
        installedDataAuditDbs.add(dbKey);
      })().finally(() => {
        pendingDataAuditInstalls.delete(dbKey);
      });
      pendingDataAuditInstalls.set(dbKey, pending);
    }
    await pending;
  },

  async listTrackedTables() {
    await this.ensureDataAudit();
    return historyRepository.listTrackedTables();
  },

  async enableDataTracking(schemaRaw: unknown, tableRaw: unknown) {
    if (process.env.READ_ONLY === 'true') {
      throw new HttpError(403, 'Modifying tracking triggers is disabled in READ_ONLY mode');
    }
    const schema = str(schemaRaw);
    const table = str(tableRaw);
    if (!schema || !table) throw new HttpError(400, 'schema and table are required');
    await this.ensureDataAudit();
    await historyRepository.enableDataTracking(schema, table);
    return { success: true, message: `Data tracking enabled on ${schema}.${table}` };
  },

  async disableDataTracking(schemaRaw: unknown, tableRaw: unknown) {
    if (process.env.READ_ONLY === 'true') {
      throw new HttpError(403, 'Modifying tracking triggers is disabled in READ_ONLY mode');
    }
    const schema = str(schemaRaw);
    const table = str(tableRaw);
    if (!schema || !table) throw new HttpError(400, 'schema and table are required');
    await this.ensureDataAudit();
    await historyRepository.disableDataTracking(schema, table);
    return { success: true, message: `Data tracking disabled on ${schema}.${table}` };
  },

  async enableAllDataTracking() {
    if (process.env.READ_ONLY === 'true') {
      throw new HttpError(403, 'Modifying tracking triggers is disabled in READ_ONLY mode');
    }
    await this.ensureDataAudit();
    const tables = await historyRepository.listTrackedTables();
    const untracked = tables.filter((t) => !t.IsTracked);
    const CONCURRENCY = 5;
    for (let i = 0; i < untracked.length; i += CONCURRENCY) {
      await Promise.all(
        untracked.slice(i, i + CONCURRENCY).map((t) =>
          historyRepository.enableDataTracking(t.SchemaName, t.TableName)
        )
      );
    }
    return { success: true, enabledCount: untracked.length, totalTables: tables.length };
  },

  async getDataHistory(q: Record<string, unknown>) {
    await this.ensureDataAudit();
    const opRaw = str(q.operation)?.toUpperCase();
    const operation = opRaw === 'UPDATE' || opRaw === 'DELETE' ? opRaw : undefined;
    return historyRepository.getDataHistory({
      schema: str(q.schema) ?? undefined,
      table: str(q.table) ?? undefined,
      operation,
      login: str(q.login) ?? undefined,
      search: str(q.search) ?? undefined,
      showReverted: q.showReverted === '0' || q.showReverted === 'false' ? false : true,
      top: clamp(Number(q.top) || 200, 1, 1000),
    });
  },

  async revertDataHistory(id: number) {
    if (process.env.READ_ONLY === 'true') {
      throw new HttpError(403, 'Revert is disabled in READ_ONLY mode');
    }
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid DataHistoryId');
    const entry = await historyRepository.getDataHistoryById(id);
    if (!entry) throw new HttpError(404, 'Data history entry not found');
    if (entry.IsReverted) throw new HttpError(400, 'This operation has already been reverted');

    const columns = await historyRepository.getTableColumnsMeta(entry.SchemaName, entry.TableName);
    if (columns.length === 0) {
      throw new HttpError(404, `Target table ${entry.SchemaName}.${entry.TableName} not found`);
    }
    const built = buildRevertStatement(entry, columns);
    try {
      const revertedCount = await historyRepository.executeRevertStatements([
        { dataHistoryId: entry.DataHistoryId, sqlText: built.sql, params: built.params },
      ]);
      return { success: true, revertedCount, message: `Reverted ${entry.Operation} on ${entry.SchemaName}.${entry.TableName}` };
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('REVERT_CONFLICT:')) {
        throw new HttpError(409, err.message.replace('REVERT_CONFLICT: ', ''));
      }
      throw err;
    }
  },

  async revertDataHistoryBatch(batchIdRaw: unknown) {
    if (process.env.READ_ONLY === 'true') {
      throw new HttpError(403, 'Revert is disabled in READ_ONLY mode');
    }
    const batchId = str(batchIdRaw);
    if (!batchId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(batchId)) {
      throw new HttpError(400, 'Invalid BatchId');
    }
    const entries = await historyRepository.getDataHistoryByBatch(batchId);
    if (entries.length === 0) {
      throw new HttpError(404, 'No pending (unreverted) entries found for this batch');
    }
    const colCache = new Map<string, TableColumnMeta[]>();
    const statements: Array<{
      dataHistoryId: number;
      sqlText: string;
      params: Array<{ name: string; value: unknown; dataType: string }>;
    }> = [];

    for (const entry of entries) {
      const key = `${entry.SchemaName}.${entry.TableName}`;
      let columns = colCache.get(key);
      if (!columns) {
        columns = await historyRepository.getTableColumnsMeta(entry.SchemaName, entry.TableName);
        if (columns.length === 0) {
          throw new HttpError(404, `Target table ${key} not found`);
        }
        colCache.set(key, columns);
      }
      const built = buildRevertStatement(entry, columns);
      statements.push({ dataHistoryId: entry.DataHistoryId, sqlText: built.sql, params: built.params });
    }

    try {
      const revertedCount = await historyRepository.executeRevertStatements(statements);
      return {
        success: true,
        revertedCount,
        message: `Reverted ${revertedCount} row${revertedCount === 1 ? '' : 's'} in batch`,
      };
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('REVERT_CONFLICT:')) {
        throw new HttpError(409, err.message.replace('REVERT_CONFLICT: ', ''));
      }
      throw err;
    }
  },

  async mutateGridRow(input: {
    action?: unknown;
    schema?: unknown;
    table?: unknown;
    row?: unknown;
    column?: unknown;
    newValue?: unknown;
  }) {
    if (process.env.READ_ONLY === 'true') {
      throw new HttpError(403, 'Row mutations are disabled in READ_ONLY mode');
    }
    const action = str(input.action)?.toLowerCase();
    const schema = str(input.schema);
    const table = str(input.table);
    if (action !== 'insert' && action !== 'update' && action !== 'delete') {
      throw new HttpError(400, 'action must be "insert", "update", or "delete"');
    }
    if (!schema || !table) throw new HttpError(400, 'schema and table are required');
    if (!input.row || typeof input.row !== 'object' || Array.isArray(input.row)) {
      throw new HttpError(400, 'row object is required');
    }

    const columns = await historyRepository.getTableColumnsMeta(schema, table);
    if (columns.length === 0) {
      throw new HttpError(404, `Table ${schema}.${table} not found`);
    }

    const built = buildRowMutationStatement(
      {
        action,
        schema,
        table,
        row: input.row as Record<string, unknown>,
        column: str(input.column) ?? undefined,
        newValue: input.newValue,
      },
      columns
    );

    const affected = await historyRepository.executeRowMutation(built.sql, built.params);
    if (affected === 0) {
      throw new HttpError(409, 'Target row not found or already modified');
    }
    const verb = action === 'delete' ? 'Deleted' : action === 'insert' ? 'Inserted' : 'Updated';
    return {
      success: true,
      affected,
      message: `${verb} ${affected} row in ${schema}.${table}`,
    };
  },

  async purgeDataHistory(olderThanDaysRaw: unknown, onlyRevertedRaw: unknown) {
    if (process.env.READ_ONLY === 'true') {
      throw new HttpError(403, 'Purge is disabled in READ_ONLY mode');
    }
    const parsed = olderThanDaysRaw === undefined || olderThanDaysRaw === null ? 30 : Number(olderThanDaysRaw);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 3650) {
      throw new HttpError(400, 'olderThanDays must be an integer between 0 and 3650');
    }
    const onlyReverted = onlyRevertedRaw === false || onlyRevertedRaw === 'false' || onlyRevertedRaw === '0' ? false : true;
    await this.ensureDataAudit();
    const deletedCount = await historyRepository.purgeDataHistory(parsed, onlyReverted);
    return {
      success: true,
      deletedCount,
      message: `Purged ${deletedCount} data history row${deletedCount === 1 ? '' : 's'}`,
    };
  },

  async resetAllHistory() {
    if (process.env.READ_ONLY === 'true') {
      throw new HttpError(403, 'Resetting history is disabled in READ_ONLY mode');
    }
    const { ddlDeleted, dataDeleted } = await historyRepository.resetAllHistory();
    return {
      success: true,
      ddlDeleted,
      dataDeleted,
      message: `Cleared ${ddlDeleted} DDL and ${dataDeleted} data history row(s)`,
    };
  },

  async listIgnoredSources() {
    await this.ensureDataAudit();
    return historyRepository.listIgnoredSources();
  },

  async addIgnoredSource(ruleTypeRaw: unknown, patternRaw: unknown) {
    const ruleType = parseIgnoreRuleType(ruleTypeRaw);
    const pattern = str(patternRaw);
    if (!pattern) throw new HttpError(400, 'pattern is required');
    if (pattern.length > 128) throw new HttpError(400, 'pattern must be 128 characters or less');
    await this.ensureDataAudit();
    await historyRepository.addIgnoredSource(ruleType, pattern);
    return { success: true, ruleType, pattern };
  },

  async removeIgnoredSource(ruleTypeRaw: unknown, patternRaw: unknown) {
    const ruleType = parseIgnoreRuleType(ruleTypeRaw);
    const pattern = str(patternRaw);
    if (!pattern) throw new HttpError(400, 'pattern is required');
    await this.ensureDataAudit();
    await historyRepository.removeIgnoredSource(ruleType, pattern);
    return { success: true, ruleType, pattern };
  },
};

function parseIgnoreRuleType(raw: unknown): 'APP' | 'LOGIN' | 'HOST' {
  const v = str(raw)?.toUpperCase();
  if (v === 'APP' || v === 'LOGIN' || v === 'HOST') return v;
  throw new HttpError(400, 'ruleType must be APP, LOGIN, or HOST');
}

function bracketIdent(name: string): string {
  return `[${name.replace(/]/g, ']]')}]`;
}

/** Build a parameterized T-SQL INSERT or UPDATE statement to revert a logged DELETE or UPDATE row. */
export function buildRevertStatement(
  entry: Pick<DataHistoryRow, 'Operation' | 'SchemaName' | 'TableName' | 'PrimaryKeyJson' | 'OldRowJson' | 'NewRowJson'>,
  columns: TableColumnMeta[]
): { sql: string; params: Array<{ name: string; value: unknown; dataType: string }> } {
  if (!entry.OldRowJson) {
    throw new HttpError(400, 'Missing OldRowJson snapshot; cannot revert');
  }
  let oldRow: Record<string, unknown>;
  try {
    oldRow = JSON.parse(entry.OldRowJson) as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'Invalid OldRowJson snapshot');
  }

  const target = `${bracketIdent(entry.SchemaName)}.${bracketIdent(entry.TableName)}`;
  const params: Array<{ name: string; value: unknown; dataType: string }> = [];

  if (entry.Operation === 'DELETE') {
    const insertCols = columns.filter(
      (c) => !c.isComputed && !c.isRowVersion && Object.prototype.hasOwnProperty.call(oldRow, c.name)
    );
    if (insertCols.length === 0) {
      throw new HttpError(400, 'No insertable columns found to revert DELETE');
    }
    const hasIdentity = insertCols.some((c) => c.isIdentity);
    const colList = insertCols.map((c) => bracketIdent(c.name)).join(', ');
    const valList = insertCols
      .map((c, idx) => {
        const pName = `p${idx}`;
        params.push({ name: pName, value: oldRow[c.name], dataType: c.dataType });
        return `@${pName}`;
      })
      .join(', ');

    const insertSql = `INSERT INTO ${target} (${colList}) VALUES (${valList});`;
    const sqlText = hasIdentity
      ? `SET IDENTITY_INSERT ${target} ON; ${insertSql} SET IDENTITY_INSERT ${target} OFF;`
      : insertSql;
    return { sql: sqlText, params };
  }

  if (entry.Operation === 'UPDATE') {
    const setCols = columns.filter(
      (c) =>
        !c.isIdentity &&
        !c.isComputed &&
        !c.isRowVersion &&
        Object.prototype.hasOwnProperty.call(oldRow, c.name)
    );
    if (setCols.length === 0) {
      throw new HttpError(400, 'No updatable columns found to revert UPDATE');
    }

    const setClause = setCols
      .map((c, idx) => {
        const pName = `s${idx}`;
        params.push({ name: pName, value: oldRow[c.name], dataType: c.dataType });
        return `${bracketIdent(c.name)} = @${pName}`;
      })
      .join(', ');

    let pkRow: Record<string, unknown> | null = null;
    if (entry.PrimaryKeyJson) {
      try {
        pkRow = JSON.parse(entry.PrimaryKeyJson) as Record<string, unknown>;
      } catch {
        pkRow = null;
      }
    }

    const pkCols = columns.filter((c) => c.isPrimaryKey);
    const whereParts: string[] = [];
    let topClause = '';

    if (pkCols.length > 0 && pkRow && pkCols.every((c) => Object.prototype.hasOwnProperty.call(pkRow, c.name))) {
      pkCols.forEach((c, idx) => {
        const val = pkRow![c.name];
        if (val === null || val === undefined) {
          whereParts.push(`${bracketIdent(c.name)} IS NULL`);
        } else {
          const pName = `w${idx}`;
          params.push({ name: pName, value: val, dataType: c.dataType });
          whereParts.push(`${bracketIdent(c.name)} = @${pName}`);
        }
      });
    } else {
      topClause = 'TOP (1) ';
      let newRow: Record<string, unknown> = oldRow;
      if (entry.NewRowJson) {
        try {
          newRow = JSON.parse(entry.NewRowJson) as Record<string, unknown>;
        } catch {
          newRow = oldRow;
        }
      }
      const matchCols = columns.filter(
        (c) =>
          !c.isComputed &&
          !c.isRowVersion &&
          Object.prototype.hasOwnProperty.call(newRow, c.name)
      );
      if (matchCols.length === 0) {
        throw new HttpError(400, 'Cannot build WHERE clause to revert UPDATE without PK or row values');
      }
      matchCols.forEach((c, idx) => {
        const val = newRow[c.name];
        if (val === null || val === undefined) {
          whereParts.push(`${bracketIdent(c.name)} IS NULL`);
        } else {
          const pName = `w${idx}`;
          params.push({ name: pName, value: val, dataType: c.dataType });
          whereParts.push(`${bracketIdent(c.name)} = @${pName}`);
        }
      });
    }

    return {
      sql: `UPDATE ${topClause}${target} SET ${setClause} WHERE ${whereParts.join(' AND ')};`,
      params,
    };
  }

  throw new HttpError(400, `Unsupported operation for revert: ${entry.Operation}`);
}

/** Build a parameterized INSERT, UPDATE, or DELETE statement for inline grid CRUD. */
export function buildRowMutationStatement(
  input: {
    action: 'insert' | 'update' | 'delete';
    schema: string;
    table: string;
    row: Record<string, unknown>;
    column?: string;
    newValue?: unknown;
  },
  columns: TableColumnMeta[]
): { sql: string; params: Array<{ name: string; value: unknown; dataType: string }> } {
  const target = `${bracketIdent(input.schema)}.${bracketIdent(input.table)}`;
  const params: Array<{ name: string; value: unknown; dataType: string }> = [];

  if (input.action === 'insert') {
    const insertCols = columns.filter(
      (c) =>
        !c.isIdentity &&
        !c.isComputed &&
        !c.isRowVersion &&
        Object.prototype.hasOwnProperty.call(input.row, c.name)
    );
    if (insertCols.length === 0) {
      throw new HttpError(400, 'No insertable columns provided');
    }
    const colList = insertCols.map((c) => bracketIdent(c.name)).join(', ');
    const valList = insertCols
      .map((c, idx) => {
        const pName = `i${idx}`;
        params.push({ name: pName, value: input.row[c.name] ?? null, dataType: c.dataType });
        return `@${pName}`;
      })
      .join(', ');
    return {
      sql: `INSERT INTO ${target} (${colList}) VALUES (${valList});`,
      params,
    };
  }

  const pkCols = columns.filter((c) => c.isPrimaryKey);
  const whereCols =
    pkCols.length > 0 && pkCols.every((c) => Object.prototype.hasOwnProperty.call(input.row, c.name))
      ? pkCols
      : columns.filter(
          (c) =>
            !c.isComputed &&
            !c.isRowVersion &&
            Object.prototype.hasOwnProperty.call(input.row, c.name)
        );

  if (whereCols.length === 0) {
    throw new HttpError(400, 'Cannot identify target row without primary key or matching columns');
  }

  const topClause = pkCols.length > 0 && whereCols === pkCols ? '' : 'TOP (1) ';
  const whereParts = whereCols.map((c, idx) => {
    const val = input.row[c.name];
    if (val === null || val === undefined) {
      return `${bracketIdent(c.name)} IS NULL`;
    }
    const pName = `w${idx}`;
    params.push({ name: pName, value: val, dataType: c.dataType });
    return `${bracketIdent(c.name)} = @${pName}`;
  });

  if (input.action === 'delete') {
    return {
      sql: `DELETE ${topClause}FROM ${target} WHERE ${whereParts.join(' AND ')};`,
      params,
    };
  }

  if (!input.column) {
    throw new HttpError(400, 'column is required for update');
  }
  const colMeta = columns.find((c) => c.name.toLowerCase() === input.column!.toLowerCase());
  if (!colMeta) {
    throw new HttpError(400, `Column '${input.column}' does not exist on ${input.schema}.${input.table}`);
  }
  if (colMeta.isIdentity || colMeta.isComputed || colMeta.isRowVersion) {
    throw new HttpError(400, `Column '${colMeta.name}' is read-only and cannot be updated`);
  }

  params.unshift({
    name: 'v0',
    value: input.newValue === undefined ? null : input.newValue,
    dataType: colMeta.dataType,
  });

  return {
    sql: `UPDATE ${topClause}${target} SET ${bracketIdent(colMeta.name)} = @v0 WHERE ${whereParts.join(' AND ')};`,
    params,
  };
}
