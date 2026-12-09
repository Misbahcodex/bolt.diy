import { describe, expect, it } from 'vitest';
import { MAX_RESPONSE_SEGMENTS, MAX_TOKENS, PROVIDER_COMPLETION_LIMITS, isReasoningModel } from './constants';

describe('LLM constants', () => {
  it('keeps the OpenRouter completion limit within the affordable token budget', () => {
    /*
     * The OpenRouter key used by the e2e suite has a limited balance and rejects
     * requests whose `max_tokens` exceed what it can afford. Raising this without
     * checking the key budget reintroduces HTTP 402 failures that surface as
     * "Server Error" mid-stream, so it is pinned deliberately.
     */
    expect(PROVIDER_COMPLETION_LIMITS.OpenRouter).toBe(4096);
  });

  it('defines a completion limit for every registered cloud provider', () => {
    for (const provider of ['OpenAI', 'Anthropic', 'Google', 'OpenRouter', 'Groq', 'xAI']) {
      expect(PROVIDER_COMPLETION_LIMITS[provider]).toBeGreaterThan(0);
    }
  });

  it('exposes a global fallback token cap', () => {
    expect(MAX_TOKENS).toBeGreaterThan(0);
  });

  it('allows up to three continuation segments per request', () => {
    expect(MAX_RESPONSE_SEGMENTS).toBe(3);
  });

  describe('isReasoningModel', () => {
    it.each([
      ['o1', true],
      ['o1-mini', true],
      ['o1-preview', true],
      ['o3', true],
      ['o3-mini', true],
      ['o4-mini', true],
      ['gpt-5', true],
      ['gpt-5-mini', true],
      ['GPT-5', true],
      ['openai/o1', true],
      ['openai/o1-preview', true],
      ['openai/o3', true],
      ['openai/gpt-5', true],
      ['deepseek-reasoner', true],
      ['deepseek-r1', true],
      ['deepseek/deepseek-r1', true],
      ['accounts/fireworks/models/deepseek-r1', true],
      ['kimi-thinking-preview', true],
      ['Qwen/QwQ-32B-Preview', true],
      ['qwen-3-235b-a22b-thinking-2507', true],
      ['zai-glm-4.7', true],
      ['sonar-reasoning-pro', true],
      ['deepseek-flash', false],
      ['glm-4.6', false],
      ['qwen-turbo', false],
      ['claude-3-5-sonnet-latest', false],
      ['gpt-4o', false],
      ['gpt-4', false],
      ['gemini-2.0-flash', false],
      ['stealth/space-bunny-alpha', false],
      ['', false],
    ])('classifies %s as reasoning=%s', (model, expected) => {
      expect(isReasoningModel(model)).toBe(expected);
    });
  });
});
