import type { AgentToolCall } from '@freshbridge/contracts';

export interface AgentToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface AgentStep {
  toolName: string;
  arguments: Record<string, unknown>;
  result: unknown;
  summary: string;
  status: 'SUCCESS' | 'ERROR';
  durationMs: number;
}

export type AgentAction =
  | {
      kind: 'call_tool';
      toolName: string;
      arguments: Record<string, unknown>;
      reason: string;
    }
  | {
      kind: 'await_confirmation';
      message: string;
    }
  | {
      kind: 'final';
      message: string;
    };

export interface AgentDecisionContext {
  prompt: string;
  tools: AgentToolDefinition[];
  history: AgentStep[];
  step: number;
}

export interface LLMProvider {
  readonly name: string;
  decideNextAction(context: AgentDecisionContext): Promise<AgentAction>;
}

interface ListingLike {
  id?: string;
  listingId?: string;
  title?: string;
  availableQuantity?: number;
}

interface SearchListingsResult {
  listings?: ListingLike[];
}

function firstListingFromHistory(history: AgentStep[]): ListingLike | null {
  const searchStep = history.find((step) => step.toolName === 'search_listings');
  if (!searchStep || typeof searchStep.result !== 'object' || searchStep.result === null) {
    return null;
  }
  const parsed = searchStep.result as SearchListingsResult;
  return parsed.listings?.[0] ?? null;
}

function requestedQuantityFromHistory(history: AgentStep[]): number {
  const listing = firstListingFromHistory(history);
  const available = typeof listing?.availableQuantity === 'number' ? listing.availableQuantity : 10;
  return Math.max(1, Math.min(available, 10));
}

export class MockLLMProvider implements LLMProvider {
  readonly name = 'mock';

  async decideNextAction(context: AgentDecisionContext): Promise<AgentAction> {
    const toolHistory = context.history.filter((step) => step.toolName !== 'tools/list');
    const { history } = context;

    if (toolHistory.length === 0) {
      return {
        kind: 'call_tool',
        toolName: 'search_listings',
        arguments: { page: 1, pageSize: 20 },
        reason: 'Discover current eligible surplus listings for the token-bound NGO.',
      };
    }

    if (toolHistory.length === 1) {
      const listing = firstListingFromHistory(history);
      if (!listing) {
        return {
          kind: 'final',
          message: 'No eligible listings were returned, so no further tool calls are needed.',
        };
      }
      const listingId = listing.id ?? listing.listingId;
      if (!listingId) {
        return {
          kind: 'final',
          message: 'The first listing result did not include a usable listing ID.',
        };
      }
      return {
        kind: 'call_tool',
        toolName: 'get_match_recommendations',
        arguments: { listingId },
        reason: 'Inspect deterministic eligibility and score factors for the first candidate.',
      };
    }

    if (toolHistory.length === 2) {
      return {
        kind: 'call_tool',
        toolName: 'get_recipient_capacity',
        arguments: {},
        reason: 'Check the token-bound NGO capacity and pickup window before proposing a split.',
      };
    }

    if (toolHistory.length === 3) {
      return {
        kind: 'call_tool',
        toolName: 'propose_split_plan',
        arguments: {
          requestedQuantity: requestedQuantityFromHistory(history),
          maxItems: 3,
        },
        reason: 'Generate an advisory split plan without creating a hold or reservation.',
      };
    }

    return {
      kind: 'await_confirmation',
      message:
        'Advisory plan ready. Review the exact listing, recipient, quantity, unit and deadline, then explicitly confirm to create a reservation request.',
    };
  }
}

export function toContractToolCall(step: AgentStep): AgentToolCall {
  return {
    toolName: step.toolName,
    arguments: step.arguments,
    resultSummary: step.summary,
    status: step.status,
    durationMs: step.durationMs,
  };
}
