import { describe, expect, it } from 'vitest';
import {
    SatyBar,
    SatyMonitorableTrade,
    aggregate5mTo10mBars,
    computeSatyAtrLevels,
    computeSatyPhaseOscillator,
    computeSatyPivotRibbon,
    evaluateOpenTradeTransition,
    evaluateSatyEntry,
} from '../lib/saty-indicators';

function buildDailySeries(count: number, baseClose = 100, dailyStep = 0.2, range = 2): SatyBar[] {
    const startMs = Date.UTC(2026, 9, 1, 14, 0, 0);
    const bars: SatyBar[] = [];
    for (let i = 0; i < count; i++) {
        const close = baseClose + i * dailyStep;
        bars.push({
            time: startMs + i * 24 * 60 * 60 * 1000,
            open: close - 0.5,
            high: close + range / 2,
            low: close - range / 2,
            close,
            volume: 1_000_000,
        });
    }
    return bars;
}

function buildTrending10mBars(
    count: number,
    startPrice: number,
    stepPerBar: number,
    barRange = 0.6
): SatyBar[] {
    const startMs = Date.UTC(2026, 11, 1, 14, 30, 0);
    const bars: SatyBar[] = [];
    for (let i = 0; i < count; i++) {
        const close = startPrice + i * stepPerBar;
        bars.push({
            time: startMs + i * 10 * 60 * 1000,
            open: close - stepPerBar * 0.5,
            high: close + barRange / 2,
            low: close - barRange / 2,
            close,
            volume: 50_000,
        });
    }
    return bars;
}

describe('saty-indicators', () => {
    it('aggregates 5m bars cleanly into 10m OHLCV candles', () => {
        const t0 = Date.UTC(2026, 11, 7, 14, 30, 0); // aligned on 10m boundary
        const bars5m: SatyBar[] = [
            { time: t0 + 5 * 60_000, open: 102, high: 105, low: 101, close: 104, volume: 200 },
            { time: t0, open: 100, high: 103, low: 99, close: 102, volume: 150 },
            { time: t0 + 10 * 60_000, open: 104, high: 106, low: 103, close: 105, volume: 300 },
        ];

        const agg = aggregate5mTo10mBars(bars5m);
        expect(agg).toHaveLength(2);
        expect(agg[0]).toEqual({
            time: t0,
            open: 100,
            high: 105,
            low: 99,
            close: 104,
            volume: 350,
        });
        expect(agg[1].open).toBe(104);
        expect(agg[1].close).toBe(105);
    });

    it('computes Pivot Ribbon, Phase Oscillator, and Daily ATR Levels accurately', () => {
        const daily = buildDailySeries(25, 100, 0, 2); // constant close=100, daily TR=2 => ATR=2
        const bars10m = buildTrending10mBars(70, 99.5, 0.025, 0.8);
        const currentPrice = bars10m[bars10m.length - 1].close; // ~101.225

        const ribbon = computeSatyPivotRibbon(bars10m);
        expect(ribbon).not.toBeNull();
        expect(ribbon!.bias).toBe('BULLISH');
        expect(ribbon!.ema8).toBeGreaterThan(ribbon!.ema21);
        expect(ribbon!.ema13).toBeGreaterThan(ribbon!.ema48);
        expect(ribbon!.ema200).toBeNull();

        const phase = computeSatyPhaseOscillator(bars10m);
        expect(phase).not.toBeNull();
        expect(phase!.value).toBeGreaterThan(0);
        expect(phase!.value).toBeLessThan(61.8);
        expect(phase!.rising).toBe(true);

        const atr = computeSatyAtrLevels(daily, currentPrice, '2026-12-07');
        expect(atr).not.toBeNull();
        expect(atr!.centralPivot).toBe(100);
        expect(atr!.dailyAtr).toBe(2);
        expect(atr!.callTrigger).toBeCloseTo(100.472, 3);
        expect(atr!.callMid).toBeCloseTo(101.236, 3);
        expect(atr!.callCeiling).toBeCloseTo(101.572, 3);
        expect(atr!.callFull).toBeCloseTo(102, 3);
    });

    it('validates CALL & PUT entries and rejects overextended, misaligned, or non-triggered setups', () => {
        const daily = buildDailySeries(25, 100, 0, 2); // pivot=100, atr=2

        // Valid CALL: price ~100.85 (+0.425x ATR -> between +0.236 and +0.786), rising ribbon & PO < 61.8
        const bullBars = buildTrending10mBars(70, 99.5, 0.02, 0.8);
        const bullPrice = 100.9;
        const validCall = evaluateSatyEntry('CALL', bullBars, daily, bullPrice, '2026-12-07');
        expect(validCall.valid).toBe(true);
        expect(validCall.ribbonPass).toBe(true);
        expect(validCall.phasePass).toBe(true);
        expect(validCall.atrPass).toBe(true);
        expect(validCall.midTarget).toBeCloseTo(101.236, 3);
        expect(validCall.fullTarget).toBeCloseTo(102, 3);
        expect(validCall.initialStop!).toBeLessThan(bullPrice);

        // Valid PUT: mirror image
        const bearBars = buildTrending10mBars(70, 100.5, -0.02, 0.8);
        const bearPrice = 99.1;
        const validPut = evaluateSatyEntry('PUT', bearBars, daily, bearPrice, '2026-12-07');
        expect(validPut.valid).toBe(true);
        expect(validPut.midTarget).toBeCloseTo(98.764, 3);
        expect(validPut.fullTarget).toBeCloseTo(98, 3);
        expect(validPut.initialStop!).toBeGreaterThan(bearPrice);

        // Reject: Phase Oscillator >= +61.8 (extreme rally with tight bars)
        const hyperBars = buildTrending10mBars(70, 80, 0.35, 0.3);
        const overextended = evaluateSatyEntry('CALL', hyperBars, daily, 100.9, '2026-12-07');
        expect(overextended.valid).toBe(false);
        expect(overextended.phasePass).toBe(false);
        expect(overextended.rejectReasons.some((r) => r.includes('Phase Oscillator extended'))).toBe(true);

        // Reject: Ribbon misalignment (asking PUT on bullish bars)
        const wrongSide = evaluateSatyEntry('PUT', bullBars, daily, 99.1, '2026-12-07');
        expect(wrongSide.valid).toBe(false);
        expect(wrongSide.ribbonPass).toBe(false);

        // Reject: Price below +0.236 ATR trigger (100.2 < 100.472) & above +0.786 ceiling (101.7 > 101.572)
        const belowTrigger = evaluateSatyEntry('CALL', bullBars, daily, 100.2, '2026-12-07');
        expect(belowTrigger.valid).toBe(false);
        expect(belowTrigger.atrPass).toBe(false);

        const aboveCeiling = evaluateSatyEntry('CALL', bullBars, daily, 101.7, '2026-12-07');
        expect(aboveCeiling.valid).toBe(false);
        expect(aboveCeiling.atrPass).toBe(false);
    });

    it('transitions open CALL & PUT trades through breakeven shift, targets, stops, ribbon flip, and expiry', () => {
        const bullRibbon = computeSatyPivotRibbon(buildTrending10mBars(70, 99, 0.03, 0.8))!;
        const bearRibbon = computeSatyPivotRibbon(buildTrending10mBars(70, 101, -0.03, 0.8))!;

        const baseCall: SatyMonitorableTrade = {
            id: 'call-1',
            symbol: 'NVDA',
            direction: 'CALL',
            expiry: '2026-12-18',
            entryUnderlyingPrice: 100.9,
            entryOptionPrice: 2.0,
            stopLoss: 100.2,
            midTarget: 101.24,
            fullTarget: 102.0,
            reachedMidTarget: false,
            breakevenActive: false,
            highWaterUnderlying: 100.9,
            lowWaterUnderlying: 100.9,
            highWaterOption: 2.0,
        };

        // 1. Mid target hit -> breakeven shift (still HOLD because ribbon is bullish)
        const midCall = evaluateOpenTradeTransition(baseCall, 101.4, bullRibbon, 2.8, '2026-12-07');
        expect(midCall.action).toBe('HOLD');
        expect(midCall.reachedMidTarget).toBe(true);
        expect(midCall.breakevenActive).toBe(true);
        expect(midCall.updatedStopLoss).toBe(100.9);
        expect(midCall.optionPnlPct).toBe(40);
        expect(midCall.events.map((e) => e.type)).toEqual(['TARGET_MID', 'BREAKEVEN_SHIFT']);

        // 2. Breakeven stop hit after mid target was reached
        const beTrade: SatyMonitorableTrade = {
            ...baseCall,
            stopLoss: midCall.updatedStopLoss,
            reachedMidTarget: true,
            breakevenActive: true,
        };
        const beExit = evaluateOpenTradeTransition(beTrade, 100.85, bullRibbon, 1.9, '2026-12-08');
        expect(beExit.action).toBe('CLOSE');
        expect(beExit.exitReason).toBe('breakeven_stop');

        // 3. Hard initial stop loss
        const stopExit = evaluateOpenTradeTransition(baseCall, 100.1, bullRibbon, 1.2, '2026-12-07');
        expect(stopExit.action).toBe('CLOSE');
        expect(stopExit.exitReason).toBe('stop_loss');
        expect(stopExit.optionPnlPct).toBe(-40);

        // 4. Full ±1.000 ATR target hit
        const fullExit = evaluateOpenTradeTransition(baseCall, 102.05, bullRibbon, 3.6, '2026-12-07');
        expect(fullExit.action).toBe('CLOSE');
        expect(fullExit.exitReason).toBe('target_full');
        expect(fullExit.optionPnlPct).toBe(80);

        // 5. 10m Pivot Ribbon flip against CALL
        const flipExit = evaluateOpenTradeTransition(baseCall, 100.6, bearRibbon, 1.7, '2026-12-07');
        expect(flipExit.action).toBe('CLOSE');
        expect(flipExit.exitReason).toBe('ribbon_flip');

        // 6. Expiry date reached
        const expExit = evaluateOpenTradeTransition(baseCall, 101.0, bullRibbon, 2.2, '2026-12-18');
        expect(expExit.action).toBe('CLOSE');
        expect(expExit.exitReason).toBe('expiry_exit');

        // 7. Symmetric PUT lifecycle: mid target -> breakeven, then full target
        const basePut: SatyMonitorableTrade = {
            id: 'put-1',
            symbol: 'TSLA',
            direction: 'PUT',
            expiry: '2026-12-18',
            entryUnderlyingPrice: 99.1,
            entryOptionPrice: 2.5,
            stopLoss: 99.8,
            midTarget: 98.76,
            fullTarget: 98.0,
            reachedMidTarget: false,
            breakevenActive: false,
            highWaterUnderlying: 99.1,
            lowWaterUnderlying: 99.1,
            highWaterOption: 2.5,
        };
        const midPut = evaluateOpenTradeTransition(basePut, 98.6, bearRibbon, 3.25, '2026-12-07');
        expect(midPut.action).toBe('HOLD');
        expect(midPut.breakevenActive).toBe(true);
        expect(midPut.updatedStopLoss).toBe(99.1);
        expect(midPut.optionPnlPct).toBe(30);
        expect(midPut.underlyingPnlPct).toBeCloseTo(0.5, 2);

        const fullPut = evaluateOpenTradeTransition(basePut, 97.95, bearRibbon, 4.5, '2026-12-07');
        expect(fullPut.action).toBe('CLOSE');
        expect(fullPut.exitReason).toBe('target_full');
        expect(fullPut.optionPnlPct).toBe(80);
    });
});
