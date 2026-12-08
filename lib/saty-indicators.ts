import { localDateString } from './localdate';

export interface SatyBar {
    time: number; // Unix ms
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
}

export type SatyCloudState = 'BULLISH' | 'BEARISH';
export type SatyBiasState = 'BULLISH' | 'BEARISH' | 'NEUTRAL';
export type SatyPhaseZone =
    | 'EXTREME_UP'
    | 'DISTRIBUTION'
    | 'MARK_UP'
    | 'NEUTRAL'
    | 'MARK_DOWN'
    | 'ACCUMULATION'
    | 'EXTREME_DOWN';

export interface SatyPivotRibbonResult {
    ema8: number;
    ema13: number;
    ema21: number;
    ema48: number;
    ema200: number | null;
    prevEma8: number;
    prevEma21: number;
    close: number;
    fastCloud: SatyCloudState;
    convictionCloud: SatyCloudState;
    bias: SatyBiasState;
    ribbonFlippedBearish: boolean;
    ribbonFlippedBullish: boolean;
    flippedAgainst: (direction: 'CALL' | 'PUT') => boolean;
}

export interface SatyPhaseOscillatorResult {
    value: number;
    prevValue: number;
    compass: number;
    rising: boolean;
    falling: boolean;
    zone: SatyPhaseZone;
}

export interface SatyAtrLevelsResult {
    centralPivot: number;
    dailyAtr: number;
    callTrigger: number;  // +0.236 ATR
    callMid: number;      // +0.618 ATR
    callCeiling: number;  // +0.786 ATR
    callFull: number;     // +1.000 ATR
    callExt: number;      // +1.618 ATR
    putTrigger: number;   // -0.236 ATR
    putMid: number;       // -0.618 ATR
    putFloor: number;     // -0.786 ATR
    putFull: number;      // -1.000 ATR
    putExt: number;       // -1.618 ATR
    atrPosition: number;  // (currentPrice - centralPivot) / dailyAtr
}

export interface SatyEntryEvaluation {
    valid: boolean;
    direction: 'CALL' | 'PUT';
    ribbonPass: boolean;
    phasePass: boolean;
    atrPass: boolean;
    ribbon: SatyPivotRibbonResult | null;
    phase: SatyPhaseOscillatorResult | null;
    atrLevels: SatyAtrLevelsResult | null;
    initialStop: number | null;
    midTarget: number | null;
    fullTarget: number | null;
    rejectReasons: string[];
}

export type SatyExitReason =
    | 'stop_loss'
    | 'breakeven_stop'
    | 'target_full'
    | 'ribbon_flip'
    | 'expiry_exit'
    | 'manual';

export interface SatyTradeLifecycleEvent {
    timestamp: string;
    type: 'ENTRY' | 'TARGET_MID' | 'BREAKEVEN_SHIFT' | 'EXIT' | 'NOTE';
    message: string;
    underlyingPrice: number;
    optionPrice?: number | null;
}

export interface SatyMonitorableTrade {
    id: string;
    symbol: string;
    direction: 'CALL' | 'PUT';
    expiry?: string;
    entryUnderlyingPrice: number;
    entryOptionPrice: number | null;
    stopLoss: number;
    midTarget: number;
    fullTarget: number;
    reachedMidTarget: boolean;
    breakevenActive: boolean;
    highWaterUnderlying: number;
    lowWaterUnderlying: number;
    highWaterOption?: number | null;
}

export interface SatyTransitionResult {
    action: 'HOLD' | 'CLOSE';
    exitReason?: SatyExitReason;
    exitUnderlyingPrice: number;
    updatedStopLoss: number;
    reachedMidTarget: boolean;
    breakevenActive: boolean;
    highWaterUnderlying: number;
    lowWaterUnderlying: number;
    highWaterOption: number | null;
    underlyingPnlPct: number;
    optionPnlPct: number | null;
    events: SatyTradeLifecycleEvent[];
}

const TEN_MIN_MS = 600_000;

/**
 * Aggregates lower-timeframe (e.g. 5m) bars into aligned 10-minute OHLCV candles.
 */
export function aggregate5mTo10mBars(bars5m: SatyBar[]): SatyBar[] {
    if (!bars5m || bars5m.length === 0) return [];

    const sorted = [...bars5m]
        .filter(
            (b) =>
                Number.isFinite(b.time) &&
                Number.isFinite(b.open) &&
                Number.isFinite(b.high) &&
                Number.isFinite(b.low) &&
                Number.isFinite(b.close) &&
                b.close > 0
        )
        .sort((a, b) => a.time - b.time);

    const buckets = new Map<number, SatyBar>();
    for (const bar of sorted) {
        const bucketTime = Math.floor(bar.time / TEN_MIN_MS) * TEN_MIN_MS;
        const existing = buckets.get(bucketTime);
        const vol = Number.isFinite(bar.volume) && bar.volume > 0 ? bar.volume : 0;
        if (!existing) {
            buckets.set(bucketTime, {
                time: bucketTime,
                open: bar.open,
                high: bar.high,
                low: bar.low,
                close: bar.close,
                volume: vol,
            });
        } else {
            existing.high = Math.max(existing.high, bar.high);
            existing.low = Math.min(existing.low, bar.low);
            existing.close = bar.close;
            existing.volume += vol;
        }
    }

    return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

/**
 * Computes an Exponential Moving Average aligned 1:1 with `values`.
 * Seeds the initial window using a Simple Moving Average once `period` values exist.
 */
export function computeEmaSeries(values: number[], period: number): number[] {
    const n = values.length;
    if (n === 0 || period <= 0) return [];
    if (period === 1) return [...values];

    const k = 2 / (period + 1);
    const out = new Array<number>(n);

    if (n < period) {
        let running = 0;
        for (let i = 0; i < n; i++) {
            running += values[i];
            out[i] = running / (i + 1);
        }
        return out;
    }

    let seedSum = 0;
    for (let i = 0; i < period; i++) {
        seedSum += values[i];
        out[i] = seedSum / (i + 1);
    }
    let ema = seedSum / period;
    out[period - 1] = ema;

    for (let i = period; i < n; i++) {
        ema = (values[i] - ema) * k + ema;
        out[i] = ema;
    }

    return out;
}

/**
 * Computes Wilder's Smoothed ATR aligned 1:1 with `bars`.
 */
export function computeWilderAtrSeries(bars: SatyBar[], period = 14): number[] {
    const n = bars.length;
    if (n === 0 || period <= 0) return [];

    const trs = new Array<number>(n);
    for (let i = 0; i < n; i++) {
        if (i === 0) {
            trs[i] = Math.max(0, bars[i].high - bars[i].low);
        } else {
            const prevClose = bars[i - 1].close;
            trs[i] = Math.max(
                bars[i].high - bars[i].low,
                Math.abs(bars[i].high - prevClose),
                Math.abs(bars[i].low - prevClose)
            );
        }
    }

    const atr = new Array<number>(n).fill(0);
    if (n < period) {
        let running = 0;
        for (let i = 0; i < n; i++) {
            running += trs[i];
            atr[i] = running / (i + 1);
        }
        return atr;
    }

    let sum = 0;
    for (let i = 0; i < period; i++) {
        sum += trs[i];
        atr[i] = sum / (i + 1);
    }
    let prevAtr = sum / period;
    atr[period - 1] = prevAtr;

    for (let i = period; i < n; i++) {
        prevAtr = (prevAtr * (period - 1) + trs[i]) / period;
        atr[i] = prevAtr;
    }

    return atr;
}

/**
 * Computes Saty Pivot Ribbon Pro (EMA 8 / 13 / 21 / 48 / 200) on 10m bars.
 * Requires at least 50 bars for 48-EMA stability.
 */
export function computeSatyPivotRibbon(bars10m: SatyBar[]): SatyPivotRibbonResult | null {
    if (!bars10m || bars10m.length < 50) return null;

    const sorted = [...bars10m].sort((a, b) => a.time - b.time);
    const closes = sorted.map((b) => b.close);
    const lastIdx = closes.length - 1;
    const prevIdx = lastIdx - 1;

    const ema8Arr = computeEmaSeries(closes, 8);
    const ema13Arr = computeEmaSeries(closes, 13);
    const ema21Arr = computeEmaSeries(closes, 21);
    const ema48Arr = computeEmaSeries(closes, 48);
    const ema200Arr = sorted.length >= 200 ? computeEmaSeries(closes, 200) : null;

    const ema8 = round4(ema8Arr[lastIdx]);
    const ema13 = round4(ema13Arr[lastIdx]);
    const ema21 = round4(ema21Arr[lastIdx]);
    const ema48 = round4(ema48Arr[lastIdx]);
    const ema200 = ema200Arr ? round4(ema200Arr[lastIdx]) : null;
    const prevEma8 = round4(ema8Arr[prevIdx]);
    const prevEma21 = round4(ema21Arr[prevIdx]);
    const close = round4(closes[lastIdx]);

    const fastCloud: SatyCloudState = ema8 >= ema21 ? 'BULLISH' : 'BEARISH';
    const convictionCloud: SatyCloudState = ema13 >= ema48 ? 'BULLISH' : 'BEARISH';

    let bias: SatyBiasState = 'NEUTRAL';
    if (ema8 > ema21 && ema13 > ema48 && close > ema21) {
        bias = 'BULLISH';
    } else if (ema8 < ema21 && ema13 < ema48 && close < ema21) {
        bias = 'BEARISH';
    }

    const ribbonFlippedBearish = ema8 < ema21 && close < ema21;
    const ribbonFlippedBullish = ema8 > ema21 && close > ema21;

    return {
        ema8,
        ema13,
        ema21,
        ema48,
        ema200,
        prevEma8,
        prevEma21,
        close,
        fastCloud,
        convictionCloud,
        bias,
        ribbonFlippedBearish,
        ribbonFlippedBullish,
        flippedAgainst: (direction: 'CALL' | 'PUT') =>
            direction === 'CALL' ? ribbonFlippedBearish : ribbonFlippedBullish,
    };
}

/**
 * Computes Saty Phase Oscillator (EMA 21 + 3x Wilder ATR normalized Fibonacci phase).
 */
export function computeSatyPhaseOscillator(bars10m: SatyBar[]): SatyPhaseOscillatorResult | null {
    if (!bars10m || bars10m.length < 25) return null;

    const sorted = [...bars10m].sort((a, b) => a.time - b.time);
    const closes = sorted.map((b) => b.close);
    const ema21 = computeEmaSeries(closes, 21);
    const atr14 = computeWilderAtrSeries(sorted, 14);

    const raw = closes.map((close, i) => {
        const atr = atr14[i];
        if (!atr || atr <= 0) return 0;
        return ((close - ema21[i]) / (3 * atr)) * 100;
    });

    const smoothed = computeEmaSeries(raw, 3);
    const compassSeries = computeEmaSeries(raw, 2);

    const lastIdx = smoothed.length - 1;
    const prevIdx = Math.max(0, lastIdx - 1);

    const value = round2(smoothed[lastIdx]);
    const prevValue = round2(smoothed[prevIdx]);
    const compass = round2(compassSeries[lastIdx]);

    const rising = value >= prevValue;
    const falling = value <= prevValue;

    let zone: SatyPhaseZone = 'NEUTRAL';
    if (value >= 100) zone = 'EXTREME_UP';
    else if (value >= 61.8) zone = 'DISTRIBUTION';
    else if (value >= 23.6) zone = 'MARK_UP';
    else if (value > -23.6) zone = 'NEUTRAL';
    else if (value > -61.8) zone = 'MARK_DOWN';
    else if (value > -100) zone = 'ACCUMULATION';
    else zone = 'EXTREME_DOWN';

    return {
        value,
        prevValue,
        compass,
        rising,
        falling,
        zone,
    };
}

/**
 * Computes Saty Daily ATR Levels anchored off the prior completed session's close.
 */
export function computeSatyAtrLevels(
    dailyBars: SatyBar[],
    currentPrice: number,
    todayDateStr: string = localDateString()
): SatyAtrLevelsResult | null {
    if (!dailyBars || dailyBars.length < 16 || !Number.isFinite(currentPrice) || currentPrice <= 0) {
        return null;
    }

    const sorted = [...dailyBars]
        .filter((b) => Number.isFinite(b.close) && b.close > 0)
        .sort((a, b) => a.time - b.time);

    if (sorted.length < 16) return null;

    const latestDate = localDateString(new Date(sorted[sorted.length - 1].time));
    const completedBars = latestDate === todayDateStr ? sorted.slice(0, -1) : sorted;
    if (completedBars.length < 15) return null;

    const prevClose = completedBars[completedBars.length - 1].close;
    const atrSeries = computeWilderAtrSeries(completedBars, 14);
    const dailyAtr = atrSeries[atrSeries.length - 1];

    if (!Number.isFinite(dailyAtr) || dailyAtr <= 0 || prevClose <= 0) {
        return null;
    }

    return {
        centralPivot: round4(prevClose),
        dailyAtr: round4(dailyAtr),
        callTrigger: round4(prevClose + 0.236 * dailyAtr),
        callMid: round4(prevClose + 0.618 * dailyAtr),
        callCeiling: round4(prevClose + 0.786 * dailyAtr),
        callFull: round4(prevClose + 1.0 * dailyAtr),
        callExt: round4(prevClose + 1.618 * dailyAtr),
        putTrigger: round4(prevClose - 0.236 * dailyAtr),
        putMid: round4(prevClose - 0.618 * dailyAtr),
        putFloor: round4(prevClose - 0.786 * dailyAtr),
        putFull: round4(prevClose - 1.0 * dailyAtr),
        putExt: round4(prevClose - 1.618 * dailyAtr),
        atrPosition: round2((currentPrice - prevClose) / dailyAtr),
    };
}

/**
 * Evaluates Standard Saty 10m Confluence for a CALL or PUT trade suggestion.
 */
export function evaluateSatyEntry(
    direction: 'CALL' | 'PUT',
    bars10m: SatyBar[],
    dailyBars: SatyBar[],
    currentPrice: number,
    todayDateStr: string = localDateString()
): SatyEntryEvaluation {
    const ribbon = computeSatyPivotRibbon(bars10m);
    const phase = computeSatyPhaseOscillator(bars10m);
    const atrLevels = computeSatyAtrLevels(dailyBars, currentPrice, todayDateStr);
    const rejectReasons: string[] = [];

    if (!ribbon) {
        rejectReasons.push('Insufficient 10m bars for Pivot Ribbon (<50 bars)');
    }
    if (!phase) {
        rejectReasons.push('Insufficient 10m bars for Phase Oscillator (<25 bars)');
    }
    if (!atrLevels) {
        rejectReasons.push('Insufficient daily bars for Saty ATR Levels (<16 bars)');
    }

    let ribbonPass = false;
    let phasePass = false;
    let atrPass = false;
    let initialStop: number | null = null;
    let midTarget: number | null = null;
    let fullTarget: number | null = null;

    if (direction === 'CALL') {
        if (ribbon) {
            ribbonPass = ribbon.ema8 > ribbon.ema21 && ribbon.ema13 > ribbon.ema48 && currentPrice > ribbon.ema21;
            if (!ribbonPass) {
                rejectReasons.push(
                    `10m Ribbon not bullish (EMA8 ${ribbon.ema8.toFixed(2)} vs EMA21 ${ribbon.ema21.toFixed(2)}, EMA13 ${ribbon.ema13.toFixed(2)} vs EMA48 ${ribbon.ema48.toFixed(2)}, Price $${currentPrice.toFixed(2)})`
                );
            }
        }
        if (phase) {
            phasePass = phase.value > 0 && phase.value < 61.8 && phase.rising;
            if (!phasePass) {
                if (phase.value >= 61.8) {
                    rejectReasons.push(`Phase Oscillator extended (+${phase.value.toFixed(1)} >= +61.8)`);
                } else if (phase.value <= 0) {
                    rejectReasons.push(`Phase Oscillator not positive (${phase.value.toFixed(1)})`);
                } else {
                    rejectReasons.push(`Phase Oscillator not rising (${phase.value.toFixed(1)} < ${phase.prevValue.toFixed(1)})`);
                }
            }
        }
        if (atrLevels) {
            atrPass = currentPrice >= atrLevels.callTrigger && currentPrice < atrLevels.callCeiling;
            if (!atrPass) {
                if (currentPrice < atrLevels.callTrigger) {
                    rejectReasons.push(
                        `Price $${currentPrice.toFixed(2)} below +0.236 ATR trigger $${atrLevels.callTrigger.toFixed(2)}`
                    );
                } else {
                    rejectReasons.push(
                        `Price $${currentPrice.toFixed(2)} extended past +0.786 ATR ceiling $${atrLevels.callCeiling.toFixed(2)}`
                    );
                }
            }

            const candidates = [ribbon?.ema21, atrLevels.centralPivot].filter(
                (lvl): lvl is number => typeof lvl === 'number' && Number.isFinite(lvl) && lvl < currentPrice
            );
            if (candidates.length > 0) {
                initialStop = round4(Math.max(...candidates));
            } else if (atrLevels.putTrigger < currentPrice) {
                initialStop = round4(atrLevels.putTrigger);
            } else {
                initialStop = round4(currentPrice - 0.5 * atrLevels.dailyAtr);
            }

            midTarget = atrLevels.callMid;
            fullTarget = atrLevels.callFull;
        }
    } else {
        if (ribbon) {
            ribbonPass = ribbon.ema8 < ribbon.ema21 && ribbon.ema13 < ribbon.ema48 && currentPrice < ribbon.ema21;
            if (!ribbonPass) {
                rejectReasons.push(
                    `10m Ribbon not bearish (EMA8 ${ribbon.ema8.toFixed(2)} vs EMA21 ${ribbon.ema21.toFixed(2)}, EMA13 ${ribbon.ema13.toFixed(2)} vs EMA48 ${ribbon.ema48.toFixed(2)}, Price $${currentPrice.toFixed(2)})`
                );
            }
        }
        if (phase) {
            phasePass = phase.value < 0 && phase.value > -61.8 && phase.falling;
            if (!phasePass) {
                if (phase.value <= -61.8) {
                    rejectReasons.push(`Phase Oscillator oversold (${phase.value.toFixed(1)} <= -61.8)`);
                } else if (phase.value >= 0) {
                    rejectReasons.push(`Phase Oscillator not negative (${phase.value.toFixed(1)})`);
                } else {
                    rejectReasons.push(`Phase Oscillator not falling (${phase.value.toFixed(1)} > ${phase.prevValue.toFixed(1)})`);
                }
            }
        }
        if (atrLevels) {
            atrPass = currentPrice <= atrLevels.putTrigger && currentPrice > atrLevels.putFloor;
            if (!atrPass) {
                if (currentPrice > atrLevels.putTrigger) {
                    rejectReasons.push(
                        `Price $${currentPrice.toFixed(2)} above -0.236 ATR trigger $${atrLevels.putTrigger.toFixed(2)}`
                    );
                } else {
                    rejectReasons.push(
                        `Price $${currentPrice.toFixed(2)} extended past -0.786 ATR floor $${atrLevels.putFloor.toFixed(2)}`
                    );
                }
            }

            const candidates = [ribbon?.ema21, atrLevels.centralPivot].filter(
                (lvl): lvl is number => typeof lvl === 'number' && Number.isFinite(lvl) && lvl > currentPrice
            );
            if (candidates.length > 0) {
                initialStop = round4(Math.min(...candidates));
            } else if (atrLevels.callTrigger > currentPrice) {
                initialStop = round4(atrLevels.callTrigger);
            } else {
                initialStop = round4(currentPrice + 0.5 * atrLevels.dailyAtr);
            }

            midTarget = atrLevels.putMid;
            fullTarget = atrLevels.putFull;
        }
    }

    const valid = Boolean(ribbon && phase && atrLevels && ribbonPass && phasePass && atrPass);

    return {
        valid,
        direction,
        ribbonPass,
        phasePass,
        atrPass,
        ribbon,
        phase,
        atrLevels,
        initialStop,
        midTarget,
        fullTarget,
        rejectReasons,
    };
}

/**
 * Pure lifecycle transition evaluator for an open Saty CALL/PUT paper trade.
 * Order of precedence: Expiry -> Stop/Breakeven -> Full Target -> Mid Target BE Shift -> Ribbon Flip.
 */
export function evaluateOpenTradeTransition(
    trade: SatyMonitorableTrade,
    currentPrice: number,
    ribbon: SatyPivotRibbonResult | null,
    currentOptionPrice: number | null,
    todayDateStr: string = localDateString(),
    nowIso: string = new Date().toISOString()
): SatyTransitionResult {
    const isCall = trade.direction === 'CALL';
    const highWaterUnderlying = Math.max(trade.highWaterUnderlying || trade.entryUnderlyingPrice, currentPrice);
    const lowWaterUnderlying = Math.min(
        trade.lowWaterUnderlying > 0 ? trade.lowWaterUnderlying : trade.entryUnderlyingPrice,
        currentPrice
    );
    const highWaterOption =
        currentOptionPrice !== null && currentOptionPrice > 0
            ? Math.max(trade.highWaterOption ?? 0, currentOptionPrice)
            : trade.highWaterOption ?? null;

    const calcPnl = (exitPrice: number) => {
        const underlyingPnlPct =
            trade.entryUnderlyingPrice > 0
                ? round2(
                      ((isCall ? exitPrice - trade.entryUnderlyingPrice : trade.entryUnderlyingPrice - exitPrice) /
                          trade.entryUnderlyingPrice) *
                          100
                  )
                : 0;
        const optionPnlPct =
            trade.entryOptionPrice && trade.entryOptionPrice > 0 && currentOptionPrice !== null && currentOptionPrice > 0
                ? round2(((currentOptionPrice - trade.entryOptionPrice) / trade.entryOptionPrice) * 100)
                : null;
        return { underlyingPnlPct, optionPnlPct };
    };

    // 1. Expiry date reached or passed
    if (trade.expiry && trade.expiry <= todayDateStr) {
        const pnl = calcPnl(currentPrice);
        return {
            action: 'CLOSE',
            exitReason: 'expiry_exit',
            exitUnderlyingPrice: currentPrice,
            updatedStopLoss: trade.stopLoss,
            reachedMidTarget: trade.reachedMidTarget,
            breakevenActive: trade.breakevenActive,
            highWaterUnderlying,
            lowWaterUnderlying,
            highWaterOption,
            ...pnl,
            events: [
                {
                    timestamp: nowIso,
                    type: 'EXIT',
                    message: `Closed at option expiration (${trade.expiry}) @ $${currentPrice.toFixed(2)}`,
                    underlyingPrice: currentPrice,
                    optionPrice: currentOptionPrice,
                },
            ],
        };
    }

    // 2. Hard stop or breakeven stop hit
    const stopHit = isCall ? currentPrice <= trade.stopLoss : currentPrice >= trade.stopLoss;
    if (stopHit) {
        const reason: SatyExitReason = trade.breakevenActive ? 'breakeven_stop' : 'stop_loss';
        const pnl = calcPnl(currentPrice);
        return {
            action: 'CLOSE',
            exitReason: reason,
            exitUnderlyingPrice: currentPrice,
            updatedStopLoss: trade.stopLoss,
            reachedMidTarget: trade.reachedMidTarget,
            breakevenActive: trade.breakevenActive,
            highWaterUnderlying,
            lowWaterUnderlying,
            highWaterOption,
            ...pnl,
            events: [
                {
                    timestamp: nowIso,
                    type: 'EXIT',
                    message: `${reason === 'breakeven_stop' ? 'Breakeven stop' : 'Stop loss'} hit ($${trade.stopLoss.toFixed(2)}) @ $${currentPrice.toFixed(2)}`,
                    underlyingPrice: currentPrice,
                    optionPrice: currentOptionPrice,
                },
            ],
        };
    }

    // 3. Full ATR target (+1.000 ATR / -1.000 ATR) reached
    const fullHit = isCall ? currentPrice >= trade.fullTarget : currentPrice <= trade.fullTarget;
    if (fullHit) {
        const pnl = calcPnl(currentPrice);
        return {
            action: 'CLOSE',
            exitReason: 'target_full',
            exitUnderlyingPrice: currentPrice,
            updatedStopLoss: trade.stopLoss,
            reachedMidTarget: true,
            breakevenActive: trade.breakevenActive,
            highWaterUnderlying,
            lowWaterUnderlying,
            highWaterOption,
            ...pnl,
            events: [
                {
                    timestamp: nowIso,
                    type: 'EXIT',
                    message: `Full ±1.000 ATR target reached ($${trade.fullTarget.toFixed(2)}) @ $${currentPrice.toFixed(2)}`,
                    underlyingPrice: currentPrice,
                    optionPrice: currentOptionPrice,
                },
            ],
        };
    }

    // 4. Mid ATR target (+0.618 ATR / -0.618 ATR) -> shift stop to breakeven
    let updatedStopLoss = trade.stopLoss;
    let reachedMidTarget = trade.reachedMidTarget;
    let breakevenActive = trade.breakevenActive;
    const events: SatyTradeLifecycleEvent[] = [];

    const midHit = isCall ? currentPrice >= trade.midTarget : currentPrice <= trade.midTarget;
    if (!reachedMidTarget && midHit) {
        reachedMidTarget = true;
        breakevenActive = true;
        updatedStopLoss = isCall
            ? Math.max(trade.stopLoss, trade.entryUnderlyingPrice)
            : Math.min(trade.stopLoss, trade.entryUnderlyingPrice);

        events.push(
            {
                timestamp: nowIso,
                type: 'TARGET_MID',
                message: `Mid ±0.618 ATR target hit ($${trade.midTarget.toFixed(2)}) @ $${currentPrice.toFixed(2)}`,
                underlyingPrice: currentPrice,
                optionPrice: currentOptionPrice,
            },
            {
                timestamp: nowIso,
                type: 'BREAKEVEN_SHIFT',
                message: `Stop moved to breakeven $${updatedStopLoss.toFixed(2)}`,
                underlyingPrice: currentPrice,
                optionPrice: currentOptionPrice,
            }
        );
    }

    // 5. 10m Pivot Ribbon flip against open direction
    if (ribbon && ribbon.flippedAgainst(trade.direction)) {
        const pnl = calcPnl(currentPrice);
        events.push({
            timestamp: nowIso,
            type: 'EXIT',
            message: `10m Pivot Ribbon flipped ${isCall ? 'bearish' : 'bullish'} (EMA8 $${ribbon.ema8.toFixed(2)} vs EMA21 $${ribbon.ema21.toFixed(2)}) @ $${currentPrice.toFixed(2)}`,
            underlyingPrice: currentPrice,
            optionPrice: currentOptionPrice,
        });
        return {
            action: 'CLOSE',
            exitReason: 'ribbon_flip',
            exitUnderlyingPrice: currentPrice,
            updatedStopLoss,
            reachedMidTarget,
            breakevenActive,
            highWaterUnderlying,
            lowWaterUnderlying,
            highWaterOption,
            ...pnl,
            events,
        };
    }

    const pnl = calcPnl(currentPrice);
    return {
        action: 'HOLD',
        exitUnderlyingPrice: currentPrice,
        updatedStopLoss,
        reachedMidTarget,
        breakevenActive,
        highWaterUnderlying,
        lowWaterUnderlying,
        highWaterOption,
        ...pnl,
        events,
    };
}

function round2(n: number): number {
    return Math.round(n * 100) / 100;
}

function round4(n: number): number {
    return Math.round(n * 10000) / 10000;
}
