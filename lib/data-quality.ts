import YahooFinance from 'yahoo-finance2';
import { fetchAlpacaBars } from './alpaca';
import { getFromBlob } from './blob-storage';
import { RELATIVE_ALPHA_CACHE_PATH, RELATIVE_CONVICTION_CACHE_PATH } from './conviction';
import { finnhubClient } from './finnhub';
import { publicClient } from './public-api';
import { getLastMarketCloseTimestamp, getMarketSession, isCacheStaleOffHours } from './refresh-utils';
import { schwabClient } from './schwab';
import type { ConvictionStock } from '../types/stock';

const yahooFinance = new YahooFinance();

export type CheckStatus = 'PASS' | 'WARN' | 'FAIL';

export interface ProviderHealthCheck {
    provider: string;
    role: string;
    status: CheckStatus;
    latencyMs: number;
    message: string;
    details?: Record<string, unknown>;
}

export interface CanaryParityRow {
    symbol: string;
    publicPrice: number | null;
    alpacaClose: number | null;
    yahooPrice: number | null;
    maxDriftPct: number | null;
    status: CheckStatus;
}

export interface CacheAuditReport {
    name: string;
    path: string;
    status: CheckStatus;
    count: number;
    rawCount: number;
    timestamp: string | null;
    ageMinutes: number | null;
    staleOffHours: boolean;
    missingPePct: number | null;
    missingRevGrowthPct: number | null;
    unverifiedPriceCount: number;
    optionsPopulatedPct: number | null;
    zeroPriceOptionsCount: number;
    notes: string[];
}

export interface DataQualityReport {
    status: CheckStatus;
    generatedAt: string;
    marketSession: string;
    alpacaFeed: string;
    providers: ProviderHealthCheck[];
    canaryParity: CanaryParityRow[];
    caches: CacheAuditReport[];
}

/**
 * Evaluates cross-vendor price agreement across valid (>0) quotes.
 */
export function evaluatePriceParity(prices: Record<string, number | null>): {
    maxDriftPct: number | null;
    status: CheckStatus;
    validCount: number;
} {
    const valid = Object.values(prices).filter(
        (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
    );
    if (valid.length < 2) {
        return { maxDriftPct: null, status: 'WARN', validCount: valid.length };
    }
    const min = Math.min(...valid);
    const max = Math.max(...valid);
    const maxDriftPct = min > 0 ? Number((((max - min) / min) * 100).toFixed(3)) : null;

    if (maxDriftPct === null) {
        return { maxDriftPct: null, status: 'WARN', validCount: valid.length };
    }
    const status: CheckStatus = maxDriftPct <= 0.5 ? 'PASS' : maxDriftPct <= 2.0 ? 'WARN' : 'FAIL';
    return { maxDriftPct, status, validCount: valid.length };
}

/**
 * Audits a persisted Top Picks or Alpha Hunter scan cache for freshness,
 * fundamental field coverage, price verification, and options coverage.
 */
export function auditCacheCompleteness(
    name: string,
    cachePath: string,
    cache: { data?: ConvictionStock[]; rawData?: ConvictionStock[]; timestamp?: number } | null,
    now: Date = new Date()
): CacheAuditReport {
    if (!cache || (!cache.data?.length && !cache.rawData?.length)) {
        return {
            name,
            path: cachePath,
            status: 'WARN',
            count: 0,
            rawCount: 0,
            timestamp: null,
            ageMinutes: null,
            staleOffHours: false,
            missingPePct: null,
            missingRevGrowthPct: null,
            unverifiedPriceCount: 0,
            optionsPopulatedPct: null,
            zeroPriceOptionsCount: 0,
            notes: ['Cache empty or not yet generated'],
        };
    }

    const ts = typeof cache.timestamp === 'number' ? cache.timestamp : 0;
    const raw = cache.rawData?.length ? cache.rawData : (cache.data || []);
    const picks = cache.data || [];
    const session = getMarketSession();
    const staleOffHours = session === 'OFF' && isCacheStaleOffHours(ts, now);
    const ageMinutes = ts > 0 ? Math.max(0, Math.round((now.getTime() - ts) / 60_000)) : null;

    const missingPeCount = raw.filter((s) => s.metrics?.pe == null).length;
    const missingRevCount = raw.filter((s) => s.metrics?.revenueGrowth == null).length;
    const unverifiedPriceCount = raw.filter((s) => s._priceVerified === false).length;
    const optionsPopulatedCount = picks.filter((s) => s.suggestedOption && s.suggestedOption.strike > 0).length;
    const zeroPriceOptionsCount = picks.filter(
        (s) =>
            s.suggestedOption &&
            s.suggestedOption.type !== 'WAIT' &&
            !(s.suggestedOption.contractPrice && s.suggestedOption.contractPrice > 0)
    ).length;

    const missingPePct = raw.length > 0 ? Number(((missingPeCount / raw.length) * 100).toFixed(1)) : 0;
    const missingRevGrowthPct = raw.length > 0 ? Number(((missingRevCount / raw.length) * 100).toFixed(1)) : 0;
    const optionsPopulatedPct = picks.length > 0 ? Number(((optionsPopulatedCount / picks.length) * 100).toFixed(1)) : 0;

    const notes: string[] = [];
    if (staleOffHours) notes.push('Snapshot predates last NYSE regular close');
    if (unverifiedPriceCount > 0) notes.push(`${unverifiedPriceCount} stocks have >2% vendor price variance`);
    if (missingPePct > 35) notes.push(`${missingPePct}% missing P/E ratio`);
    if (zeroPriceOptionsCount > 0) notes.push(`${zeroPriceOptionsCount} option plays missing contract price`);

    let status: CheckStatus = 'PASS';
    if (picks.length === 0 && raw.length === 0) {
        status = 'FAIL';
    } else if (staleOffHours || unverifiedPriceCount > 0 || missingPePct > 35) {
        status = 'WARN';
    }

    return {
        name,
        path: cachePath,
        status,
        count: picks.length,
        rawCount: raw.length,
        timestamp: ts > 0 ? new Date(ts).toISOString() : null,
        ageMinutes,
        staleOffHours,
        missingPePct,
        missingRevGrowthPct,
        unverifiedPriceCount,
        optionsPopulatedPct,
        zeroPriceOptionsCount,
        notes,
    };
}

async function fetchYahooCanary(sym: string): Promise<number | null> {
    try {
        const q: any = await Promise.race([
            yahooFinance.quote(sym),
            new Promise((_, rej) => setTimeout(() => rej(new Error('Yahoo timeout')), 5000)),
        ]);
        const price = q?.regularMarketPrice ?? q?.postMarketPrice ?? q?.preMarketPrice ?? null;
        return typeof price === 'number' && price > 0 ? price : null;
    } catch {
        return null;
    }
}

export async function runDataQualityAudit(): Promise<DataQualityReport> {
    const now = new Date();
    const marketSession = getMarketSession();
    const alpacaFeed = process.env.ALPACA_DATA_FEED || 'iex';
    const canarySymbols = ['SPY', 'QQQ', 'AAPL', 'NVDA'];

    // 1. Probe providers concurrently
    const publicStart = Date.now();
    const alpacaStart = Date.now();
    const yahooStart = Date.now();
    const finnhubStart = Date.now();
    const schwabStart = Date.now();

    const [publicRes, alpacaRes, yahooRes, finnhubRes, schwabRes, convCache, alphaCache, termCache] =
        await Promise.all([
            // Public.com quotes + SPY options chain
            (async () => {
                if (!publicClient.isConfigured()) {
                    return { ok: false, configured: false, quotes: new Map<string, number>(), expCount: 0, msg: 'PUBLIC_API_SECRET missing', ms: 0 };
                }
                try {
                    const [quotes, chain] = await Promise.all([
                        publicClient.getQuotes(canarySymbols, true),
                        publicClient.getOptionChain('SPY'),
                    ]);
                    const map = new Map<string, number>();
                    quotes.forEach((q) => {
                        if (q.price > 0) map.set(q.symbol, q.price);
                    });
                    const expCount = chain?.expirations?.length ?? 0;
                    const ok = map.size >= 3 && expCount > 0;
                    return {
                        ok,
                        configured: true,
                        quotes: map,
                        expCount,
                        msg: `${map.size}/${canarySymbols.length} quotes, ${expCount} SPY option expirations`,
                        ms: Date.now() - publicStart,
                    };
                } catch (e: any) {
                    return { ok: false, configured: true, quotes: new Map<string, number>(), expCount: 0, msg: e?.message || 'Public.com failed', ms: Date.now() - publicStart };
                }
            })(),

            // Alpaca bars
            (async () => {
                const closes = new Map<string, number>();
                let latestBarMs = 0;
                try {
                    const barSeries = await Promise.all(
                        canarySymbols.map(async (sym) => ({ sym, bars: await fetchAlpacaBars(sym, '1Day', 5) }))
                    );
                    for (const { sym, bars } of barSeries) {
                        if (bars.length > 0) {
                            const last = bars[bars.length - 1];
                            if (last.c > 0) closes.set(sym, last.c);
                            const t = new Date(last.t).getTime();
                            if (t > latestBarMs) latestBarMs = t;
                        }
                    }
                    const staleMs = getLastMarketCloseTimestamp(now) - 36 * 3600 * 1000;
                    const barsFresh = latestBarMs >= staleMs;
                    return {
                        ok: closes.size >= 3,
                        barsFresh,
                        closes,
                        msg: `${closes.size}/${canarySymbols.length} bar series (feed: ${alpacaFeed})${latestBarMs ? `, latest bar ${new Date(latestBarMs).toISOString().slice(0, 10)}` : ''}`,
                        ms: Date.now() - alpacaStart,
                    };
                } catch (e: any) {
                    return { ok: false, barsFresh: false, closes, msg: e?.message || 'Alpaca failed', ms: Date.now() - alpacaStart };
                }
            })(),

            // Yahoo Finance quotes + VIX
            (async () => {
                const yMap = new Map<string, number>();
                try {
                    const entries = await Promise.all(
                        [...canarySymbols, '^VIX'].map(async (sym) => [sym, await fetchYahooCanary(sym)] as const)
                    );
                    for (const [sym, price] of entries) {
                        if (price !== null) yMap.set(sym, price);
                    }
                    return {
                        ok: yMap.size >= 4,
                        prices: yMap,
                        msg: `${yMap.size}/5 quotes resolved (including ^VIX=${yMap.get('^VIX')?.toFixed(2) ?? 'N/A'})`,
                        ms: Date.now() - yahooStart,
                    };
                } catch (e: any) {
                    return { ok: false, prices: yMap, msg: e?.message || 'Yahoo Finance failed', ms: Date.now() - yahooStart };
                }
            })(),

            // Finnhub basic financials
            (async () => {
                if (!process.env.FINNHUB_API_KEY) {
                    return { ok: false, configured: false, msg: 'FINNHUB_API_KEY missing', ms: 0 };
                }
                try {
                    const fin = await finnhubClient.getBasicFinancials('AAPL');
                    const ok = Boolean(fin && fin.metric && Object.keys(fin.metric).length > 0);
                    return {
                        ok,
                        configured: true,
                        msg: ok ? `AAPL metrics loaded (${Object.keys(fin!.metric).length} fields)` : 'Empty Finnhub response (rate limit or error)',
                        ms: Date.now() - finnhubStart,
                    };
                } catch (e: any) {
                    return { ok: false, configured: true, msg: e?.message || 'Finnhub failed', ms: Date.now() - finnhubStart };
                }
            })(),

            // Schwab fallback probe
            (async () => {
                if (!schwabClient.isConfigured()) {
                    return { configured: false, ok: false, msg: 'Not configured (Public.com serves primary options)', ms: 0 };
                }
                try {
                    const chain = await schwabClient.getOptionChainNormalized('SPY');
                    const expCount = chain?.expirations?.length ?? 0;
                    return {
                        configured: true,
                        ok: expCount > 0,
                        msg: expCount > 0 ? `Fallback active (${expCount} SPY expirations)` : 'Empty chain / possible expired refresh token',
                        ms: Date.now() - schwabStart,
                    };
                } catch (e: any) {
                    return { configured: true, ok: false, msg: e?.message || 'Fallback token error', ms: Date.now() - schwabStart };
                }
            })(),

            getFromBlob<{ data?: ConvictionStock[]; rawData?: ConvictionStock[]; timestamp?: number } | null>(RELATIVE_CONVICTION_CACHE_PATH, null),
            getFromBlob<{ data?: ConvictionStock[]; rawData?: ConvictionStock[]; timestamp?: number } | null>(RELATIVE_ALPHA_CACHE_PATH, null),
            getFromBlob<Record<string, any>>('data/terminal_cache.json', {}),
        ]);

    const providers: ProviderHealthCheck[] = [
        {
            provider: 'Public.com',
            role: 'Primary Quotes & Options',
            status: !publicRes.configured ? 'FAIL' : publicRes.ok ? 'PASS' : 'WARN',
            latencyMs: publicRes.ms,
            message: publicRes.msg,
        },
        {
            provider: 'Alpaca',
            role: 'Primary Historical Bars & Paper Broker',
            status: !alpacaRes.ok ? 'FAIL' : alpacaRes.barsFresh ? 'PASS' : 'WARN',
            latencyMs: alpacaRes.ms,
            message: alpacaRes.msg,
        },
        {
            provider: 'Yahoo Finance',
            role: 'Fundamentals, VIX & Screener Fallback',
            status: yahooRes.ok ? 'PASS' : 'WARN',
            latencyMs: yahooRes.ms,
            message: yahooRes.msg,
        },
        {
            provider: 'Finnhub',
            role: 'Basic Financials, News & Calendar',
            status: !finnhubRes.configured ? 'WARN' : finnhubRes.ok ? 'PASS' : 'WARN',
            latencyMs: finnhubRes.ms,
            message: finnhubRes.msg,
        },
        {
            provider: 'Schwab',
            role: 'Secondary Options Fallback',
            status: !schwabRes.configured ? 'PASS' : schwabRes.ok ? 'PASS' : 'WARN',
            latencyMs: schwabRes.ms,
            message: schwabRes.msg,
        },
    ];

    const canaryParity: CanaryParityRow[] = canarySymbols.map((sym) => {
        const publicPrice = publicRes.quotes.get(sym) ?? null;
        const alpacaClose = alpacaRes.closes.get(sym) ?? null;
        const yahooPrice = yahooRes.prices.get(sym) ?? null;
        const parity = evaluatePriceParity({ publicPrice, alpacaClose, yahooPrice });
        return {
            symbol: sym,
            publicPrice,
            alpacaClose,
            yahooPrice,
            maxDriftPct: parity.maxDriftPct,
            status: parity.status,
        };
    });

    // Audit Terminal cache alongside Top Picks and Alpha Hunter
    const termEntry = termCache?.SPY_POSITIONAL || null;
    const termTs = termEntry?.cachedAt ? new Date(termEntry.cachedAt).getTime() : 0;
    const termStaleOff = marketSession === 'OFF' && isCacheStaleOffHours(termTs, now);
    const terminalReport: CacheAuditReport = {
        name: '3 Index Terminal (SPY_POSITIONAL)',
        path: 'data/terminal_cache.json',
        status: !termEntry ? 'WARN' : termStaleOff ? 'WARN' : 'PASS',
        count: termEntry ? Object.keys(termCache).filter((k) => !k.startsWith('__')).length : 0,
        rawCount: termEntry ? Object.keys(termCache).length : 0,
        timestamp: termTs > 0 ? new Date(termTs).toISOString() : null,
        ageMinutes: termTs > 0 ? Math.max(0, Math.round((now.getTime() - termTs) / 60_000)) : null,
        staleOffHours: termStaleOff,
        missingPePct: null,
        missingRevGrowthPct: null,
        unverifiedPriceCount: 0,
        optionsPopulatedPct: null,
        zeroPriceOptionsCount: 0,
        notes: !termEntry
            ? ['Terminal cache empty']
            : termStaleOff
                ? ['Terminal cache predates last NYSE close']
                : [],
    };

    const caches: CacheAuditReport[] = [
        auditCacheCompleteness('Top Picks', RELATIVE_CONVICTION_CACHE_PATH, convCache, now),
        auditCacheCompleteness('Alpha Hunter', RELATIVE_ALPHA_CACHE_PATH, alphaCache, now),
        terminalReport,
    ];

    const allStatuses: CheckStatus[] = [
        ...providers.map((p) => p.status),
        ...canaryParity.map((c) => c.status),
        ...caches.map((c) => c.status),
    ];

    const overallStatus: CheckStatus = allStatuses.includes('FAIL')
        ? 'FAIL'
        : allStatuses.includes('WARN')
            ? 'WARN'
            : 'PASS';

    return {
        status: overallStatus,
        generatedAt: now.toISOString(),
        marketSession,
        alpacaFeed,
        providers,
        canaryParity,
        caches,
    };
}
