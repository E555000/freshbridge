import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentDecisionContext } from './llm-provider.js';
import { MockLLMProvider } from './llm-provider.js';
import { OpenAICompatibleLLMProvider } from './openai-compatible.provider.js';

describe('Phase 10 — LLM provider adapters', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/chat/completions') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    kind: 'call_tool',
                    toolName: 'search_listings',
                    arguments: { page: 1, pageSize: 20 },
                    reason: 'Integration test action',
                  }),
                },
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const address = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${address.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('returns a deterministic action from the mock provider', async () => {
    const provider = new MockLLMProvider();
    const context: AgentDecisionContext = {
      prompt: 'Find suitable surplus.',
      tools: [{ name: 'search_listings', description: 'Search listings', inputSchema: {} }],
      history: [],
      step: 0,
    };
    const action = await provider.decideNextAction(context);
    expect(action.kind).toBe('call_tool');
    if (action.kind === 'call_tool') {
      expect(action.toolName).toBe('search_listings');
    }
  });

  it('performs a live HTTP round trip through the OpenAI-compatible adapter', async () => {
    const provider = new OpenAICompatibleLLMProvider({
      baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      timeoutMs: 2000,
    });

    const context: AgentDecisionContext = {
      prompt: 'Find suitable surplus.',
      tools: [{ name: 'search_listings', description: 'Search listings', inputSchema: {} }],
      history: [],
      step: 0,
    };

    const action = await provider.decideNextAction(context);
    expect(action.kind).toBe('call_tool');
    if (action.kind === 'call_tool') {
      expect(action.toolName).toBe('search_listings');
      expect(action.reason).toBe('Integration test action');
    }
  });
});
