import { describe, expect, it } from 'vitest';
import { calculateIndicators, calculateMultiTimeframeConfluence } from '@/lib/indicators';
import { getEarningsModifier } from '@/lib/backtest/earnings-zone';
import { scoreTechnical } from '@/lib/backtest/scorer';
import type { BacktestBar } from '@/lib/backtest/types';

function makeTrendBars(count: number, startPrice: number, dailyStep: number): BacktestBar[] {
  const bars: BacktestBar[] = [];
  const startMs = new Date('2026-01-02T00:00:00Z').getTime();
  for (let i = 0; i < count; i++) {
    const close = Math.max(5, startPrice + i * dailyStep + Math.sin(i * 0.4) * 0.6);
    const open = close - dailyStep * 0.4;
    const high = Math.max(open, close) + 0.8;
    const low = Math.min(open, close) - 0.8;
    const date = new Date(startMs + i * 24 * 3600 * 1000).toISOString().slice(0, 10);
    bars.push({
      date,
      time: startMs + i * 24 * 3600 * 1000,
      open,
      high,
      low,
      close,
      volume: 1_500_000 + i * 5000,
    });
  }
  return bars;
}

describe('scoreTechnical & calculateMultiTimeframeConfluence', () => {
  it('scores bullish series higher than bearish series within [0, 100]', () => {
    const bullBars = makeTrendBars(90, 100, 0.8);
    const bearBars = makeTrendBars(90, 220, -0.8);

    const bullScore = scoreTechnical(bullBars, 0);
    const bearScore = scoreTechnical(bearBars, 0);

    expect(bullScore).not.toBeNull();
    expect(bearScore).not.toBeNull();
    expect(bullScore!.score).toBeGreaterThanOrEqual(0);
    expect(bullScore!.score).toBeLessThanOrEqual(100);
    expect(bearScore!.score).toBeGreaterThanOrEqual(0);
    expect(bearScore!.score).toBeLessThanOrEqual(100);
    expect(bullScore!.score).toBeGreaterThan(bearScore!.score);
    expect(bullScore!.trend).toBe('BULLISH');
    expect(bearScore!.trend).toBe('BEARISH');
  });

  it('returns SELL (never BUY) for strong aligned bearish confluence', () => {
    const bearBars = makeTrendBars(230, 350, -1.0).map((b) => ({
      time: b.time,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume,
    }));
    const inds = calculateIndicators(bearBars);
    const latest = inds[inds.length - 1];
    // Guarantee non-extreme RSI so strong bear check exercises executionAction = 'SELL'
    const base = { ...latest, rsi14: 38 };
    const mtf = calculateMultiTimeframeConfluence([
      { ...base, timeframe: '1h' },
      { ...base, timeframe: '1d' },
      { ...base, timeframe: '1w' },
    ]);

    expect(mtf.trend).toBe('BEARISH');
    expect(mtf.executionAction).toBe('SELL');
  });
});

describe('getEarningsModifier (zero look-ahead & signed drift)', () => {
  it('ignores future earnings dates strictly (zero look-ahead)', () => {
    const bars = makeTrendBars(40, 100, 0.2);
    const currentDate = bars[10].date;
    const futureDate = bars[20].date;

    const mod = getEarningsModifier(bars, [futureDate], currentDate);
    expect(mod.daysToEarnings).toBe(999);
    expect(mod.zone).toBe('green');
  });

  it('projects modular 90-day quarters cleanly without locking at 0 days', () => {
    const bars = makeTrendBars(120, 100, 0.1);
    const pastEarnings = bars[0].date;
    const day100 = bars[100].date; // > 90 days after pastEarnings

    const mod = getEarningsModifier(bars, [pastEarnings], day100);
    expect(mod.daysToEarnings).toBeGreaterThan(0);
    expect(mod.daysToEarnings).toBeLessThanOrEqual(90);
  });

  it('only grants post-earnings drift bonus on positive earnings gaps, never negative crashes', () => {
    const bars = makeTrendBars(30, 100, 0);
    // Negative -10% earnings crash on index 10
    bars[9] = { ...bars[9], close: 100 };
    bars[10] = { ...bars[10], open: 90, close: 88, low: 87, high: 91 };
    const negMod = getEarningsModifier(bars, [bars[10].date], bars[12].date);
    expect(negMod.zone).not.toBe('drift');
    expect(negMod.driftBonus).toBe(0);

    // Positive +10% earnings surge on index 10
    bars[10] = { ...bars[10], open: 108, close: 110, low: 107, high: 112 };
    const posMod = getEarningsModifier(bars, [bars[10].date], bars[12].date);
    expect(posMod.zone).toBe('drift');
    expect(posMod.driftBonus).toBe(5);
  });
});
