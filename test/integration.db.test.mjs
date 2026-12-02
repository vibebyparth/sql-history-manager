import test from 'node:test';
import assert from 'node:assert';
import { getPool, closePool, runWithDb } from '../server/src/config/db.ts';
import { historyService } from '../server/src/services/historyService.ts';

const RUN_DB = process.env.RUN_DB_TESTS === 'true';
const TEST_DB = process.env.TEST_DB_NAME || process.env.DB_NAME;

test('live SQL Server integration: DML trigger capture, revert, and purge', { skip: !RUN_DB || !TEST_DB }, async () => {
  const tableName = `_AuditIntegrationTest_${Date.now()}`;
  const schema = 'dbo';

  try {
    await runWithDb(TEST_DB, async () => {
      await historyService.ensureDataAudit();
      const pool = await getPool(TEST_DB);

      // 1. Create temp test table (auto-tracked by trg_DdlHistory if installed, plus explicit enable)
      await pool.request().batch(`
        CREATE TABLE [dbo].[${tableName}] (
          Id INT IDENTITY(1,1) PRIMARY KEY,
          Label NVARCHAR(100) NOT NULL
        );
      `);
      await historyService.enableDataTracking(schema, tableName);

      // 2. Insert, update, and delete via mutateGridRow
      await historyService.mutateGridRow({
        action: 'insert',
        schema,
        table: tableName,
        row: { Label: 'Initial' },
      });

      const inserted = await pool.request().query(`SELECT Id, Label FROM [dbo].[${tableName}]`);
      assert.strictEqual(inserted.recordset.length, 1);
      const rowId = inserted.recordset[0].Id;

      await historyService.mutateGridRow({
        action: 'update',
        schema,
        table: tableName,
        row: { Id: rowId, Label: 'Initial' },
        column: 'Label',
        newValue: 'Changed',
      });

      await historyService.mutateGridRow({
        action: 'delete',
        schema,
        table: tableName,
        row: { Id: rowId, Label: 'Changed' },
      });

      // 3. Verify DataHistory captured both DELETE and UPDATE
      const history = await historyService.getDataHistory({ schema, table: tableName, top: 10 });
      assert.ok(history.length >= 2);
      const delEntry = history.find((h) => h.Operation === 'DELETE');
      const updEntry = history.find((h) => h.Operation === 'UPDATE');
      assert.ok(delEntry, 'DELETE entry should exist');
      assert.ok(updEntry, 'UPDATE entry should exist');

      // 4. Revert DELETE -> row comes back with 'Changed'
      await historyService.revertDataHistory(delEntry.DataHistoryId);
      const afterDelRevert = await pool.request().query(`SELECT Label FROM [dbo].[${tableName}] WHERE Id = ${rowId}`);
      assert.strictEqual(afterDelRevert.recordset[0]?.Label, 'Changed');

      // 5. Revert UPDATE -> row restores to 'Initial'
      await historyService.revertDataHistory(updEntry.DataHistoryId);
      const afterUpdRevert = await pool.request().query(`SELECT Label FROM [dbo].[${tableName}] WHERE Id = ${rowId}`);
      assert.strictEqual(afterUpdRevert.recordset[0]?.Label, 'Initial');

      // 6. Purge reverted rows
      const purgeRes = await historyService.purgeDataHistory(0, true);
      assert.ok(purgeRes.deletedCount >= 2);
    });
  } finally {
    await runWithDb(TEST_DB, async () => {
      const pool = await getPool(TEST_DB);
      await pool.request().batch(`IF OBJECT_ID('[dbo].[${tableName}]', 'U') IS NOT NULL DROP TABLE [dbo].[${tableName}];`).catch(() => undefined);
    }).catch(() => undefined);
    await closePool();
  }
});
