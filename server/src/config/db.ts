import 'dotenv/config';
import sql from 'mssql';
import { AsyncLocalStorage } from 'node:async_hooks';

export interface DatabaseInfo {
  name: string;
  isSystem: boolean;
  hasAudit: boolean;
  changeCount: number;
  objectCount: number;
}

const config: sql.config = {
  server: process.env.DB_SERVER || 'localhost',
  port: Number(process.env.DB_PORT || 1433),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  options: {
    appName: 'SQLHawkEye',
    useUTC: false,
    encrypt: process.env.DB_ENCRYPT === 'true',
    trustServerCertificate: process.env.DB_TRUST_CERT !== 'false',
  },
  pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
  requestTimeout: 30000,
};

const dbStorage = new AsyncLocalStorage<string>();
const pools = new Map<string, Promise<sql.ConnectionPool>>();
const MAX_CACHED_POOLS = 25;

export function runWithDb<T>(db: string, fn: () => T): T {
  return dbStorage.run(db, fn);
}

export function getCurrentDb(): string | undefined {
  return dbStorage.getStore();
}

export function getPool(dbName?: string): Promise<sql.ConnectionPool> {
  const targetDb = dbName || getCurrentDb() || process.env.DB_NAME || 'master';
  if (targetDb.length > 128 || /[\0\r\n]/.test(targetDb)) {
    return Promise.reject(new Error('Invalid database name'));
  }
  let promise = pools.get(targetDb);
  if (!promise) {
    if (pools.size >= MAX_CACHED_POOLS) {
      const oldestKey = pools.keys().next().value;
      if (oldestKey) {
        const old = pools.get(oldestKey);
        pools.delete(oldestKey);
        old?.then((p) => p.close()).catch(() => undefined);
      }
    }
    const targetConfig = { ...config, database: targetDb };
    promise = new sql.ConnectionPool(targetConfig).connect().catch((err) => {
      pools.delete(targetDb); // allow retry on next request
      throw err;
    });
    pools.set(targetDb, promise);
  }
  return promise;
}

export async function closePool(): Promise<void> {
  for (const [, promise] of pools.entries()) {
    try {
      const p = await promise;
      await p.close();
    } catch {
      /* ignore close errors on shutdown */
    }
  }
  pools.clear();
}

export async function checkDbHealth(dbName?: string): Promise<{
  connected: boolean;
  latencyMs: number;
  server: string;
  database?: string;
  error?: string;
}> {
  const targetDb = dbName || getCurrentDb() || process.env.DB_NAME || 'master';
  const start = Date.now();
  try {
    const pool = await getPool(targetDb);
    await pool.request().query('SELECT 1 AS alive');
    return {
      connected: true,
      latencyMs: Date.now() - start,
      server: String(config.server),
      database: targetDb,
    };
  } catch (err) {
    return {
      connected: false,
      latencyMs: Date.now() - start,
      server: String(config.server),
      database: targetDb,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function listDatabases(): Promise<DatabaseInfo[]> {
  const pool = await getPool('master');
  const dbs = await pool.request().query<{ name: string; state_desc: string }>(
    "SELECT name, state_desc FROM sys.databases WHERE state_desc = 'ONLINE' AND name NOT IN ('tempdb') ORDER BY name"
  );
  const results = await Promise.all(
    dbs.recordset.map(async (d): Promise<DatabaseInfo> => {
      let hasAudit = false;
      let changeCount = 0;
      let objectCount = 0;
      try {
        const safeName = d.name.replace(/]/g, ']]');
        const q = await pool.request().query(
          `IF OBJECT_ID('[${safeName}].audit.DdlHistory') IS NOT NULL
           BEGIN
             SELECT 1 as hasAudit,
             (SELECT COUNT(*) FROM [${safeName}].audit.DdlHistory) as changeCount,
             (SELECT COUNT(DISTINCT CONCAT(SchemaName, N'.', ObjectName)) FROM [${safeName}].audit.DdlHistory WHERE ObjectName IS NOT NULL) as objectCount
           END
           ELSE
           BEGIN
             SELECT 0 as hasAudit, 0 as changeCount, 0 as objectCount
           END`
        );
        if (q.recordset.length > 0) {
          hasAudit = q.recordset[0].hasAudit === 1;
          changeCount = q.recordset[0].changeCount || 0;
          objectCount = q.recordset[0].objectCount || 0;
        }
      } catch {
        // Inaccessible db or permissions
      }
      return {
        name: d.name,
        isSystem: ['master', 'model', 'msdb'].includes(d.name),
        hasAudit,
        changeCount,
        objectCount,
      };
    })
  );
  // Sort: Audited databases first, then user databases, system databases last
  return results.sort((a, b) => {
    if (a.hasAudit !== b.hasAudit) return a.hasAudit ? -1 : 1;
    if (a.isSystem !== b.isSystem) return a.isSystem ? 1 : -1;
    return a.name.localeCompare(b.name);
  });
}

export { sql };
