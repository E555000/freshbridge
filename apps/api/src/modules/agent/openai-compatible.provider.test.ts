import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentDecisionContext } from './llm-provider.js';
import { MockLLMProvider } from './llm-provider.js';
import { OpenAICompatibleLLMProvider } from './openai-compatible.provider.js';

describe('Phase 10 — LLM provider adapters', () => {
  let server: http.Server;
  let baseUrl: string;
  let lastRequestBody = '';

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/chat/completions') {
        const reply = JSON.stringify({
          choices: [
            {
              message: {
                content: '<think>private reasoning</think>\n\nIntegration test action',
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'search_listings', arguments: '{"page":1,"pageSize":20}' },
                  },
                ],
              },
            },
          ],
        });
        lastRequestBody = '';
        req.on('data', (chunk) => {
          lastRequestBody += String(chunk);
        });
        req.on('end', () => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(reply);
        });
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
      expect(action.arguments).toEqual({ page: 1, pageSize: 20 });
      expect(action.reason).toBe('Integration test action');
    }
  });

  it('sends discovered tool schemas and earlier tool results to the model', async () => {
    const provider = new OpenAICompatibleLLMProvider({
      baseUrl,
      apiKey: 'test-key',
      model: 'test-model',
      timeoutMs: 2000,
    });
    await provider.decideNextAction({
      prompt: 'Find suitable surplus.',
      tools: [
        {
          name: 'get_match_recommendations',
          description: 'Return eligibility results',
          inputSchema: { type: 'object', properties: { listingId: { type: 'string' } } },
        },
      ],
      history: [
        {
          toolName: 'search_listings',
          arguments: { page: 1 },
          result: { listings: [{ id: 'listing-from-earlier-result' }], padding: 'x'.repeat(5000) },
          summary: 'searched',
          status: 'SUCCESS',
          durationMs: 1,
        },
      ],
      step: 1,
    });

    const sent = JSON.parse(lastRequestBody) as {
      tools: unknown[];
      messages: Array<{ role: string; content: string; tool_call_id?: string }>;
    };
    expect(sent.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'get_match_recommendations',
          description: 'Return eligibility results',
          parameters: { type: 'object', properties: { listingId: { type: 'string' } } },
        },
      },
    ]);
    expect(sent.messages.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'tool']);
    const toolMessage = sent.messages.at(-1)!;
    expect(toolMessage.tool_call_id).toBe('call_1');
    expect(toolMessage.content).toContain('listing-from-earlier-result');
    expect(toolMessage.content).toContain('[truncated]');
  });
});
