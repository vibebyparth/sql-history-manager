import test from 'node:test';
import assert from 'node:assert';
import {
  buildExcelXml,
  buildInsertStatements,
  buildMarkdownTable,
  buildSqlInList,
  computeColumnStats,
  computeResultDiff,
  tryPrettyFormat,
} from '../client/src/queryGridUtils.ts';

test('queryGridUtils: computeColumnStats calculates numeric and string stats', () => {
  const rows = [
    { id: 10, name: 'A' },
    { id: 20, name: null },
    { id: 30, name: 'A' },
  ];
  const idStats = computeColumnStats(rows, 'id');
  assert.strictEqual(idStats.isNumeric, true);
  assert.strictEqual(idStats.min, 10);
  assert.strictEqual(idStats.max, 30);
  assert.strictEqual(idStats.avg, 20);

  const nameStats = computeColumnStats(rows, 'name');
  assert.strictEqual(nameStats.isNumeric, false);
  assert.strictEqual(nameStats.nulls, 1);
  assert.strictEqual(nameStats.distinct, 1);
});

test('queryGridUtils: exports SQL IN, INSERTs, Markdown, Excel XML, and pretty JSON/XML', () => {
  const cols = [{ name: 'id' }, { name: 'label' }];
  const rows = [
    { id: 1, label: "O'Reilly" },
    { id: 2, label: null },
  ];
  assert.strictEqual(buildSqlInList(rows, 'id'), '(1, 2)');
  assert.match(buildInsertStatements('[dbo].[T]', cols, rows), /INSERT INTO \[dbo\]\.\[T\] \(\[id\], \[label\]\) VALUES \(1, N'O''Reilly'\);/);
  assert.match(buildMarkdownTable(cols, rows), /\| id \| label \|/);
  assert.match(buildExcelXml(cols, rows), /<Workbook/);
  assert.strictEqual(tryPrettyFormat('{"a":1}')?.kind, 'json');
  assert.strictEqual(tryPrettyFormat('<a><b>1</b></a>')?.kind, 'xml');
});

test('queryGridUtils: computeResultDiff detects added, removed, and modified rows', () => {
  const prev = {
    columns: [{ name: 'id' }, { name: 'v' }],
    rows: [{ id: 1, v: 'old' }, { id: 2, v: 'same' }],
    rowCount: 2,
    truncated: false,
  };
  const curr = {
    columns: [{ name: 'id' }, { name: 'v' }],
    rows: [{ id: 1, v: 'new' }, { id: 2, v: 'same' }, { id: 3, v: 'extra' }],
    rowCount: 3,
    truncated: false,
  };
  const diff = computeResultDiff(prev, curr);
  assert.deepStrictEqual(diff.stats, { added: 1, removed: 0, modified: 1, same: 1 });
  assert.deepStrictEqual(diff.rows[0].changedCols, ['v']);
});
