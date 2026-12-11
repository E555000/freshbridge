import type { ApiEnv } from '../../config/env.js';
import type { LLMProvider } from './llm-provider.js';
import { MockLLMProvider } from './llm-provider.js';
import { OpenAICompatibleLLMProvider } from './openai-compatible.provider.js';

export function createLLMProvider(env: ApiEnv): LLMProvider {
  if (env.LLM_PROVIDER === 'mock') {
    return new MockLLMProvider();
  }

  if (env.LLM_PROVIDER === 'openai-compatible') {
    if (!env.LLM_BASE_URL) {
      throw new Error('LLM_BASE_URL is required when LLM_PROVIDER=openai-compatible');
    }
    if (!env.LLM_API_KEY) {
      throw new Error('LLM_API_KEY is required when LLM_PROVIDER=openai-compatible');
    }
    return new OpenAICompatibleLLMProvider({
      baseUrl: env.LLM_BASE_URL,
      apiKey: env.LLM_API_KEY,
      model: env.LLM_MODEL,
      timeoutMs: env.LLM_TIMEOUT_MS,
    });
  }

  throw new Error(`Unsupported LLM provider: ${env.LLM_PROVIDER}`);
}
