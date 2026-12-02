import type { QueryColumn, QueryResultSet } from './types';

export function formatCellText(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

/** Detect and pretty-print JSON or XML strings; returns null if plain text. */
export function tryPrettyFormat(raw: string): { kind: 'json' | 'xml'; text: string } | null {
  const t = raw.trim();
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try {
      return { kind: 'json', text: JSON.stringify(JSON.parse(t), null, 2) };
    } catch {
      /* not valid json */
    }
  }
  if (t.startsWith('<') && t.endsWith('>') && /<\/[A-Za-z0-9_:-]+>/.test(t)) {
    const formatted = t
      .replace(/>\s*</g, '>\n<')
      .split('\n')
      .reduce<{ lines: string[]; indent: number }>(
        (acc, line) => {
          const isClose = /^<\//.test(line);
          const isSelf = /\/>$/.test(line) || /^<\?/.test(line) || /<[^>]+>.*<\/[^>]+>$/.test(line);
          if (isClose) acc.indent = Math.max(0, acc.indent - 1);
          acc.lines.push('  '.repeat(acc.indent) + line);
          if (!isClose && !isSelf && /^<[^!?]/.test(line)) acc.indent++;
          return acc;
        },
        { lines: [], indent: 0 }
      )
      .lines.join('\n');
    return { kind: 'xml', text: formatted };
  }
  return null;
}

export interface ColumnStats {
  total: number;
  nulls: number;
  distinct: number;
  isNumeric: boolean;
  min?: number;
  max?: number;
  sum?: number;
  avg?: number;
}

export function computeColumnStats(
  rows: Record<string, unknown>[],
  colName: string
): ColumnStats {
  let nulls = 0;
  const distinctSet = new Set<string>();
  let numCount = 0;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;

  for (const r of rows) {
    const v = r[colName];
    if (v === null || v === undefined) {
      nulls++;
      continue;
    }
    distinctSet.add(typeof v === 'object' ? JSON.stringify(v) : String(v));
    if (typeof v === 'number' && Number.isFinite(v)) {
      numCount++;
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
    }
  }

  const nonNull = rows.length - nulls;
  const isNumeric = nonNull > 0 && numCount === nonNull;
  return {
    total: rows.length,
    nulls,
    distinct: distinctSet.size,
    isNumeric,
    min: isNumeric ? min : undefined,
    max: isNumeric ? max : undefined,
    sum: isNumeric ? sum : undefined,
    avg: isNumeric ? sum / numCount : undefined,
  };
}

function escapeSqlVal(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? '1' : '0';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return `N'${s.replace(/'/g, "''")}'`;
}

function quoteCol(name: string): string {
  return `[${name.replace(/]/g, ']]')}]`;
}

export function buildSqlInList(rows: Record<string, unknown>[], colName: string): string {
  const seen = new Set<string>();
  const vals: string[] = [];
  for (const r of rows) {
    const v = r[colName];
    if (v === null || v === undefined) continue;
    const lit = escapeSqlVal(v);
    if (!seen.has(lit)) {
      seen.add(lit);
      vals.push(lit);
    }
  }
  return `(${vals.join(', ')})`;
}

export function buildInsertStatements(
  tableRef: string,
  columns: QueryColumn[],
  rows: Record<string, unknown>[]
): string {
  const target = tableRef || '[dbo].[TableName]';
  const colsSql = columns.map((c) => quoteCol(c.name)).join(', ');
  return rows
    .map((r) => {
      const vals = columns.map((c) => escapeSqlVal(r[c.name])).join(', ');
      return `INSERT INTO ${target} (${colsSql}) VALUES (${vals});`;
    })
    .join('\n');
}

export function buildMarkdownTable(
  columns: QueryColumn[],
  rows: Record<string, unknown>[]
): string {
  const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const header = `| ${columns.map((c) => esc(c.name)).join(' | ')} |`;
  const sep = `| ${columns.map(() => '---').join(' | ')} |`;
  const body = rows.map(
    (r) => `| ${columns.map((c) => esc(formatCellText(r[c.name]))).join(' | ')} |`
  );
  return [header, sep, ...body].join('\n');
}

export function buildExcelXml(
  columns: QueryColumn[],
  rows: Record<string, unknown>[],
  sheetName = 'QueryResult'
): string {
  const escXml = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const headerCells = columns
    .map((c) => `<Cell><Data ss:Type="String">${escXml(c.name)}</Data></Cell>`)
    .join('');

  const dataRows = rows
    .map((r) => {
      const cells = columns
        .map((c) => {
          const v = r[c.name];
          if (v === null || v === undefined) return '<Cell><Data ss:Type="String"></Data></Cell>';
          if (typeof v === 'number' && Number.isFinite(v)) {
            return `<Cell><Data ss:Type="Number">${v}</Data></Cell>`;
          }
          return `<Cell><Data ss:Type="String">${escXml(formatCellText(v))}</Data></Cell>`;
        })
        .join('');
      return `<Row>${cells}</Row>`;
    })
    .join('\n');

  return `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="${escXml(sheetName.slice(0, 31))}">
  <Table>
   <Row>${headerCells}</Row>
   ${dataRows}
  </Table>
 </Worksheet>
</Workbook>`;
}

export interface ResultDiffRow {
  kind: 'same' | 'added' | 'removed' | 'modified';
  rowIndex: number;
  left?: Record<string, unknown>;
  right?: Record<string, unknown>;
  changedCols: string[];
}

export function computeResultDiff(
  prev: QueryResultSet,
  curr: QueryResultSet
): { columns: string[]; rows: ResultDiffRow[]; stats: { added: number; removed: number; modified: number; same: number } } {
  const colSet = new Set<string>();
  for (const c of curr.columns) colSet.add(c.name);
  for (const c of prev.columns) colSet.add(c.name);
  const columns = Array.from(colSet);

  const maxLen = Math.max(prev.rows.length, curr.rows.length);
  const rows: ResultDiffRow[] = [];
  let added = 0;
  let removed = 0;
  let modified = 0;
  let same = 0;

  for (let i = 0; i < maxLen; i++) {
    const l = prev.rows[i];
    const r = curr.rows[i];
    if (!l && r) {
      added++;
      rows.push({ kind: 'added', rowIndex: i + 1, right: r, changedCols: columns });
    } else if (l && !r) {
      removed++;
      rows.push({ kind: 'removed', rowIndex: i + 1, left: l, changedCols: columns });
    } else if (l && r) {
      const changedCols: string[] = [];
      for (const c of columns) {
        if (formatCellText(l[c]) !== formatCellText(r[c])) {
          changedCols.push(c);
        }
      }
      if (changedCols.length > 0) {
        modified++;
        rows.push({ kind: 'modified', rowIndex: i + 1, left: l, right: r, changedCols });
      } else {
        same++;
        rows.push({ kind: 'same', rowIndex: i + 1, left: l, right: r, changedCols: [] });
      }
    }
  }

  return { columns, rows, stats: { added, removed, modified, same } };
}
