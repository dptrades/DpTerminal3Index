import { describe, expect, it } from 'vitest';
import { getVixRegimeWeights } from '@/lib/conviction';
import { consolidateDiscoveries, isLiquidDiscoveryCandidate } from '@/lib/smart-scanner';

describe('isLiquidDiscoveryCandidate & consolidateDiscoveries', () => {
  it('accepts liquid equities >= $5 and >= 500k volume, and rejects penny/illiquid/non-equity symbols', () => {
    expect(
      isLiquidDiscoveryCandidate({
        symbol: 'NVDA',
        regularMarketPrice: 140,
        averageDailyVolume10Day: 35_000_000,
      })
    ).toBe(true);

    expect(
      isLiquidDiscoveryCandidate({
        symbol: 'PENNY',
        regularMarketPrice: 3.25,
        averageDailyVolume10Day: 2_000_000,
      })
    ).toBe(false);

    expect(
      isLiquidDiscoveryCandidate({
        symbol: 'THIN',
        regularMarketPrice: 28,
        averageDailyVolume10Day: 120_000,
      })
    ).toBe(false);

    expect(
      isLiquidDiscoveryCandidate({
        symbol: 'BRK.B',
        regularMarketPrice: 450,
        averageDailyVolume10Day: 4_000_000,
      })
    ).toBe(false);

    expect(
      isLiquidDiscoveryCandidate({
        symbol: '^VIX',
        regularMarketPrice: 18,
        averageDailyVolume10Day: 10_000_000,
      })
    ).toBe(false);
  });

  it('consolidates duplicate discoveries, boosts multi-signal strength up to 100, and sorts descending', () => {
    const now = new Date();
    const merged = consolidateDiscoveries([
      { symbol: 'AMD', source: 'volume', signal: '2.4x avg volume', strength: 48, timestamp: now },
      { symbol: 'TSLA', source: 'technical', signal: '-7.2% breakdown', strength: 36, timestamp: now },
      { symbol: 'AMD', source: 'technical', signal: '+8.5% surge', strength: 42, timestamp: now },
      { symbol: 'NVDA', source: 'volume', signal: '4.5x avg volume', strength: 92, timestamp: now },
      { symbol: 'NVDA', source: 'technical', signal: '+12.0% surge', strength: 60, timestamp: now },
    ]);

    expect(merged.map((d) => d.symbol)).toEqual(['NVDA', 'AMD', 'TSLA']);
    expect(merged[0].strength).toBe(100);
    expect(merged[1].strength).toBe(63);
    expect(merged[1].signal).toContain('2.4x avg volume + +8.5% surge');
  });
});

describe('getVixRegimeWeights (Alpha Hunter normalization + additive Discovery boost)', () => {
  it('keeps base weights summing to 1.0 across all VIX regimes with additive 0.15 discovery multiplier', () => {
    for (const vix of [12, 19, 29, 42]) {
      const weights = getVixRegimeWeights(vix, true);
      const baseSum = weights.W_TECH + weights.W_FUND + weights.W_ANALYST + weights.W_SOCIAL;
      expect(baseSum).toBeCloseTo(1.0, 6);
      expect(weights.W_DISCOVERY).toBe(0.15);
    }
  });
});
