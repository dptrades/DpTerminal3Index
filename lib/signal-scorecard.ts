import YahooFinance from 'yahoo-finance2';
import { fetchAlpacaBars } from './alpaca';
import { getFromBlob, updateBlobAtomic } from './blob-storage';
import { RELATIVE_ALPHA_CACHE_PATH, RELATIVE_CONVICTION_CACHE_PATH } from './conviction';
import { localDateString } from './localdate';
import type { ConvictionStock } from '../types/stock';

const yahooFinance = new YahooFinance();

export const RELATIVE_SCORECARD_PATH = 'data/signal_scorecard.json';
const MAX_SCORECARD_ENTRIES = 2000;

export interface HorizonOutcome {
    exitDate: string;
    exitPrice: number;
    rawReturnPct: number;
    directionalReturnPct: number;
    spyReturnPct: number;
    alphaPct: number;
    hitTarget: boolean;
    hitStop: boolean;
    win: boolean;
}

export interface SignalSnapshotEntry {
    id: string;
    date: string; // YYYY-MM-DD (NY)
    symbol: string;
    source: 'top_picks' | 'alpha_hunter';
    discoverySource: string | null;
    direction: 'CALL' | 'PUT' | 'LONG';
    score: number;
    technicalScore: number;
    fundamentalScore: number;
    analystScore: number;
    sentimentScore: number;
    vixRegime: string;
    entryPrice: number;
    spyEntryPrice: number;
    stopLoss?: number;
    takeProfit1?: number;
    outcomes: {
        d5?: HorizonOutcome;
        d10?: HorizonOutcome;
        d20?: HorizonOutcome;
    };
}

export interface SignalScorecardState {
    entries: SignalSnapshotEntry[];
    lastSnapshotDate: string | null;
    lastGradedAt: string | null;
}

export interface BucketMetrics {
    count: number;
    winRatePct: number;
    avgReturnPct: number;
    avgAlphaPct: number;
    targetHitRatePct: number;
}

export interface GroupSummaryRow {
    label: string;
    d5: BucketMetrics;
    d10: BucketMetrics;
    d20: BucketMetrics;
}

export interface ScorecardSummary {
    totalSignals: number;
    gradedCounts: { d5: number; d10: number; d20: number };
    overall: { d5: BucketMetrics; d10: BucketMetrics; d20: BucketMetrics };
    byScoreBucket: GroupSummaryRow[];
    bySource: GroupSummaryRow[];
    byVixRegime: GroupSummaryRow[];
}

export interface GradeBar {
    date: string;
    high: number;
    low: number;
    close: number;
}

/**
 * Computes the realized forward return, SPY-relative alpha, and target/stop hits
 * for a single horizon offset in trading bars.
 */
export function computeHorizonOutcome(
    entry: SignalSnapshotEntry,
    bars: GradeBar[],
    spyBars: Array<{ date: string; close: number }>,
    tradingDaysOffset: number
): HorizonOutcome | null {
    if (!entry.entryPrice || entry.entryPrice <= 0 || bars.length === 0) return null;

    const entryIdx = bars.findIndex((b) => b.date >= entry.date);
    if (entryIdx === -1 || entryIdx + tradingDaysOffset >= bars.length) {
        return null;
    }

    const exitIdx = entryIdx + tradingDaysOffset;
    const exitBar = bars[exitIdx];
    const rawReturnPct = ((exitBar.close - entry.entryPrice) / entry.entryPrice) * 100;
    const isShort = entry.direction === 'PUT';
    const directionalReturnPct = isShort ? -rawReturnPct : rawReturnPct;

    // Match SPY close on exitDate or nearest prior trading day
    let spyExitClose: number | null = null;
    for (let i = spyBars.length - 1; i >= 0; i--) {
        if (spyBars[i].date <= exitBar.date) {
            spyExitClose = spyBars[i].close;
            break;
        }
    }

    const spyReturnPct =
        entry.spyEntryPrice > 0 && spyExitClose && spyExitClose > 0
            ? ((spyExitClose - entry.spyEntryPrice) / entry.spyEntryPrice) * 100
            : 0;

    const alphaPct = isShort
        ? directionalReturnPct - -spyReturnPct
        : directionalReturnPct - spyReturnPct;

    let hitTarget = false;
    let hitStop = false;
    for (let i = entryIdx + 1; i <= exitIdx; i++) {
        const b = bars[i];
        if (entry.takeProfit1 && entry.takeProfit1 > 0) {
            if (isShort ? b.low <= entry.takeProfit1 : b.high >= entry.takeProfit1) {
                hitTarget = true;
            }
        }
        if (entry.stopLoss && entry.stopLoss > 0) {
            if (isShort ? b.high >= entry.stopLoss : b.low <= entry.stopLoss) {
                hitStop = true;
            }
        }
    }

    return {
        exitDate: exitBar.date,
        exitPrice: Number(exitBar.close.toFixed(2)),
        rawReturnPct: Number(rawReturnPct.toFixed(2)),
        directionalReturnPct: Number(directionalReturnPct.toFixed(2)),
        spyReturnPct: Number(spyReturnPct.toFixed(2)),
        alphaPct: Number(alphaPct.toFixed(2)),
        hitTarget,
        hitStop,
        win: directionalReturnPct > 0,
    };
}

function aggregateMetrics(outcomes: HorizonOutcome[]): BucketMetrics {
    const count = outcomes.length;
    if (count === 0) {
        return { count: 0, winRatePct: 0, avgReturnPct: 0, avgAlphaPct: 0, targetHitRatePct: 0 };
    }
    const wins = outcomes.filter((o) => o.win).length;
    const targets = outcomes.filter((o) => o.hitTarget).length;
    const sumRet = outcomes.reduce((acc, o) => acc + o.directionalReturnPct, 0);
    const sumAlpha = outcomes.reduce((acc, o) => acc + o.alphaPct, 0);

    return {
        count,
        winRatePct: Number(((wins / count) * 100).toFixed(1)),
        avgReturnPct: Number((sumRet / count).toFixed(2)),
        avgAlphaPct: Number((sumAlpha / count).toFixed(2)),
        targetHitRatePct: Number(((targets / count) * 100).toFixed(1)),
    };
}

function summarizeGroup(label: string, subset: SignalSnapshotEntry[]): GroupSummaryRow {
    const d5 = subset.map((e) => e.outcomes.d5).filter((o): o is HorizonOutcome => Boolean(o));
    const d10 = subset.map((e) => e.outcomes.d10).filter((o): o is HorizonOutcome => Boolean(o));
    const d20 = subset.map((e) => e.outcomes.d20).filter((o): o is HorizonOutcome => Boolean(o));
    return {
        label,
        d5: aggregateMetrics(d5),
        d10: aggregateMetrics(d10),
        d20: aggregateMetrics(d20),
    };
}

export function summarizeScorecard(entries: SignalSnapshotEntry[]): ScorecardSummary {
    const overallRow = summarizeGroup('Overall', entries);

    const scoreBuckets: Array<{ label: string; min: number; max: number }> = [
        { label: '50-59', min: 50, max: 59 },
        { label: '60-69', min: 60, max: 69 },
        { label: '70-79', min: 70, max: 79 },
        { label: '80+', min: 80, max: 1000 },
    ];
    const byScoreBucket = scoreBuckets.map((b) =>
        summarizeGroup(
            b.label,
            entries.filter((e) => e.score >= b.min && e.score <= b.max)
        )
    );

    const bySource: GroupSummaryRow[] = [
        summarizeGroup(
            'Top Picks CALL',
            entries.filter((e) => e.source === 'top_picks' && e.direction !== 'PUT')
        ),
        summarizeGroup(
            'Top Picks PUT',
            entries.filter((e) => e.source === 'top_picks' && e.direction === 'PUT')
        ),
        summarizeGroup(
            'Alpha Watchlist',
            entries.filter((e) => e.source === 'alpha_hunter' && !e.discoverySource)
        ),
        summarizeGroup(
            'Alpha Discovered',
            entries.filter((e) => e.source === 'alpha_hunter' && Boolean(e.discoverySource))
        ),
    ];

    const regimes = Array.from(new Set(entries.map((e) => e.vixRegime || 'Unknown'))).sort();
    const byVixRegime = regimes.map((reg) =>
        summarizeGroup(
            reg,
            entries.filter((e) => (e.vixRegime || 'Unknown') === reg)
        )
    );

    return {
        totalSignals: entries.length,
        gradedCounts: {
            d5: overallRow.d5.count,
            d10: overallRow.d10.count,
            d20: overallRow.d20.count,
        },
        overall: {
            d5: overallRow.d5,
            d10: overallRow.d10,
            d20: overallRow.d20,
        },
        byScoreBucket,
        bySource,
        byVixRegime,
    };
}

export async function loadScorecard(): Promise<SignalScorecardState> {
    return getFromBlob<SignalScorecardState>(RELATIVE_SCORECARD_PATH, {
        entries: [],
        lastSnapshotDate: null,
        lastGradedAt: null,
    });
}

async function resolveSpyPrice(): Promise<number> {
    try {
        const bars = await fetchAlpacaBars('SPY', '1Day', 5);
        if (bars.length > 0 && bars[bars.length - 1].c > 0) {
            return bars[bars.length - 1].c;
        }
    } catch { /* fallback to Yahoo */ }
    try {
        const q: any = await yahooFinance.quote('SPY');
        if (q?.regularMarketPrice > 0) return q.regularMarketPrice;
    } catch { /* ignore */ }
    return 0;
}

export async function recordDailySignalSnapshot(dateStr: string = localDateString()): Promise<{
    recorded: number;
    state: SignalScorecardState;
}> {
    const [convCache, alphaCache, spyEntryPrice] = await Promise.all([
        getFromBlob<{ data?: ConvictionStock[] } | null>(RELATIVE_CONVICTION_CACHE_PATH, null),
        getFromBlob<{ data?: ConvictionStock[] } | null>(RELATIVE_ALPHA_CACHE_PATH, null),
        resolveSpyPrice(),
    ]);

    const newCandidates: SignalSnapshotEntry[] = [];
    const buildEntry = (
        stock: ConvictionStock,
        source: 'top_picks' | 'alpha_hunter'
    ): SignalSnapshotEntry | null => {
        if (!stock.symbol || !stock.price || stock.price <= 0) return null;
        const optType = stock.suggestedOption?.type;
        const direction: 'CALL' | 'PUT' | 'LONG' =
            optType === 'PUT'
                ? 'PUT'
                : optType === 'CALL'
                    ? 'CALL'
                    : stock.metrics?.trend === 'BEARISH'
                        ? 'PUT'
                        : 'LONG';

        return {
            id: `${dateStr}:${source}:${stock.symbol}`,
            date: dateStr,
            symbol: stock.symbol,
            source,
            discoverySource: stock.discoverySource ?? null,
            direction,
            score: Math.round(stock.score),
            technicalScore: Math.round(stock.technicalScore),
            fundamentalScore: Math.round(stock.fundamentalScore),
            analystScore: Math.round(stock.analystScore),
            sentimentScore: Math.round(stock.sentimentScore),
            vixRegime: stock.vixRegime || 'Unknown',
            entryPrice: Number(stock.price.toFixed(2)),
            spyEntryPrice: Number(spyEntryPrice.toFixed(2)),
            stopLoss: stock.suggestedOption?.stopLoss,
            takeProfit1: stock.suggestedOption?.takeProfit1,
            outcomes: {},
        };
    };

    for (const s of (convCache?.data || []).slice(0, 15)) {
        const entry = buildEntry(s, 'top_picks');
        if (entry) newCandidates.push(entry);
    }
    for (const s of (alphaCache?.data || []).slice(0, 15)) {
        const entry = buildEntry(s, 'alpha_hunter');
        if (entry) newCandidates.push(entry);
    }

    let recorded = 0;
    const state = await updateBlobAtomic<SignalScorecardState>(
        RELATIVE_SCORECARD_PATH,
        { entries: [], lastSnapshotDate: null, lastGradedAt: null },
        (current) => {
            const existingIds = new Set(current.entries.map((e) => e.id));
            const merged = [...current.entries];
            for (const c of newCandidates) {
                if (!existingIds.has(c.id)) {
                    merged.push(c);
                    existingIds.add(c.id);
                    recorded++;
                }
            }
            const trimmed =
                merged.length > MAX_SCORECARD_ENTRIES
                    ? merged.slice(merged.length - MAX_SCORECARD_ENTRIES)
                    : merged;
            return {
                ...current,
                entries: trimmed,
                lastSnapshotDate: recorded > 0 ? dateStr : current.lastSnapshotDate,
            };
        }
    );

    return { recorded, state };
}

export async function gradePendingSignals(): Promise<{
    graded: number;
    state: SignalScorecardState;
}> {
    const initial = await loadScorecard();
    const pendingSymbols = Array.from(
        new Set(
            initial.entries
                .filter((e) => !e.outcomes.d5 || !e.outcomes.d10 || !e.outcomes.d20)
                .map((e) => e.symbol)
        )
    );

    if (pendingSymbols.length === 0) {
        return { graded: 0, state: initial };
    }

    const toGradeBars = (rawBars: Array<{ t: string; h: number; l: number; c: number }>): GradeBar[] =>
        rawBars.map((b) => ({
            date: b.t.slice(0, 10),
            high: b.h,
            low: b.l,
            close: b.c,
        }));

    const spyRaw = await fetchAlpacaBars('SPY', '1Day', 60).catch(() => []);
    const spyBars = spyRaw.map((b) => ({ date: b.t.slice(0, 10), close: b.c }));

    const symbolBarsMap = new Map<string, GradeBar[]>();
    const CHUNK_SIZE = 10;
    for (let i = 0; i < pendingSymbols.length; i += CHUNK_SIZE) {
        const chunk = pendingSymbols.slice(i, i + CHUNK_SIZE);
        await Promise.all(
            chunk.map(async (sym) => {
                const raw = await fetchAlpacaBars(sym, '1Day', 60).catch(() => []);
                if (raw.length > 0) {
                    symbolBarsMap.set(sym, toGradeBars(raw));
                }
            })
        );
    }

    let graded = 0;
    const nowIso = new Date().toISOString();
    const state = await updateBlobAtomic<SignalScorecardState>(
        RELATIVE_SCORECARD_PATH,
        { entries: [], lastSnapshotDate: null, lastGradedAt: null },
        (current) => {
            const updatedEntries = current.entries.map((entry) => {
                const bars = symbolBarsMap.get(entry.symbol);
                if (!bars || bars.length === 0) return entry;

                const nextOutcomes = { ...entry.outcomes };
                let changed = false;

                if (!nextOutcomes.d5) {
                    const res = computeHorizonOutcome(entry, bars, spyBars, 5);
                    if (res) {
                        nextOutcomes.d5 = res;
                        changed = true;
                    }
                }
                if (!nextOutcomes.d10) {
                    const res = computeHorizonOutcome(entry, bars, spyBars, 10);
                    if (res) {
                        nextOutcomes.d10 = res;
                        changed = true;
                    }
                }
                if (!nextOutcomes.d20) {
                    const res = computeHorizonOutcome(entry, bars, spyBars, 20);
                    if (res) {
                        nextOutcomes.d20 = res;
                        changed = true;
                    }
                }

                if (changed) {
                    graded++;
                    return { ...entry, outcomes: nextOutcomes };
                }
                return entry;
            });

            return {
                ...current,
                entries: updatedEntries,
                lastGradedAt: nowIso,
            };
        }
    );

    return { graded, state };
}

export async function runScorecardSync(): Promise<{
    recorded: number;
    graded: number;
    state: SignalScorecardState;
}> {
    const { recorded } = await recordDailySignalSnapshot();
    const { graded, state } = await gradePendingSignals();
    return { recorded, graded, state };
}
