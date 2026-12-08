import { describe, expect, it } from 'vitest';
import {
  applyEarningsRiskAdjustment,
  applySectorDiversityCap,
  computeTopPicksCompositeScore,
  passesTopPicksQualityGate,
} from '@/lib/top-picks-scoring';
import type { ConvictionStock } from '@/types/stock';

const DEFAULT_WEIGHTS = {
  W_TECH: 0.3,
  W_FUND: 0.25,
  W_ANALYST: 0.25,
  W_SOCIAL: 0.2,
};

describe('computeTopPicksCompositeScore & passesTopPicksQualityGate', () => {
  it('scores strong bullish stocks high and passes the bullish gate', () => {
    const score = computeTopPicksCompositeScore({
      trend: 'BULLISH',
      technicalScore: 84,
      fundamentalScore: 76,
      analystScore: 80,
      sentimentScore: 70,
      weights: DEFAULT_WEIGHTS,
    });
    expect(score).toBe(78);

    const passes = passesTopPicksQualityGate({
      technicalScore: 84,
      analystScore: 80,
      metrics: { trend: 'BULLISH' },
    });
    expect(passes).toBe(true);
  });

  it('supports bearish PUT setups with inverted sub-pillars while rejecting Strong Buy shorts', () => {
    const bearScore = computeTopPicksCompositeScore({
      trend: 'BEARISH',
      technicalScore: 20, // bearish conviction = 80
      fundamentalScore: 30, // bearish conviction = 70
      analystScore: 40, // bearish conviction = 60
      sentimentScore: 25, // bearish conviction = 75
      weights: DEFAULT_WEIGHTS,
    });
    expect(bearScore).toBeGreaterThanOrEqual(70);

    // Valid bearish breakdown (raw tech <= 35, analyst <= 60)
    expect(
      passesTopPicksQualityGate({
        technicalScore: 22,
        analystScore: 45,
        metrics: { trend: 'BEARISH' },
      })
    ).toBe(true);

    // Rejected when Wall Street analyst consensus is Strong Buy (90)
    expect(
      passesTopPicksQualityGate({
        technicalScore: 22,
        analystScore: 90,
        metrics: { trend: 'BEARISH' },
      })
    ).toBe(false);
  });
});

describe('applyEarningsRiskAdjustment & applySectorDiversityCap', () => {
  it('applies RED (-12), YELLOW (-5), POST_EARNINGS (+drift), and clamps to [0, 100]', () => {
    const red = applyEarningsRiskAdjustment(74, {
      zone: 'RED',
      positionSizeMultiplier: 0,
      confidenceFloor: 999,
      driftBonus: 0,
    });
    expect(red.score).toBe(62);
    expect(red.reason).toContain('≤7d');

    const yellow = applyEarningsRiskAdjustment(74, {
      zone: 'YELLOW',
      positionSizeMultiplier: 0.5,
      confidenceFloor: 65,
      driftBonus: 0,
    });
    expect(yellow.score).toBe(69);
    expect(yellow.reason).toContain('8–14d');

    const drift = applyEarningsRiskAdjustment(98, {
      zone: 'POST_EARNINGS',
      positionSizeMultiplier: 1,
      confidenceFloor: 55,
      driftBonus: 5,
    });
    expect(drift.score).toBe(100);
    expect(drift.reason).toContain('+5');
  });

  it('caps candidates per sector while preserving score ranking', () => {
    const mock = (symbol: string, sector: string, score: number): Pick<ConvictionStock, 'symbol' | 'sector' | 'score'> => ({
      symbol,
      sector,
      score,
    });
    const list = [
      mock('NVDA', 'Information Technology', 92),
      mock('AAPL', 'Information Technology', 88),
      mock('MSFT', 'Information Technology', 85),
      mock('LLY', 'Health Care', 82),
    ];

    const capped = applySectorDiversityCap(list, 2);
    expect(capped.map((s) => s.symbol)).toEqual(['NVDA', 'AAPL', 'LLY']);
  });
});
