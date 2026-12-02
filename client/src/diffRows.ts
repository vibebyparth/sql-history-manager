import { diffLines, diffWordsWithSpace } from 'diff';

export type Kind = 'ctx' | 'del' | 'add' | 'none';

export interface WordChunk {
  value: string;
  kind: 'same' | 'del' | 'add';
}

export interface Row {
  l?: string;
  r?: string;
  lt: Kind;
  rt: Kind;
  ln?: number;
  rn?: number;
  lw?: WordChunk[];
  rw?: WordChunk[];
}

const normalizeNewlines = (s: string) => s.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
const split = (v: string) => v.replace(/\n$/, '').split('\n');
const ensureNewline = (s: string) => (s && !s.endsWith('\n') ? s + '\n' : s);

export function computeWordChunks(oldStr: string, newStr: string): { lw: WordChunk[]; rw: WordChunk[] } {
  const parts = diffWordsWithSpace(normalizeNewlines(oldStr), normalizeNewlines(newStr));
  const lw: WordChunk[] = [];
  const rw: WordChunk[] = [];
  for (const p of parts) {
    if (p.removed) {
      lw.push({ value: p.value, kind: 'del' });
    } else if (p.added) {
      rw.push({ value: p.value, kind: 'add' });
    } else {
      lw.push({ value: p.value, kind: 'same' });
      rw.push({ value: p.value, kind: 'same' });
    }
  }
  return { lw, rw };
}

export function buildRows(a: string, b: string, ignoreWs: boolean): Row[] {
  // Normalize CRLF to LF and ensure trailing newline so line endings never cause spurious diffs
  const normA = ensureNewline(normalizeNewlines(a || ''));
  const normB = ensureNewline(normalizeNewlines(b || ''));

  const parts = diffLines(normA, normB, { ignoreWhitespace: ignoreWs });
  const rows: Row[] = [];
  let ln = 1;
  let rn = 1;
  let dels: string[] = [];

  const flushDels = () => {
    dels.forEach((t) => rows.push({ l: t, lt: 'del', rt: 'none', ln: ln++ }));
    dels = [];
  };

  for (const p of parts) {
    const lines = split(p.value);
    if (p.removed) {
      dels.push(...lines);
    } else if (p.added) {
      const n = Math.max(dels.length, lines.length);
      for (let i = 0; i < n; i++) {
        const hasL = dels[i] !== undefined;
        const hasR = lines[i] !== undefined;
        let lw: WordChunk[] | undefined;
        let rw: WordChunk[] | undefined;

        if (hasL && hasR) {
          const words = computeWordChunks(dels[i], lines[i]);
          lw = words.lw;
          rw = words.rw;
        }

        rows.push({
          l: dels[i],
          lt: hasL ? 'del' : 'none',
          ln: hasL ? ln++ : undefined,
          r: lines[i],
          rt: hasR ? 'add' : 'none',
          rn: hasR ? rn++ : undefined,
          lw,
          rw,
        });
      }
      dels = [];
    } else {
      flushDels();
      lines.forEach((t) =>
        rows.push({ l: t, r: t, lt: 'ctx', rt: 'ctx', ln: ln++, rn: rn++ })
      );
    }
  }
  flushDels();
  return rows;
}

export interface Stats {
  added: number;
  removed: number;
}

export const stats = (rows: Row[]): Stats => ({
  added: rows.filter((r) => r.rt === 'add').length,
  removed: rows.filter((r) => r.lt === 'del').length,
});

export type Item = { type: 'row'; row: Row } | { type: 'gap'; count: number };

/** Collapse long unchanged runs, keeping `context` lines around each change. */
export function collapse(rows: Row[], context = 3): Item[] {
  const keep = new Array(rows.length).fill(false);
  rows.forEach((r, i) => {
    if (r.lt !== 'ctx' || r.rt !== 'ctx') {
      for (let j = Math.max(0, i - context); j <= Math.min(rows.length - 1, i + context); j++)
        keep[j] = true;
    }
  });
  const out: Item[] = [];
  let gap = 0;
  rows.forEach((r, i) => {
    if (keep[i]) {
      if (gap) out.push({ type: 'gap', count: gap });
      gap = 0;
      out.push({ type: 'row', row: r });
    } else gap++;
  });
  if (gap) out.push({ type: 'gap', count: gap });
  return out;
}

export interface ChangeChunkInfo {
  id: number;
  rowIndices: number[];
  startLineR: number;
  startLineL: number;
  added: number;
  removed: number;
}

export function identifyChunks(rows: Row[]): ChangeChunkInfo[] {
  const chunks: ChangeChunkInfo[] = [];
  let inChunk = false;
  let current: number[] = [];
  let startLineR = 1;
  let startLineL = 1;
  let added = 0;
  let removed = 0;

  rows.forEach((r, idx) => {
    const isChange = r.lt === 'del' || r.rt === 'add';
    if (isChange) {
      if (!inChunk) {
        inChunk = true;
        current = [];
        startLineR = r.rn || 1;
        startLineL = r.ln || 1;
        added = 0;
        removed = 0;
      }
      current.push(idx);
      if (r.rt === 'add') added++;
      if (r.lt === 'del') removed++;
    } else {
      if (inChunk) {
        chunks.push({
          id: chunks.length,
          rowIndices: current,
          startLineR,
          startLineL,
          added,
          removed,
        });
        inChunk = false;
      }
    }
  });

  if (inChunk) {
    chunks.push({
      id: chunks.length,
      rowIndices: current,
      startLineR,
      startLineL,
      added,
      removed,
    });
  }

  return chunks;
}

export function buildMergedSql(
  rows: Row[],
  chunkDecisions: Record<number, 'accept' | 'reject'>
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
      if (r.r !== undefined) {
        lines.push(r.r);
      } else if (r.l !== undefined) {
        lines.push(r.l);
      }
    } else {
      const decision = chunkDecisions[chunkId] || 'accept';
      if (decision === 'accept') {
        if (r.rt !== 'none' && r.r !== undefined) {
          lines.push(r.r);
        }
      } else {
        if (r.lt !== 'none' && r.l !== undefined) {
          lines.push(r.l);
        }
      }
    }
  }

  return lines.join('\n');
}

const ROUTINE_TYPES = new Set([
  'P',
  'PC',
  'X',
  'V',
  'FN',
  'IF',
  'TF',
  'TR',
  'PROCEDURE',
  'VIEW',
  'FUNCTION',
  'TRIGGER',
]);

/** True when ObjectType is a programmable SQL routine/view/trigger that supports CREATE OR ALTER. */
export function isRestorableRoutine(objectType?: string | null): boolean {
  return ROUTINE_TYPES.has((objectType || '').trim().toUpperCase());
}

export function ensureCreateOrAlter(sql: string): string {
  // Preserve leading line/block comments before CREATE <routine>; strip bare leading whitespace
  const m = sql.match(/^((?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*)CREATE\s+(PROCEDURE|PROC|VIEW|FUNCTION|TRIGGER)\b/i);
  if (!m) return sql;
  const prefix = m[1].trim().length > 0 ? m[1] : '';
  return `${prefix}CREATE OR ALTER ${m[2]}${sql.slice(m[0].length)}`;
}
