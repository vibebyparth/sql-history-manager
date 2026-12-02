import { buildRows, identifyChunks, stats, type Row, type Stats } from './diffRows';

export type SchemaObjectType =
  | 'TABLE'
  | 'VIEW'
  | 'PROCEDURE'
  | 'FUNCTION'
  | 'TRIGGER'
  | 'INDEX'
  | 'TYPE'
  | 'SYNONYM'
  | 'OTHER';

export interface ParsedSchemaObject {
  key: string;
  schema: string;
  name: string;
  type: SchemaObjectType;
  sql: string;
}

export type CompareStatus = 'missing_in_dev' | 'modified' | 'extra_in_dev' | 'identical';

export type ObjectDecision = 'accept_prod' | 'keep_dev';
export type ChunkDecision = 'accept_prod' | 'keep_dev';

export interface ComparedObject {
  key: string;
  schema: string;
  name: string;
  type: SchemaObjectType;
  status: CompareStatus;
  prodSql: string;
  devSql: string;
  rows: Row[];
  stats: Stats;
}

export interface SchemaCompareSummary {
  total: number;
  missingInDev: number;
  modified: number;
  extraInDev: number;
  identical: number;
}

const stripBrackets = (id: string) => id.replace(/^\[|\]$/g, '').trim();

function normalizeObjectType(rawType: string): SchemaObjectType {
  const t = rawType.toUpperCase().trim();
  if (t === 'TABLE') return 'TABLE';
  if (t === 'VIEW') return 'VIEW';
  if (t === 'PROC' || t === 'PROCEDURE') return 'PROCEDURE';
  if (t === 'FUNCTION') return 'FUNCTION';
  if (t === 'TRIGGER') return 'TRIGGER';
  if (t === 'INDEX') return 'INDEX';
  if (t === 'TYPE') return 'TYPE';
  if (t === 'SYNONYM') return 'SYNONYM';
  return 'OTHER';
}

function splitBatches(sql: string): string[] {
  const normalized = sql.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const batches: string[] = [];
  let current: string[] = [];

  for (const line of lines) {
    if (/^\s*GO\s*(?:--.*)?$/i.test(line)) {
      const chunk = current.join('\n').trim();
      if (chunk) batches.push(chunk);
      current = [];
    } else {
      current.push(line);
    }
  }
  const tail = current.join('\n').trim();
  if (tail) batches.push(tail);

  // If there was only 1 batch without GO, check if it contains multiple top-level CREATE statements
  if (batches.length === 1) {
    const single = batches[0];
    const parts = splitTopLevelCreates(single);
    if (parts.length > 1) return parts;
  }

  return batches;
}

function splitTopLevelCreates(sql: string): string[] {
  const lines = sql.split('\n');
  const createStartRe =
    /^\s*CREATE\s+(?:OR\s+ALTER\s+)?(?:(?:UNIQUE|CLUSTERED|NONCLUSTERED)\s+)*(?:TABLE|VIEW|PROC|PROCEDURE|FUNCTION|TRIGGER|INDEX|TYPE|SYNONYM)\s+(?!#)/i;

  const indices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (createStartRe.test(lines[i])) {
      indices.push(i);
    }
  }
  if (indices.length <= 1) return [sql];

  const out: string[] = [];
  for (let i = 0; i < indices.length; i++) {
    // Include leading comment block immediately preceding CREATE if any
    let start = indices[i];
    if (i === 0) start = 0;
    const end = i + 1 < indices.length ? indices[i + 1] : lines.length;
    const chunk = lines.slice(start, end).join('\n').trim();
    if (chunk) out.push(chunk);
  }
  return out;
}

function extractObjectHeader(batch: string): {
  type: SchemaObjectType;
  schema: string;
  name: string;
} | null {
  // Strip leading comments and SET/USE preamble lines to locate CREATE/ALTER header
  const cleaned = batch
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ');

  const createMatch = cleaned.match(
    /\bCREATE\s+(?:OR\s+ALTER\s+)?(TABLE|VIEW|PROC|PROCEDURE|FUNCTION|TRIGGER|TYPE|SYNONYM)\s+(?:(\[[^\]]+\]|[\w$]+)\.)?(\[[^\]]+\]|[\w$]+)/i
  );
  if (createMatch) {
    const type = normalizeObjectType(createMatch[1]);
    const schema = createMatch[2] ? stripBrackets(createMatch[2]) : 'dbo';
    const name = stripBrackets(createMatch[3]);
    return { type, schema, name };
  }

  const indexMatch = cleaned.match(
    /\bCREATE\s+(?:UNIQUE\s+)?(?:CLUSTERED\s+|NONCLUSTERED\s+)?INDEX\s+(\[[^\]]+\]|[\w$]+)\s+ON\s+(?:(\[[^\]]+\]|[\w$]+)\.)?(\[[^\]]+\]|[\w$]+)/i
  );
  if (indexMatch) {
    const idxName = stripBrackets(indexMatch[1]);
    const tblSchema = indexMatch[2] ? stripBrackets(indexMatch[2]) : 'dbo';
    const tblName = stripBrackets(indexMatch[3]);
    return { type: 'INDEX', schema: tblSchema, name: `${tblName}.${idxName}` };
  }

  const alterTableMatch = cleaned.match(
    /\bALTER\s+TABLE\s+(?:(\[[^\]]+\]|[\w$]+)\.)?(\[[^\]]+\]|[\w$]+)/i
  );
  if (alterTableMatch) {
    const schema = alterTableMatch[1] ? stripBrackets(alterTableMatch[1]) : 'dbo';
    const name = stripBrackets(alterTableMatch[2]);
    return { type: 'TABLE', schema, name };
  }

  return null;
}

/**
 * Parse a SQL Server schema script into discrete objects keyed by TYPE:SCHEMA.NAME.
 * Ignores pure SET/USE-only preamble batches when real objects exist; falls back to
 * a single (Full Script) entry if no DDL objects are recognized.
 */
export function parseSchemaObjects(sql: string): ParsedSchemaObject[] {
  const trimmed = (sql || '').trim();
  if (!trimmed) return [];

  const batches = splitBatches(trimmed);
  const map = new Map<string, ParsedSchemaObject>();
  const unparsed: string[] = [];

  for (const batch of batches) {
    const header = extractObjectHeader(batch);
    if (!header) {
      // Ignore pure USE/SET/PRINT/comment boilerplate when other objects exist
      const stripped = batch
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/--[^\n]*/g, '')
        .trim();
      if (stripped && !/^(?:USE|SET)\b/i.test(stripped)) {
        unparsed.push(batch);
      }
      continue;
    }

    const key = `${header.type}:${header.schema.toUpperCase()}.${header.name.toUpperCase()}`;
    const existing = map.get(key);
    if (existing) {
      // Combine e.g. CREATE TABLE + ALTER TABLE ADD CONSTRAINT for the same table
      existing.sql = `${existing.sql}\nGO\n${batch}`;
    } else {
      map.set(key, {
        key,
        schema: header.schema,
        name: header.name,
        type: header.type,
        sql: batch,
      });
    }
  }

  const objects = Array.from(map.values());
  if (objects.length === 0) {
    return [
      {
        key: 'OTHER:SCRIPT',
        schema: 'dbo',
        name: 'Full Schema Script',
        type: 'OTHER',
        sql: trimmed,
      },
    ];
  }

  if (unparsed.length > 0) {
    objects.push({
      key: 'OTHER:ADDITIONAL_STATEMENTS',
      schema: 'dbo',
      name: 'Additional Statements',
      type: 'OTHER',
      sql: unparsed.join('\nGO\n'),
    });
  }

  return objects;
}

const STATUS_ORDER: Record<CompareStatus, number> = {
  missing_in_dev: 0,
  modified: 1,
  extra_in_dev: 2,
  identical: 3,
};

function normalizeScriptDateForCompare(sql: string): string {
  return sql.replace(/(\bScript Date:\s*)[^\r\n*]+/gi, '$1');
}

/**
 * Compare Prod Schema (fixed source of truth) against DEV/QA Schema (target).
 * Left side of rows = Prod (fixed), Right side of rows = DEV/QA (target).
 */
export function compareSchemas(
  prodSql: string,
  devSql: string,
  ignoreWs = false
): { objects: ComparedObject[]; summary: SchemaCompareSummary } {
  const prodObjs = parseSchemaObjects(prodSql);
  const devObjs = parseSchemaObjects(devSql);

  const prodMap = new Map(prodObjs.map((o) => [o.key, o]));
  const devMap = new Map(devObjs.map((o) => [o.key, o]));
  const allKeys = new Set([...prodMap.keys(), ...devMap.keys()]);

  const objects: ComparedObject[] = [];

  for (const key of allKeys) {
    const p = prodMap.get(key);
    const d = devMap.get(key);
    const pSql = p?.sql ?? '';
    const dSql = d?.sql ?? '';
    const rows = buildRows(
      normalizeScriptDateForCompare(pSql),
      normalizeScriptDateForCompare(dSql),
      ignoreWs
    );
    const st = stats(rows);

    let status: CompareStatus;
    if (p && !d) {
      status = 'missing_in_dev';
    } else if (!p && d) {
      status = 'extra_in_dev';
    } else if (st.added === 0 && st.removed === 0) {
      status = 'identical';
    } else {
      status = 'modified';
    }

    objects.push({
      key,
      schema: p?.schema ?? d?.schema ?? 'dbo',
      name: p?.name ?? d?.name ?? key,
      type: p?.type ?? d?.type ?? 'OTHER',
      status,
      prodSql: pSql,
      devSql: dSql,
      rows,
      stats: st,
    });
  }

  objects.sort((a, b) => {
    const sDiff = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    if (sDiff !== 0) return sDiff;
    return `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`);
  });

  const summary: SchemaCompareSummary = {
    total: objects.length,
    missingInDev: objects.filter((o) => o.status === 'missing_in_dev').length,
    modified: objects.filter((o) => o.status === 'modified').length,
    extraInDev: objects.filter((o) => o.status === 'extra_in_dev').length,
    identical: objects.filter((o) => o.status === 'identical').length,
  };

  return { objects, summary };
}

/**
 * Build merged SQL for a single compared object where Left = Prod (Fixed) and Right = DEV/QA (Target).
 * 'accept_prod' takes Left (Prod) lines; 'keep_dev' takes Right (DEV/QA) lines.
 */
export function buildProdToDevMergedSql(
  rows: Row[],
  chunkDecisions: Record<number, ChunkDecision>
): string {
  const rowToChunk = new Map<number, number>();
  const chunks = identifyChunks(rows);
  chunks.forEach((c) => {
    c.rowIndices.forEach((idx) => rowToChunk.set(idx, c.id));
  });

  const lines: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const chunkId = rowToChunk.get(i);
    if (chunkId === undefined) {
      if (r.l !== undefined) lines.push(r.l);
      else if (r.r !== undefined) lines.push(r.r);
    } else {
      const decision = chunkDecisions[chunkId] ?? 'accept_prod';
      if (decision === 'accept_prod') {
        if (r.lt !== 'none' && r.l !== undefined) {
          lines.push(r.l);
        }
      } else {
        if (r.rt !== 'none' && r.r !== undefined) {
          lines.push(r.r);
        }
      }
    }
  }

  return lines.join('\n');
}

function buildDropStatement(obj: ComparedObject): string {
  const qualified = `[${obj.schema}].[${obj.name}]`;
  if (obj.type === 'INDEX') {
    const dotIdx = obj.name.indexOf('.');
    if (dotIdx !== -1) {
      const tbl = obj.name.slice(0, dotIdx);
      const idx = obj.name.slice(dotIdx + 1);
      return `DROP INDEX [${idx}] ON [${obj.schema}].[${tbl}];`;
    }
  }
  if (obj.type === 'OTHER') {
    return `-- Extra DEV/QA block skipped (Prod is fixed): ${obj.name}`;
  }
  return `DROP ${obj.type} IF EXISTS ${qualified};`;
}

/**
 * Generate the final synchronized DEV/QA SQL script based on per-object and per-chunk decisions.
 * Prod schema is fixed; only DEV/QA changes to accept Prod (or keep DEV/QA).
 */
export function generateSyncScript(
  objects: ComparedObject[],
  objectDecisions: Record<string, ObjectDecision>,
  chunkDecisionsByKey: Record<string, Record<number, ChunkDecision>>
): string {
  const parts: string[] = [];

  for (const obj of objects) {
    const decision = objectDecisions[obj.key];

    if (obj.status === 'identical') {
      parts.push(obj.prodSql);
      continue;
    }

    if (obj.status === 'missing_in_dev') {
      if (decision === 'accept_prod') {
        parts.push(obj.prodSql);
      }
      continue;
    }

    if (obj.status === 'extra_in_dev') {
      if (decision === 'accept_prod') {
        parts.push(buildDropStatement(obj));
      } else {
        parts.push(obj.devSql);
      }
      continue;
    }

    // modified
    if (decision === 'accept_prod') {
      parts.push(obj.prodSql);
    } else if (decision === 'keep_dev') {
      parts.push(obj.devSql);
    } else {
      const chunkDecs = chunkDecisionsByKey[obj.key];
      if (chunkDecs && Object.keys(chunkDecs).length > 0) {
        const merged = buildProdToDevMergedSql(obj.rows, chunkDecs).trim();
        if (merged) parts.push(merged);
      } else {
        parts.push(obj.devSql);
      }
    }
  }

  return parts.filter(Boolean).join('\nGO\n\n');
}

export interface TableColumnDiff {
  name: string;
  prodType?: string;
  devType?: string;
  state: 'same' | 'missing_in_dev' | 'extra_in_dev' | 'changed';
}

export interface IndexInfo {
  tableName: string;
  columns: string[];
  isUnique: boolean;
  indexKind: string;
}

export interface ParamInfo {
  name: string;
  type: string;
}

export interface ObjectExplanation {
  typeTitle: string;
  whatIsIt: string;
  priority: 'high' | 'medium' | 'low' | 'none';
  priorityLabel: string;
  whyHeadline: string;
  doINeedIt: string;
  tableColumns?: TableColumnDiff[];
  indexInfo?: IndexInfo;
  params?: ParamInfo[];
  tablesUsed?: string[];
  prodLines: number;
  devLines: number;
}

export const TYPE_GUIDE: Record<SchemaObjectType, { title: string; what: string }> = {
  TABLE: {
    title: 'Table',
    what: 'Stores actual data in rows and columns (like a spreadsheet in the database).',
  },
  PROCEDURE: {
    title: 'Stored Procedure',
    what: 'A saved SQL script or action that your application or reports run.',
  },
  VIEW: {
    title: 'View',
    what: 'A saved virtual table built from a query, used for reading or reporting.',
  },
  INDEX: {
    title: 'Index',
    what: 'A fast-lookup bookmark on a table. Like a book index, it stores no new data—it makes searches and joins faster.',
  },
  FUNCTION: {
    title: 'Function',
    what: 'A reusable calculation or helper called inside queries or procedures.',
  },
  TRIGGER: {
    title: 'Trigger',
    what: 'An automatic rule that runs when rows in a table are inserted, updated, or deleted.',
  },
  TYPE: {
    title: 'User Type',
    what: 'A custom reusable data type definition.',
  },
  SYNONYM: {
    title: 'Synonym',
    what: 'An alias (shortcut name) pointing to another table or object.',
  },
  OTHER: {
    title: 'SQL Object',
    what: 'A database definition block.',
  },
};

function extractTableColumns(sql: string): Map<string, string> {
  const cols = new Map<string, string>();
  if (!sql) return cols;
  const openIdx = sql.indexOf('(');
  const closeIdx = sql.lastIndexOf(')');
  if (openIdx < 0 || closeIdx <= openIdx) return cols;
  const body = sql.slice(openIdx + 1, closeIdx);
  for (const rawLine of body.split('\n')) {
    const line = rawLine.trim().replace(/,$/, '');
    if (!line || line.startsWith('--')) continue;
    if (/^(?:CONSTRAINT|PRIMARY\s+KEY|UNIQUE|FOREIGN\s+KEY|CHECK|INDEX)\b/i.test(line)) continue;
    const m = line.match(
      /^(\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_]*)\s+(\[?[A-Za-z0-9_]+\]?(?:\s*\([^)]+\))?)/
    );
    if (m) {
      cols.set(stripBrackets(m[1]), m[2].replace(/\[|\]/g, '').toUpperCase());
    }
  }
  return cols;
}

function extractIndexInfo(sql: string): IndexInfo | undefined {
  if (!sql) return undefined;
  const isUnique = /\bUNIQUE\b/i.test(sql);
  const indexKind = /\bCLUSTERED\b/i.test(sql)
    ? /\bNONCLUSTERED\b/i.test(sql)
      ? 'Nonclustered'
      : 'Clustered'
    : 'Nonclustered';
  const onMatch = sql.match(
    /\bON\s+((?:\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_]*)(?:\s*\.\s*(?:\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_]*))?)\s*\(([^)]+)\)/i
  );
  if (!onMatch) return undefined;
  const tableName = onMatch[1].replace(/\[|\]|\s+/g, '');
  const columns = onMatch[2]
    .split(',')
    .map((c) => c.trim().replace(/\[|\]/g, ''))
    .filter(Boolean);
  return { tableName, columns, isUnique, indexKind };
}

function extractParams(sql: string): ParamInfo[] {
  if (!sql) return [];
  const params: ParamInfo[] = [];
  const seen = new Set<string>();
  const head = sql.split(/\bAS\b/i)[0] ?? '';
  const re = /(@[A-Za-z_][A-Za-z0-9_]*)\s+(\[?[A-Za-z0-9_]+\]?(?:\s*\([^)]+\))?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(head)) !== null) {
    if (!seen.has(m[1].toLowerCase())) {
      seen.add(m[1].toLowerCase());
      params.push({ name: m[1], type: m[2].replace(/\[|\]/g, '').toUpperCase() });
    }
  }
  return params;
}

function extractTablesUsed(sql: string): string[] {
  if (!sql) return [];
  const tables: string[] = [];
  const seen = new Set<string>();
  const re = /\b(?:FROM|JOIN|INTO|UPDATE)\s+((?:\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_]*)(?:\s*\.\s*(?:\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_]*))?)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql)) !== null) {
    const clean = m[1].replace(/\[|\]|\s+/g, '');
    if (!clean || clean.startsWith('@') || /^(?:SELECT|WHERE|SET|VALUES)$/i.test(clean)) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      tables.push(clean);
    }
    if (tables.length >= 10) break;
  }
  return tables;
}

export function explainSchemaObject(obj: ComparedObject): ObjectExplanation {
  const guide = TYPE_GUIDE[obj.type] ?? TYPE_GUIDE.OTHER;
  const prodLines = obj.prodSql ? obj.prodSql.split(/\r?\n/).length : 0;
  const devLines = obj.devSql ? obj.devSql.split(/\r?\n/).length : 0;
  const looksOldOrBackup = /_(?:old|bak|backup|tmp|temp|test|copy)\d*$/i.test(obj.name);

  let priority: ObjectExplanation['priority'] = 'none';
  let priorityLabel = 'Up to date';
  let whyHeadline = 'Prod and DEV/QA match';
  let doINeedIt = 'Both environments have the exact same definition. No action needed.';

  if (obj.status === 'missing_in_dev') {
    if (looksOldOrBackup) {
      priority = 'low';
      priorityLabel = 'Check first';
      whyHeadline = 'Exists in Prod, missing in DEV/QA (looks like an old/backup name)';
      doINeedIt =
        'The name ends with an old/backup suffix. You probably only need to sync this if your app or another script still calls it.';
    } else if (obj.type === 'INDEX') {
      priority = 'medium';
      priorityLabel = 'Recommended';
      whyHeadline = 'Prod has this speed-up index, DEV/QA does not';
      doINeedIt =
        'DEV/QA will still work without it, but queries on this table may run slower than Prod. Sync it if you want Prod-like speed.';
    } else if (obj.type === 'TABLE') {
      priority = 'high';
      priorityLabel = 'Needed';
      whyHeadline = 'This table exists in Prod but is missing in DEV/QA';
      doINeedIt =
        'High priority: any feature, report, or procedure that reads or writes this table will fail in DEV/QA until synced.';
    } else {
      priority = 'high';
      priorityLabel = 'Needed';
      whyHeadline = `This ${guide.title.toLowerCase()} exists in Prod but is missing in DEV/QA`;
      doINeedIt =
        'If your application, API, or scheduled jobs call this in DEV/QA, they will fail until you accept it from Prod.';
    }
  } else if (obj.status === 'modified') {
    priority = 'medium';
    priorityLabel = 'Review & Sync';
    whyHeadline = `Prod and DEV/QA have different versions (-${obj.stats.removed} / +${obj.stats.added} lines)`;
    doINeedIt =
      obj.type === 'INDEX'
        ? 'The indexed columns or options differ from Prod. Sync to match Prod query performance.'
        : 'The logic or structure in DEV/QA is out of sync with Prod. Accept Prod to bring DEV/QA up to date.';
  } else if (obj.status === 'extra_in_dev') {
    priority = 'low';
    priorityLabel = 'Optional';
    whyHeadline = 'Exists only in DEV/QA (not in Prod)';
    doINeedIt =
      'Usually safe to keep if a developer created this for testing. Drop it only if you want DEV/QA to be an exact clean copy of Prod.';
  }

  let tableColumns: TableColumnDiff[] | undefined;
  if (obj.type === 'TABLE') {
    const pCols = extractTableColumns(obj.prodSql);
    const dCols = extractTableColumns(obj.devSql);
    const allNames = Array.from(new Set([...pCols.keys(), ...dCols.keys()]));
    tableColumns = allNames.map((name) => {
      const prodType = pCols.get(name);
      const devType = dCols.get(name);
      const state =
        prodType && !devType
          ? 'missing_in_dev'
          : !prodType && devType
            ? 'extra_in_dev'
            : prodType !== devType
              ? 'changed'
              : 'same';
      return { name, prodType, devType, state };
    });
  }

  const indexInfo = obj.type === 'INDEX' ? extractIndexInfo(obj.prodSql || obj.devSql) : undefined;
  const params =
    obj.type === 'PROCEDURE' || obj.type === 'FUNCTION'
      ? extractParams(obj.prodSql || obj.devSql)
      : undefined;
  const tablesUsed =
    obj.type === 'PROCEDURE' || obj.type === 'FUNCTION' || obj.type === 'VIEW' || obj.type === 'TRIGGER'
      ? extractTablesUsed(obj.prodSql || obj.devSql)
      : undefined;

  return {
    typeTitle: guide.title,
    whatIsIt: guide.what,
    priority,
    priorityLabel,
    whyHeadline,
    doINeedIt,
    tableColumns,
    indexInfo,
    params,
    tablesUsed,
    prodLines,
    devLines,
  };
}
