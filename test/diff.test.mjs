import test from 'node:test';
import assert from 'node:assert';
import { buildRows, stats, collapse, computeWordChunks, identifyChunks, buildMergedSql, ensureCreateOrAlter, isRestorableRoutine } from '../client/src/diffRows.ts';

test('diff: identical strings return context rows and zero stats', () => {
  const code = 'SELECT 1;\nSELECT 2;';
  const rows = buildRows(code, code, false);
  const st = stats(rows);

  assert.strictEqual(st.added, 0);
  assert.strictEqual(st.removed, 0);
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].lt, 'ctx');
  assert.strictEqual(rows[0].rt, 'ctx');
});

test('diff: handles single line addition', () => {
  const a = 'SELECT 1;';
  const b = 'SELECT 1;\nSELECT 2;';
  const rows = buildRows(a, b, false);
  const st = stats(rows);

  assert.strictEqual(st.added, 1);
  assert.strictEqual(st.removed, 0);
  assert.strictEqual(rows[1].rt, 'add');
  assert.strictEqual(rows[1].lt, 'none');
  assert.strictEqual(rows[1].r, 'SELECT 2;');
});

test('diff: handles single line deletion', () => {
  const a = 'SELECT 1;\nSELECT 2;';
  const b = 'SELECT 1;';
  const rows = buildRows(a, b, false);
  const st = stats(rows);

  assert.strictEqual(st.added, 0);
  assert.strictEqual(st.removed, 1);
  assert.strictEqual(rows[1].lt, 'del');
  assert.strictEqual(rows[1].rt, 'none');
  assert.strictEqual(rows[1].l, 'SELECT 2;');
});

test('diff: word-level chunks for modified line', () => {
  const oldLine = 'SELECT id, name FROM users';
  const newLine = 'SELECT id, email FROM users';
  const { lw, rw } = computeWordChunks(oldLine, newLine);

  const delWord = lw.find((w) => w.kind === 'del');
  const addWord = rw.find((w) => w.kind === 'add');

  assert.ok(delWord, 'Expected deleted word chunk');
  assert.strictEqual(delWord.value, 'name');
  assert.ok(addWord, 'Expected added word chunk');
  assert.strictEqual(addWord.value, 'email');
});

test('diff: collapse folds long unchanged runs keeping context', () => {
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
  const modified = lines.replace('line 10', 'line 10 modified');

  const rows = buildRows(lines, modified, false);
  const collapsed = collapse(rows, 2);

  const hasGap = collapsed.some((item) => item.type === 'gap');
  assert.ok(hasGap, 'Expected gap item for folded unchanged lines');
});

test('diff: identifyChunks and buildMergedSql handles accept and reject', () => {
  const vOld = 'SELECT 1;\nSELECT 2;\nSELECT 3;';
  const vNew = 'SELECT 1;\nSELECT 20;\nSELECT 3;';
  const rows = buildRows(vOld, vNew, false);
  const chunks = identifyChunks(rows);

  assert.strictEqual(chunks.length, 1);
  assert.strictEqual(chunks[0].added, 1);
  assert.strictEqual(chunks[0].removed, 1);

  // Accept chunk (keeps vNew)
  const accepted = buildMergedSql(rows, { 0: 'accept' });
  assert.strictEqual(accepted, vNew);

  // Reject chunk (reverts to vOld)
  const rejected = buildMergedSql(rows, { 0: 'reject' });
  assert.strictEqual(rejected, vOld);
});

test('diff: ensureCreateOrAlter converts CREATE PROCEDURE to CREATE OR ALTER', () => {
  const proc = 'CREATE PROCEDURE dbo.usp_GetOrders AS SELECT 1;';
  assert.strictEqual(ensureCreateOrAlter(proc), 'CREATE OR ALTER PROCEDURE dbo.usp_GetOrders AS SELECT 1;');

  const procLower = '  create proc dbo.usp_Test AS SELECT 1;';
  assert.strictEqual(ensureCreateOrAlter(procLower), 'CREATE OR ALTER proc dbo.usp_Test AS SELECT 1;');
});

test('diff: mixed CRLF and LF treats identical lines as matching context', () => {
  const vOld = 'SELECT 1;\r\nSELECT 2;\r\nSELECT 3;\r\n';
  const vNew = 'SELECT 1;\nSELECT 20;\nSELECT 3;\n';
  const rows = buildRows(vOld, vNew, false);
  const st = stats(rows);

  // Line 1 and Line 3 should match as context despite CRLF vs LF
  assert.strictEqual(st.added, 1);
  assert.strictEqual(st.removed, 1);
  assert.strictEqual(rows[0].lt, 'ctx');
  assert.strictEqual(rows[0].rt, 'ctx');
  assert.strictEqual(rows[2].lt, 'ctx');
  assert.strictEqual(rows[2].rt, 'ctx');
});

test('diff: isRestorableRoutine accepts normalized and short routine types, rejects TABLE', () => {
  assert.strictEqual(isRestorableRoutine('PROCEDURE'), true);
  assert.strictEqual(isRestorableRoutine('P'), true);
  assert.strictEqual(isRestorableRoutine('VIEW'), true);
  assert.strictEqual(isRestorableRoutine('FUNCTION'), true);
  assert.strictEqual(isRestorableRoutine('TRIGGER'), true);
  assert.strictEqual(isRestorableRoutine('TABLE'), false);
  assert.strictEqual(isRestorableRoutine(null), false);
});
