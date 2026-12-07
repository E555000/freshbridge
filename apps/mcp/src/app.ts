import express, { type Request, type Response } from 'express';
import helmet from 'helmet';
import type { HealthResponse } from '@freshbridge/contracts';

export function createMcpApp(): express.Express {
  const app = express();

  app.use(helmet());
  app.use(express.json({ limit: '1mb' }));

  app.get('/health/live', (_req: Request, res: Response) => {
    const body: HealthResponse = {
      status: 'ok',
      service: 'freshbridge-mcp',
      timestamp: new Date().toISOString(),
    };
    res.status(200).json(body);
  });

  // Phase 9 will mount the official MCP TypeScript SDK v2 Streamable HTTP transport here.
  app.all('/mcp', (_req: Request, res: Response) => {
    res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'MCP endpoint requires Bearer authentication (Phase 9)',
      },
    });
  });

  return app;
}
