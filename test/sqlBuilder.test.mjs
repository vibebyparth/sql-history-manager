import test from 'node:test';
import assert from 'node:assert';
import { buildSqlFromState, parseSqlToState } from '../client/src/sqlBuilder.ts';

test('sqlBuilder: builds SQL from full filter/search/sort state and parses it back (vice-versa)', () => {
  const cols = [
    { name: 'Id', dataType: 'int', isNullable: false },
    { name: 'Name', dataType: 'nvarchar', isNullable: false },
    { name: 'Status', dataType: 'varchar', isNullable: true },
    { name: 'CreatedAt', dataType: 'datetime2', isNullable: false },
  ];

  const state = {
    schema: 'dbo',
    table: 'Users',
    distinct: true,
    top: 250,
    columns: ['Id', 'Name', 'Status'],
    search: 'alice',
    filters: [
      { id: '1', combinator: 'AND', column: 'Id', operator: '>=', value: '10' },
      { id: '2', combinator: 'AND', column: 'Status', operator: 'IN', value: 'active, pending' },
      { id: '3', combinator: 'OR', column: 'Name', operator: 'STARTS_WITH', value: 'A' },
      { id: '4', combinator: 'AND', column: 'CreatedAt', operator: 'BETWEEN', value: '2026-01-01', valueTo: '2026-12-31' },
      { id: '5', combinator: 'AND', column: 'Status', operator: 'IS NOT NULL', value: '' },
    ],
    sorts: [
      { id: 's1', column: 'CreatedAt', direction: 'DESC' },
      { id: 's2', column: 'Id', direction: 'ASC' },
    ],
  };

  const sql = buildSqlFromState(state, cols);
  assert.match(sql, /^SELECT DISTINCT TOP 250 \[Id\], \[Name\], \[Status\]/);
  assert.match(sql, /FROM \[dbo\]\.\[Users\]/);
  assert.match(sql, /\[Id\] >= 10/);
  assert.match(sql, /\[Status\] IN \(N'active', N'pending'\)/);
  assert.match(sql, /\[Name\] LIKE N'A%'/);
  assert.match(sql, /\[CreatedAt\] BETWEEN N'2026-01-01' AND N'2026-12-31'/);
  assert.match(sql, /\[Status\] IS NOT NULL/);
  assert.match(sql, /ORDER BY \[CreatedAt\] DESC, \[Id\] ASC;$/);

  const parsed = parseSqlToState(sql);
  assert.strictEqual(parsed.supported, true);
  assert.ok(parsed.state);
  assert.strictEqual(parsed.state.schema, 'dbo');
  assert.strictEqual(parsed.state.table, 'Users');
  assert.strictEqual(parsed.state.distinct, true);
  assert.strictEqual(parsed.state.top, 250);
  assert.deepStrictEqual(parsed.state.columns, ['Id', 'Name', 'Status']);
  assert.strictEqual(parsed.state.search, 'alice');
  assert.strictEqual(parsed.state.filters.length, 5);
  assert.strictEqual(parsed.state.filters[0].operator, '>=');
  assert.strictEqual(parsed.state.filters[1].operator, 'IN');
  assert.strictEqual(parsed.state.filters[2].operator, 'STARTS_WITH');
  assert.strictEqual(parsed.state.filters[3].operator, 'BETWEEN');
  assert.strictEqual(parsed.state.filters[3].valueTo, '2026-12-31');
  assert.strictEqual(parsed.state.filters[4].operator, 'IS NOT NULL');
  assert.deepStrictEqual(
    parsed.state.sorts.map((s) => ({ col: s.column, dir: s.direction })),
    [
      { col: 'CreatedAt', dir: 'DESC' },
      { col: 'Id', dir: 'ASC' },
    ]
  );
});

test('sqlBuilder: parses hand-written SELECT query into filters and marks JOIN/GROUP BY as custom SQL', () => {
  const handSql = `
    SELECT TOP 50 *
    FROM audit.DdlHistory
    WHERE EventType != 'DROP_TABLE'
      AND LoginName LIKE '%admin%'
      AND ObjectName IS NOT NULL
    ORDER BY HistoryId DESC;
  `;
  const parsed = parseSqlToState(handSql);
  assert.strictEqual(parsed.supported, true);
  assert.strictEqual(parsed.state?.schema, 'audit');
  assert.strictEqual(parsed.state?.table, 'DdlHistory');
  assert.strictEqual(parsed.state?.top, 50);
  assert.deepStrictEqual(parsed.state?.columns, []);
  assert.strictEqual(parsed.state?.filters.length, 3);
  assert.strictEqual(parsed.state?.filters[0].operator, '!=');
  assert.strictEqual(parsed.state?.filters[1].operator, 'LIKE');
  assert.strictEqual(parsed.state?.filters[1].value, 'admin');
  assert.strictEqual(parsed.state?.filters[2].operator, 'IS NOT NULL');

  const joinSql = 'SELECT * FROM dbo.A a JOIN dbo.B b ON a.Id = b.AId;';
  assert.strictEqual(parseSqlToState(joinSql).supported, false);
});
