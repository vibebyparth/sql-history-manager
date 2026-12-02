import type { SchemaColumnInfo } from './types';

export type FilterOperator =
  | '='
  | '!='
  | '>'
  | '>='
  | '<'
  | '<='
  | 'LIKE'
  | 'NOT LIKE'
  | 'STARTS_WITH'
  | 'ENDS_WITH'
  | 'IN'
  | 'NOT IN'
  | 'BETWEEN'
  | 'IS NULL'
  | 'IS NOT NULL';

export interface QueryFilterRule {
  id: string;
  combinator: 'AND' | 'OR';
  column: string;
  operator: FilterOperator;
  value: string;
  valueTo?: string;
}

export interface QuerySortRule {
  id: string;
  column: string;
  direction: 'ASC' | 'DESC';
}

export interface QueryBuilderState {
  schema: string;
  table: string;
  distinct: boolean;
  top: number | null;
  columns: string[]; // empty => *
  search: string;
  filters: QueryFilterRule[];
  sorts: QuerySortRule[];
}

export const FILTER_OPERATORS: { value: FilterOperator; label: string; needsValue: boolean }[] = [
  { value: '=', label: '= (Equals)', needsValue: true },
  { value: '!=', label: '!= (Not Equals)', needsValue: true },
  { value: '>', label: '> (Greater Than)', needsValue: true },
  { value: '>=', label: '>= (Greater or Equal)', needsValue: true },
  { value: '<', label: '< (Less Than)', needsValue: true },
  { value: '<=', label: '<= (Less or Equal)', needsValue: true },
  { value: 'LIKE', label: 'Contains (LIKE)', needsValue: true },
  { value: 'NOT LIKE', label: 'Not Contains', needsValue: true },
  { value: 'STARTS_WITH', label: 'Starts With', needsValue: true },
  { value: 'ENDS_WITH', label: 'Ends With', needsValue: true },
  { value: 'IN', label: 'IN (comma list)', needsValue: true },
  { value: 'NOT IN', label: 'NOT IN (comma list)', needsValue: true },
  { value: 'BETWEEN', label: 'BETWEEN', needsValue: true },
  { value: 'IS NULL', label: 'IS NULL', needsValue: false },
  { value: 'IS NOT NULL', label: 'IS NOT NULL', needsValue: false },
];

const NUMERIC_TYPES = new Set([
  'int',
  'bigint',
  'smallint',
  'tinyint',
  'decimal',
  'numeric',
  'float',
  'real',
  'money',
  'smallmoney',
  'bit',
]);

export function quoteIdent(name: string): string {
  const clean = name.replace(/^\[|\]$/g, '');
  return `[${clean.replace(/]/g, ']]')}]`;
}

export function unquoteIdent(name: string): string {
  return name.trim().replace(/^\[|\]$/g, '').replace(/]]/g, ']');
}

function escapeSqlStr(v: string): string {
  return v.replace(/'/g, "''");
}

function formatLiteral(raw: string, dataType?: string): string {
  const trimmed = raw.trim();
  if (dataType && NUMERIC_TYPES.has(dataType.toLowerCase())) {
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) return trimmed;
  }
  if (!dataType && /^-?\d+(\.\d+)?$/.test(trimmed)) {
    return trimmed;
  }
  // If user explicitly wrapped in quotes, strip outer quotes and re-escape cleanly
  const unquoted =
    trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")
      ? trimmed.slice(1, -1).replace(/''/g, "'")
      : trimmed;
  return `N'${escapeSqlStr(unquoted)}'`;
}

function unquoteSqlString(raw: string): string {
  const t = raw.trim();
  if (/^N?'.*'$/is.test(t)) {
    const start = t.startsWith('N') || t.startsWith('n') ? 2 : 1;
    return t.slice(start, -1).replace(/''/g, "'");
  }
  return t;
}

export function buildSqlFromState(
  state: QueryBuilderState,
  tableColumns: SchemaColumnInfo[] = []
): string {
  if (!state.table) return '';

  const colTypeMap = new Map<string, string>();
  for (const c of tableColumns) colTypeMap.set(c.name.toLowerCase(), c.dataType);

  const selectParts: string[] = ['SELECT'];
  if (state.distinct) selectParts.push('DISTINCT');
  if (state.top && state.top > 0) selectParts.push(`TOP ${state.top}`);

  const colsSql =
    state.columns.length > 0
      ? state.columns.map((c) => quoteIdent(c)).join(', ')
      : '*';

  const schemaSql = quoteIdent(state.schema || 'dbo');
  const tableSql = quoteIdent(state.table);

  const lines: string[] = [
    `${selectParts.join(' ')} ${colsSql}`,
    `FROM ${schemaSql}.${tableSql}`,
  ];

  // Build WHERE clauses
  const whereClauses: { combinator: 'AND' | 'OR'; sql: string }[] = [];

  const searchTerm = state.search.trim();
  if (searchTerm) {
    const searchCols =
      state.columns.length > 0
        ? state.columns
        : tableColumns.map((c) => c.name);
    if (searchCols.length > 0) {
      const escaped = escapeSqlStr(searchTerm);
      const orParts = searchCols.map(
        (c) => `CAST(${quoteIdent(c)} AS NVARCHAR(MAX)) LIKE N'%${escaped}%'`
      );
      whereClauses.push({ combinator: 'AND', sql: `(${orParts.join(' OR ')})` });
    }
  }

  for (const f of state.filters) {
    if (!f.column) continue;
    const colSql = quoteIdent(f.column);
    const dataType = colTypeMap.get(f.column.toLowerCase());

    if (f.operator === 'IS NULL' || f.operator === 'IS NOT NULL') {
      whereClauses.push({ combinator: f.combinator, sql: `${colSql} ${f.operator}` });
      continue;
    }

    if (!f.value.trim()) continue;

    let expr = '';
    switch (f.operator) {
      case '=':
      case '!=':
      case '>':
      case '>=':
      case '<':
      case '<=':
        expr = `${colSql} ${f.operator} ${formatLiteral(f.value, dataType)}`;
        break;
      case 'LIKE':
      case 'NOT LIKE': {
        const val = f.value.trim();
        const pattern = /[%_]/.test(val) ? val : `%${val}%`;
        expr = `${colSql} ${f.operator} N'${escapeSqlStr(pattern)}'`;
        break;
      }
      case 'STARTS_WITH':
        expr = `${colSql} LIKE N'${escapeSqlStr(f.value.trim())}%'`;
        break;
      case 'ENDS_WITH':
        expr = `${colSql} LIKE N'%${escapeSqlStr(f.value.trim())}'`;
        break;
      case 'IN':
      case 'NOT IN': {
        const items = f.value
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean)
          .map((x) => formatLiteral(x, dataType));
        if (items.length === 0) continue;
        expr = `${colSql} ${f.operator} (${items.join(', ')})`;
        break;
      }
      case 'BETWEEN': {
        if (!f.valueTo?.trim()) continue;
        expr = `${colSql} BETWEEN ${formatLiteral(f.value, dataType)} AND ${formatLiteral(f.valueTo, dataType)}`;
        break;
      }
    }

    if (expr) {
      whereClauses.push({ combinator: f.combinator, sql: expr });
    }
  }

  if (whereClauses.length > 0) {
    const joined = whereClauses
      .map((c, idx) => (idx === 0 ? c.sql : `${c.combinator} ${c.sql}`))
      .join('\n  ');
    lines.push(`WHERE ${joined}`);
  }

  const validSorts = state.sorts.filter((s) => s.column);
  if (validSorts.length > 0) {
    const orderSql = validSorts
      .map((s) => `${quoteIdent(s.column)} ${s.direction}`)
      .join(', ');
    lines.push(`ORDER BY ${orderSql}`);
  }

  return lines.join('\n') + ';';
}

/** Split SQL text by a separator or top-level keywords, respecting parentheses and single-quoted strings. */
function splitTopLevel(input: string, delimiterRegex: RegExp): string[] {
  const out: string[] = [];
  let depth = 0;
  let inQuote = false;
  let start = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "'") {
      if (inQuote && input[i + 1] === "'") {
        i++;
      } else {
        inQuote = !inQuote;
      }
      continue;
    }
    if (inQuote) continue;
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      const rest = input.slice(i);
      const m = rest.match(delimiterRegex);
      if (m && m.index === 0) {
        out.push(input.slice(start, i).trim());
        i += m[0].length - 1;
        start = i + 1;
      }
    }
  }
  const tail = input.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

/** Split WHERE clause into top-level AND/OR tokens, keeping BETWEEN ... AND ... intact. */
function splitWhereConditions(whereBody: string): { combinator: 'AND' | 'OR'; expr: string }[] {
  const results: { combinator: 'AND' | 'OR'; expr: string }[] = [];
  let depth = 0;
  let inQuote = false;
  let expectingBetweenAnd = false;
  let start = 0;
  let pendingComb: 'AND' | 'OR' = 'AND';

  for (let i = 0; i < whereBody.length; i++) {
    const ch = whereBody[i];
    if (ch === "'") {
      if (inQuote && whereBody[i + 1] === "'") i++;
      else inQuote = !inQuote;
      continue;
    }
    if (inQuote) continue;
    if (ch === '(') {
      depth++;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) {
      const rest = whereBody.slice(i);
      if (/^\bBETWEEN\b/i.test(rest) && (i === 0 || /\s/.test(whereBody[i - 1]))) {
        expectingBetweenAnd = true;
        continue;
      }
      const combMatch = rest.match(/^(AND|OR)\b/i);
      if (combMatch && (i === 0 || /[\s)]/.test(whereBody[i - 1]))) {
        const kw = combMatch[1].toUpperCase() as 'AND' | 'OR';
        if (kw === 'AND' && expectingBetweenAnd) {
          expectingBetweenAnd = false;
          i += kw.length - 1;
          continue;
        }
        const expr = whereBody.slice(start, i).trim();
        if (expr) results.push({ combinator: pendingComb, expr });
        pendingComb = kw;
        i += kw.length - 1;
        start = i + 1;
      }
    }
  }
  const last = whereBody.slice(start).trim();
  if (last) results.push({ combinator: pendingComb, expr: last });
  return results;
}

function stripOuterParens(s: string): string {
  let res = s.trim();
  while (res.startsWith('(') && res.endsWith(')')) {
    let depth = 0;
    let inQ = false;
    let wrapsWhole = true;
    for (let i = 0; i < res.length; i++) {
      const ch = res[i];
      if (ch === "'") {
        if (inQ && res[i + 1] === "'") i++;
        else inQ = !inQ;
        continue;
      }
      if (inQ) continue;
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0 && i < res.length - 1) {
          wrapsWhole = false;
          break;
        }
      }
    }
    if (!wrapsWhole) break;
    res = res.slice(1, -1).trim();
  }
  return res;
}

let seq = 1;
const nextId = (prefix: string) => `${prefix}-${seq++}`;

export function parseSqlToState(sqlText: string): {
  supported: boolean;
  state: QueryBuilderState | null;
} {
  const cleaned = sqlText
    .replace(/--[^\r\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim()
    .replace(/;+$/, '')
    .trim();

  if (!cleaned) return { supported: false, state: null };

  // Must start with SELECT and not contain multi-table / aggregation / CTE clauses
  if (!/^SELECT\b/i.test(cleaned)) return { supported: false, state: null };
  if (/\b(JOIN|GROUP\s+BY|HAVING|UNION|INTERSECT|EXCEPT|INTO)\b/i.test(cleaned)) {
    return { supported: false, state: null };
  }

  // Match SELECT [DISTINCT] [TOP N] <cols> FROM <table> [WHERE <where>] [ORDER BY <order>]
  const m = cleaned.match(
    /^SELECT\s+(?:(DISTINCT)\s+)?(?:TOP\s*\(?\s*(\d+)\s*\)?\s+)?([\s\S]+?)\s+FROM\s+(\[[^\]]+\](?:\.\[[^\]]+\])?|[A-Za-z_@#][A-Za-z0-9_@#$]*(?:\.[A-Za-z_@#][A-Za-z0-9_@#$]*)?)(?:\s+(?:AS\s+)?[A-Za-z_@#][A-Za-z0-9_@#$]*)?(?:\s+WHERE\s+([\s\S]+?))?(?:\s+ORDER\s+BY\s+([\s\S]+))?$/i
  );
  if (!m) return { supported: false, state: null };

  const distinct = Boolean(m[1]);
  const top = m[2] ? Number(m[2]) : null;
  const colsRaw = m[3].trim();
  const tableRaw = m[4].trim();
  const whereRaw = m[5]?.trim() || '';
  const orderRaw = m[6]?.trim() || '';

  // Parse table schema.name
  const tableParts = tableRaw.split('.');
  const schema = tableParts.length === 2 ? unquoteIdent(tableParts[0]) : 'dbo';
  const table = tableParts.length === 2 ? unquoteIdent(tableParts[1]) : unquoteIdent(tableParts[0]);

  // Parse columns
  let columns: string[] = [];
  if (colsRaw !== '*') {
    const colItems = splitTopLevel(colsRaw, /^,/);
    for (const item of colItems) {
      // Bail out if expression/function in SELECT list
      if (/[()]/.test(item)) return { supported: false, state: null };
      const colName = item.replace(/\s+AS\s+.*$/i, '').split('.').pop() || item;
      columns.push(unquoteIdent(colName));
    }
  }

  // Parse WHERE
  let search = '';
  const filters: QueryFilterRule[] = [];
  if (whereRaw) {
    const conds = splitWhereConditions(whereRaw);
    for (const { combinator, expr } of conds) {
      const inner = stripOuterParens(expr);

      // Detect global search OR group: (CAST([col] AS NVARCHAR(MAX)) LIKE N'%term%' OR ...)
      const orParts = splitWhereConditions(inner);
      if (
        orParts.length > 0 &&
        orParts.every((p, idx) => idx === 0 || p.combinator === 'OR') &&
        orParts.every((p) =>
          /^CAST\s*\(\s*(?:\[[^\]]+\]|[A-Za-z_@#][A-Za-z0-9_@#$]*)\s+AS\s+NVARCHAR\s*\(\s*MAX\s*\)\s*\)\s+LIKE\s+N?'%.*%'$/i.test(
            p.expr.trim()
          )
        )
      ) {
        const firstLike = orParts[0].expr.match(/LIKE\s+(N?'.*')$/i);
        if (firstLike) {
          const pat = unquoteSqlString(firstLike[1]);
          search = pat.replace(/^%|%$/g, '');
          continue;
        }
      }

      // Parse single condition (supports optional table alias prefix like t.col)
      const colPat = String.raw`(?:(?:\[[^\]]+\]|[A-Za-z_@#][A-Za-z0-9_@#$]*)\.)?(\[[^\]]+\]|[A-Za-z_@#][A-Za-z0-9_@#$]*)`;

      let cm = inner.match(new RegExp(`^${colPat}\\s+IS\\s+(NOT\\s+)?NULL$`, 'i'));
      if (cm) {
        filters.push({
          id: nextId('f'),
          combinator,
          column: unquoteIdent(cm[1]),
          operator: cm[2] ? 'IS NOT NULL' : 'IS NULL',
          value: '',
        });
        continue;
      }

      cm = inner.match(
        new RegExp(`^${colPat}\\s+BETWEEN\\s+(N?'(?:''|[^'])*'|-?\\d+(?:\\.\\d+)?)\\s+AND\\s+(N?'(?:''|[^'])*'|-?\\d+(?:\\.\\d+)?)$`, 'i')
      );
      if (cm) {
        filters.push({
          id: nextId('f'),
          combinator,
          column: unquoteIdent(cm[1]),
          operator: 'BETWEEN',
          value: unquoteSqlString(cm[2]),
          valueTo: unquoteSqlString(cm[3]),
        });
        continue;
      }

      cm = inner.match(new RegExp(`^${colPat}\\s+(NOT\\s+)?IN\\s*\\(([\\s\\S]+)\\)$`, 'i'));
      if (cm) {
        const items = splitTopLevel(cm[3], /^,/).map((v) => unquoteSqlString(v));
        filters.push({
          id: nextId('f'),
          combinator,
          column: unquoteIdent(cm[1]),
          operator: cm[2] ? 'NOT IN' : 'IN',
          value: items.join(', '),
        });
        continue;
      }

      cm = inner.match(new RegExp(`^${colPat}\\s+(NOT\\s+)?LIKE\\s+(N?'(?:''|[^'])*')$`, 'i'));
      if (cm) {
        const rawPat = unquoteSqlString(cm[3]);
        const isNot = Boolean(cm[2]);
        let operator: FilterOperator = isNot ? 'NOT LIKE' : 'LIKE';
        let value = rawPat;
        if (!isNot && rawPat.startsWith('%') && rawPat.endsWith('%') && rawPat.length >= 2) {
          operator = 'LIKE';
          value = rawPat.slice(1, -1);
        } else if (!isNot && rawPat.endsWith('%') && !rawPat.startsWith('%')) {
          operator = 'STARTS_WITH';
          value = rawPat.slice(0, -1);
        } else if (!isNot && rawPat.startsWith('%') && !rawPat.endsWith('%')) {
          operator = 'ENDS_WITH';
          value = rawPat.slice(1);
        } else if (isNot && rawPat.startsWith('%') && rawPat.endsWith('%') && rawPat.length >= 2) {
          value = rawPat.slice(1, -1);
        }
        filters.push({
          id: nextId('f'),
          combinator,
          column: unquoteIdent(cm[1]),
          operator,
          value,
        });
        continue;
      }

      cm = inner.match(
        new RegExp(`^${colPat}\\s*(=|!=|<>|>=|<=|>|<)\\s*(N?'(?:''|[^'])*'|-?\\d+(?:\\.\\d+)?)$`, 'i')
      );
      if (cm) {
        const op = cm[2] === '<>' ? '!=' : (cm[2] as FilterOperator);
        filters.push({
          id: nextId('f'),
          combinator,
          column: unquoteIdent(cm[1]),
          operator: op,
          value: unquoteSqlString(cm[3]),
        });
        continue;
      }

      // Unrecognized WHERE expression -> mark custom SQL
      return { supported: false, state: null };
    }
  }

  // Parse ORDER BY
  const sorts: QuerySortRule[] = [];
  if (orderRaw) {
    const orderItems = splitTopLevel(orderRaw, /^,/);
    for (const item of orderItems) {
      const om = item.match(/^(\[[^\]]+\]|[A-Za-z_@#][A-Za-z0-9_@#$]*)(?:\s+(ASC|DESC))?$/i);
      if (!om) return { supported: false, state: null };
      sorts.push({
        id: nextId('s'),
        column: unquoteIdent(om[1]),
        direction: (om[2]?.toUpperCase() === 'DESC' ? 'DESC' : 'ASC'),
      });
    }
  }

  return {
    supported: true,
    state: {
      schema,
      table,
      distinct,
      top,
      columns,
      search,
      filters,
      sorts,
    },
  };
}
