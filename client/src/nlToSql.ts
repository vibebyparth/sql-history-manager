import {
  buildSqlFromState,
  type FilterOperator,
  type QueryBuilderState,
  type QueryFilterRule,
  type QuerySortRule,
} from './sqlBuilder';
import { editDistance } from './sqlSuggestions';
import type { SchemaColumnInfo, SchemaObjectInfo } from './types';

export interface NlToSqlResult {
  sql: string;
  explanation: string;
  matchedTable?: string;
}

const STOP_WORDS = new Set([
  'i',
  'want',
  'show',
  'me',
  'get',
  'find',
  'fetch',
  'give',
  'list',
  'all',
  'records',
  'rows',
  'data',
  'items',
  'the',
  'a',
  'an',
  'of',
  'in',
  'on',
  'for',
  'table',
  'view',
  'from',
  'please',
  'only',
  'with',
  'here',
  'there',
  'which',
  'whose',
  'that',
]);

function findBestTable(
  hint: string,
  schemaObjects: SchemaObjectInfo[],
  fallbackTable?: { schema: string; name: string }
): SchemaObjectInfo | null {
  if (schemaObjects.length === 0) return null;
  const clean = hint.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (clean) {
    // Exact full or table-only match
    const exact = schemaObjects.find(
      (o) => `${o.schema}.${o.name}`.toLowerCase() === clean || o.name.toLowerCase() === clean
    );
    if (exact) return exact;

    // Contains match
    const partial = schemaObjects.find(
      (o) => o.name.toLowerCase().includes(clean) || clean.includes(o.name.toLowerCase())
    );
    if (partial) return partial;

    // Fuzzy match
    let best: SchemaObjectInfo | null = null;
    let bestDist = Infinity;
    for (const o of schemaObjects) {
      const d = editDistance(clean, o.name.toLowerCase());
      if (d < bestDist && d <= Math.max(2, Math.floor(o.name.length * 0.4))) {
        bestDist = d;
        best = o;
      }
    }
    if (best) return best;
  }

  if (fallbackTable?.name) {
    return (
      schemaObjects.find(
        (o) =>
          o.schema.toLowerCase() === fallbackTable.schema.toLowerCase() &&
          o.name.toLowerCase() === fallbackTable.name.toLowerCase()
      ) || null
    );
  }
  return null;
}

function findBestColumn(hint: string, columns: SchemaColumnInfo[]): string {
  const clean = hint.trim().replace(/^\[|\]$/g, '').toLowerCase();
  const cleanNorm = clean.replace(/[\s_]+/g, '');
  if (!clean || columns.length === 0) return hint.trim();

  const exact = columns.find(
    (c) => c.name.toLowerCase() === clean || c.name.toLowerCase().replace(/[\s_]+/g, '') === cleanNorm
  );
  if (exact) return exact.name;

  // Prefer suffix match (e.g. "name" -> "company_name") then substring match
  const suffix = columns.find((c) => {
    const cl = c.name.toLowerCase();
    const cn = cl.replace(/[\s_]+/g, '');
    return cl.endsWith(`_${clean}`) || cl.endsWith(clean) || cn.endsWith(cleanNorm);
  });
  if (suffix) return suffix.name;

  const contains = columns.find(
    (c) =>
      c.name.toLowerCase().includes(clean) ||
      c.name.toLowerCase().replace(/[\s_]+/g, '').includes(cleanNorm)
  );
  if (contains) return contains.name;

  let best = hint.trim();
  let bestDist = Infinity;
  for (const c of columns) {
    const d = editDistance(cleanNorm, c.name.toLowerCase().replace(/[\s_]+/g, ''));
    if (d < bestDist && d <= Math.max(2, Math.floor(c.name.length * 0.45))) {
      bestDist = d;
      best = c.name;
    }
  }
  return best;
}

function stripOuterQuotes(v: string): string {
  return v.trim().replace(/^['"]|['"]$/g, '');
}

function parseConditionPhrase(
  phrase: string,
  combinator: 'AND' | 'OR',
  columns: SchemaColumnInfo[],
  idx: number
): QueryFilterRule | null {
  const p = phrase.trim();
  if (!p) return null;
  const id = `nl-f-${idx}`;

  // BETWEEN: "<col> between <a> and <b>"
  let m = p.match(/^(.+?)\s+between\s+(.+?)\s+and\s+(.+)$/i);
  if (m) {
    return {
      id,
      combinator,
      column: findBestColumn(m[1], columns),
      operator: 'BETWEEN',
      value: stripOuterQuotes(m[2]),
      valueTo: stripOuterQuotes(m[3]),
    };
  }

  // IS NOT NULL / IS NULL
  m = p.match(/^(.+?)\s+(?:is\s+not\s+null|not\s+null|is\s+not\s+empty|not\s+empty)$/i);
  if (m) {
    return {
      id,
      combinator,
      column: findBestColumn(m[1], columns),
      operator: 'IS NOT NULL',
      value: '',
    };
  }
  m = p.match(/^(.+?)\s+(?:is\s+null|is\s+empty|empty)$/i);
  if (m) {
    return {
      id,
      combinator,
      column: findBestColumn(m[1], columns),
      operator: 'IS NULL',
      value: '',
    };
  }

  // NOT IN / IN
  m = p.match(/^(.+?)\s+(not\s+)?in\s*\(?([^)]+)\)?$/i);
  if (m) {
    return {
      id,
      combinator,
      column: findBestColumn(m[1], columns),
      operator: m[2] ? 'NOT IN' : 'IN',
      value: m[3]
        .split(',')
        .map((x) => stripOuterQuotes(x))
        .filter(Boolean)
        .join(', '),
    };
  }

  // STARTS WITH / ENDS WITH / CONTAINS
  m = p.match(/^(.+?)\s+(?:starts?\s+with|begins?\s+with)\s+(.+)$/i);
  if (m) {
    return {
      id,
      combinator,
      column: findBestColumn(m[1], columns),
      operator: 'STARTS_WITH',
      value: stripOuterQuotes(m[2]),
    };
  }
  m = p.match(/^(.+?)\s+ends?\s+with\s+(.+)$/i);
  if (m) {
    return {
      id,
      combinator,
      column: findBestColumn(m[1], columns),
      operator: 'ENDS_WITH',
      value: stripOuterQuotes(m[2]),
    };
  }
  m = p.match(/^(.+?)\s+(?:does\s+not\s+contain|not\s+contains?|not\s+like)\s+(.+)$/i);
  if (m) {
    return {
      id,
      combinator,
      column: findBestColumn(m[1], columns),
      operator: 'NOT LIKE',
      value: stripOuterQuotes(m[2]),
    };
  }
  m = p.match(/^(.+?)\s+(?:contains?|has|like|having)\s+(.+)$/i);
  if (m) {
    return {
      id,
      combinator,
      column: findBestColumn(m[1], columns),
      operator: 'LIKE',
      value: stripOuterQuotes(m[2]),
    };
  }

  // Numeric/symbolic comparisons
  const opPatterns: { re: RegExp; op: FilterOperator }[] = [
    { re: /^(.+?)\s*(?:>=|greater\s+than\s+or\s+equal\s+to|at\s+least)\s+(.+)$/i, op: '>=' },
    { re: /^(.+?)\s*(?:<=|less\s+than\s+or\s+equal\s+to|at\s+most)\s+(.+)$/i, op: '<=' },
    { re: /^(.+?)\s*(?:!=|<>|not\s+equal\s+to|is\s+not)\s+(.+)$/i, op: '!=' },
    { re: /^(.+?)\s*(?:>|greater\s+than|more\s+than|above|after)\s+(.+)$/i, op: '>' },
    { re: /^(.+?)\s*(?:<|less\s+than|below|under|before)\s+(.+)$/i, op: '<' },
    { re: /^(.+?)\s*(?:=|equals?\s+to|equals?|is)\s+(.+)$/i, op: '=' },
  ];

  for (const { re, op } of opPatterns) {
    m = p.match(re);
    if (m) {
      return {
        id,
        combinator,
        column: findBestColumn(m[1], columns),
        operator: op,
        value: stripOuterQuotes(m[2]),
      };
    }
  }

  return null;
}

/** Convert a plain-English request into an executable T-SQL query using active schema metadata. */
export function convertNaturalLanguageToSql(
  prompt: string,
  schemaObjects: SchemaObjectInfo[],
  fallbackTable?: { schema: string; name: string }
): NlToSqlResult | null {
  const raw = prompt.trim();
  if (!raw) return null;

  const distinct = /\b(distinct|unique)\b/i.test(raw);
  const isCount = /\b(how\s+many|count\s+of|total\s+count|count\s+rows)\b/i.test(raw);

  // Extract TOP / limit
  let top: number | null = 100;
  const topMatch = raw.match(/\b(?:top|first|limit)\s+(\d+)\b/i) || raw.match(/\b(\d+)\s+rows?\b/i);
  if (topMatch) {
    top = Number(topMatch[1]);
  } else if (/\ball\b/i.test(raw) && !/\b(?:where|which|whose)\b/i.test(raw)) {
    top = null;
  }

  // Extract FROM <table> first (can appear anywhere: middle or end of sentence)
  let working = raw.replace(/[.;]+$/, '').trim();
  let tableHint = '';
  const fromMatch = working.match(
    /\b(?:from|in)\s+(?:table\s+)?([A-Za-z0-9_.\[\]]+)(?:\s+table|\s+view)?\b/i
  );
  if (fromMatch) {
    tableHint = fromMatch[1];
    working = (
      working.slice(0, fromMatch.index) +
      ' ' +
      working.slice((fromMatch.index ?? 0) + fromMatch[0].length)
    )
      .replace(/\s+/g, ' ')
      .trim();
  } else {
    for (const o of schemaObjects) {
      if (new RegExp(`\\b${o.name}\\b`, 'i').test(working)) {
        tableHint = `${o.schema}.${o.name}`;
        break;
      }
    }
  }

  // Extract ORDER BY segment (at end)
  let orderPart = '';
  const orderMatch = working.match(/\b(?:order\s+by|sort\s+by|sorted\s+by)\s+(.+)$/i);
  if (orderMatch) {
    orderPart = orderMatch[1].trim();
    working = working.slice(0, orderMatch.index).trim();
  }

  // Extract WHERE / WHICH / WHOSE segment
  let wherePart = '';
  const whereMatch = working.match(/\b(?:where|which|whose)\s+(.+)$/i);
  if (whereMatch) {
    wherePart = whereMatch[1].trim();
    working = working.slice(0, whereMatch.index).trim();
  }

  const selectPart = working;

  const tableObj = findBestTable(tableHint, schemaObjects, fallbackTable);
  const schema = tableObj?.schema || fallbackTable?.schema || 'dbo';
  const tableName =
    tableObj?.name ||
    (tableHint ? tableHint.replace(/^\[|\]$/g, '').split('.').pop() || '' : '') ||
    fallbackTable?.name ||
    '';

  if (!tableName) return null;

  const tableCols = tableObj?.columns ?? [];

  // Match requested columns from selectPart (unless user asked for "all ...")
  const selectedCols: string[] = [];
  const wantsAll = /\ball\b/i.test(selectPart);
  if (!isCount && !wantsAll && selectPart) {
    const tokens = selectPart
      .replace(/\b(?:top|first|distinct|unique)\s*\d*\b/gi, ' ')
      .split(/[\s,]+/)
      .map((t) => t.trim().toLowerCase())
      .filter((t) => t.length >= 2 && !STOP_WORDS.has(t) && t !== 'and');

    if (tokens.length > 0 && tableCols.length > 0) {
      for (const tok of tokens) {
        const matches = tableCols.filter(
          (c) =>
            c.name.toLowerCase() === tok ||
            c.name.toLowerCase().includes(tok)
        );
        for (const m of matches) {
          if (!selectedCols.includes(m.name)) selectedCols.push(m.name);
        }
      }
    }
  }

  // Parse WHERE conditions (preserving BETWEEN ... AND ... before splitting on AND/OR)
  const filters: QueryFilterRule[] = [];
  if (wherePart) {
    const protectedWhere = wherePart.replace(
      /\bbetween\s+([^\s]+)\s+and\s+([^\s]+)/gi,
      'between $1 __BETWEEN_AND__ $2'
    );
    const parts = protectedWhere.split(/\s+\b(and|or)\b\s+/i);
    let nextComb: 'AND' | 'OR' = 'AND';
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i].trim();
      if (/^(and|or)$/i.test(part)) {
        nextComb = part.toUpperCase() as 'AND' | 'OR';
        continue;
      }
      const restored = part.replace(/__BETWEEN_AND__/g, 'and');
      const rule = parseConditionPhrase(restored, nextComb, tableCols, i);
      if (rule) filters.push(rule);
    }
  }

  // Parse ORDER BY
  const sorts: QuerySortRule[] = [];
  if (orderPart) {
    for (const seg of orderPart.split(',')) {
      const sm = seg.trim().match(/^(.+?)(?:\s+(asc|ascending|desc|descending))?$/i);
      if (sm) {
        const dir = sm[2] && /^desc/i.test(sm[2]) ? 'DESC' : 'ASC';
        sorts.push({
          id: `nl-s-${sorts.length}`,
          column: findBestColumn(sm[1], tableCols),
          direction: dir,
        });
      }
    }
  } else if (/\b(latest|newest|recent)\b/i.test(raw) && tableCols.length > 0) {
    const dateOrId =
      tableCols.find((c) => /created|modified|date|time|id$/i.test(c.name))?.name ||
      tableCols[0].name;
    sorts.push({ id: 'nl-s-0', column: dateOrId, direction: 'DESC' });
  }

  if (isCount) {
    const baseState: QueryBuilderState = {
      schema,
      table: tableName,
      distinct: false,
      top: null,
      columns: [],
      search: '',
      filters,
      sorts: [],
    };
    const built = buildSqlFromState(baseState, tableCols);
    const countSql = built.replace(/^SELECT\s+\*/i, 'SELECT COUNT(*) AS TotalCount');
    return {
      sql: countSql,
      explanation: `Counting rows in ${schema}.${tableName}`,
      matchedTable: `${schema}.${tableName}`,
    };
  }

  const state: QueryBuilderState = {
    schema,
    table: tableName,
    distinct,
    top,
    columns: selectedCols,
    search: '',
    filters,
    sorts,
  };

  return {
    sql: buildSqlFromState(state, tableCols),
    explanation: `Generated query for ${schema}.${tableName}`,
    matchedTable: `${schema}.${tableName}`,
  };
}
