import { Router } from 'express';
import { historyController as c } from './controllers/historyController';
import { checkDbHealth, runWithDb } from './config/db';

const router = Router();

// Middleware to bind target database if requested
router.use((req, _res, next) => {
  const db = (req.headers['x-database-name'] as string) || (req.query.db as string) || undefined;
  if (db && typeof db === 'string') {
    runWithDb(db.trim(), () => next());
  } else {
    next();
  }
});

router.get('/health', async (req, res) => {
  const dbName = (req.headers['x-database-name'] as string) || (req.query.db as string) || undefined;
  const dbStatus = await checkDbHealth(dbName);
  const healthy = dbStatus.connected;
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'healthy' : 'degraded',
    uptime: Math.round(process.uptime()),
    database: dbStatus,
    timestamp: new Date().toISOString(),
  });
});

router.get('/databases', c.listDatabases);
router.post('/databases/:name/setup', c.setupDatabase);
router.post('/objects/execute', c.executeDdl);
router.post('/query/execute', c.executeQuery);
router.post('/query/mutate-row', c.mutateGridRow);
router.get('/query/schema', c.getSchemaMetadata);
router.get('/query/procedures', c.getProceduresMetadata);
router.get('/objects', c.listObjects);
router.get('/objects/:schema/:name/timeline', c.getTimeline);
router.get('/objects/:name/timeline', c.getTimeline);
router.get('/activity', c.getActivity);
router.get('/entries/:id', c.getEntry);
router.get('/logins', c.getLogins);

router.get('/data-history/tables', c.listTrackedTables);
router.post('/data-history/tables/enable', c.enableDataTracking);
router.post('/data-history/tables/disable', c.disableDataTracking);
router.post('/data-history/tables/enable-all', c.enableAllDataTracking);
router.get('/data-history', c.getDataHistory);
router.post('/data-history/:id/revert', c.revertDataHistory);
router.post('/data-history/batch/:batchId/revert', c.revertDataHistoryBatch);
router.post('/data-history/purge', c.purgeDataHistory);
router.post('/history/reset', c.resetAllHistory);
router.get('/ignored-sources', c.listIgnoredSources);
router.post('/ignored-sources', c.addIgnoredSource);
router.delete('/ignored-sources', c.removeIgnoredSource);

export default router;
