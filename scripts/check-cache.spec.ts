import { describe, expect, it } from 'vitest';

describe('scripts/check-cache.mjs request builder and cost summary', () => {
  // Allow 30s because full-suite parallel CPU load previously caused the 5s default timeout to flake (~1.7s standalone).
  it('builds an 8-step simulation with byte-identical tools+system in stable mode, isolated run IDs, and mutating prefix in old mode', async () => {
    const mod = await import('./check-cache.mjs');

    const simulation = await mod.buildCacheSimulationPayloads({
      runId: 'test-run-42',
      loadModules: async () => {
        const [agentLoopMod, streamTextMod, pricingMod] = await Promise.all([
          import('../app/lib/.server/llm/agent-loop'),
          import('../app/lib/.server/llm/stream-text'),
          import('../app/lib/.server/billing/pricing'),
        ]);

        return {
          ...agentLoopMod,
          ...streamTextMod,
          ...pricingMod,
        };
      },
    });

    expect(simulation.stableSteps).toHaveLength(8);
    expect(simulation.oldSteps).toHaveLength(8);

    // Worst-case pre-flight PEAK cost estimate stays strictly under $0.05
    expect(simulation.preflightEstimate.worstCaseTotalUsd).toBeGreaterThan(0);
    expect(simulation.preflightEstimate.worstCaseTotalUsd).toBeLessThan(0.05);

    const stableTools0 = JSON.stringify(simulation.stableSteps[0].payload.tools);
    const stableSystem0 = String(simulation.stableSteps[0].payload.messages[0]?.content ?? '');

    // Isolated pass prefix sits at the VERY FIRST characters of the system prompt
    expect(stableSystem0.startsWith('[cache-check:test-run-42:stable]\n')).toBe(true);

    for (let index = 0; index < simulation.stableSteps.length; index++) {
      const current = simulation.stableSteps[index].payload;
      const oldCurrent = simulation.oldSteps[index].payload;
      expect(current.stream).toBe(false);
      expect(oldCurrent.stream).toBe(false);
      expect(current).not.toHaveProperty('stream_options');
      expect(oldCurrent).not.toHaveProperty('stream_options');
      expect(JSON.stringify(current.tools)).toBe(stableTools0);
      expect(String(current.messages[0]?.content ?? '')).toBe(stableSystem0);
      expect(current.messages.at(-1)?.role).toBe('user');

      if (index > 0) {
        const prev = simulation.stableSteps[index - 1].payload;
        const prevHistoryPrefix = prev.messages.slice(0, -1);

        // Cumulative history: step N begins with step N-1's full history (minus its transient tail)
        expect(JSON.stringify(current.messages.slice(0, prevHistoryPrefix.length))).toBe(
          JSON.stringify(prevHistoryPrefix),
        );
        expect(current.messages.length).toBeGreaterThan(prev.messages.length);
      }
    }

    const oldSystem0 = String(simulation.oldSteps[0].payload.messages[0]?.content ?? '');
    const oldSystem1 = String(simulation.oldSteps[1].payload.messages[0]?.content ?? '');
    const oldSystem2 = String(simulation.oldSteps[2].payload.messages[0]?.content ?? '');

    expect(oldSystem0.startsWith('[cache-check:test-run-42:old]\n')).toBe(true);
    expect(oldSystem1.startsWith('[cache-check:test-run-42:old]\n')).toBe(true);
    expect(oldSystem2.startsWith('[cache-check:test-run-42:old]\n')).toBe(true);

    // Every step in old mode mutates the system prompt, and tools differ across phases
    const uniqueOldSystems = new Set(simulation.oldSteps.map((s: any) => String(s.payload.messages[0]?.content ?? '')));
    expect(uniqueOldSystems.size).toBe(8);

    const oldTools0 = JSON.stringify(simulation.oldSteps[0].payload.tools);
    const oldTools1 = JSON.stringify(simulation.oldSteps[1].payload.tools);
    const oldToolsPostEdit = JSON.stringify(simulation.oldSteps[4].payload.tools);
    expect(oldTools0).not.toBe(oldTools1);
    expect(oldTools1).not.toBe(oldToolsPostEdit);
  }, 30_000);

  it('computes Steps 2-8 hit rate, peak USD cost, and percentage saved using pricing.ts', async () => {
    const mod = await import('./check-cache.mjs');
    const { estimateProviderTokenCostUsd } = await import('../app/lib/.server/billing/pricing');

    const stableResults = [
      { step: 1, promptTokens: 2000, cacheHitTokens: 0, cacheMissTokens: 2000, completionTokens: 16 },
      { step: 2, promptTokens: 4500, cacheHitTokens: 1500, cacheMissTokens: 3000, completionTokens: 16 },
      { step: 3, promptTokens: 5200, cacheHitTokens: 4500, cacheMissTokens: 700, completionTokens: 16 },
      { step: 4, promptTokens: 6000, cacheHitTokens: 5200, cacheMissTokens: 800, completionTokens: 16 },
      { step: 5, promptTokens: 7200, cacheHitTokens: 6000, cacheMissTokens: 1200, completionTokens: 16 },
      { step: 6, promptTokens: 8500, cacheHitTokens: 7200, cacheMissTokens: 1300, completionTokens: 16 },
      { step: 7, promptTokens: 9800, cacheHitTokens: 8500, cacheMissTokens: 1300, completionTokens: 16 },
      { step: 8, promptTokens: 10500, cacheHitTokens: 9800, cacheMissTokens: 700, completionTokens: 16 },
    ];

    const oldResults = stableResults.map((row) => ({
      ...row,
      cacheHitTokens: row.step === 1 ? 0 : 1200,
      cacheMissTokens: row.step === 1 ? row.promptTokens : row.promptTokens - 1200,
    }));

    const comparison = mod.summarizePassComparison({
      stableResults,
      oldResults,
      estimateProviderTokenCostUsd,
    });

    /*
     * Steps 2-8 prompt tokens = 4500 + 5200 + 6000 + 7200 + 8500 + 9800 + 10500 = 51700
     * Steps 2-8 cache hit tokens = 1500 + 4500 + 5200 + 6000 + 7200 + 8500 + 9800 = 42700
     */
    expect(comparison.stable.steps2to8HitRatePct).toBeCloseTo((42700 / 51700) * 100, 1);
    expect(comparison.old.steps2to8HitRatePct).toBeCloseTo(((1200 * 7) / 51700) * 100, 1);
    expect(comparison.stable.peakCostUsd).toBeLessThan(comparison.old.peakCostUsd);
    expect(comparison.percentSaved).toBeGreaterThan(50);
  });

  it('toNonStreamingReplayPayload deletes stream_options when setting stream=false and preserves tools, messages, and tool_choice', async () => {
    const mod = await import('./check-cache.mjs');

    const captured = {
      model: 'deepseek-flash',
      stream: true,
      stream_options: { include_usage: true },
      tools: [{ type: 'function', function: { name: 'agent_plan' } }],
      tool_choice: { type: 'function', function: { name: 'agent_plan' } },
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
      ],
    };

    const replay = mod.toNonStreamingReplayPayload(captured);

    expect(replay.stream).toBe(false);
    expect('stream_options' in replay).toBe(false);
    expect(replay.tools).toEqual(captured.tools);
    expect(replay.tool_choice).toEqual(captured.tool_choice);
    expect(replay.messages).toEqual(captured.messages);
  });
});
