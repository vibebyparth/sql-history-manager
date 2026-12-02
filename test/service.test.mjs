import test from 'node:test';
import assert from 'node:assert';
import {
  historyService,
  HttpError,
  splitSqlBatches,
  validateExecuteDdlSql,
  buildRevertStatement,
  buildRowMutationStatement,
} from '../server/src/services/historyService.ts';

test('historyService: rejects empty name in getTimeline', async () => {
  await assert.rejects(
    async () => historyService.getTimeline('dbo', ''),
    (err) => err instanceof HttpError && err.status === 400
  );
  await assert.rejects(
    async () => historyService.getTimeline('', ''),
    (err) => err instanceof HttpError && err.status === 400
  );
});

test('historyService: rejects invalid id in getEntry', async () => {
  await assert.rejects(
    async () => historyService.getEntry(0),
    (err) => err instanceof HttpError && err.status === 400
  );
  await assert.rejects(
    async () => historyService.getEntry(-1),
    (err) => err instanceof HttpError && err.status === 400
  );
  await assert.rejects(
    async () => historyService.getEntry(NaN),
    (err) => err instanceof HttpError && err.status === 400
  );
});

test('historyService: rejects invalid date in getActivity', async () => {
  assert.throws(
    () => historyService.getActivity({ from: 'not-a-valid-date' }),
    (err) => err instanceof HttpError && err.status === 400
  );
});

test('splitSqlBatches: splits GO separators and ignores empty batches', () => {
  const sql = `
    CREATE SCHEMA audit;
    GO
    -- comment
    go -- trailing comment
    SELECT 1;
    GO
  `;
  const batches = splitSqlBatches(sql);
  assert.deepStrictEqual(batches, ['CREATE SCHEMA audit;', '-- comment', 'SELECT 1;']);
});

test('historyService: setupDatabase rejects empty name and system databases', async () => {
  await assert.rejects(
    async () => historyService.setupDatabase(''),
    (err) => err instanceof HttpError && err.status === 400
  );
  await assert.rejects(
    async () => historyService.setupDatabase('master'),
    (err) => err instanceof HttpError && err.status === 400
  );
  await assert.rejects(
    async () => historyService.setupDatabase('MSDB'),
    (err) => err instanceof HttpError && err.status === 400
  );
});

test('validateExecuteDdlSql: allows matching CREATE OR ALTER / ALTER routine and blocks unsafe SQL', () => {
  assert.doesNotThrow(() =>
    validateExecuteDdlSql(
      'dbo',
      'usp_Test',
      '-- header comment\nCREATE OR ALTER PROCEDURE [dbo].[usp_Test] AS SELECT 1;'
    )
  );
  assert.throws(
    () => validateExecuteDdlSql('dbo', 'usp_Test', 'DROP TABLE dbo.Users;'),
    (err) => err instanceof HttpError && err.status === 400
  );
  assert.throws(
    () => validateExecuteDdlSql('dbo', 'usp_Test', 'CREATE OR ALTER PROCEDURE dbo.usp_Other AS SELECT 1;'),
    (err) => err instanceof HttpError && err.status === 400
  );
  assert.throws(
    () =>
      validateExecuteDdlSql(
        'dbo',
        'usp_Test',
        'CREATE OR ALTER PROCEDURE dbo.usp_Test AS SELECT 1;\nGO\nDROP TABLE dbo.Users;'
      ),
    (err) => err instanceof HttpError && err.status === 400
  );
});

test('historyService: executeDdl blocks execution when READ_ONLY=true', async () => {
  const prev = process.env.READ_ONLY;
  process.env.READ_ONLY = 'true';
  try {
    await assert.rejects(
      async () =>
        historyService.executeDdl('dbo', 'usp_Test', 'CREATE OR ALTER PROCEDURE dbo.usp_Test AS SELECT 1;'),
      (err) => err instanceof HttpError && err.status === 403
    );
  } finally {
    if (prev === undefined) delete process.env.READ_ONLY;
    else process.env.READ_ONLY = prev;
  }
});

test('historyService: executeQuery rejects empty sql and blocks writes in READ_ONLY=true', async () => {
  await assert.rejects(
    async () => historyService.executeQuery('   '),
    (err) => err instanceof HttpError && err.status === 400
  );
  await assert.rejects(
    async () => historyService.executeQuery('GO\n-- only comment'),
    (err) => err instanceof HttpError && err.status === 400
  );

  const prev = process.env.READ_ONLY;
  process.env.READ_ONLY = 'true';
  try {
    await assert.rejects(
      async () => historyService.executeQuery('DELETE FROM dbo.Users;'),
      (err) => err instanceof HttpError && err.status === 403
    );
  } finally {
    if (prev === undefined) delete process.env.READ_ONLY;
    else process.env.READ_ONLY = prev;
  }
});

test('buildRevertStatement: builds IDENTITY_INSERT INSERT for DELETE with identity column', () => {
  const cols = [
    { name: 'Id', dataType: 'int', isIdentity: true, isComputed: false, isRowVersion: false, isPrimaryKey: true },
    { name: 'Name', dataType: 'nvarchar', isIdentity: false, isComputed: false, isRowVersion: false, isPrimaryKey: false },
    { name: 'Total', dataType: 'decimal', isIdentity: false, isComputed: true, isRowVersion: false, isPrimaryKey: false },
  ];
  const built = buildRevertStatement(
    {
      Operation: 'DELETE',
      SchemaName: 'dbo',
      TableName: 'Users',
      PrimaryKeyJson: JSON.stringify({ Id: 42 }),
      OldRowJson: JSON.stringify({ Id: 42, Name: 'Alice', Total: 100 }),
      NewRowJson: null,
    },
    cols
  );
  assert.match(built.sql, /^SET IDENTITY_INSERT \[dbo\]\.\[Users\] ON; INSERT INTO \[dbo\]\.\[Users\] \(\[Id\], \[Name\]\) VALUES \(@p0, @p1\); SET IDENTITY_INSERT \[dbo\]\.\[Users\] OFF;$/);
  assert.deepStrictEqual(built.params, [
    { name: 'p0', value: 42, dataType: 'int' },
    { name: 'p1', value: 'Alice', dataType: 'nvarchar' },
  ]);
});

test('buildRevertStatement: builds PK-based UPDATE for UPDATE operation', () => {
  const cols = [
    { name: 'Id', dataType: 'int', isIdentity: true, isComputed: false, isRowVersion: false, isPrimaryKey: true },
    { name: 'Name', dataType: 'nvarchar', isIdentity: false, isComputed: false, isRowVersion: false, isPrimaryKey: false },
    { name: 'Rv', dataType: 'timestamp', isIdentity: false, isComputed: false, isRowVersion: true, isPrimaryKey: false },
  ];
  const built = buildRevertStatement(
    {
      Operation: 'UPDATE',
      SchemaName: 'dbo',
      TableName: 'Users',
      PrimaryKeyJson: JSON.stringify({ Id: 7 }),
      OldRowJson: JSON.stringify({ Id: 7, Name: 'Before' }),
      NewRowJson: JSON.stringify({ Id: 7, Name: 'After' }),
    },
    cols
  );
  assert.strictEqual(built.sql, 'UPDATE [dbo].[Users] SET [Name] = @s0 WHERE [Id] = @w0;');
  assert.deepStrictEqual(built.params, [
    { name: 's0', value: 'Before', dataType: 'nvarchar' },
    { name: 'w0', value: 7, dataType: 'int' },
  ]);
});

test('buildRevertStatement: builds TOP (1) WHERE match for UPDATE without PK', () => {
  const cols = [
    { name: 'Code', dataType: 'varchar', isIdentity: false, isComputed: false, isRowVersion: false, isPrimaryKey: false },
    { name: 'Note', dataType: 'nvarchar', isIdentity: false, isComputed: false, isRowVersion: false, isPrimaryKey: false },
  ];
  const built = buildRevertStatement(
    {
      Operation: 'UPDATE',
      SchemaName: 'dbo',
      TableName: 'Logs',
      PrimaryKeyJson: null,
      OldRowJson: JSON.stringify({ Code: 'A', Note: 'old' }),
      NewRowJson: JSON.stringify({ Code: 'A', Note: null }),
    },
    cols
  );
  assert.strictEqual(
    built.sql,
    'UPDATE TOP (1) [dbo].[Logs] SET [Code] = @s0, [Note] = @s1 WHERE [Code] = @w0 AND [Note] IS NULL;'
  );
  assert.deepStrictEqual(built.params, [
    { name: 's0', value: 'A', dataType: 'varchar' },
    { name: 's1', value: 'old', dataType: 'nvarchar' },
    { name: 'w0', value: 'A', dataType: 'varchar' },
  ]);
});

test('historyService: data history revert validates inputs and READ_ONLY mode', async () => {
  await assert.rejects(
    async () => historyService.revertDataHistory(0),
    (err) => err instanceof HttpError && err.status === 400
  );
  await assert.rejects(
    async () => historyService.revertDataHistoryBatch('not-a-uuid'),
    (err) => err instanceof HttpError && err.status === 400
  );

  const prev = process.env.READ_ONLY;
  process.env.READ_ONLY = 'true';
  try {
    await assert.rejects(
      async () => historyService.revertDataHistory(1),
      (err) => err instanceof HttpError && err.status === 403
    );
    await assert.rejects(
      async () => historyService.enableDataTracking('dbo', 'Users'),
      (err) => err instanceof HttpError && err.status === 403
    );
  } finally {
    if (prev === undefined) delete process.env.READ_ONLY;
    else process.env.READ_ONLY = prev;
  }
});

test('buildRowMutationStatement: builds PK-based UPDATE and rejects read-only columns', () => {
  const cols = [
    { name: 'Id', dataType: 'int', isIdentity: true, isComputed: false, isRowVersion: false, isPrimaryKey: true },
    { name: 'Name', dataType: 'nvarchar', isIdentity: false, isComputed: false, isRowVersion: false, isPrimaryKey: false },
  ];
  const built = buildRowMutationStatement(
    { action: 'update', schema: 'dbo', table: 'Users', row: { Id: 5, Name: 'Old' }, column: 'Name', newValue: 'New' },
    cols
  );
  assert.strictEqual(built.sql, 'UPDATE [dbo].[Users] SET [Name] = @v0 WHERE [Id] = @w0;');
  assert.deepStrictEqual(built.params, [
    { name: 'v0', value: 'New', dataType: 'nvarchar' },
    { name: 'w0', value: 5, dataType: 'int' },
  ]);

  assert.throws(
    () =>
      buildRowMutationStatement(
        { action: 'update', schema: 'dbo', table: 'Users', row: { Id: 5, Name: 'Old' }, column: 'Id', newValue: 9 },
        cols
      ),
    (err) => err instanceof HttpError && err.status === 400
  );
});

test('buildRowMutationStatement: builds TOP (1) DELETE when table has no PK', () => {
  const cols = [
    { name: 'Code', dataType: 'varchar', isIdentity: false, isComputed: false, isRowVersion: false, isPrimaryKey: false },
    { name: 'Note', dataType: 'nvarchar', isIdentity: false, isComputed: false, isRowVersion: false, isPrimaryKey: false },
  ];
  const built = buildRowMutationStatement(
    { action: 'delete', schema: 'dbo', table: 'Logs', row: { Code: 'X', Note: null } },
    cols
  );
  assert.strictEqual(built.sql, 'DELETE TOP (1) FROM [dbo].[Logs] WHERE [Code] = @w0 AND [Note] IS NULL;');
  assert.deepStrictEqual(built.params, [{ name: 'w0', value: 'X', dataType: 'varchar' }]);
});

test('buildRowMutationStatement: builds parameterized INSERT and purgeDataHistory validates args', async () => {
  const cols = [
    { name: 'Id', dataType: 'int', isIdentity: true, isComputed: false, isRowVersion: false, isPrimaryKey: true },
    { name: 'Name', dataType: 'nvarchar', isIdentity: false, isComputed: false, isRowVersion: false, isPrimaryKey: false },
  ];
  const built = buildRowMutationStatement(
    { action: 'insert', schema: 'dbo', table: 'Users', row: { Id: 99, Name: 'Bob' } },
    cols
  );
  assert.strictEqual(built.sql, 'INSERT INTO [dbo].[Users] ([Name]) VALUES (@i0);');
  assert.deepStrictEqual(built.params, [{ name: 'i0', value: 'Bob', dataType: 'nvarchar' }]);

  await assert.rejects(
    async () => historyService.purgeDataHistory(-1, true),
    (err) => err instanceof HttpError && err.status === 400
  );
});

test('historyService: resetAllHistory blocks execution when READ_ONLY=true', async () => {
  const prev = process.env.READ_ONLY;
  process.env.READ_ONLY = 'true';
  try {
    await assert.rejects(
      async () => historyService.resetAllHistory(),
      (err) => err instanceof HttpError && err.status === 403
    );
  } finally {
    if (prev === undefined) delete process.env.READ_ONLY;
    else process.env.READ_ONLY = prev;
  }
});
