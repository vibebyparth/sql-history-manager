import test from 'node:test';
import assert from 'node:assert';
import {
  parseSchemaObjects,
  compareSchemas,
  buildProdToDevMergedSql,
  generateSyncScript,
  explainSchemaObject,
} from '../client/src/schemaCompare.ts';

const PROD_SQL = `
CREATE TABLE [dbo].[Users] (
  Id INT PRIMARY KEY,
  Email NVARCHAR(255) NOT NULL,
  Role NVARCHAR(50) NOT NULL
);
GO
CREATE PROCEDURE [dbo].[GetUsers]
AS
BEGIN
  SELECT Id, Email, Role FROM dbo.Users;
END;
GO
CREATE VIEW [dbo].[ActiveUsers]
AS
SELECT Id, Email FROM dbo.Users;
`;

const DEV_SQL = `
CREATE TABLE [dbo].[Users] (
  Id INT PRIMARY KEY,
  Email NVARCHAR(255) NOT NULL
);
GO
CREATE PROCEDURE [dbo].[GetUsers]
AS
BEGIN
  SELECT Id, Email, Role FROM dbo.Users;
END;
GO
CREATE TABLE [dbo].[TempDebug] (
  Id INT
);
`;

test('parseSchemaObjects: splits GO batches and extracts schema, name, and type', () => {
  const objs = parseSchemaObjects(PROD_SQL);
  assert.strictEqual(objs.length, 3);
  assert.deepStrictEqual(
    objs.map((o) => `${o.type}:${o.schema}.${o.name}`),
    ['TABLE:dbo.Users', 'PROCEDURE:dbo.GetUsers', 'VIEW:dbo.ActiveUsers']
  );
});

test('parseSchemaObjects: falls back to Full Schema Script for unrecognized SQL', () => {
  const objs = parseSchemaObjects('SELECT 1;');
  assert.strictEqual(objs.length, 1);
  assert.strictEqual(objs[0].name, 'Full Schema Script');
});

test('compareSchemas: classifies missing_in_dev, modified, extra_in_dev, and identical', () => {
  const { objects, summary } = compareSchemas(PROD_SQL, DEV_SQL, false);

  assert.deepStrictEqual(summary, {
    total: 4,
    missingInDev: 1,
    modified: 1,
    extraInDev: 1,
    identical: 1,
  });

  const byKey = new Map(objects.map((o) => [o.key, o.status]));
  assert.strictEqual(byKey.get('VIEW:DBO.ACTIVEUSERS'), 'missing_in_dev');
  assert.strictEqual(byKey.get('TABLE:DBO.USERS'), 'modified');
  assert.strictEqual(byKey.get('TABLE:DBO.TEMPDEBUG'), 'extra_in_dev');
  assert.strictEqual(byKey.get('PROCEDURE:DBO.GETUSERS'), 'identical');
});

test('buildProdToDevMergedSql: accept_prod takes Prod (left) and keep_dev takes DEV/QA (right)', () => {
  const { objects } = compareSchemas(PROD_SQL, DEV_SQL, false);
  const users = objects.find((o) => o.key === 'TABLE:DBO.USERS');
  assert.ok(users);

  const accepted = buildProdToDevMergedSql(users.rows, { 0: 'accept_prod' });
  assert.ok(accepted.includes('Role NVARCHAR(50) NOT NULL'));

  const kept = buildProdToDevMergedSql(users.rows, { 0: 'keep_dev' });
  assert.ok(!kept.includes('Role NVARCHAR(50) NOT NULL'));
});

test('generateSyncScript: produces synced DEV/QA script when accepting Prod', () => {
  const { objects } = compareSchemas(PROD_SQL, DEV_SQL, false);
  const script = generateSyncScript(
    objects,
    {
      'VIEW:DBO.ACTIVEUSERS': 'accept_prod',
      'TABLE:DBO.USERS': 'accept_prod',
      'TABLE:DBO.TEMPDEBUG': 'accept_prod',
    },
    {}
  );

  assert.ok(script.includes('CREATE VIEW [dbo].[ActiveUsers]'));
  assert.ok(script.includes('Role NVARCHAR(50) NOT NULL'));
  assert.ok(script.includes('DROP TABLE IF EXISTS [dbo].[TempDebug];'));
  assert.ok(script.includes('CREATE PROCEDURE [dbo].[GetUsers]'));
});

test('compareSchemas: ignores SSMS Script Date timestamps when comparing objects', () => {
  const prodWithTime = `/****** Object:  Index [IX_A_EXP1]    Script Date: 30-11-2026 12:26:21 PM ******/\nCREATE NONCLUSTERED INDEX [IX_A_EXP1] ON [dbo].[A_EXP1] ([cost_center_id] ASC);`;
  const devWithTime = `/****** Object:  Index [IX_A_EXP1]    Script Date: 30-11-2026 12:27:14 PM ******/\nCREATE NONCLUSTERED INDEX [IX_A_EXP1] ON [dbo].[A_EXP1] ([cost_center_id] ASC);`;

  const { objects, summary } = compareSchemas(prodWithTime, devWithTime, false);
  assert.strictEqual(summary.identical, 1);
  assert.strictEqual(summary.modified, 0);
  assert.strictEqual(objects[0].status, 'identical');
});

test('parseSchemaObjects: does not split procedure at internal CREATE TABLE #temp', () => {
  const procSql = `CREATE PROCEDURE [dbo].[BuildReport]
AS
BEGIN
  CREATE TABLE #TempRows (Id INT);
  SELECT * FROM #TempRows;
END;`;
  const objs = parseSchemaObjects(procSql);
  assert.strictEqual(objs.length, 1);
  assert.strictEqual(objs[0].type, 'PROCEDURE');
  assert.strictEqual(objs[0].name, 'BuildReport');
});

test('explainSchemaObject: extracts SSMS bracketed column and param types', () => {
  const prod = `CREATE TABLE [dbo].[Orders] (
  [OrderId] [int] NOT NULL,
  [CustomerName] [nvarchar](100) NULL
);
GO
CREATE PROCEDURE [dbo].[GetOrder] @OrderId [int]
AS
BEGIN
  SELECT * FROM [dbo].[Orders] WHERE OrderId = @OrderId;
END;`;
  const dev = `CREATE TABLE [dbo].[Orders] (
  [OrderId] [int] NOT NULL
);`;
  const { objects } = compareSchemas(prod, dev, false);
  const tbl = objects.find((o) => o.key === 'TABLE:DBO.ORDERS');
  const proc = objects.find((o) => o.key === 'PROCEDURE:DBO.GETORDER');
  assert.ok(tbl);
  assert.ok(proc);

  const tblExp = explainSchemaObject(tbl);
  assert.strictEqual(tblExp.tableColumns?.length, 2);
  assert.strictEqual(tblExp.tableColumns?.[0].prodType, 'INT');
  assert.strictEqual(tblExp.tableColumns?.[1].state, 'missing_in_dev');

  const procExp = explainSchemaObject(proc);
  assert.deepStrictEqual(procExp.params, [{ name: '@OrderId', type: 'INT' }]);
});
