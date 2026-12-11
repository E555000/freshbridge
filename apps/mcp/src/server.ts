import pino from 'pino';
import { createMcpApp } from './app.js';

const logger = pino({
  level: process.env['NODE_ENV'] === 'test' ? 'silent' : 'info',
});

const port = Number(process.env['MCP_PORT'] ?? 4000);
const apiBaseUrl = process.env['API_BASE_URL'] ?? 'http://api:3000';
const allowedOrigins = (process.env['MCP_ALLOWED_ORIGINS'] ?? 'http://localhost')
  .split(',')
  .map((origin) => origin.trim())
  .filter((origin) => origin.length > 0);

const app = createMcpApp({
  apiBaseUrl,
  allowedOrigins,
});

const server = app.listen(port, () => {
  logger.info({ port, apiBaseUrl }, 'FreshBridge MCP Streamable HTTP server listening');
});

const shutdown = () => {
  logger.info('Shutting down FreshBridge MCP');
  server.close(() => {
    process.exit(0);
  });
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
