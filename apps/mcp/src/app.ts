import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import helmet from 'helmet';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import type { HealthResponse } from '@freshbridge/contracts';

export interface McpAppOptions {
  apiBaseUrl?: string;
  allowedOrigins?: string[];
  fetchImpl?: typeof fetch;
}

type FetchLike = typeof fetch;

const DEFAULT_API_BASE_URL = 'http://api:3000';

function normalizeOrigin(origin: string): string {
  return origin.replace(/\/$/, '');
}

function getBearerToken(req: Request): string | null {
  const authHeader = req.header('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

async function verifyTokenWithApi(
  fetchImpl: FetchLike,
  apiBaseUrl: string,
  token: string,
): Promise<boolean> {
  const res = await fetchImpl(`${apiBaseUrl}/api/v1/mcp/verify`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  return res.ok;
}

function requireAllowedOrigin(allowedOrigins: string[]): RequestHandler {
  const allowed = new Set(allowedOrigins.map(normalizeOrigin));
  return (req: Request, res: Response, next: NextFunction) => {
    const requestId = crypto.randomUUID();
    res.locals['requestId'] = requestId;
    const origin = req.header('origin');
    if (origin && allowed.size > 0 && !allowed.has(normalizeOrigin(origin))) {
      res.status(403).json({
        error: {
          code: 'ORIGIN_FORBIDDEN',
          message: 'Request origin is not allowed',
          requestId,
        },
      });
      return;
    }
    next();
  };
}

function createToolResult(result: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(result) }],
    structuredContent: result,
  };
}


export function createMcpApp(options: McpAppOptions = {}): express.Express {
  const apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE_URL).replace(/\/$/, '');
  const allowedOrigins = options.allowedOrigins ?? [];
  const fetchImpl: FetchLike = options.fetchImpl ?? fetch;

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

  const callApiTool = async (
    toolName: string,
    args: Record<string, unknown>,
    token: string,
  ) => {
    const res = await fetchImpl(`${apiBaseUrl}/api/v1/mcp/tools/${toolName}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(args),
    });
    const text = await res.text();
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { raw: text };
    }
    if (!res.ok) {
      const message =
        typeof parsed === 'object' && parsed !== null && 'error' in parsed
          ? String((parsed as { error?: { message?: string } }).error?.message ?? `Tool ${toolName} failed`)
          : `Tool ${toolName} failed with status ${res.status}`;
      throw new Error(message);
    }
    return parsed;
  };

  const registerTools = (server: McpServer, token: string) => {
    server.registerTool(
      'search_listings',
      {
        title: 'Search active listings',
        description:
          'Search active surplus food listings. Every filter is optional; call it with no filters to see everything available.',
        inputSchema: {
          unit: z.enum(['KG', 'UNIT']).optional().describe('Only listings measured in this unit'),
          storageType: z.enum(['AMBIENT', 'CHILLED', 'FROZEN']).optional().describe('Only listings with this storage type'),
          categoryId: z
            .string()
            .uuid()
            .optional()
            .describe('Omit unless an earlier result returned this exact categoryId'),
          serviceAreaId: z
            .string()
            .uuid()
            .optional()
            .describe('Omit unless an earlier result returned this exact serviceAreaId'),
          page: z.coerce.number().int().min(1).default(1),
          pageSize: z.coerce.number().int().min(1).max(50).default(20),
        },
        annotations: {
          title: 'Search listings',
          readOnlyHint: true,
          openWorldHint: false,
        },
      },
      async (args: Record<string, unknown>) => {
        const result = await callApiTool('search_listings', args, token);
        return createToolResult(result);
      },
    );

    server.registerTool(
      'get_match_recommendations',
      {
        title: 'Get match recommendations',
        description:
          'Return eligibility, deterministic scores and exclusion reasons for one listing, or for all listings when listingId is omitted.',
        inputSchema: {
          listingId: z.string().uuid().optional().describe('The id of a listing returned by search_listings'),
        },
        annotations: {
          title: 'Match recommendations',
          readOnlyHint: true,
          openWorldHint: false,
        },
      },
      async (args: Record<string, unknown>) => {
        const result = await callApiTool('get_match_recommendations', args, token);
        return createToolResult(result);
      },
    );

    server.registerTool(
      'get_recipient_capacity',
      {
        title: 'Get recipient capacity',
        description: 'Return the token-bound NGO recipient capacity and pickup window.',
        inputSchema: {},
        annotations: {
          title: 'Recipient capacity',
          readOnlyHint: true,
          openWorldHint: false,
        },
      },
      async () => {
        const result = await callApiTool('get_recipient_capacity', {}, token);
        return createToolResult(result);
      },
    );

    server.registerTool(
      'propose_split_plan',
      {
        title: 'Propose advisory split plan',
        description: 'Split one requested quantity across eligible listings of the same category and unit. Advisory only: it never writes or holds inventory.',
        inputSchema: {
          requestedQuantity: z.coerce.number().positive().describe('Total quantity the user asked for'),
          maxItems: z.coerce.number().int().min(1).max(10).default(3).describe('Maximum number of listings in the plan'),
          listingId: z.string().uuid().optional().describe('Listing to allocate from first, as returned by an earlier tool. Required for Business organizations'),
        },
        annotations: {
          title: 'Advisory split plan',
          readOnlyHint: true,
          openWorldHint: false,
        },
      },
      async (args: Record<string, unknown>) => {
        const result = await callApiTool('propose_split_plan', args, token);
        return createToolResult(result);
      },
    );

    server.registerTool(
      'create_reservation_request',
      {
        title: 'Create reservation request',
        description: 'Create a reservation request after a one-use confirmation reference. Returns PENDING_DONOR_DECISION.',
        inputSchema: {
          listingId: z.string().uuid(),
          requestedQuantity: z.coerce.number().positive(),
          unit: z.enum(['KG', 'UNIT']),
          confirmationReference: z.string().min(1).max(256),
          idempotencyKey: z.string().min(1).max(256),
        },
        annotations: {
          title: 'Create reservation request',
          readOnlyHint: false,
          openWorldHint: false,
        },
      },
      async (args: Record<string, unknown>) => {
        const result = await callApiTool('create_reservation_request', args, token);
        return createToolResult(result);
      },
    );
  };

  app.use('/mcp', requireAllowedOrigin(allowedOrigins));

  app.post('/mcp', async (req: Request, res: Response) => {
    const requestId = crypto.randomUUID();
    res.locals['requestId'] = requestId;
    res.setHeader('x-request-id', requestId);

    const token = getBearerToken(req);
    if (!token) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'MCP endpoint requires a Bearer token',
          requestId,
        },
      });
      return;
    }

    let valid = false;
    try {
      valid = await verifyTokenWithApi(fetchImpl, apiBaseUrl, token);
    } catch {
      valid = false;
    }
    if (!valid) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'MCP token is invalid or expired',
          requestId,
        },
      });
      return;
    }

    try {
      const server = new McpServer({
        name: 'freshbridge-mcp',
        version: '1.0.0',
      });
      registerTools(server, token);

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      return;
    } catch {
      if (!res.headersSent) {
        res.status(500).json({
          error: {
            code: 'INTERNAL_ERROR',
            message: 'An unexpected error occurred while processing the MCP request',
            requestId,
          },
        });
      }
    }
  });

  app.get('/mcp', (_req: Request, res: Response) => {
    const requestId = crypto.randomUUID();
    res.status(405).json({
      error: {
        code: 'METHOD_NOT_ALLOWED',
        message: 'Use POST for MCP Streamable HTTP requests',
        requestId,
      },
    });
  });

  return app;
}

