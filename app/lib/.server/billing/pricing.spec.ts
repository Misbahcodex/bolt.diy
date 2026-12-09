import { describe, expect, it, vi } from 'vitest';
import {
  DEEPSEEK_FLASH_OFF_PEAK_RATES,
  DEEPSEEK_FLASH_PEAK_MULTIPLIER,
  DEEPSEEK_PRICING_SOURCE_URL,
  estimateProviderTokenCostUsd,
  isDeepSeekPeakWindow,
  resetMissingCacheFieldWarningForTests,
} from './pricing';
import { extractTokenUsageFromResult } from '~/lib/.server/ai-gateway/telemetry';

describe('DeepSeek official pricing table, peak window, cache fallback & usage extraction', () => {
  it('exposes official verified DeepSeek Flash rates and source URL', () => {
    expect(DEEPSEEK_PRICING_SOURCE_URL).toBe('https://api-docs.deepseek.com/quick_start/pricing/');
    expect(DEEPSEEK_FLASH_OFF_PEAK_RATES).toEqual({
      cacheHitInputPer1M: 0.003,
      cacheMissInputPer1M: 0.15,
      outputPer1M: 0.6,
    });
    expect(DEEPSEEK_FLASH_PEAK_MULTIPLIER).toBe(2);
  });

  it('computes exact USD for known cache-hit, cache-miss, and output token counts in off-peak and peak', () => {
    const offPeakTime = new Date('2026-12-09T12:00:00.000Z'); // Wednesday 12:00 UTC (off-peak)
    const peakTimeMorning = new Date('2026-12-09T02:30:00.000Z'); // Wednesday 02:30 UTC (peak 01:00-04:00)
    const peakTimeMid = new Date('2026-12-09T07:30:00.000Z'); // Wednesday 07:30 UTC (peak 06:00-10:00)

    // 1M cache-hit + 1M cache-miss = 2M total input, 1M output
    const offPeak1M = estimateProviderTokenCostUsd({
      provider: 'deepseek',
      model: 'deepseek-flash',
      inputTokens: 2_000_000,
      cacheReadTokens: 1_000_000,
      outputTokens: 1_000_000,
      now: offPeakTime,
    });

    // 0.003 + 0.15 + 0.60 = 0.753
    expect(offPeak1M).toBe(0.753);

    const peak1M = estimateProviderTokenCostUsd({
      provider: 'deepseek',
      model: 'deepseek-flash',
      inputTokens: 2_000_000,
      cacheReadTokens: 1_000_000,
      outputTokens: 1_000_000,
      now: peakTimeMorning,
    });

    // 0.006 + 0.30 + 1.20 = 1.506
    expect(peak1M).toBe(1.506);

    // Realistic turn: 80k cache-hit, 20k cache-miss (100k input), 4k output
    const offPeakTurn = estimateProviderTokenCostUsd({
      provider: 'deepseek',
      model: 'deepseek-flash',
      inputTokens: 100_000,
      cacheReadTokens: 80_000,
      outputTokens: 4_000,
      now: offPeakTime,
    });

    // (0.08 * 0.003) + (0.02 * 0.15) + (0.004 * 0.60) = 0.00024 + 0.003 + 0.0024 = 0.00564
    expect(offPeakTurn).toBe(0.00564);

    const peakTurn = estimateProviderTokenCostUsd({
      provider: 'deepseek',
      model: 'deepseek-flash',
      inputTokens: 100_000,
      cacheReadTokens: 80_000,
      outputTokens: 4_000,
      now: peakTimeMid,
    });

    // 2x off-peak = 0.01128
    expect(peakTurn).toBe(0.01128);
  });

  it('checks exact UTC peak window boundaries (weekday 01:00-04:00 & 06:00-10:00 UTC, off-peak on weekends)', () => {
    // Wednesday 2026-12-09
    expect(isDeepSeekPeakWindow(new Date('2026-12-09T00:59:59.999Z'))).toBe(false);
    expect(isDeepSeekPeakWindow(new Date('2026-12-09T01:00:00.000Z'))).toBe(true);
    expect(isDeepSeekPeakWindow(new Date('2026-12-09T03:59:59.999Z'))).toBe(true);
    expect(isDeepSeekPeakWindow(new Date('2026-12-09T04:00:00.000Z'))).toBe(false);
    expect(isDeepSeekPeakWindow(new Date('2026-12-09T05:59:59.999Z'))).toBe(false);
    expect(isDeepSeekPeakWindow(new Date('2026-12-09T06:00:00.000Z'))).toBe(true);
    expect(isDeepSeekPeakWindow(new Date('2026-12-09T09:59:59.999Z'))).toBe(true);
    expect(isDeepSeekPeakWindow(new Date('2026-12-09T10:00:00.000Z'))).toBe(false);

    // Saturday 2026-12-12 & Sunday 2026-12-13 during weekday peak hours -> off-peak
    expect(isDeepSeekPeakWindow(new Date('2026-12-12T02:00:00.000Z'))).toBe(false);
    expect(isDeepSeekPeakWindow(new Date('2026-12-13T07:00:00.000Z'))).toBe(false);
  });

  it('falls back to billing all input as cache-miss and logs a warning once when cache fields are missing', () => {
    resetMissingCacheFieldWarningForTests();

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      const offPeakTime = new Date('2026-12-09T12:00:00.000Z');

      const usd1 = estimateProviderTokenCostUsd({
        provider: 'deepseek',
        model: 'deepseek-flash',
        inputTokens: 1_000_000,
        outputTokens: 0,
        cacheReadTokens: null,
        now: offPeakTime,
      });

      const usd2 = estimateProviderTokenCostUsd({
        provider: 'deepseek',
        model: 'deepseek-flash',
        inputTokens: 1_000_000,
        outputTokens: 0,
        now: offPeakTime,
      });

      // All input treated as cache-miss ($0.15/1M off-peak)
      expect(usd1).toBe(0.15);
      expect(usd2).toBe(0.15);

      const warningLogs = [
        ...warnSpy.mock.calls.map((args) => args.join(' ')),
        ...logSpy.mock.calls.map((args) => args.join(' ')),
      ].filter((line) => line.includes('Cache token fields missing from provider response'));

      expect(warningLogs).toHaveLength(1);
    } finally {
      warnSpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  it('supports env overrides for cache-hit, cache-miss, output rates, and peak multiplier', () => {
    const context = {
      cloudflare: {
        env: {
          ORIX_DEEPSEEK_OFF_PEAK_CACHE_HIT_PER_1M: '0.01',
          ORIX_DEEPSEEK_OFF_PEAK_CACHE_MISS_PER_1M: '0.20',
          ORIX_DEEPSEEK_OFF_PEAK_OUTPUT_PER_1M: '0.80',
          ORIX_DEEPSEEK_PEAK_MULTIPLIER: '3',
        },
      },
    };

    const offPeak = estimateProviderTokenCostUsd({
      provider: 'deepseek',
      model: 'deepseek-flash',
      inputTokens: 2_000_000,
      cacheReadTokens: 1_000_000,
      outputTokens: 1_000_000,
      now: new Date('2026-12-09T12:00:00.000Z'),
      context,
    });
    expect(offPeak).toBe(1.01); // 0.01 + 0.20 + 0.80

    const peak = estimateProviderTokenCostUsd({
      provider: 'deepseek',
      model: 'deepseek-flash',
      inputTokens: 2_000_000,
      cacheReadTokens: 1_000_000,
      outputTokens: 1_000_000,
      now: new Date('2026-12-09T02:00:00.000Z'),
      context,
    });
    expect(peak).toBe(3.03); // 3x off-peak
  });

  it('extracts DeepSeek cache-hit and cache-miss tokens from @ai-sdk/deepseek usage/providerMetadata and preserves null when missing', () => {
    // 1. Native @ai-sdk/deepseek usage + raw response
    const extractedReal = extractTokenUsageFromResult(
      {
        inputTokens: 1000,
        outputTokens: 200,
        totalTokens: 1200,
        inputTokenDetails: {
          cacheReadTokens: 768,
          noCacheTokens: 232,
        },
        raw: {
          prompt_tokens: 1000,
          completion_tokens: 200,
          prompt_cache_hit_tokens: 768,
          prompt_cache_miss_tokens: 232,
        },
      },
      {
        deepseek: {
          promptCacheHitTokens: 768,
          promptCacheMissTokens: 232,
        },
      },
    );

    expect(extractedReal).toEqual({
      inputTokens: 1000,
      outputTokens: 200,
      totalTokens: 1200,
      cacheReadTokens: 768,
      cacheMissTokens: 232,
    });

    // 2. Explicit 0 cache hits from DeepSeek (cache fields present, hit = 0)
    const extractedZeroHits = extractTokenUsageFromResult({
      inputTokens: 500,
      outputTokens: 50,
      totalTokens: 550,
      inputTokenDetails: { cacheReadTokens: 0, noCacheTokens: 500 },
      raw: {
        prompt_tokens: 500,
        completion_tokens: 50,
        prompt_cache_hit_tokens: 0,
        prompt_cache_miss_tokens: 500,
      },
    });
    expect(extractedZeroHits.cacheReadTokens).toBe(0);
    expect(extractedZeroHits.cacheMissTokens).toBe(500);

    // 3. Raw usage present WITHOUT any cache fields (even if @ai-sdk/deepseek coerced cacheReadTokens: 0)
    const extractedMissingRaw = extractTokenUsageFromResult({
      inputTokens: 500,
      outputTokens: 50,
      totalTokens: 550,
      inputTokenDetails: { cacheReadTokens: 0, noCacheTokens: 500 },
      raw: {
        prompt_tokens: 500,
        completion_tokens: 50,
      },
    });
    expect(extractedMissingRaw.cacheReadTokens).toBeNull();
    expect(extractedMissingRaw.cacheMissTokens).toBeNull();

    // 4. Generic usage without cache details
    const extractedGeneric = extractTokenUsageFromResult({
      inputTokens: 500,
      outputTokens: 50,
      totalTokens: 550,
    });
    expect(extractedGeneric.cacheReadTokens).toBeNull();
    expect(extractedGeneric.cacheMissTokens).toBeNull();
  });
});
