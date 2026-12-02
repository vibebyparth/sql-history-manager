import type { SchemaColumnInfo, SchemaObjectInfo } from './types';

export interface SqlDiagnostic {
  id: string;
  severity: 'error' | 'warning';
  message: string;
  fixLabel?: string;
  applyFix?: (sql: string) => string;
}

export interface AutocompleteItem {
  label: string;
  insertText: string;
  kind: 'table' | 'column' | 'keyword' | 'snippet';
  detail?: string;
  cursorOffset?: number;
}

const QUERY_SNIPPETS: Array<{ keyword: string; label: string; insertText: string; cursorOffset: number }> = [
  {
    keyword: 'select',
    label: 'SELECT * FROM …',
    insertText: 'SELECT * FROM ',
    cursorOffset: 14,
  },
  {
    keyword: 'update',
    label: 'UPDATE … SET … WHERE …',
    insertText: 'UPDATE  SET  WHERE ',
    cursorOffset: 7,
  },
  {
    keyword: 'delete',
    label: 'DELETE FROM … WHERE …',
    insertText: 'DELETE FROM  WHERE ',
    cursorOffset: 12,
  },
];

const SQL_KEYWORDS = [
  'SELECT',
  'DISTINCT',
  'TOP',
  'FROM',
  'WHERE',
  'AND',
  'OR',
  'NOT',
  'IN',
  'BETWEEN',
  'LIKE',
  'IS NULL',
  'IS NOT NULL',
  'ORDER BY',
  'ASC',
  'DESC',
  'GROUP BY',
  'HAVING',
  'JOIN',
  'LEFT JOIN',
  'INNER JOIN',
];

const KEYWORD_TYPOS: { wrong: RegExp; right: string; label: string }[] = [
  { wrong: /\b(SELET|SLECT|SELCT|SEELCT)\b/i, right: 'SELECT', label: 'Fix SELECT' },
  { wrong: /\b(FORM|FRMO)\b/i, right: 'FROM', label: 'Fix FROM' },
  { wrong: /\b(WHER|WHRE|WEHRE|WHEER)\b/i, right: 'WHERE', label: 'Fix WHERE' },
  { wrong: /\b(ODER\s+BY|ORDR\s+BY|OREDER\s+BY)\b/i, right: 'ORDER BY', label: 'Fix ORDER BY' },
  { wrong: /\b(GROP\s+BY|GORUP\s+BY)\b/i, right: 'GROUP BY', label: 'Fix GROUP BY' },
  { wrong: /\b(DISTINT|DISCTINCT)\b/i, right: 'DISTINCT', label: 'Fix DISTINCT' },
  { wrong: /\b(BETWEN|BETWEEM)\b/i, right: 'BETWEEN', label: 'Fix BETWEEN' },
  { wrong: /\b(IS\s+NUL)\b/i, right: 'IS NULL', label: 'Fix IS NULL' },
];

/** Levenshtein edit distance for fuzzy table/column name suggestions. */
export function editDistance(a: string, b: string): number {
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  const m = al.length;
  const n = bl.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = al[i - 1] === bl[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function findClosestName(target: string, candidates: string[]): string | null {
  if (!target || candidates.length === 0) return null;
  const t = target.toLowerCase();
  let best: string | null = null;
  let bestScore = Infinity;
  for (const c of candidates) {
    const cl = c.toLowerCase();
    if (cl === t) return null; // exact match exists
    const dist = editDistance(t, cl);
    const maxAllowed = Math.max(2, Math.floor(cl.length * 0.4));
    const prefixBonus = cl.startsWith(t) || t.startsWith(cl) ? -1 : 0;
    const score = dist + prefixBonus;
    if (dist <= maxAllowed && score < bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

/** Analyze T-SQL text for common syntax mistakes and return actionable 1-click fixes. */
export function analyzeSqlSyntax(
  sqlText: string,
  schemaObjects: SchemaObjectInfo[] = [],
  activeTableCols: SchemaColumnInfo[] = []
): SqlDiagnostic[] {
  const trimmed = sqlText.trim();
  if (!trimmed) return [];

  const diags: SqlDiagnostic[] = [];

  // 1. Check unclosed single quotes, brackets, and parentheses
  let inQuote = false;
  let inBracket = false;
  let parenDepth = 0;
  for (let i = 0; i < sqlText.length; i++) {
    const ch = sqlText[i];
    if (ch === "'" && !inBracket) {
      if (inQuote && sqlText[i + 1] === "'") i++;
      else inQuote = !inQuote;
    } else if (!inQuote) {
      if (ch === '[' && !inBracket) inBracket = true;
      else if (ch === ']' && inBracket) inBracket = false;
      else if (!inBracket) {
        if (ch === '(') parenDepth++;
        else if (ch === ')') parenDepth--;
      }
    }
  }

  if (inQuote) {
    diags.push({
      id: 'unclosed-quote',
      severity: 'error',
      message: "Unclosed string literal (missing closing ').",
      fixLabel: "Add '",
      applyFix: (s) => `${s.trimEnd()}'`,
    });
  }
  if (inBracket) {
    diags.push({
      id: 'unclosed-bracket',
      severity: 'error',
      message: 'Unclosed identifier bracket (missing ]).',
      fixLabel: 'Add ]',
      applyFix: (s) => `${s.trimEnd()}]`,
    });
  }
  if (parenDepth > 0) {
    diags.push({
      id: 'unclosed-paren',
      severity: 'error',
      message: `Missing ${parenDepth} closing parenthesis ")".`,
      fixLabel: `Add ${')'.repeat(parenDepth)}`,
      applyFix: (s) => `${s.trimEnd()}${')'.repeat(parenDepth)}`,
    });
  } else if (parenDepth < 0) {
    diags.push({
      id: 'extra-paren',
      severity: 'error',
      message: 'Extra closing parenthesis ")" found.',
    });
  }

  // Strip string literals for keyword/structure checks
  const codeOnly = sqlText.replace(/'(?:''|[^'])*'/g, "''");

  // 2. Keyword typos
  for (const typo of KEYWORD_TYPOS) {
    const m = codeOnly.match(typo.wrong);
    if (m) {
      diags.push({
        id: `typo-${typo.right}`,
        severity: 'error',
        message: `Did you mean "${typo.right}" instead of "${m[0]}"?`,
        fixLabel: typo.label,
        applyFix: (s) => s.replace(typo.wrong, typo.right),
      });
    }
  }

  // 3. SELECT FROM ... (missing column list or *)
  if (/^\s*SELECT\s+(?:DISTINCT\s+)?(?:TOP\s*\(?\s*\d+\s*\)?\s+)?FROM\b/i.test(codeOnly)) {
    diags.push({
      id: 'missing-select-cols',
      severity: 'error',
      message: 'SELECT is missing columns (use * or column names before FROM).',
      fixLabel: 'Insert *',
      applyFix: (s) =>
        s.replace(
          /^(\s*SELECT\s+(?:DISTINCT\s+)?(?:TOP\s*\(?\s*\d+\s*\)?\s+)?)(FROM\b)/i,
          '$1* $2'
        ),
    });
  }

  // 4. Trailing comma before FROM / WHERE / ORDER BY
  if (/,\s*(FROM|WHERE|ORDER\s+BY|GROUP\s+BY)\b/i.test(codeOnly)) {
    diags.push({
      id: 'trailing-comma',
      severity: 'error',
      message: 'Trailing comma before SQL clause.',
      fixLabel: 'Remove comma',
      applyFix: (s) => s.replace(/,\s*(FROM|WHERE|ORDER\s+BY|GROUP\s+BY)\b/gi, ' $1'),
    });
  }

  // 5. = NULL / != NULL -> IS NULL / IS NOT NULL
  if (/(?:!=|<>|=)\s*NULL\b/i.test(codeOnly)) {
    diags.push({
      id: 'eq-null',
      severity: 'warning',
      message: 'In SQL Server, use IS NULL / IS NOT NULL instead of = NULL / != NULL.',
      fixLabel: 'Use IS NULL',
      applyFix: (s) =>
        s
          .replace(/(?:!=|<>)\s*NULL\b/gi, 'IS NOT NULL')
          .replace(/=\s*NULL\b/gi, 'IS NULL'),
    });
  }

  // 6. MySQL/Postgres LIMIT N -> SQL Server TOP N
  const limitMatch = codeOnly.match(/\bLIMIT\s+(\d+)\s*;?\s*$/i);
  if (limitMatch && /^\s*SELECT\b/i.test(codeOnly) && !/\bTOP\b/i.test(codeOnly)) {
    const n = limitMatch[1];
    diags.push({
      id: 'tsql-limit',
      severity: 'error',
      message: `SQL Server uses TOP ${n} instead of LIMIT ${n}.`,
      fixLabel: `Convert to TOP ${n}`,
      applyFix: (s) =>
        s
          .replace(/\bLIMIT\s+\d+\s*(;?)\s*$/i, '$1')
          .replace(/^(\s*SELECT\s+(?:DISTINCT\s+)?)/i, `$1TOP ${n} `),
    });
  }

  // 7. Fuzzy table name check against loaded schema
  if (schemaObjects.length > 0) {
    const fromMatch = codeOnly.match(
      /\bFROM\s+(?:(\[[^\]]+\]|[A-Za-z_@#][A-Za-z0-9_@#$]*)\s*\.\s*)?(\[[^\]]+\]|[A-Za-z_@#][A-Za-z0-9_@#$]*)/i
    );
    if (fromMatch) {
      const schemaRaw = fromMatch[1] ? fromMatch[1].replace(/^\[|\]$/g, '') : '';
      const tableRaw = fromMatch[2].replace(/^\[|\]$/g, '');
      const fullCandidates = schemaObjects.map((o) => `${o.schema}.${o.name}`);
      const isSystem = /^(sys|INFORMATION_SCHEMA)$/i.test(schemaRaw);
      if (!isSystem) {
        const targetFull = schemaRaw ? `${schemaRaw}.${tableRaw}` : `dbo.${tableRaw}`;
        const exact = fullCandidates.some((c) => c.toLowerCase() === targetFull.toLowerCase());
        if (!exact) {
          const suggestion = findClosestName(targetFull, fullCandidates);
          if (suggestion) {
            const [sugSchema, sugTable] = suggestion.split('.');
            diags.push({
              id: 'unknown-table',
              severity: 'warning',
              message: `Table "${targetFull}" not found. Did you mean "${suggestion}"?`,
              fixLabel: `Use ${suggestion}`,
              applyFix: (s) =>
                s.replace(fromMatch[0], `FROM [${sugSchema}].[${sugTable}]`),
            });
          }
        }
      }
    }
  }

  // 8. Fuzzy column name check in WHERE / ORDER BY
  if (activeTableCols.length > 0) {
    const colNames = activeTableCols.map((c) => c.name);
    const whereOrderRefs = codeOnly.matchAll(
      /(?:WHERE|AND|OR|ORDER\s+BY|,)\s+(\[[^\]]+\]|[A-Za-z_@#][A-Za-z0-9_@#$]*)(?=\s*(?:=|!=|<>|>=|<=|>|<|\bLIKE\b|\bIN\b|\bBETWEEN\b|\bIS\b|\bASC\b|\bDESC\b|,|$))/gi
    );
    for (const m of whereOrderRefs) {
      const raw = m[1];
      const clean = raw.replace(/^\[|\]$/g, '');
      if (SQL_KEYWORDS.includes(clean.toUpperCase())) continue;
      if (colNames.some((c) => c.toLowerCase() === clean.toLowerCase())) continue;
      const closest = findClosestName(clean, colNames);
      if (closest) {
        diags.push({
          id: `unknown-col-${clean}`,
          severity: 'warning',
          message: `Column "${clean}" not found. Did you mean "${closest}"?`,
          fixLabel: `Use [${closest}]`,
          applyFix: (s) => s.replace(raw, `[${closest}]`),
        });
        break;
      }
    }
  }

  return diags;
}

/** Extract helpful 1-click suggestions from a SQL Server execution error message. */
export function analyzeSqlError(
  errorMsg: string,
  schemaObjects: SchemaObjectInfo[] = [],
  activeTableCols: SchemaColumnInfo[] = []
): SqlDiagnostic | null {
  const objMatch = errorMsg.match(/Invalid object name '([^']+)'/i);
  if (objMatch && schemaObjects.length > 0) {
    const bad = objMatch[1];
    const candidates = schemaObjects.map((o) => `${o.schema}.${o.name}`);
    const closest = findClosestName(bad.includes('.') ? bad : `dbo.${bad}`, candidates);
    if (closest) {
      const [s, t] = closest.split('.');
      return {
        id: 'err-obj',
        severity: 'error',
        message: `Did you mean "${closest}"?`,
        fixLabel: `Replace with [${s}].[${t}]`,
        applyFix: (sql) => sql.replace(new RegExp(bad.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), `[${s}].[${t}]`),
      };
    }
  }

  const colMatch = errorMsg.match(/Invalid column name '([^']+)'/i);
  if (colMatch && activeTableCols.length > 0) {
    const bad = colMatch[1];
    const closest = findClosestName(bad, activeTableCols.map((c) => c.name));
    if (closest) {
      return {
        id: 'err-col',
        severity: 'error',
        message: `Did you mean column "${closest}"?`,
        fixLabel: `Replace with [${closest}]`,
        applyFix: (sql) => sql.replace(new RegExp(`\\[?${bad.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]?`, 'i'), `[${closest}]`),
      };
    }
  }

  return null;
}

/** Return context-aware SQL autocomplete items at the cursor position. */
export function getAutocompleteItems(
  sqlBeforeCursor: string,
  schemaObjects: SchemaObjectInfo[],
  activeTableCols: SchemaColumnInfo[]
): { prefix: string; items: AutocompleteItem[] } {
  const wordMatch = sqlBeforeCursor.match(/([A-Za-z0-9_.\[\]]*)$/);
  const rawPrefix = wordMatch ? wordMatch[1] : '';
  const prefix = rawPrefix.replace(/^\[/, '');
  const lower = prefix.toLowerCase();

  const beforeWord = sqlBeforeCursor.slice(0, sqlBeforeCursor.length - rawPrefix.length).trimEnd();
  const expectsTable =
    /\bFROM\s*$/i.test(beforeWord) ||
    /\bJOIN\s*$/i.test(beforeWord) ||
    /\bUPDATE\s*$/i.test(beforeWord);

  const items: AutocompleteItem[] = [];

  if (expectsTable) {
    for (const o of schemaObjects) {
      const full = `${o.schema}.${o.name}`;
      if (!lower || full.toLowerCase().includes(lower)) {
        items.push({
          label: full,
          insertText: `[${o.schema}].[${o.name}]`,
          kind: 'table',
          detail: o.type,
        });
      }
    }
  } else {
    if (lower.length >= 2) {
      for (const snip of QUERY_SNIPPETS) {
        if (snip.keyword.startsWith(lower)) {
          items.push({
            label: snip.label,
            insertText: snip.insertText,
            kind: 'snippet',
            detail: 'Query',
            cursorOffset: snip.cursorOffset,
          });
        }
      }
    }
    for (const c of activeTableCols) {
      if (!lower || c.name.toLowerCase().includes(lower)) {
        items.push({
          label: c.name,
          insertText: `[${c.name}]`,
          kind: 'column',
          detail: c.dataType,
        });
      }
    }
    for (const kw of SQL_KEYWORDS) {
      if (!lower || kw.toLowerCase().startsWith(lower)) {
        items.push({
          label: kw,
          insertText: kw,
          kind: 'keyword',
          detail: 'SQL',
        });
      }
    }
  }

  return { prefix: rawPrefix, items: items.slice(0, 12) };
}
