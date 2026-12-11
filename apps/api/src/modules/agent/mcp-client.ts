import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { AgentToolDefinition } from './llm-provider.js';

export interface AgentMcpClient {
  listTools(): Promise<AgentToolDefinition[]>;
  callTool(toolName: string, args: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

interface SdkTool {
  name?: unknown;
  description?: unknown;
  inputSchema?: unknown;
}

export function createAgentMcpClient(
  mcpUrl: string,
  agentToken: string,
  timeoutMs: number,
): AgentMcpClient {
  const client = new Client({
    name: 'freshbridge-agent',
    version: '1.0.0',
  });

  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        authorization: `Bearer ${agentToken}`,
      },
    },
  });

  let connected = false;

  const ensureConnected = async () => {
    if (!connected) {
      await client.connect(transport);
      connected = true;
    }
  };

  return {
    async listTools() {
      await ensureConnected();
      const result = await client.listTools();
      const tools = (result.tools ?? []) as SdkTool[];
      return tools.map((tool) => ({
        name: String(tool.name ?? ''),
        description: String(tool.description ?? ''),
        inputSchema: (tool.inputSchema ?? {}) as Record<string, unknown>,
      }));
    },

    async callTool(toolName: string, args: Record<string, unknown>) {
      await ensureConnected();
      const result = await client.callTool(
        {
          name: toolName,
          arguments: args,
        },
        undefined,
        { timeout: timeoutMs },
      );
      if (result && typeof result === 'object' && 'structuredContent' in result) {
        return (result as { structuredContent?: unknown }).structuredContent ?? result;
      }
      return result;
    },

    async close() {
      if (connected) {
        await client.close();
        connected = false;
      }
    },
  };
}
