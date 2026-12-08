import YahooFinance from 'yahoo-finance2';
import { fetchAlpacaBars } from './alpaca';
import { getFromBlob, saveToBlob, updateBlobAtomic } from './blob-storage';
import {
    RELATIVE_ALPHA_CACHE_PATH,
    RELATIVE_CONVICTION_CACHE_PATH,
    scanAlphaHunter,
    scanConviction,
} from './conviction';
import { localDateString } from './localdate';
import { fetchLivePrice } from './market-data';
import { publicClient } from './public-api';
import {
    SatyAtrLevelsResult,
    SatyBar,
    SatyExitReason,
    SatyPhaseOscillatorResult,
    SatyPivotRibbonResult,
    SatyTradeLifecycleEvent,
    aggregate5mTo10mBars,
    computeSatyPivotRibbon,
    evaluateOpenTradeTransition,
    evaluateSatyEntry,
} from './saty-indicators';
import type { OptionRecommendation } from '../types/options';
import type { ConvictionStock } from '../types/stock';

const yahooFinance = new YahooFinance();

export const RELATIVE_SATY_TRADES_PATH = 'data/saty_paper_trades.json';

const MAX_CLOSED_TRADES = 500;
const MAX_EVALUATION_LOG = 150;

export type SatyTradeSource = 'top_picks' | 'alpha_hunter' | 'both';

export interface SatyIndicatorSnapshot {
    ema8: number;
    ema13: number;
    ema21: number;
    ema48: number;
    ema200: number | null;
    fastCloud: 'BULLISH' | 'BEARISH';
    convictionCloud: 'BULLISH' | 'BEARISH';
    ribbonBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    phaseValue: number;
    phaseCompass: number;
    phaseZone: SatyPhaseOscillatorResult['zone'];
    dailyAtr: number;
    centralPivot: number;
    atrPosition: number;
}

export interface SatyPaperTrade {
    id: string;
    symbol: string;
    direction: 'CALL' | 'PUT';
    source: SatyTradeSource;
    convictionScore: number;
    discoverySource: string | null;
    contractSymbol?: string;
    strike: number;
    expiry: string;
    entryTime: string;
    entryDate: string;
    entryUnderlyingPrice: number;
    entryOptionPrice: number | null;
    currentUnderlyingPrice: number;
    currentOptionPrice: number | null;
    stopLoss: number;
    initialStopLoss: number;
    midTarget: number;
    fullTarget: number;
    reachedMidTarget: boolean;
    breakevenActive: boolean;
    highWaterUnderlying: number;
    lowWaterUnderlying: number;
    highWaterOption: number | null;
    underlyingPnlPct: number;
    optionPnlPct: number | null;
    status: 'OPEN' | 'CLOSED';
    exitTime?: string;
    exitDate?: string;
    exitUnderlyingPrice?: number;
    exitOptionPrice?: number | null;
    exitReason?: SatyExitReason;
    entrySaty: SatyIndicatorSnapshot;
    latestSaty?: SatyIndicatorSnapshot;
    lifecycleEvents: SatyTradeLifecycleEvent[];
    lastCheckedAt: string;
}

export interface SatyEvaluationLog {
    timestamp: string;
    symbol: string;
    direction: 'CALL' | 'PUT';
    source: SatyTradeSource;
    convictionScore: number;
    status: 'ENTERED' | 'REJECTED' | 'ALREADY_OPEN';
    ribbonPass: boolean;
    phasePass: boolean;
    atrPass: boolean;
    underlyingPrice: number;
    optionPrice: number | null;
    ema8?: number;
    ema21?: number;
    phaseValue?: number;
    atrPosition?: number;
    rejectReasons: string[];
}

export interface SatyPaperStats {
    openCount: number;
    closedCount: number;
    wins: number;
    losses: number;
    winRatePct: number;
    avgOptionReturnPct: number;
    avgUnderlyingReturnPct: number;
    callStats: { count: number; wins: number; winRatePct: number; avgOptionReturnPct: number };
    putStats: { count: number; wins: number; winRatePct: number; avgOptionReturnPct: number };
}

export interface SatyPaperState {
    version: number;
    openTrades: SatyPaperTrade[];
    closedTrades: SatyPaperTrade[];
    evaluationLog: SatyEvaluationLog[];
    stats: SatyPaperStats;
    lastSyncAt: string | null;
    lastMonitorAt: string | null;
}

export interface PutCallSuggestion {
    symbol: string;
    direction: 'CALL' | 'PUT';
    source: SatyTradeSource;
    convictionScore: number;
    discoverySource: string | null;
    stockPrice: number;
    suggestedOption: OptionRecommendation;
}

export interface SatyMonitorAction {
    symbol: string;
    direction: 'CALL' | 'PUT';
    reason: SatyExitReason;
    underlyingPrice: number;
    optionPrice: number | null;
    optionPnlPct: number | null;
    underlyingPnlPct: number;
}

function emptyStats(): SatyPaperStats {
    return {
        openCount: 0,
        closedCount: 0,
        wins: 0,
        losses: 0,
        winRatePct: 0,
        avgOptionReturnPct: 0,
        avgUnderlyingReturnPct: 0,
        callStats: { count: 0, wins: 0, winRatePct: 0, avgOptionReturnPct: 0 },
        putStats: { count: 0, wins: 0, winRatePct: 0, avgOptionReturnPct: 0 },
    };
}

export function createInitialSatyPaperState(): SatyPaperState {
    return {
        version: 2,
        openTrades: [],
        closedTrades: [],
        evaluationLog: [],
        stats: emptyStats(),
        lastSyncAt: null,
        lastMonitorAt: null,
    };
}

function isTradeWin(t: SatyPaperTrade): boolean {
    if (t.optionPnlPct !== null && Number.isFinite(t.optionPnlPct)) {
        return t.optionPnlPct > 0;
    }
    return t.underlyingPnlPct > 0;
}

function summarizeDirectionStats(trades: SatyPaperTrade[]) {
    const count = trades.length;
    if (count === 0) return { count: 0, wins: 0, winRatePct: 0, avgOptionReturnPct: 0 };
    const wins = trades.filter(isTradeWin).length;
    const withOpt = trades.filter((t) => t.optionPnlPct !== null && Number.isFinite(t.optionPnlPct));
    const avgOptionReturnPct =
        withOpt.length > 0
            ? round2(withOpt.reduce((sum, t) => sum + (t.optionPnlPct || 0), 0) / withOpt.length)
            : round2(trades.reduce((sum, t) => sum + t.underlyingPnlPct, 0) / count);
    return {
        count,
        wins,
        winRatePct: round1((wins / count) * 100),
        avgOptionReturnPct,
    };
}

export function computeSatyPaperStats(
    openTrades: SatyPaperTrade[],
    closedTrades: SatyPaperTrade[]
): SatyPaperStats {
    const closedCount = closedTrades.length;
    const wins = closedTrades.filter(isTradeWin).length;
    const losses = closedCount - wins;
    const withOpt = closedTrades.filter((t) => t.optionPnlPct !== null && Number.isFinite(t.optionPnlPct));
    const avgOptionReturnPct =
        withOpt.length > 0
            ? round2(withOpt.reduce((sum, t) => sum + (t.optionPnlPct || 0), 0) / withOpt.length)
            : 0;
    const avgUnderlyingReturnPct =
        closedCount > 0
            ? round2(closedTrades.reduce((sum, t) => sum + t.underlyingPnlPct, 0) / closedCount)
            : 0;

    return {
        openCount: openTrades.length,
        closedCount,
        wins,
        losses,
        winRatePct: closedCount > 0 ? round1((wins / closedCount) * 100) : 0,
        avgOptionReturnPct,
        avgUnderlyingReturnPct,
        callStats: summarizeDirectionStats(closedTrades.filter((t) => t.direction === 'CALL')),
        putStats: summarizeDirectionStats(closedTrades.filter((t) => t.direction === 'PUT')),
    };
}

function isLegacyOrInvalidState(raw: unknown): boolean {
    if (!raw || typeof raw !== 'object') return true;
    const obj = raw as Record<string, unknown>;
    return !Array.isArray(obj.openTrades) || !Array.isArray(obj.closedTrades);
}

export async function loadSatyPaperState(): Promise<SatyPaperState> {
    const raw = await getFromBlob<unknown>(RELATIVE_SATY_TRADES_PATH, createInitialSatyPaperState());
    if (isLegacyOrInvalidState(raw)) {
        return createInitialSatyPaperState();
    }
    const state = raw as SatyPaperState;
    return {
        version: state.version || 2,
        openTrades: Array.isArray(state.openTrades) ? state.openTrades : [],
        closedTrades: Array.isArray(state.closedTrades) ? state.closedTrades : [],
        evaluationLog: Array.isArray(state.evaluationLog) ? state.evaluationLog : [],
        stats: computeSatyPaperStats(state.openTrades || [], state.closedTrades || []),
        lastSyncAt: state.lastSyncAt ?? null,
        lastMonitorAt: state.lastMonitorAt ?? null,
    };
}

function buildSnapshot(
    ribbon: SatyPivotRibbonResult,
    phase: SatyPhaseOscillatorResult,
    atrLevels: SatyAtrLevelsResult
): SatyIndicatorSnapshot {
    return {
        ema8: ribbon.ema8,
        ema13: ribbon.ema13,
        ema21: ribbon.ema21,
        ema48: ribbon.ema48,
        ema200: ribbon.ema200,
        fastCloud: ribbon.fastCloud,
        convictionCloud: ribbon.convictionCloud,
        ribbonBias: ribbon.bias,
        phaseValue: phase.value,
        phaseCompass: phase.compass,
        phaseZone: phase.zone,
        dailyAtr: atrLevels.dailyAtr,
        centralPivot: atrLevels.centralPivot,
        atrPosition: atrLevels.atrPosition,
    };
}

interface YahooChartBar {
    date: Date | string;
    open?: number | null;
    high?: number | null;
    low?: number | null;
    close?: number | null;
    volume?: number | null;
}

function mapYahooChartBars(quotes: YahooChartBar[]): SatyBar[] {
    const bars: SatyBar[] = [];
    for (const q of quotes) {
        if (!q.date || typeof q.close !== 'number' || !Number.isFinite(q.close) || q.close <= 0) {
            continue;
        }
        const time = new Date(q.date).getTime();
        if (!Number.isFinite(time)) continue;
        bars.push({
            time,
            open: typeof q.open === 'number' && q.open > 0 ? q.open : q.close,
            high: typeof q.high === 'number' && q.high > 0 ? q.high : q.close,
            low: typeof q.low === 'number' && q.low > 0 ? q.low : q.close,
            close: q.close,
            volume: typeof q.volume === 'number' && q.volume > 0 ? q.volume : 0,
        });
    }
    return bars.sort((a, b) => a.time - b.time);
}

/**
 * Fetches Daily bars (Yahoo primary, Alpaca fallback) and 10m bars (Alpaca 10Min primary if fresh & >=55 bars,
 * otherwise Yahoo 5m bars aggregated cleanly into 10m OHLCV candles).
 */
export async function fetchSatyMarketBars(symbol: string): Promise<{
    dailyBars: SatyBar[];
    bars10m: SatyBar[];
    source10m: 'alpaca' | 'yahoo_5m_agg' | 'none';
}> {
    let dailyBars: SatyBar[] = [];
    try {
        const chart = (await yahooFinance.chart(symbol, {
            period1: new Date(Date.now() - 65 * 24 * 60 * 60 * 1000),
            interval: '1d',
        })) as { quotes?: YahooChartBar[] } | null;
        if (chart?.quotes?.length) {
            dailyBars = mapYahooChartBars(chart.quotes);
        }
    } catch (e) {
        console.warn(`[SatyBars] Yahoo daily chart failed for ${symbol}:`, e instanceof Error ? e.message : e);
    }

    if (dailyBars.length < 16) {
        try {
            const alpacaDaily = await fetchAlpacaBars(symbol, '1Day', 45);
            if (alpacaDaily.length >= 16) {
                dailyBars = alpacaDaily
                    .map((b) => ({
                        time: new Date(b.t).getTime(),
                        open: b.o,
                        high: b.h,
                        low: b.l,
                        close: b.c,
                        volume: b.v,
                    }))
                    .sort((a, b) => a.time - b.time);
            }
        } catch (e) {
            console.warn(`[SatyBars] Alpaca daily fallback failed for ${symbol}:`, e instanceof Error ? e.message : e);
        }
    }

    let bars10m: SatyBar[] = [];
    let source10m: 'alpaca' | 'yahoo_5m_agg' | 'none' = 'none';

    try {
        const alpaca10m = await fetchAlpacaBars(symbol, '10Min', 120);
        if (alpaca10m.length >= 55) {
            const mapped = alpaca10m
                .map((b) => ({
                    time: new Date(b.t).getTime(),
                    open: b.o,
                    high: b.h,
                    low: b.l,
                    close: b.c,
                    volume: b.v,
                }))
                .filter((b) => Number.isFinite(b.time) && b.close > 0)
                .sort((a, b) => a.time - b.time);

            const latestDailyMs = dailyBars.length > 0 ? dailyBars[dailyBars.length - 1].time : Date.now();
            const latest10mMs = mapped.length > 0 ? mapped[mapped.length - 1].time : 0;
            const maxLagMs = 4 * 24 * 60 * 60 * 1000;

            if (mapped.length >= 55 && latestDailyMs - latest10mMs <= maxLagMs) {
                bars10m = mapped;
                source10m = 'alpaca';
            }
        }
    } catch (e) {
        console.warn(`[SatyBars] Alpaca 10Min failed for ${symbol}:`, e instanceof Error ? e.message : e);
    }

    if (bars10m.length < 55) {
        try {
            const chart5m = (await yahooFinance.chart(symbol, {
                period1: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
                interval: '5m',
            })) as { quotes?: YahooChartBar[] } | null;
            if (chart5m?.quotes?.length) {
                const raw5m = mapYahooChartBars(chart5m.quotes);
                const aggregated = aggregate5mTo10mBars(raw5m);
                if (aggregated.length > bars10m.length) {
                    bars10m = aggregated;
                    source10m = 'yahoo_5m_agg';
                }
            }
        } catch (e) {
            console.warn(`[SatyBars] Yahoo 5m fallback failed for ${symbol}:`, e instanceof Error ? e.message : e);
        }
    }

    return { dailyBars, bars10m, source10m };
}

/**
 * Collects unique CALL & PUT trade suggestions from Top Picks & Alpha Hunter caches.
 */
export async function collectPutCallSuggestions(): Promise<PutCallSuggestion[]> {
    const [convCache, alphaCache] = await Promise.all([
        getFromBlob<{ data?: ConvictionStock[] } | null>(RELATIVE_CONVICTION_CACHE_PATH, null),
        getFromBlob<{ data?: ConvictionStock[] } | null>(RELATIVE_ALPHA_CACHE_PATH, null),
    ]);

    let topPicks = convCache?.data ?? [];
    let alphaHunter = alphaCache?.data ?? [];

    if (topPicks.length === 0 && alphaHunter.length === 0) {
        const [scannedConv, scannedAlpha] = await Promise.all([
            scanConviction(false).catch(() => []),
            scanAlphaHunter(false).catch(() => []),
        ]);
        topPicks = scannedConv;
        alphaHunter = scannedAlpha;
    }

    const deduped = new Map<string, PutCallSuggestion>();

    const ingest = (items: ConvictionStock[], src: 'top_picks' | 'alpha_hunter') => {
        for (const stock of items) {
            const opt = stock.suggestedOption;
            if (!stock.symbol || !opt || (opt.type !== 'CALL' && opt.type !== 'PUT')) {
                continue;
            }
            const symbol = stock.symbol.toUpperCase();
            const direction = opt.type;
            const key = `${symbol}:${direction}`;
            const existing = deduped.get(key);

            if (!existing) {
                deduped.set(key, {
                    symbol,
                    direction,
                    source: src,
                    convictionScore: stock.score || 0,
                    discoverySource: stock.discoverySource ?? null,
                    stockPrice: stock.price || 0,
                    suggestedOption: opt,
                });
            } else {
                const combinedSource: SatyTradeSource = existing.source === src ? src : 'both';
                const preferNew = (stock.score || 0) > existing.convictionScore;
                deduped.set(key, {
                    symbol,
                    direction,
                    source: combinedSource,
                    convictionScore: Math.max(existing.convictionScore, stock.score || 0),
                    discoverySource: existing.discoverySource ?? stock.discoverySource ?? null,
                    stockPrice: stock.price || existing.stockPrice,
                    suggestedOption: preferNew ? opt : existing.suggestedOption,
                });
            }
        }
    };

    ingest(topPicks, 'top_picks');
    ingest(alphaHunter, 'alpha_hunter');

    return Array.from(deduped.values()).sort((a, b) => b.convictionScore - a.convictionScore);
}

async function resolveCurrentUnderlyingPrice(symbol: string, fallbackPrice: number): Promise<number> {
    try {
        const live = await fetchLivePrice(symbol);
        if (live?.price && live.price > 0) return live.price;
    } catch {
        // Fallback below
    }
    return fallbackPrice;
}

/**
 * Evaluates all open Saty paper trades against current underlying price, 10m Pivot Ribbon,
 * Saty ATR targets/stops, expiration dates, and live Public.com option contract marks.
 */
export async function monitorOpenSatyTrades(
    options: { execute?: boolean } = {}
): Promise<{
    state: SatyPaperState;
    closedCount: number;
    updatedCount: number;
    actions: SatyMonitorAction[];
}> {
    const execute = options.execute ?? true;
    const initialState = await loadSatyPaperState();
    const nowIso = new Date().toISOString();
    const todayDate = localDateString();

    if (initialState.openTrades.length === 0) {
        const updated = await updateBlobAtomic<SatyPaperState>(
            RELATIVE_SATY_TRADES_PATH,
            createInitialSatyPaperState(),
            (curr) => {
                const base = isLegacyOrInvalidState(curr) ? createInitialSatyPaperState() : curr;
                return {
                    ...base,
                    lastMonitorAt: nowIso,
                    stats: computeSatyPaperStats(base.openTrades, base.closedTrades),
                };
            }
        );
        return { state: updated, closedCount: 0, updatedCount: 0, actions: [] };
    }

    // Fetch market data for all currently open symbols outside the storage lock
    const evaluatedById = new Map<
        string,
        {
            tradePatch: Partial<SatyPaperTrade>;
            closeTrade: boolean;
            action?: SatyMonitorAction;
        }
    >();

    await Promise.all(
        initialState.openTrades.map(async (trade) => {
            try {
                const [{ dailyBars, bars10m }, liveOpt] = await Promise.all([
                    fetchSatyMarketBars(trade.symbol),
                    publicClient.getOptionQuote({
                        osiSymbol: trade.contractSymbol,
                        underlying: trade.symbol,
                        expiry: trade.expiry,
                        strike: trade.strike,
                        type: trade.direction,
                    }),
                ]);

                const fallbackBarClose =
                    bars10m.length > 0
                        ? bars10m[bars10m.length - 1].close
                        : dailyBars.length > 0
                          ? dailyBars[dailyBars.length - 1].close
                          : trade.currentUnderlyingPrice;

                const underlyingPrice = await resolveCurrentUnderlyingPrice(trade.symbol, fallbackBarClose);
                const optionPrice = liveOpt.price ?? trade.currentOptionPrice;
                const ribbon = computeSatyPivotRibbon(bars10m);

                if (!execute) {
                    const isCall = trade.direction === 'CALL';
                    const underlyingPnlPct =
                        trade.entryUnderlyingPrice > 0
                            ? round2(
                                  ((isCall
                                      ? underlyingPrice - trade.entryUnderlyingPrice
                                      : trade.entryUnderlyingPrice - underlyingPrice) /
                                      trade.entryUnderlyingPrice) *
                                      100
                              )
                            : trade.underlyingPnlPct;
                    const optionPnlPct =
                        trade.entryOptionPrice &&
                        trade.entryOptionPrice > 0 &&
                        optionPrice !== null &&
                        optionPrice > 0
                            ? round2(((optionPrice - trade.entryOptionPrice) / trade.entryOptionPrice) * 100)
                            : trade.optionPnlPct;

                    evaluatedById.set(trade.id, {
                        closeTrade: false,
                        tradePatch: {
                            currentUnderlyingPrice: underlyingPrice,
                            currentOptionPrice: optionPrice,
                            underlyingPnlPct,
                            optionPnlPct,
                            lastCheckedAt: nowIso,
                        },
                    });
                    return;
                }

                const transition = evaluateOpenTradeTransition(
                    trade,
                    underlyingPrice,
                    ribbon,
                    optionPrice,
                    todayDate,
                    nowIso
                );

                const latestSaty: SatyIndicatorSnapshot | undefined = ribbon
                    ? {
                          ...trade.entrySaty,
                          ema8: ribbon.ema8,
                          ema13: ribbon.ema13,
                          ema21: ribbon.ema21,
                          ema48: ribbon.ema48,
                          ema200: ribbon.ema200,
                          fastCloud: ribbon.fastCloud,
                          convictionCloud: ribbon.convictionCloud,
                          ribbonBias: ribbon.bias,
                          atrPosition:
                              trade.entrySaty.dailyAtr > 0
                                  ? round2((underlyingPrice - trade.entrySaty.centralPivot) / trade.entrySaty.dailyAtr)
                                  : trade.entrySaty.atrPosition,
                      }
                    : trade.latestSaty;

                if (transition.action === 'CLOSE' && transition.exitReason) {
                    evaluatedById.set(trade.id, {
                        closeTrade: true,
                        tradePatch: {
                            currentUnderlyingPrice: transition.exitUnderlyingPrice,
                            currentOptionPrice: optionPrice,
                            stopLoss: transition.updatedStopLoss,
                            reachedMidTarget: transition.reachedMidTarget,
                            breakevenActive: transition.breakevenActive,
                            highWaterUnderlying: transition.highWaterUnderlying,
                            lowWaterUnderlying: transition.lowWaterUnderlying,
                            highWaterOption: transition.highWaterOption,
                            underlyingPnlPct: transition.underlyingPnlPct,
                            optionPnlPct: transition.optionPnlPct,
                            status: 'CLOSED',
                            exitTime: nowIso,
                            exitDate: todayDate,
                            exitUnderlyingPrice: transition.exitUnderlyingPrice,
                            exitOptionPrice: optionPrice,
                            exitReason: transition.exitReason,
                            latestSaty,
                            lifecycleEvents: [...trade.lifecycleEvents, ...transition.events],
                            lastCheckedAt: nowIso,
                        },
                        action: {
                            symbol: trade.symbol,
                            direction: trade.direction,
                            reason: transition.exitReason,
                            underlyingPrice: transition.exitUnderlyingPrice,
                            optionPrice,
                            optionPnlPct: transition.optionPnlPct,
                            underlyingPnlPct: transition.underlyingPnlPct,
                        },
                    });
                } else {
                    evaluatedById.set(trade.id, {
                        closeTrade: false,
                        tradePatch: {
                            currentUnderlyingPrice: transition.exitUnderlyingPrice,
                            currentOptionPrice: optionPrice,
                            stopLoss: transition.updatedStopLoss,
                            reachedMidTarget: transition.reachedMidTarget,
                            breakevenActive: transition.breakevenActive,
                            highWaterUnderlying: transition.highWaterUnderlying,
                            lowWaterUnderlying: transition.lowWaterUnderlying,
                            highWaterOption: transition.highWaterOption,
                            underlyingPnlPct: transition.underlyingPnlPct,
                            optionPnlPct: transition.optionPnlPct,
                            latestSaty,
                            lifecycleEvents: [...trade.lifecycleEvents, ...transition.events],
                            lastCheckedAt: nowIso,
                        },
                    });
                }
            } catch (e) {
                console.warn(`[SatyPaper] Monitor failed for ${trade.symbol}:`, e instanceof Error ? e.message : e);
            }
        })
    );

    const actions: SatyMonitorAction[] = [];
    let closedCount = 0;
    let updatedCount = 0;

    const savedState = await updateBlobAtomic<SatyPaperState>(
        RELATIVE_SATY_TRADES_PATH,
        createInitialSatyPaperState(),
        (curr) => {
            const base = isLegacyOrInvalidState(curr) ? createInitialSatyPaperState() : curr;
            const remainingOpen: SatyPaperTrade[] = [];
            const newlyClosed: SatyPaperTrade[] = [];

            for (const t of base.openTrades) {
                const outcome = evaluatedById.get(t.id);
                if (!outcome) {
                    remainingOpen.push(t);
                    continue;
                }
                const merged: SatyPaperTrade = { ...t, ...outcome.tradePatch };
                updatedCount++;
                if (outcome.closeTrade) {
                    newlyClosed.push(merged);
                    closedCount++;
                    if (outcome.action) actions.push(outcome.action);
                } else {
                    remainingOpen.push(merged);
                }
            }

            const closedTrades = [...newlyClosed, ...base.closedTrades].slice(0, MAX_CLOSED_TRADES);
            return {
                ...base,
                openTrades: remainingOpen,
                closedTrades,
                stats: computeSatyPaperStats(remainingOpen, closedTrades),
                lastMonitorAt: nowIso,
            };
        }
    );

    return { state: savedState, closedCount, updatedCount, actions };
}

/**
 * Scans Top Picks & Alpha Hunter CALL/PUT suggestions, validates each through the Saty 10m
 * Pivot Ribbon Pro + Phase Oscillator + Daily ATR Levels confluence filter, and logs new trades.
 */
export async function scanAndLogSatyEntries(): Promise<{
    state: SatyPaperState;
    enteredCount: number;
    rejectedCount: number;
    evaluatedCount: number;
}> {
    const [suggestions, preState] = await Promise.all([collectPutCallSuggestions(), loadSatyPaperState()]);
    const nowIso = new Date().toISOString();
    const todayDate = localDateString();

    const openKeySet = new Set(preState.openTrades.map((t) => `${t.symbol}:${t.direction}`));

    const newTrades: SatyPaperTrade[] = [];
    const newLogs: SatyEvaluationLog[] = [];
    let rejectedCount = 0;

    for (const sug of suggestions) {
        const key = `${sug.symbol}:${sug.direction}`;

        if (openKeySet.has(key)) {
            newLogs.push({
                timestamp: nowIso,
                symbol: sug.symbol,
                direction: sug.direction,
                source: sug.source,
                convictionScore: sug.convictionScore,
                status: 'ALREADY_OPEN',
                ribbonPass: true,
                phasePass: true,
                atrPass: true,
                underlyingPrice: sug.stockPrice,
                optionPrice: sug.suggestedOption.contractPrice ?? null,
                rejectReasons: [`Already tracking open ${sug.direction} position on ${sug.symbol}`],
            });
            continue;
        }

        try {
            const [{ dailyBars, bars10m }, liveOpt] = await Promise.all([
                fetchSatyMarketBars(sug.symbol),
                publicClient.getOptionQuote({
                    osiSymbol: sug.suggestedOption.symbol,
                    underlying: sug.symbol,
                    expiry: sug.suggestedOption.expiry,
                    strike: sug.suggestedOption.strike,
                    type: sug.direction,
                }),
            ]);

            const fallbackPrice =
                bars10m.length > 0
                    ? bars10m[bars10m.length - 1].close
                    : sug.stockPrice || (dailyBars.length > 0 ? dailyBars[dailyBars.length - 1].close : 0);

            const underlyingPrice = await resolveCurrentUnderlyingPrice(sug.symbol, fallbackPrice);
            const optionPrice =
                liveOpt.price ??
                (typeof sug.suggestedOption.contractPrice === 'number' && sug.suggestedOption.contractPrice > 0
                    ? sug.suggestedOption.contractPrice
                    : null);

            const evalResult = evaluateSatyEntry(sug.direction, bars10m, dailyBars, underlyingPrice, todayDate);

            if (
                evalResult.valid &&
                evalResult.ribbon &&
                evalResult.phase &&
                evalResult.atrLevels &&
                evalResult.initialStop !== null &&
                evalResult.midTarget !== null &&
                evalResult.fullTarget !== null
            ) {
                const entrySaty = buildSnapshot(evalResult.ribbon, evalResult.phase, evalResult.atrLevels);
                const tradeId = `${sug.symbol}-${sug.direction}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

                const trade: SatyPaperTrade = {
                    id: tradeId,
                    symbol: sug.symbol,
                    direction: sug.direction,
                    source: sug.source,
                    convictionScore: sug.convictionScore,
                    discoverySource: sug.discoverySource,
                    contractSymbol: sug.suggestedOption.symbol,
                    strike: sug.suggestedOption.strike,
                    expiry: sug.suggestedOption.expiry,
                    entryTime: nowIso,
                    entryDate: todayDate,
                    entryUnderlyingPrice: underlyingPrice,
                    entryOptionPrice: optionPrice,
                    currentUnderlyingPrice: underlyingPrice,
                    currentOptionPrice: optionPrice,
                    stopLoss: evalResult.initialStop,
                    initialStopLoss: evalResult.initialStop,
                    midTarget: evalResult.midTarget,
                    fullTarget: evalResult.fullTarget,
                    reachedMidTarget: false,
                    breakevenActive: false,
                    highWaterUnderlying: underlyingPrice,
                    lowWaterUnderlying: underlyingPrice,
                    highWaterOption: optionPrice,
                    underlyingPnlPct: 0,
                    optionPnlPct: optionPrice !== null ? 0 : null,
                    status: 'OPEN',
                    entrySaty,
                    latestSaty: entrySaty,
                    lifecycleEvents: [
                        {
                            timestamp: nowIso,
                            type: 'ENTRY',
                            message: `Entered ${sug.direction} $${sug.suggestedOption.strike} (${sug.suggestedOption.expiry}) via Saty 10m confluence @ $${underlyingPrice.toFixed(2)}${optionPrice ? ` (Opt $${optionPrice.toFixed(2)})` : ''}`,
                            underlyingPrice,
                            optionPrice,
                        },
                    ],
                    lastCheckedAt: nowIso,
                };

                newTrades.push(trade);
                openKeySet.add(key);

                newLogs.push({
                    timestamp: nowIso,
                    symbol: sug.symbol,
                    direction: sug.direction,
                    source: sug.source,
                    convictionScore: sug.convictionScore,
                    status: 'ENTERED',
                    ribbonPass: true,
                    phasePass: true,
                    atrPass: true,
                    underlyingPrice,
                    optionPrice,
                    ema8: evalResult.ribbon.ema8,
                    ema21: evalResult.ribbon.ema21,
                    phaseValue: evalResult.phase.value,
                    atrPosition: evalResult.atrLevels.atrPosition,
                    rejectReasons: [],
                });
            } else {
                rejectedCount++;
                newLogs.push({
                    timestamp: nowIso,
                    symbol: sug.symbol,
                    direction: sug.direction,
                    source: sug.source,
                    convictionScore: sug.convictionScore,
                    status: 'REJECTED',
                    ribbonPass: evalResult.ribbonPass,
                    phasePass: evalResult.phasePass,
                    atrPass: evalResult.atrPass,
                    underlyingPrice,
                    optionPrice,
                    ema8: evalResult.ribbon?.ema8,
                    ema21: evalResult.ribbon?.ema21,
                    phaseValue: evalResult.phase?.value,
                    atrPosition: evalResult.atrLevels?.atrPosition,
                    rejectReasons: evalResult.rejectReasons,
                });
            }
        } catch (e) {
            rejectedCount++;
            newLogs.push({
                timestamp: nowIso,
                symbol: sug.symbol,
                direction: sug.direction,
                source: sug.source,
                convictionScore: sug.convictionScore,
                status: 'REJECTED',
                ribbonPass: false,
                phasePass: false,
                atrPass: false,
                underlyingPrice: sug.stockPrice,
                optionPrice: sug.suggestedOption.contractPrice ?? null,
                rejectReasons: [`Evaluation error: ${e instanceof Error ? e.message : 'unknown error'}`],
            });
        }
    }

    let enteredCount = 0;

    const savedState = await updateBlobAtomic<SatyPaperState>(
        RELATIVE_SATY_TRADES_PATH,
        createInitialSatyPaperState(),
        (curr) => {
            const base = isLegacyOrInvalidState(curr) ? createInitialSatyPaperState() : curr;
            const existingOpenKeys = new Set(base.openTrades.map((t) => `${t.symbol}:${t.direction}`));
            const dedupedNew = newTrades.filter((t) => !existingOpenKeys.has(`${t.symbol}:${t.direction}`));
            enteredCount = dedupedNew.length;

            const openTrades = [...dedupedNew, ...base.openTrades];
            const evaluationLog = [...newLogs, ...base.evaluationLog].slice(0, MAX_EVALUATION_LOG);

            return {
                ...base,
                openTrades,
                evaluationLog,
                stats: computeSatyPaperStats(openTrades, base.closedTrades),
                lastSyncAt: nowIso,
            };
        }
    );

    return {
        state: savedState,
        enteredCount,
        rejectedCount,
        evaluatedCount: suggestions.length,
    };
}

/**
 * Full sync cycle: monitors open trades for Saty exits first, then evaluates new Top Picks & Alpha Hunter
 * CALL/PUT suggestions for valid Saty 10m confluence entries.
 */
export async function runSatyPaperSync(): Promise<{
    state: SatyPaperState;
    enteredCount: number;
    rejectedCount: number;
    closedCount: number;
    summary: string;
}> {
    const mon = await monitorOpenSatyTrades({ execute: true });
    const scan = await scanAndLogSatyEntries();
    const summary = `Saty 10m Sync: closed ${mon.closedCount} trade(s), entered ${scan.enteredCount} new trade(s), rejected ${scan.rejectedCount} of ${scan.evaluatedCount} suggestion(s). Open: ${scan.state.openTrades.length}.`;
    return {
        state: scan.state,
        enteredCount: scan.enteredCount,
        rejectedCount: scan.rejectedCount,
        closedCount: mon.closedCount,
        summary,
    };
}

export async function closeSatyTradeManually(tradeId: string): Promise<{
    state: SatyPaperState;
    closedTrade: SatyPaperTrade | null;
}> {
    const initialState = await loadSatyPaperState();
    const target = initialState.openTrades.find((t) => t.id === tradeId);
    if (!target) {
        return { state: initialState, closedTrade: null };
    }

    const [underlyingPrice, liveOpt] = await Promise.all([
        resolveCurrentUnderlyingPrice(target.symbol, target.currentUnderlyingPrice),
        publicClient.getOptionQuote({
            osiSymbol: target.contractSymbol,
            underlying: target.symbol,
            expiry: target.expiry,
            strike: target.strike,
            type: target.direction,
        }),
    ]);

    const optionPrice = liveOpt.price ?? target.currentOptionPrice;
    const nowIso = new Date().toISOString();
    const todayDate = localDateString();
    const isCall = target.direction === 'CALL';

    const underlyingPnlPct =
        target.entryUnderlyingPrice > 0
            ? round2(
                  ((isCall
                      ? underlyingPrice - target.entryUnderlyingPrice
                      : target.entryUnderlyingPrice - underlyingPrice) /
                      target.entryUnderlyingPrice) *
                      100
              )
            : 0;
    const optionPnlPct =
        target.entryOptionPrice && target.entryOptionPrice > 0 && optionPrice !== null && optionPrice > 0
            ? round2(((optionPrice - target.entryOptionPrice) / target.entryOptionPrice) * 100)
            : target.optionPnlPct;

    let closedTrade: SatyPaperTrade | null = null;

    const savedState = await updateBlobAtomic<SatyPaperState>(
        RELATIVE_SATY_TRADES_PATH,
        createInitialSatyPaperState(),
        (curr) => {
            const base = isLegacyOrInvalidState(curr) ? createInitialSatyPaperState() : curr;
            const found = base.openTrades.find((t) => t.id === tradeId);
            if (!found) return base;

            const event: SatyTradeLifecycleEvent = {
                timestamp: nowIso,
                type: 'EXIT',
                message: `Manually closed @ $${underlyingPrice.toFixed(2)}${optionPrice ? ` (Opt $${optionPrice.toFixed(2)})` : ''}`,
                underlyingPrice,
                optionPrice,
            };

            closedTrade = {
                ...found,
                currentUnderlyingPrice: underlyingPrice,
                currentOptionPrice: optionPrice,
                underlyingPnlPct,
                optionPnlPct,
                status: 'CLOSED',
                exitTime: nowIso,
                exitDate: todayDate,
                exitUnderlyingPrice: underlyingPrice,
                exitOptionPrice: optionPrice,
                exitReason: 'manual',
                lifecycleEvents: [...found.lifecycleEvents, event],
                lastCheckedAt: nowIso,
            };

            const openTrades = base.openTrades.filter((t) => t.id !== tradeId);
            const closedTrades = [closedTrade, ...base.closedTrades].slice(0, MAX_CLOSED_TRADES);

            return {
                ...base,
                openTrades,
                closedTrades,
                stats: computeSatyPaperStats(openTrades, closedTrades),
                lastMonitorAt: nowIso,
            };
        }
    );

    return { state: savedState, closedTrade };
}

export async function resetSatyPaperState(): Promise<SatyPaperState> {
    const fresh = createInitialSatyPaperState();
    await saveToBlob(RELATIVE_SATY_TRADES_PATH, fresh);
    return fresh;
}

function round1(n: number): number {
    return Math.round(n * 10) / 10;
}

function round2(n: number): number {
    return Math.round(n * 100) / 100;
}
