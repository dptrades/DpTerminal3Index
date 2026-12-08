import { describe, expect, it } from 'vitest';
import { auditCacheCompleteness, evaluatePriceParity } from '@/lib/data-quality';
import {
  computeHorizonOutcome,
  summarizeScorecard,
  type GradeBar,
  type SignalSnapshotEntry,
} from '@/lib/signal-scorecard';
import type { ConvictionStock } from '@/types/stock';

describe('evaluatePriceParity & auditCacheCompleteness', () => {
  it('classifies cross-vendor price variance into PASS, WARN, FAIL', () => {
    expect(evaluatePriceParity({ publicPrice: 100, alpacaClose: 100.3, yahooPrice: 100.4 }).status).toBe('PASS');
    expect(evaluatePriceParity({ publicPrice: 100, alpacaClose: 101.2, yahooPrice: 100.5 }).status).toBe('WARN');
    expect(evaluatePriceParity({ publicPrice: 100, alpacaClose: 103.5, yahooPrice: 100.2 }).status).toBe('FAIL');
    expect(evaluatePriceParity({ publicPrice: 100, alpacaClose: null, yahooPrice: null }).status).toBe('WARN');
  });

  it('audits cache completeness for empty, healthy, and degraded caches', () => {
    const fixedNow = new Date('2026-06-10T15:00:00Z'); // Regular trading hours

    expect(auditCacheCompleteness('Top Picks', 'data/conviction_cache.json', null, fixedNow).status).toBe('WARN');

    const healthyStock: ConvictionStock = {
      symbol: 'NVDA',
      name: 'NVIDIA',
      price: 140,
      score: 82,
      technicalScore: 85,
      fundamentalScore: 80,
      analystScore: 88,
      sentimentScore: 72,
      metrics: {
        pe: 42,
        revenueGrowth: 0.78,
        rsi: 62,
        trend: 'BULLISH',
        socialSentiment: 'Bullish',
      },
      _priceVerified: true,
      reasons: [],
      change24h: 2.1,
      volume: 30_000_000,
      suggestedOption: {
        type: 'CALL',
        strike: 145,
        expiry: '2026-07-17',
        confidence: 78,
        reason: 'Delta match',
        contractPrice: 6.4,
      },
    };

    const healthyAudit = auditCacheCompleteness(
      'Top Picks',
      'data/conviction_cache.json',
      { data: [healthyStock], rawData: [healthyStock], timestamp: fixedNow.getTime() - 120_000 },
      fixedNow
    );
    expect(healthyAudit.status).toBe('PASS');
    expect(healthyAudit.missingPePct).toBe(0);
    expect(healthyAudit.optionsPopulatedPct).toBe(100);

    const degradedAudit = auditCacheCompleteness(
      'Alpha Hunter',
      'data/alpha_hunter_cache.json',
      {
        data: [{ ...healthyStock, _priceVerified: false, metrics: { ...healthyStock.metrics, pe: undefined } }],
        rawData: [{ ...healthyStock, _priceVerified: false, metrics: { ...healthyStock.metrics, pe: undefined } }],
        timestamp: fixedNow.getTime() - 120_000,
      },
      fixedNow
    );
    expect(degradedAudit.status).toBe('WARN');
    expect(degradedAudit.unverifiedPriceCount).toBe(1);
    expect(degradedAudit.missingPePct).toBe(100);
  });
});

describe('computeHorizonOutcome & summarizeScorecard', () => {
  const spyBars = [
    { date: '2026-05-01', close: 500 },
    { date: '2026-05-04', close: 502 },
    { date: '2026-05-05', close: 503 },
    { date: '2026-05-06', close: 504 },
    { date: '2026-05-07', close: 505 },
    { date: '2026-05-08', close: 510 }, // +2% vs 500
  ];

  const makeEntry = (overrides: Partial<SignalSnapshotEntry>): SignalSnapshotEntry => ({
    id: '2026-05-01:top_picks:NVDA',
    date: '2026-05-01',
    symbol: 'NVDA',
    source: 'top_picks',
    discoverySource: null,
    direction: 'CALL',
    score: 84,
    technicalScore: 86,
    fundamentalScore: 80,
    analystScore: 85,
    sentimentScore: 75,
    vixRegime: 'Normal',
    entryPrice: 100,
    spyEntryPrice: 500,
    stopLoss: 94,
    takeProfit1: 108,
    outcomes: {},
    ...overrides,
  });

  it('grades CALL wins, PUT directional wins, target hits, and returns null when insufficient bars exist', () => {
    const callBars: GradeBar[] = [
      { date: '2026-05-01', high: 101, low: 99, close: 100 },
      { date: '2026-05-04', high: 104, low: 100, close: 103 },
      { date: '2026-05-05', high: 109, low: 103, close: 107 }, // hitTarget >= 108
      { date: '2026-05-06', high: 108, low: 105, close: 106 },
      { date: '2026-05-07', high: 108, low: 105, close: 107 },
      { date: '2026-05-08', high: 107, low: 105, close: 106 }, // +6% vs +2% SPY -> +4% alpha
    ];

    const callEntry = makeEntry({});
    const callD5 = computeHorizonOutcome(callEntry, callBars, spyBars, 5);
    expect(callD5).not.toBeNull();
    expect(callD5!.directionalReturnPct).toBe(6);
    expect(callD5!.alphaPct).toBe(4);
    expect(callD5!.hitTarget).toBe(true);
    expect(callD5!.win).toBe(true);
    expect(computeHorizonOutcome(callEntry, callBars, spyBars, 10)).toBeNull();

    const putBars: GradeBar[] = [
      { date: '2026-05-01', high: 101, low: 99, close: 100 },
      { date: '2026-05-04', high: 100, low: 96, close: 97 },
      { date: '2026-05-05', high: 97, low: 91, close: 93 }, // low <= 92 target
      { date: '2026-05-06', high: 95, low: 92, close: 94 },
      { date: '2026-05-07', high: 95, low: 92, close: 93 },
      { date: '2026-05-08', high: 94, low: 91, close: 92 }, // -8% stock => +8% PUT win
    ];
    const putEntry = makeEntry({
      symbol: 'PARA',
      direction: 'PUT',
      stopLoss: 106,
      takeProfit1: 92,
    });
    const putD5 = computeHorizonOutcome(putEntry, putBars, spyBars, 5);
    expect(putD5).not.toBeNull();
    expect(putD5!.directionalReturnPct).toBe(8);
    expect(putD5!.hitTarget).toBe(true);
    expect(putD5!.win).toBe(true);
  });

  it('aggregates calibration buckets, source attribution, and VIX regimes cleanly', () => {
    const e1 = makeEntry({
      score: 85,
      source: 'top_picks',
      direction: 'CALL',
      vixRegime: 'Low Vol',
      outcomes: {
        d5: {
          exitDate: '2026-05-08',
          exitPrice: 106,
          rawReturnPct: 6,
          directionalReturnPct: 6,
          spyReturnPct: 2,
          alphaPct: 4,
          hitTarget: true,
          hitStop: false,
          win: true,
        },
      },
    });
    const e2 = makeEntry({
      id: '2026-05-01:alpha_hunter:AMD',
      symbol: 'AMD',
      source: 'alpha_hunter',
      discoverySource: 'volume',
      score: 58,
      vixRegime: 'High Vol',
      outcomes: {
        d5: {
          exitDate: '2026-05-08',
          exitPrice: 97,
          rawReturnPct: -3,
          directionalReturnPct: -3,
          spyReturnPct: 2,
          alphaPct: -5,
          hitTarget: false,
          hitStop: true,
          win: false,
        },
      },
    });

    const summary = summarizeScorecard([e1, e2]);
    expect(summary.totalSignals).toBe(2);
    expect(summary.gradedCounts.d5).toBe(2);
    expect(summary.overall.d5.winRatePct).toBe(50);

    const highBucket = summary.byScoreBucket.find((b) => b.label === '80+');
    const lowBucket = summary.byScoreBucket.find((b) => b.label === '50-59');
    expect(highBucket?.d5.winRatePct).toBe(100);
    expect(lowBucket?.d5.winRatePct).toBe(0);

    const alphaDisc = summary.bySource.find((s) => s.label === 'Alpha Discovered');
    expect(alphaDisc?.d5.count).toBe(1);
    expect(summary.byVixRegime.map((v) => v.label)).toEqual(['High Vol', 'Low Vol']);
  });
});
