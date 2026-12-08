import { OHLCVData } from '../types/financial';
import { fetchAlpacaBars, fetchAlpacaPrice } from './alpaca';
import YahooFinance from 'yahoo-finance2';
import { calculateIndicators, calculateConfluenceScore } from './indicators';
import { ConvictionStock } from '../types/stock';
import { publicClient } from './public-api';
import { schwabClient } from './schwab';
import { calculateGammaSqueezeProbability, fetchOptionChainPrimary } from './options';
import { finnhubClient } from './finnhub';
import { getMarketSession, isCacheStaleBy930AM, isCacheStaleOffHours } from './refresh-utils';

const yahooFinance = new YahooFinance();

// ── Server-side MTA Cache ──────────────────────────────────────────────────────
// Caches the expensive fetchMultiTimeframeAnalysis result per symbol.
// TTL: 15 minutes during market hours, 15 minutes off-hours.
interface MtaCacheEntry {
    data: NonNullable<Awaited<ReturnType<typeof _fetchMtaUncached>>>;
    timestamp: number;
}
declare global {
    var _mtaCache: Map<string, MtaCacheEntry>;
    var _mtaCacheV2: Map<string, MtaCacheEntry>;
}
if (!global._mtaCacheV2) global._mtaCacheV2 = new Map();

const MTA_TTL_MARKET = 15 * 60 * 1000;     // 15 minutes
const MTA_TTL_OFFHRS = 15 * 60 * 1000;     // 15 minutes
const MTA_REFRESH_COOLDOWN_MS = 2 * 60 * 1000; // 2-minute cooldown on forced refresh
const inFlightMta = new Map<string, Promise<MultiTimeframeAnalysis | null>>();


export interface TimeframeData {
    timeframe: '1h' | '4h' | '1d' | '1w';  // 10m removed — too noisy, adds a full extra API call per load
    open: number;
    close: number;
    ema9: number | null;
    ema21: number | null;
    ema50: number | null;
    ema200: number | null;
    rsi: number | null;
    adx: number | null;
    trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    macd: {
        macd: number;
        signal: number;
        histogram: number;
    } | null;
    bollinger: {
        upper: number;
        lower: number;
        middle: number;
        pb: number; // %B
    } | null;
    vwap: number | null;
    fvg?: {
        type: 'BULLISH' | 'BEARISH' | 'NONE';
        gapLow: number;
        gapHigh: number;
    } | null;
    priceRelToEma: {
        ema9: number; // % distance
        ema21: number;
        ema50: number;
        ema200: number;
        isNear: boolean; // if within 1% of any major EMA
    };
    divergence?: {
        type: 'BULLISH' | 'BEARISH' | 'NONE';
    } | null;
}

export interface MultiTimeframeAnalysis {
    symbol: string;
    currentPrice: number;
    headerPrice: number; // The price to show in the global header (last close during off hours)
    timeframes: TimeframeData[];
    metrics: {
        atr: number;
        avgVolume1y: number;
        volumeDiff: number;
        volatility: number; // ATR as % of price
        dayHigh: number;
        dayLow: number;
        beta?: number;
        gammaSqueeze?: {
            score: number;
            details: string[];
        };
    };
    dataSource: string;
    marketSession: 'PRE' | 'REG' | 'POST' | 'OFF';
    lastUpdated: number;
}

// Memory cache to keep track of the last resolved price to prevent rapid flip-flopping between sources during rate-limiting/failures
const priceSourceCache: Map<string, { price: number; source: string; timestamp: number }> = new Map();

// 1. Live Price Waterfall: Public -> Schwab -> Alpaca -> Yahoo
export async function fetchLivePrice(symbol: string): Promise<{ price: number, source: string, volume?: number, changePercent?: number } | null> {
    const start = Date.now();
    const session = getMarketSession();

    // A. Public.com (Primary for Real-Time) - 60s Cache internal
    try {
        const publicQuote = await publicClient.getQuote(symbol);
        if (publicQuote && publicQuote.price > 0) {
            priceSourceCache.set(symbol, { price: publicQuote.price, source: 'Public.com', timestamp: Date.now() });
            console.log(`[Waterfall] ${symbol} resolved via Public.com in ${Date.now() - start}ms`);
            return { 
                price: publicQuote.price, 
                source: 'Public.com',
                volume: publicQuote.volume,
                changePercent: publicQuote.changePercent
            };
        }
    } catch (e) {
        console.warn(`[Waterfall] Public.com failed for ${symbol}`);
    }

    // A2. Fallback check: If Public.com failed (e.g. rate limit), use the recently cached Public.com price (within 5 mins)
    // if the market is closed (OFF) to prevent flip-flopping to static Yahoo close prices.
    const cached = priceSourceCache.get(symbol);
    if (cached && cached.source === 'Public.com' && (Date.now() - cached.timestamp) < 5 * 60 * 1000 && session === 'OFF') {
        console.log(`[Waterfall] ${symbol} serving cached Public.com price from memory to prevent flip-flopping (${Date.now() - cached.timestamp}ms old)`);
        return { price: cached.price, source: 'Public.com (Cached)' };
    }

    // B. Schwab (Professional Fallback)
    if (schwabClient.isConfigured()) {
        try {
            const schwabGreeks = await schwabClient.getGreeks(symbol);
            if (schwabGreeks && schwabGreeks.lastPrice > 0) {
                console.log(`[Waterfall] ${symbol} resolved via Schwab in ${Date.now() - start}ms`);
                return { 
                    price: schwabGreeks.lastPrice, 
                    source: 'Schwab Pro',
                    volume: schwabGreeks.totalVolume
                };
            }
        } catch (e) {
            console.warn(`[Waterfall] Schwab failed for ${symbol}`);
        }
    }

    // C. Alpaca (Retail Secondary)
    try {
        const alpacaPrice = await fetchAlpacaPrice(symbol);
        if (alpacaPrice && alpacaPrice > 0) {
            console.log(`[Waterfall] ${symbol} resolved via Alpaca in ${Date.now() - start}ms`);
            return { price: alpacaPrice, source: 'Alpaca IEX' };
        }
    } catch (e) {
        console.warn(`[Waterfall] Alpaca failed for ${symbol}`);
    }

    // D. Yahoo Finance (Final Safety Net)
    try {
        const quote = await yahooFinance.quote(symbol);
        if (quote && quote.regularMarketPrice) {
            console.log(`[Waterfall] ${symbol} resolved via Yahoo in ${Date.now() - start}ms`);
            return { 
                price: quote.regularMarketPrice!, 
                source: 'Yahoo Finance',
                volume: quote.regularMarketVolume,
                changePercent: quote.regularMarketChangePercent
            };
        }
    } catch (e) {
        console.error(`[Waterfall] All sources failed for ${symbol} (${Date.now() - start}ms)`);
    }

    return null;
}

/**
 * Fetches 5-minute bars from Yahoo and aggregates them into 1-hour candles
 * to provide real-time accuracy for the current session.
 */
async function fetchAggregatedYahoo1H(symbol: string, limit: number): Promise<OHLCVData[]> {
    try {
        const now = new Date();
        const period1 = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000); // Last 7 days to be safe
        const result = await yahooFinance.chart(symbol, { period1, interval: '5m' });
        
        if (!result || !result.quotes || result.quotes.length === 0) return [];

        const aggregated: OHLCVData[] = [];
        let currentBucket: OHLCVData | null = null;

        result.quotes.forEach(q => {
            if (!q.date || q.close === null) return;
            
            const date = new Date(q.date);
            // Round down to the top of the hour
            const bucketTime = new Date(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), 0, 0, 0).getTime();

            if (!currentBucket || currentBucket.time !== bucketTime) {
                if (currentBucket) aggregated.push(currentBucket);
                currentBucket = {
                    time: bucketTime,
                    open: q.open!,
                    high: q.high!,
                    low: q.low!,
                    close: q.close!,
                    volume: q.volume || 0
                };
            } else {
                currentBucket.high = Math.max(currentBucket.high, q.high!);
                currentBucket.low = Math.min(currentBucket.low, q.low!);
                currentBucket.close = q.close!;
                currentBucket.volume += (q.volume || 0);
            }
        });

        if (currentBucket) aggregated.push(currentBucket);
        return aggregated.slice(-limit);
    } catch (e) {
        console.error(`[Aggregator] Failed to aggregate Yahoo 5m for ${symbol}`, e);
        return [];
    }
}

// 2. Multi-Level Timeframe Fallback Strategy: Alpaca → Schwab → Finnhub → Yahoo
async function fetchHistoricalData(symbol: string, alpacaTf: string, yahooTf: string, limit: number, schwabConfig?: any) {
    // Tier 1: Alpaca (HF Real-time Primary)
    try {
        const bars = await fetchAlpacaBars(symbol, alpacaTf as any, limit);
        if (bars && bars.length > 0) {
            const isIndex = ['SPY', 'QQQ', 'IWM', '^GSPC', '^NDX', '^DJI'].includes(symbol.toUpperCase());
            const isIntraday = alpacaTf === '15Min' || alpacaTf === '1Hour';
            const lastBarTime = new Date(bars[bars.length - 1].t).getTime();
            const staleHours = (Date.now() - lastBarTime) / (1000 * 60 * 60);

            if (isIndex && isIntraday && getMarketSession() === 'REG' && staleHours > 1) {
                console.warn(`[Waterfall] Alpaca bars for ${symbol} are ${staleHours.toFixed(1)}h stale. Rejecting for HF tiers.`);
                // Fall through to next tier
            } else {
                return {
                    bars: bars.map((b: any) => ({
                        time: new Date(b.t).getTime(),
                        open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v
                    })),
                    source: 'Alpaca (HF)'
                };
            }
        }
    } catch (e) {
        console.warn(`[Waterfall] Alpaca failed for ${symbol}, falling to Schwab...`);
    }

    // Tier 2: Schwab Professional (Fallback)
    if (schwabClient.isConfigured() && schwabConfig) {
        try {
            const bars = await schwabClient.getPriceHistory(
                symbol,
                schwabConfig.periodType,
                schwabConfig.period,
                schwabConfig.frequencyType,
                schwabConfig.frequency
            );
            if (bars && bars.length > 0) {
                const lastBarTime = bars[bars.length - 1].time;
                const staleHours = (Date.now() - lastBarTime) / (1000 * 60 * 60);
                const maxStaleHours = (schwabConfig.frequencyType === 'daily') ? 100
                    : (schwabConfig.frequencyType === 'weekly') ? 24 * 14
                    : 100;

                if (staleHours > maxStaleHours) {
                    console.warn(`[Waterfall] Schwab bars for ${symbol} are ${staleHours.toFixed(1)}h stale (max ${maxStaleHours}h). Rejecting, falling to Finnhub...`);
                } else {
                    return { bars: bars.map(b => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume })), source: 'Schwab Professional' };
                }
            }
        } catch (e) {
            console.warn(`[Waterfall] Schwab historical failed for ${symbol}, falling to Finnhub...`);
        }
    }

    // Tier 3: Finnhub (HF Candles)
    if (finnhubClient) {
        try {
            const nowSec = Math.floor(Date.now() / 1000);
            
            // Adjust lookback based on timeframe
            let multiplier = 3600 * 1.5; // Default for hourly
            if (alpacaTf === '1Day') multiplier = 86400 * 1.5;
            else if (alpacaTf === '15Min') multiplier = 900 * 1.5;
            
            const fromSec = nowSec - (limit * multiplier);
            const res = (alpacaTf === '1Day') ? 'D' : (alpacaTf === '1Hour') ? '60' : (alpacaTf === '15Min') ? '15' : 'D';
            
            const data = await finnhubClient.getCandles(symbol, res as any, fromSec, nowSec);
            if (data && data.s === 'ok') {
                const isIndex = ['SPY', 'QQQ', 'IWM', '^GSPC', '^NDX', '^DJI'].includes(symbol.toUpperCase());
                const isIntraday = alpacaTf === '15Min' || alpacaTf === '1Hour';
                const lastBarTime = data.t[data.t.length - 1] * 1000;
                const staleHours = (Date.now() - lastBarTime) / (1000 * 60 * 60);

                if (isIndex && isIntraday && getMarketSession() === 'REG' && staleHours > 1) {
                    console.warn(`[Waterfall] Finnhub bars for ${symbol} are ${staleHours.toFixed(1)}h stale. Rejecting for HF tiers.`);
                } else {
                    const bars = data.t.map((t: number, i: number) => ({
                        time: t * 1000,
                        open: data.o[i],
                        high: data.h[i],
                        low: data.l[i],
                        close: data.c[i],
                        volume: data.v[i]
                    }));
                    return { bars, source: 'Finnhub (HF)' };
                }
            }
        } catch (e) {
            console.warn(`[Waterfall] Finnhub failed for ${symbol}, falling to Yahoo...`);
        }
    }

    // Tier 4: Yahoo Finance (Selective Failsafe for Indices)
    const isIndex = ['SPY', 'QQQ', 'IWM', '^GSPC', '^NDX', '^DJI'].includes(symbol.toUpperCase());
    
    // If we've already tried HF sources and they failed or are stale,
    // only use Yahoo if those sources didn't provide recent bars.
    try {
        const now = new Date();
        const sixtyMinWindow = 60 * 60 * 1000;
        
        // If it's an index and we need data, Yahoo is better than 17 days stale bars.
        // We only come here if Tier 1, 2, 3 failed to return anything *fresh*.
        if (isIndex) {
            console.log(`[Waterfall] Using Yahoo Selective Fallback for ${symbol} indices.`);
        }
        
        // If 1H timeframe, attempt 5m aggregation for the current session's latest bars
        if (yahooTf === '60m') {
            const realtimeBars = await fetchAggregatedYahoo1H(symbol, limit);
            if (realtimeBars.length > 5) {
                return { bars: realtimeBars, source: 'Yahoo real-time (5m agg)' };
            }
        }

        const daysBack = (yahooTf === '1d') ? 365 * 3 : (yahooTf === '1wk') ? 365 * 10 : (yahooTf === '60m') ? 120 : (yahooTf === '5m') ? 20 : 45;
        const period1 = new Date(now.getTime() - daysBack * 24 * 60 * 60 * 1000);
        const result = await yahooFinance.chart(symbol, { period1, interval: yahooTf as any });
        if (result && result.quotes) {
            return {
                bars: result.quotes.map((q: any) => ({
                    time: new Date(q.date).getTime(),
                    open: q.open, high: q.high, low: q.low, close: q.close, volume: q.volume
                })).filter(q => q.close !== null),
                source: 'Yahoo Finance'
            };
        }
    } catch (e) {
        console.error(`[Waterfall] Yahoo history failed for ${symbol} ${yahooTf}`, e);
    }

    return { bars: [], source: 'Error' };
}

function mapTimeframe(tf: string): {
    alpaca: string,
    yahoo: string,
    schwab: { periodType: string, period: number, frequencyType: string, frequency: number },
    bars: number
} {
    switch (tf) {
        // 10m removed: caused an extra full API call per load with minimal analytical value
        case '1h': return {
            alpaca: '1Hour',
            yahoo: '60m',
            schwab: { periodType: 'day', period: 10, frequencyType: 'minute', frequency: 60 },
            bars: 1000
        };
        case '1d': return {
            alpaca: '1Day',
            yahoo: '1d',
            schwab: { periodType: 'year', period: 5, frequencyType: 'daily', frequency: 1 },
            bars: 1000
        };
        case '1w' as any: return {
            alpaca: '1Week' as any,
            yahoo: '1wk',
            schwab: { periodType: 'year', period: 10, frequencyType: 'weekly', frequency: 1 },
            bars: 1000
        };
        default: return {
            alpaca: '1Day',
            yahoo: '1d',
            schwab: { periodType: 'year', period: 1, frequencyType: 'daily', frequency: 1 },
            bars: 1000
        };
    }
}

// Internal uncached implementation — only call via fetchMultiTimeframeAnalysis.
async function _fetchMtaUncached(symbol: string): Promise<MultiTimeframeAnalysis | null> {
    const timeframes: ('1h' | '1d' | '1w')[] = ['1h', '1d', '1w']; // 10m removed
    const results: TimeframeData[] = [];
    let dailyAtr = 0;
    let avgVolume = 0;
    let currentPrice = 0;

    const dailyConfig = mapTimeframe('1d');

    const marketSession = publicClient.getMarketSession();
    let livePrice = 0;
    let dailyData: any[] = [];

    // Run concurrently: daily bars + live price + beta + options chain (for gamma squeeze + PCR)
    const [dailyResult, liveData, finnhubMetrics, optionsChain] = await Promise.all([
        fetchHistoricalData(symbol, dailyConfig.alpaca, dailyConfig.yahoo, dailyConfig.bars, dailyConfig.schwab),
        fetchLivePrice(symbol),
        finnhubClient.getBasicFinancials(symbol).catch(() => null),
        // Pre-fetch the options chain once (Public.com primary → Schwab fallback)
        fetchOptionChainPrimary(symbol).catch(() => null)
    ]);

    dailyData = dailyResult.bars;
    livePrice = liveData?.price || 0;
    const liveChange = liveData?.changePercent || 0;
    const liveVolume = liveData?.volume || 0;
    const beta = finnhubMetrics?.metric?.beta;
    const dataOrigin = dailyResult.source;

    if (!dailyData || dailyData.length < 50) {
        console.error(`Insufficient daily data for ${symbol}`);
        return null;
    }

    // Process Daily
    const dailyIndicators = calculateIndicators(dailyData);
    const latestDaily = dailyIndicators[dailyIndicators.length - 1];

    // HYBRID MERGE: Use live price to update the dataset for sub-second accuracy
    currentPrice = livePrice || latestDaily.close;
    if (livePrice > 0) {
        const lastBar = dailyData[dailyData.length - 1];
        const now = Date.now();
        const isSameDay = new Date(lastBar.time).toDateString() === new Date(now).toDateString();

        if (isSameDay) {
            // Update today's bar
            dailyData[dailyData.length - 1].close = livePrice;
            if (livePrice > dailyData[dailyData.length - 1].high) dailyData[dailyData.length - 1].high = livePrice;
            if (livePrice < dailyData[dailyData.length - 1].low) dailyData[dailyData.length - 1].low = livePrice;
            if (liveVolume > dailyData[dailyData.length - 1].volume) dailyData[dailyData.length - 1].volume = liveVolume;
        } else {
            // Append today's bar
            dailyData.push({
                time: now,
                open: livePrice,
                high: livePrice,
                low: livePrice,
                close: livePrice,
                volume: liveVolume || 100
            });
        }
    }

    dailyAtr = latestDaily.atr14 || 0;

    // --- NEW METRICS FOR GAMMA SQUEEZE ---
    // 1. 52-Week High/Low
    let fiftyTwoWeekHigh = 0;
    let fiftyTwoWeekLow = Infinity;
    const oneYearBars = dailyData.slice(-252);
    if (oneYearBars.length > 0) {
        fiftyTwoWeekHigh = Math.max(...oneYearBars.map(b => b.high));
        fiftyTwoWeekLow = Math.min(...oneYearBars.map(b => b.low));
    }

    // 2. Historical Volatility (30-day Annualized)
    let historicalVolatility = 0;
    const volatilityWindow = 30;
    if (dailyData.length > volatilityWindow) {
        const slice = dailyData.slice(-volatilityWindow);
        const logReturns = [];
        for (let i = 1; i < slice.length; i++) {
            const currentClose = slice[i].close;
            const prevClose = slice[i - 1].close;
            if (prevClose > 0) {
                logReturns.push(Math.log(currentClose / prevClose));
            }
        }
        if (logReturns.length > 0) {
            const mean = logReturns.reduce((a, b) => a + b, 0) / logReturns.length;
            const variance = logReturns.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / logReturns.length;
            const stdDev = Math.sqrt(variance);
            historicalVolatility = stdDev * Math.sqrt(252); // Annualize
        }
    }

    // Calculate Gamma Squeeze — passes the pre-fetched chain to avoid a second options chain fetch
    const gammaSqueeze = await calculateGammaSqueezeProbability(
        symbol,
        currentPrice,
        dailyAtr,
        fiftyTwoWeekHigh,
        fiftyTwoWeekLow,
        historicalVolatility,
        optionsChain as any
    );

    // Calculate 1y Volume Avg (~252 trading days)
    const volSlice = dailyData.slice(-252);
    avgVolume = volSlice.reduce((acc, curr) => acc + curr.volume, 0) / volSlice.length;

    // Calculate Volume Diff
    const lastVol = dailyData[dailyData.length - 1].volume;
    const volDiff = avgVolume > 0 ? ((lastVol - avgVolume) / avgVolume) * 100 : 0;

    // Analyze all timeframes (1h, 1d, 1w — 10m removed)
    await Promise.all(timeframes.map(async (tf) => {
        let data = dailyData;

        if (tf !== '1d') {
            const config = mapTimeframe(tf);
            const res = await fetchHistoricalData(symbol, config.alpaca, config.yahoo, config.bars, config.schwab);
            data = res.bars;
        }

        if (data && data.length > 0) {
            // ─── CLEAN LIVE PRICE STITCH ───
            // Never discard real historical bars or fabricate synthetic/random-walk candles.
            const lastBar = data[data.length - 1];
            const now = Date.now();
            const timeframeMs = (tf === '1h') ? 60 * 60 * 1000 : (tf === '1w') ? 7 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
            const isActiveSession = marketSession === 'REG' || marketSession === 'PRE' || marketSession === 'POST';

            if (livePrice > 0) {
                const isWithinTimeframe = (now - lastBar.time) < timeframeMs;

                if (isWithinTimeframe) {
                    // Update current active bar cleanly
                    data = [...data];
                    data[data.length - 1] = {
                        ...lastBar,
                        close: livePrice,
                        high: Math.max(lastBar.high, livePrice),
                        low: Math.min(lastBar.low, livePrice),
                        volume: Math.max(lastBar.volume, liveVolume || 0)
                    };
                } else if (isActiveSession) {
                    // Only append a new partial bar during an active market session
                    data = [...data, {
                        time: now,
                        open: lastBar.close,
                        high: Math.max(lastBar.close, livePrice),
                        low: Math.min(lastBar.close, livePrice),
                        close: livePrice,
                        volume: liveVolume || 100
                    }];
                }
            }

            const vwapAnchor: any = (tf === '1w') ? 'yearly' : (tf === '1d') ? 'weekly' : 'daily';
            const indicators = calculateIndicators(data, vwapAnchor);
            const last = indicators[indicators.length - 1];

            // Calculate % distance from EMAs
            const getDiff = (price: number, ema: number | undefined) => ema ? ((price - ema) / ema) * 100 : 0;
            const ema9Diff = getDiff(last.close, last.ema9);
            const ema21Diff = getDiff(last.close, last.ema21);
            const ema50Diff = getDiff(last.close, last.ema50);
            const ema200Diff = getDiff(last.close, last.ema200);

            // Check if "Near" (within 0.5%)
            const isNear = [Math.abs(ema9Diff), Math.abs(ema21Diff), Math.abs(ema50Diff), Math.abs(ema200Diff)].some(d => d < 0.5);

            // Determine Trend using unified confluence logic
            const score = calculateConfluenceScore(last);
            const trend = score.trend;

            const macdData = last.macd ? {
                macd: last.macd.MACD || 0,
                signal: last.macd.signal || 0,
                histogram: last.macd.histogram || 0
            } : null;

            const bbData = last.bollinger ? {
                upper: last.bollinger.upper || 0,
                lower: last.bollinger.lower || 0,
                middle: last.bollinger.middle || 0,
                pb: last.bollinger.pb || 0
            } : null;

            results.push({
                timeframe: tf,
                open: last.open,
                close: last.close,
                ema9: last.ema9 || null,
                ema21: last.ema21 || null,
                ema50: last.ema50 || null,
                ema200: last.ema200 || null,
                rsi: last.rsi14 || null,
                adx: last.adx14 || null,
                trend,
                macd: macdData,
                bollinger: bbData,
                vwap: last.vwap || null,
                fvg: last.fvg,
                priceRelToEma: {
                    ema9: ema9Diff,
                    ema21: ema21Diff,
                    ema50: ema50Diff,
                    ema200: ema200Diff,
                    isNear
                },
                divergence: (() => {
                    const last5 = indicators.slice(-5).reverse();
                    const found = last5.find(ind => ind.divergence && ind.divergence.type !== 'NONE');
                    return found ? found.divergence : { type: 'NONE' };
                })()
            });
        }
    }));

    const order: Record<string, number> = { '1h': 1, '4h': 2, '1d': 3, '1w': 4 };
    results.sort((a, b) => (order[a.timeframe] ?? 9) - (order[b.timeframe] ?? 9));

    // BUG FIX: `latestDaily` (above) is a snapshot computed from `dailyData` BEFORE the
    // hybrid live-price merge at line ~411-434 mutates/appends to that same array. If the
    // historical-bars vendor hasn't posted today's official close yet by the time this runs,
    // `latestDaily.close` is actually YESTERDAY's close, not today's — e.g. observed showing
    // AMAT's headerPrice as $588.97 (yesterday) while the real regular close was $668 (+13.5%),
    // a swing big enough to look like a data error to anyone glancing at the dashboard.
    // Read from `dailyData`'s last bar AFTER the merge instead, so headerPrice reflects the
    // best available regular/extended close rather than a stale pre-merge snapshot.
    const headerPrice = dailyData[dailyData.length - 1].close;
    // For OFF sessions, currentPrice should be the post-market price from Yahoo if possible,
    // but the hybrid stitch logic already uses livePrice (which is post-market in OFF sessions)

    // Ensure currentPrice reflects the most recent data (Post-Market)
    // while headerPrice stays as the Regular Close

    const liveSource = liveData?.source || 'Historical Only';
    const sourceString = liveSource === 'Public.com' ? `Public.com Live + ${dataOrigin}` : `${liveSource} + ${dataOrigin}`;

    return {
        symbol,
        currentPrice,
        headerPrice,
        timeframes: results,
        metrics: {
            atr: dailyAtr,
            avgVolume1y: Math.round(avgVolume),
            volumeDiff: volDiff,
            volatility: currentPrice > 0 ? (dailyAtr / currentPrice) * 100 : 0,
            dayHigh: dailyData[dailyData.length - 1].high,
            dayLow: dailyData[dailyData.length - 1].low,
            beta,
            gammaSqueeze
        },
        dataSource: sourceString,
        marketSession,
        lastUpdated: Date.now()
    };
}

// ── Public entry-point with caching ───────────────────────────────────────────
export async function fetchMultiTimeframeAnalysis(
    symbol: string,
    forceRefresh: boolean = false
): Promise<MultiTimeframeAnalysis | null> {
    const key = symbol.toUpperCase();
    const now = Date.now();
    const session = publicClient.getMarketSession();
    const ttl = session === 'OFF' ? MTA_TTL_OFFHRS : MTA_TTL_MARKET;

    const cached = global._mtaCacheV2.get(key);
    if (cached) {
        if (forceRefresh && now - cached.timestamp < MTA_REFRESH_COOLDOWN_MS) {
            console.log(`⚡ [MTA Cache] Cooldown active for ${key}; serving cached analysis`);
            return cached.data;
        }
        if (!forceRefresh) {
            const isFresh =
                session === 'OFF'
                    ? !isCacheStaleOffHours(cached.timestamp)
                    : !isCacheStaleBy930AM(cached.timestamp) && (now - cached.timestamp < ttl);
            if (isFresh) {
                console.log(`⚡ [MTA Cache] Returning cached analysis for ${key} (last updated ${new Date(cached.timestamp).toLocaleTimeString()})`);
                return cached.data;
            }
        }
    }

    const existing = inFlightMta.get(key);
    if (existing) {
        return existing;
    }

    const promise = (async () => {
        const result = await _fetchMtaUncached(key);
        if (result) {
            if (global._mtaCacheV2.size >= 250 && !global._mtaCacheV2.has(key)) {
                const oldestKey = global._mtaCacheV2.keys().next().value;
                if (oldestKey) global._mtaCacheV2.delete(oldestKey);
            }
            global._mtaCacheV2.set(key, { data: result, timestamp: Date.now() });
        }
        return result;
    })().finally(() => {
        inFlightMta.delete(key);
    });

    inFlightMta.set(key, promise);
    return promise;
}

// Deprecated but kept for internal compatibility
async function fetchMarketData(symbol: string, alpacaTf: string, yahooTf: string, limit: number, schwabConfig?: any) {
    const res = await fetchHistoricalData(symbol, alpacaTf, yahooTf, limit, schwabConfig);
    return res.bars;
}
