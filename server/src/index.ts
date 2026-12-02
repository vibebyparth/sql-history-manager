import 'dotenv/config';
import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import routes from './routes';
import { HttpError } from './services/historyService';
import { closePool } from './config/db';

const app = express();
app.use(cors());
app.use(express.json({ limit: '5mb' }));

// Request timing & standard logging
app.use((req: Request, res: Response, next: NextFunction) => {
  const start = Date.now();
  res.on('finish', () => {
    if (req.path.startsWith('/api') && req.path !== '/api/health') {
      const ms = Date.now() - start;
      console.log(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl} ${res.statusCode} (${ms}ms)`);
    }
  });
  next();
});

app.use('/api', routes);
app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found' }));

// Serve built client in production
const clientDist = path.resolve(__dirname, '../../client/dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
}

// Global error handler
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message });
  }
  console.error('[ServerError]', err);
  res.status(500).json({ error: err instanceof Error ? err.message : 'Internal error' });
});

const port = Number(process.env.PORT || 4000);
const server = app.listen(port, () => console.log(`API running on http://localhost:${port}`));

// Graceful shutdown
const shutdown = async (signal: string) => {
  console.log(`\nReceived ${signal}, shutting down gracefully...`);
  server.close(async () => {
    await closePool();
    console.log('Database pool and HTTP server closed. Bye.');
    process.exit(0);
  });
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
