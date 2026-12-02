import { Request, Response, NextFunction } from 'express';
import { historyService } from '../services/historyService';

type Handler = (req: Request, res: Response) => Promise<unknown>;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) =>
  fn(req, res).catch(next);

export const historyController = {
  listObjects: wrap(async (req, res) => res.json(await historyService.listObjects(req.query))),

  getTimeline: wrap(async (req, res) =>
    res.json(await historyService.getTimeline(req.params.schema ?? '', req.params.name))
  ),

  getActivity: wrap(async (req, res) => res.json(await historyService.getActivity(req.query))),

  getEntry: wrap(async (req, res) => res.json(await historyService.getEntry(Number(req.params.id)))),

  getLogins: wrap(async (_req, res) => res.json(await historyService.getLogins())),

  listDatabases: wrap(async (_req, res) => res.json(await historyService.listDatabases())),

  setupDatabase: wrap(async (req, res) =>
    res.json(await historyService.setupDatabase(req.params.name))
  ),

  executeDdl: wrap(async (req, res) => {
    const { schema, name, sql: code } = req.body;
    res.json(await historyService.executeDdl(schema, name, code));
  }),

  executeQuery: wrap(async (req, res) => {
    const { sql: code, maxRows } = req.body ?? {};
    res.json(await historyService.executeQuery(code, maxRows));
  }),

  getSchemaMetadata: wrap(async (_req, res) => res.json(await historyService.getSchemaMetadata())),

  getProceduresMetadata: wrap(async (_req, res) =>
    res.json(await historyService.getProceduresMetadata())
  ),

  listTrackedTables: wrap(async (_req, res) =>
    res.json(await historyService.listTrackedTables())
  ),

  enableDataTracking: wrap(async (req, res) => {
    const { schema, table } = req.body ?? {};
    res.json(await historyService.enableDataTracking(schema, table));
  }),

  disableDataTracking: wrap(async (req, res) => {
    const { schema, table } = req.body ?? {};
    res.json(await historyService.disableDataTracking(schema, table));
  }),

  enableAllDataTracking: wrap(async (_req, res) =>
    res.json(await historyService.enableAllDataTracking())
  ),

  getDataHistory: wrap(async (req, res) =>
    res.json(await historyService.getDataHistory(req.query))
  ),

  revertDataHistory: wrap(async (req, res) =>
    res.json(await historyService.revertDataHistory(Number(req.params.id)))
  ),

  revertDataHistoryBatch: wrap(async (req, res) =>
    res.json(await historyService.revertDataHistoryBatch(req.params.batchId))
  ),

  mutateGridRow: wrap(async (req, res) =>
    res.json(await historyService.mutateGridRow(req.body ?? {}))
  ),

  purgeDataHistory: wrap(async (req, res) => {
    const { olderThanDays, onlyReverted } = req.body ?? {};
    res.json(await historyService.purgeDataHistory(olderThanDays, onlyReverted));
  }),

  resetAllHistory: wrap(async (_req, res) => res.json(await historyService.resetAllHistory())),

  listIgnoredSources: wrap(async (_req, res) =>
    res.json(await historyService.listIgnoredSources())
  ),

  addIgnoredSource: wrap(async (req, res) => {
    const { ruleType, pattern } = req.body ?? {};
    res.json(await historyService.addIgnoredSource(ruleType, pattern));
  }),

  removeIgnoredSource: wrap(async (req, res) => {
    const { ruleType, pattern } = req.query;
    res.json(await historyService.removeIgnoredSource(ruleType, pattern));
  }),
};
