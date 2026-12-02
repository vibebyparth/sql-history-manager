import test from 'node:test';
import assert from 'node:assert';
import {
  analyzeSqlError,
  analyzeSqlSyntax,
  getAutocompleteItems,
} from '../client/src/sqlSuggestions.ts';

test('sqlSuggestions: detects unclosed quote, keyword typos, LIMIT->TOP, and = NULL', () => {
  const d1 = analyzeSqlSyntax("SELET * FROM dbo.Users WHERE name = 'abc");
  assert.ok(d1.some((d) => d.id === 'unclosed-quote'));
  assert.ok(d1.some((d) => d.id === 'typo-SELECT'));
  const fixedQuote = d1.find((d) => d.id === 'unclosed-quote')?.applyFix?.("SELECT * FROM dbo.Users WHERE name = 'abc");
  assert.strictEqual(fixedQuote, "SELECT * FROM dbo.Users WHERE name = 'abc'");

  const d2 = analyzeSqlSyntax('SELECT * FROM dbo.Users WHERE name = NULL LIMIT 10');
  assert.ok(d2.some((d) => d.id === 'eq-null'));
  assert.ok(d2.some((d) => d.id === 'tsql-limit'));
  const fixedLimit = d2.find((d) => d.id === 'tsql-limit')?.applyFix?.('SELECT * FROM dbo.Users LIMIT 10');
  assert.strictEqual(fixedLimit, 'SELECT TOP 10 * FROM dbo.Users ');
});

test('sqlSuggestions: fuzzy-matches misspelled table and column names', () => {
  const schema = [
    { schema: 'dbo', name: 'A_OUSR', type: 'TABLE', columns: [{ name: 'employee_code', dataType: 'varchar', isNullable: true }] },
  ];
  const cols = [{ name: 'employee_code', dataType: 'varchar', isNullable: true }];

  const dTable = analyzeSqlSyntax('SELECT * FROM dbo.A_OUS WHERE emplyee_code = 1', schema, cols);
  assert.ok(dTable.some((d) => d.id === 'unknown-table' && d.fixLabel === 'Use dbo.A_OUSR'));
  assert.ok(dTable.some((d) => d.id === 'unknown-col-emplyee_code' && d.fixLabel === 'Use [employee_code]'));

  const errHint = analyzeSqlError("Invalid object name 'dbo.A_OUS'.", schema, cols);
  assert.strictEqual(errHint?.fixLabel, 'Replace with [dbo].[A_OUSR]');
});

test('sqlSuggestions: getAutocompleteItems suggests tables after FROM and columns otherwise', () => {
  const schema = [
    { schema: 'dbo', name: 'A_OUSR', type: 'TABLE', columns: [] },
  ];
  const cols = [{ name: 'employee_code', dataType: 'varchar', isNullable: true }];

  const tRes = getAutocompleteItems('SELECT * FROM dbo.A_', schema, cols);
  assert.strictEqual(tRes.items[0]?.kind, 'table');
  assert.strictEqual(tRes.items[0]?.insertText, '[dbo].[A_OUSR]');

  const cRes = getAutocompleteItems('SELECT * FROM dbo.A_OUSR WHERE emp', schema, cols);
  assert.strictEqual(cRes.items[0]?.kind, 'column');
  assert.strictEqual(cRes.items[0]?.insertText, '[employee_code]');
});
