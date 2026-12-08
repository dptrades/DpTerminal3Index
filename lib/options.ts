import type { OptionRecommendation } from '../types/options';
import type { IndicatorData } from '../types/financial';
import { publicClient, PublicOptionChain } from './public-api';
import { schwabClient } from './schwab';
import { calculateConfluenceScore, calculateMultiTimeframeConfluence } from './indicators';
import { MultiTimeframeConfluenceResult } from '../types/financial';
import YahooFinance from 'yahoo-finance2';
const yahooFinance = new YahooFinance();
export type { OptionRecommendation } from '../types/options';

// In-memory cache for PCR, unusual volume, and earnings dates
declare global {
    var _pcrCache: Map<string, { data: any, timestamp: number }>;
    var _earningsCache: Map<string, { date: string | null, timestamp: number }>;
}
if (!(globalThis as any)._pcrCache) {
    (globalThis as any)._pcrCache = new Map<string, { data: any; timestamp: number }>();
}
if (!(globalThis as any)._earningsCache) {
    (globalThis as any)._earningsCache = new Map<string, { date: string | null; timestamp: number }>();
}
const PCR_CACHE_TTL = 15 * 60 * 1000; // 15 minutes (increased for reliability)
const EARNINGS_CACHE_TTL = 12 * 60 * 60 * 1000; // 12 hours

/**
 * Fetches an option chain using Public.com as primary, falling back to Schwab.
 */
export async function fetchOptionChainPrimary(
    symbol: string,
    targetExpiry?: string
): Promise<PublicOptionChain | null> {
    if (publicClient.isConfigured()) {
        try {
            const chain = await publicClient.getOptionChain(symbol, targetExpiry);
            if (chain) return chain;
        } catch (e) {
            console.warn(`[Options] Public.com chain fetch failed for ${symbol}:`, e);
        }
    }
    if (schwabClient.isConfigured()) {
        try {
            const chain = await schwabClient.getOptionChainNormalized(symbol, targetExpiry);
            if (chain) return chain;
        } catch (e) {
            console.warn(`[Options] Schwab fallback chain fetch failed for ${symbol}:`, e);
        }
    }
    return null;
}

/**
 * Fetches option Greeks using Public.com as primary, falling back to Schwab.
 */
export async function fetchOptionGreeksPrimary(optionSymbol: string) {
    if (publicClient.isConfigured()) {
        try {
            const greeks = await publicClient.getGreeks(optionSymbol);
            if (greeks) return greeks;
        } catch (e) {
            console.warn(`[Options] Public.com Greeks fetch failed for ${optionSymbol}:`, e);
        }
    }
    if (schwabClient.isConfigured()) {
        try {
            const greeks = await schwabClient.getGreeks(optionSymbol);
            if (greeks) return greeks;
        } catch (e) {
            console.warn(`[Options] Schwab fallback Greeks fetch failed for ${optionSymbol}:`, e);
        }
    }
    return null;
}

/**
 * Fetches (and 12h-caches) the next earnings date for a symbol, plus the number
 * of calendar days until it (negative if in the past, -1 if unknown).
 *
 * Extracted so the equity auto-trade entry path (app/api/auto-trade/route.ts)
 * can reuse the exact same cached lookup for its own earnings-blackout check,
 * instead of duplicating this fetch logic — see CODE_AUDIT_AND_IMPROVEMENTS.md
 * fix #1 ("port the earnings-blackout check from lib/options.ts into the
 * equity entry path").
 */
export async function getEarningsInfo(symbol: string): Promise<{ earningsDateStr: string | null; daysUntilEarnings: number }> {
    let earningsDateStr: string | null = null;
    let daysUntilEarnings = -1;
    try {
        const cached = global._earningsCache.get(symbol);
        if (cached && (Date.now() - cached.timestamp < EARNINGS_CACHE_TTL)) {
            earningsDateStr = cached.date;
        } else {
            const summary = await yahooFinance.quoteSummary(symbol, { modules: ['calendarEvents'] }) as any;
            earningsDateStr = summary?.calendarEvents?.earnings?.earningsDate?.[0] || null;
            global._earningsCache.set(symbol, { date: earningsDateStr, timestamp: Date.now() });
        }
        if (earningsDateStr) {
            const earningsDate = new Date(earningsDateStr);
            const msDiff = earningsDate.getTime() - Date.now();
            daysUntilEarnings = Math.ceil(msDiff / (1000 * 3600 * 24));
        }
    } catch (e) {
        console.error(`[Options] Error fetching earnings for ${symbol}:`, e);
    }
    return { earningsDateStr, daysUntilEarnings };
}

/**
 * Checks if the stock moved >5% on its earnings report (day of or day after).
 * Uses cleanData if provided to avoid unnecessary API requests.
 */
export async function didStockMoveOnEarnings(
    symbol: string,
    earningsDateStr: string,
    cleanData?: any[],
    direction?: 'CALL' | 'PUT' | 'WAIT'
): Promise<boolean> {
    try {
        let quotes = cleanData;

        // If cleanData is not provided or empty, fetch historical daily chart
        if (!quotes || quotes.length === 0) {
            console.log(`[Options] didStockMoveOnEarnings: Fetching daily chart for ${symbol}`);
            const chartData = await (yahooFinance.chart(symbol, {
                period1: new Date(Date.now() - 15 * 24 * 3600 * 1000), // last 15 days
                interval: '1d'
            }) as Promise<any>).catch(() => null);

            if (chartData?.quotes) {
                quotes = chartData.quotes.map((q: any) => ({
                    time: new Date(q.date).getTime(),
                    open: q.open,
                    high: q.high,
                    low: q.low,
                    close: q.close,
                    volume: q.volume
                }));
            }
        }

        if (!quotes || quotes.length < 2) return false;

        const earningsTime = new Date(earningsDateStr).getTime();
        const oneDayMs = 24 * 3600 * 1000;

        // Find index of the bar closest to earnings date
        let closestIdx = -1;
        let minDiff = Infinity;

        for (let i = 0; i < quotes.length; i++) {
            const q = quotes[i];
            if (!q.time || q.close == null || q.open == null) continue;
            const diff = Math.abs(q.time - earningsTime);
            if (diff < minDiff) {
                minDiff = diff;
                closestIdx = i;
            }
        }

        // Make sure the closest bar is within a reasonable distance (e.g. 3 days) of the earnings date
        if (closestIdx === -1 || minDiff > 3 * oneDayMs) return false;

        const matchesDirection = (signedReturn: number): boolean => {
            if (direction === 'CALL') return signedReturn >= 0.05;
            if (direction === 'PUT') return signedReturn <= -0.05;
            return Math.abs(signedReturn) >= 0.05;
        };

        // Check the daily return on the closest bar (earnings day) and the next bar (post-earnings reaction)
        if (closestIdx > 0) {
            const prevBar = quotes[closestIdx - 1];
            if (prevBar && prevBar.close) {
                const dayReturn = (quotes[closestIdx].close - prevBar.close) / prevBar.close;
                if (matchesDirection(dayReturn)) {
                    console.log(`[Options] ${symbol}: Earnings move confirmed on earnings day (${(dayReturn * 100).toFixed(1)}%)`);
                    return true;
                }
            }
        }

        if (closestIdx + 1 < quotes.length) {
            const currBar = quotes[closestIdx];
            const nextBar = quotes[closestIdx + 1];
            if (currBar && currBar.close && nextBar && nextBar.close) {
                const nextReturn = (nextBar.close - currBar.close) / currBar.close;
                if (matchesDirection(nextReturn)) {
                    console.log(`[Options] ${symbol}: Earnings move confirmed on post-earnings reaction day (${(nextReturn * 100).toFixed(1)}%)`);
                    return true;
                }
            }
        }
    } catch (e) {
        console.error(`[Options] Error verifying earnings movement for ${symbol}:`, e);
    }
    return false;
}

// Force server rebuild: 1

export function getNextMonthlyExpiry(): string {
    const d = new Date();
    d.setHours(12, 0, 0, 0); // Normalize to noon to prevent UTC rollover issues
    d.setDate(d.getDate() + 30);
    while (d.getDay() !== 5) d.setDate(d.getDate() + 1);
    return d.toISOString().split('T')[0];
}

function roundToStrike(price: number): number {
    if (price < 50) return Math.round(price);
    if (price < 200) return Math.round(price / 5) * 5;
    return Math.round(price / 10) * 10;
}

/**
 * Calculates a ticker-specific IV proxy based on price and ATR.
 * Annulized Volatility formula: (ATR / Price) * sqrt(252)
 * We cap it to reasonable ranges (15% to 150%).
 */
export function calculateVolatilityProxy(price: number, atr?: number, symbol?: string): number {
    // If no ATR, assume a default volatility of 2.5% of price daily
    const effectiveAtr = atr || price * 0.025;
    if (price <= 0) return 0.35;

    // Annulized Volatility formula: (ATR / Price) * sqrt(252)
    const annualizedVol = (effectiveAtr / price) * Math.sqrt(252);

    // Standardize to realistic range (20% to 150%)
    return Math.min(1.5, Math.max(0.20, annualizedVol));
}

/**
 * Enhanced Options Signal Generator — v2
 * Improvements: delta-targeted strikes, IV-regime DTE + strategy selection,
 * PCR-adjusted confidence, EMA-anchored stop loss, min OI filter, rich reason strings.
 */
export async function generateOptionSignal(
    currentPrice: number,
    atr: number | undefined,
    trend: 'bullish' | 'bearish' | 'neutral',
    rsi: number,
    ema50?: number,
    indicators?: IndicatorData,
    symbol?: string,
    fundamentalConfirmations?: number,
    industryTrend?: 'bullish' | 'bearish' | 'neutral',
    socialConfirmations?: number,
    skipCache: boolean = false,
    allTimeframes?: IndicatorData[],
    cleanData?: any[]
): Promise<OptionRecommendation> {
    const effectiveAtr = (atr && !isNaN(atr) && atr > 0) ? atr : (currentPrice * 0.02);

    const confluence = indicators
        ? calculateConfluenceScore(indicators)
        : { bullScore: 0, bearScore: 0, bullSignals: [], bearSignals: [], strength: 50, trend: 'NEUTRAL' as any };
    
    // ── NEW: Multi-Timeframe Confluence ──────────────────────────────────────
    const mtc = allTimeframes ? calculateMultiTimeframeConfluence(allTimeframes) : null;
    
    const { bullScore, bearScore, bullSignals, bearSignals } = confluence;

    const isCall = (bullScore > bearScore && bullScore >= 15);
    const isPut = (bearScore > bullScore && bearScore >= 15);
    let direction: 'CALL' | 'PUT' | 'WAIT' = isCall ? 'CALL' : isPut ? 'PUT' : 'WAIT';

    // ── ADX Trend Strength Filter ──
    const ADX_THRESHOLD = 22;
    let adxFilterTriggered = false;
    if (direction !== 'WAIT' && indicators?.adx14 !== undefined && indicators.adx14 < ADX_THRESHOLD) {
        adxFilterTriggered = true;
        direction = 'WAIT';
    }

    // ── Earnings Calendar Protection & Modifier ──
    let earningsDateStr: string | null = null;
    let daysUntilEarnings = -1;
    if (symbol) {
        const info = await getEarningsInfo(symbol);
        earningsDateStr = info.earningsDateStr;
        daysUntilEarnings = info.daysUntilEarnings;
    }

    // Construct Earnings Modifier
    let zone: 'GREEN' | 'YELLOW' | 'RED' | 'POST_EARNINGS' = 'GREEN';
    let positionSizeMultiplier = 1.0;
    let confidenceFloor = 50;
    let driftBonus = 0;

    if (symbol && earningsDateStr) {
        if (daysUntilEarnings >= 0 && daysUntilEarnings <= 7) {
            zone = 'RED';
            positionSizeMultiplier = 0.0;
            confidenceFloor = 999; // Blackout
        } else if (daysUntilEarnings >= 8 && daysUntilEarnings <= 14) {
            zone = 'YELLOW';
            positionSizeMultiplier = 0.5;
            confidenceFloor = 65;
        } else if (daysUntilEarnings >= -3 && daysUntilEarnings <= -1) {
            zone = 'POST_EARNINGS';
            const movedFivePercent = await didStockMoveOnEarnings(symbol, earningsDateStr, cleanData, direction);
            if (movedFivePercent) {
                driftBonus = 5;
            }
        }
    }

    const earningsModifier = { zone, positionSizeMultiplier, confidenceFloor, driftBonus };

    let earningsFilterTriggered = false;
    if (direction !== 'WAIT' && zone === 'RED') {
        earningsFilterTriggered = true;
        direction = 'WAIT';
    }

    // ── PCR: fetch early (nearly always cached) ────────────────────────────────
    let pcr: { volumeRatio: number; oiRatio: number; totalCalls: number; totalPuts: number } | null = null;
    if (symbol) {
        try { pcr = await getPutCallRatio(symbol); } catch (_) { }
    }

    if (direction === 'WAIT') {
        const fallbackSignals = bullScore >= bearScore ? bullSignals : bearSignals;
        let waitReason = `Mixed signals. ${fallbackSignals[0] || 'Monitoring Price Action'}`;
        if (adxFilterTriggered) {
            waitReason = `Weak trend strength (ADX = ${indicators!.adx14!.toFixed(1)} is under ${ADX_THRESHOLD}). Monitoring for breakout.`;
        } else if (earningsFilterTriggered && earningsDateStr) {
            const formattedDate = new Date(earningsDateStr).toLocaleDateString();
            waitReason = `WAIT Setup: Earnings upcoming on ${formattedDate} (${daysUntilEarnings} days away). Deferring directional options due to IV crush risk.`;
        }
        return {
            type: 'WAIT', strike: 0, expiry: '', confidence: 50,
            reason: waitReason,
            technicalConfirmations: 0,
            fundamentalConfirmations: fundamentalConfirmations || 1,
            socialConfirmations: socialConfirmations || 1, dte: 30,
            earningsDate: earningsDateStr || undefined,
            earningsModifier
        };
    }

    const signals = isCall ? bullSignals : bearSignals;
    const techConfirmations = signals.length;

    // ── 1. Pre-fetch option chain (needed for IV, DTE, and delta-strike) ───────
    let chain: PublicOptionChain | null = null;
    if (symbol) {
        try {
            chain = await fetchOptionChainPrimary(symbol);
        } catch (_) { }
    }

    // ── 2. Estimate ATM IV from the live chain ─────────────────────────────────
    // Use the ATM strike's IV from the nearest expiry as our IV regime signal.
    let atmIV = calculateVolatilityProxy(currentPrice, atr, symbol); // baseline proxy
    if (chain?.options && chain.expirations?.length > 0) {
        const nearestExp = chain.expirations[0];
        const strikesSorted = Object.keys(chain.options[nearestExp] || {})
            .map(Number)
            .sort((a, b) => Math.abs(a - currentPrice) - Math.abs(b - currentPrice));
        for (const s of strikesSorted.slice(0, 3)) {
            const d = chain.options[nearestExp][s];
            const iv = d?.call?.greeks?.impliedVolatility || d?.put?.greeks?.impliedVolatility || 0;
            if (iv > 0) { atmIV = iv; break; }
        }
    }
    const highIV = atmIV > 0.45; // > 45% annualized = elevated IV regime

    // ── 3. Smart DTE selection: best practice 30-60 days ───────────────────────
    // Standard plays: 30-45 DTE
    // High IV plays: 45-60 DTE (more time to overcome premium crush, flatter theta curve)
    const dtePref = highIV ? 50 : 35;
    let expiry = getNextMonthlyExpiry();
    try {
        if (symbol) {
            const expirations = await publicClient.getOptionExpirations(symbol);
            if (expirations && expirations.length > 0) {
                const targetTime = Date.now() + dtePref * 24 * 3600 * 1000;
                expiry = expirations.reduce((prev, curr) => {
                    const prevDiff = Math.abs(new Date(prev).getTime() - targetTime);
                    const currDiff = Math.abs(new Date(curr).getTime() - targetTime);
                    return currDiff < prevDiff ? curr : prev;
                });
                console.log(`[Options] ${symbol}: DTE pref=${dtePref}d (${highIV ? 'high' : 'normal'} IV), selected expiry=${expiry}`);
            }
        }
    } catch (_) { }
    const dte = Math.ceil((new Date(expiry).getTime() - Date.now()) / (1000 * 3600 * 24));

    // ── 4. Strategy selection: single leg directional only ────────────────────
    // User explicitly requested no spreads.
    const strategyName = isCall ? 'Alpha Bull' : 'Alpha Bear';

    const marketSession = publicClient.getMarketSession();
    const isRegularMarket = marketSession === 'REG';
    // --- STRENGTHENED LIQUIDITY FLOORS ---
    // Increase volume threshold significantly to ensure liquidity
    const volumeThreshold = isRegularMarket ? 100 : 25; 
    const oiThreshold = 250; 

    // ── 5. Delta-targeted strike selection ─────────────────────────
    // Target 0.40 - 0.45Δ: best practice for directional plays (better PoP than .30, cheaper than .50)
    const atrFallbackStrike = roundToStrike(isCall
        ? currentPrice + effectiveAtr * 0.25 // More conservative default offset
        : currentPrice - effectiveAtr * 0.25);
    let intendedStrike = atrFallbackStrike;
    let realOption: any = null;
    let probabilityITM = 0.5;
    const TARGET_DELTA = 0.42; // Center of 0.40 - 0.45 range

    const tryFindDeltaStrike = (chainData: any, exp: string) => {
        if (!chainData?.options?.[exp]) return;
        const strikeKeys = Object.keys(chainData.options[exp]).map(Number).sort((a, b) => a - b);
        let closestDiff = Infinity;

        for (const strike of strikeKeys) {
            const strikeData = chainData.options[exp][strike];
            const opt = isCall ? strikeData?.call : strikeData?.put;
            if (!opt) continue;

            // ── Min Liquidity filter: ensure high-liquidity contracts ──
            if ((opt.openInterest || 0) < oiThreshold && (opt.volume || 0) < volumeThreshold) continue;

            const distPct = Math.abs(strike - currentPrice) / currentPrice;
            
            // ── Dynamic Distance Filter ──
            // Do not go further out than approx 1.5x the realized volatility proxy
            // Caps max distance to protect from buying deep OTM garbage
            const maxAllowedDistance = Math.min(0.20, atmIV * 0.25); 
            if (distPct > maxAllowedDistance) continue;

            // Resolve delta: use actual Greeks or estimate from distance
            let delta: number;
            if (opt.greeks?.delta && opt.greeks.delta !== 0) {
                delta = Math.abs(opt.greeks.delta);
            } else {
                const expDays = Math.max(1, (new Date(exp).getTime() - Date.now()) / (1000 * 3600 * 24));
                const timeToMaturity = expDays / 365;
                const distance = (currentPrice - strike) / currentPrice;
                // d1 approximation: distance / (IV * sqrt(T))
                const d1Approx = distance / (Math.max(0.1, atmIV) * Math.sqrt(timeToMaturity));
                // Normal CDF linear approximation around ATM: 0.5 + 0.4 * d1
                const callDelta = 0.5 + 0.4 * d1Approx;
                
                const rawDelta = isCall ? callDelta : (1 - callDelta);
                delta = Math.max(0.05, Math.min(0.95, rawDelta));
            }

            const diff = Math.abs(delta - TARGET_DELTA);
            if (diff < closestDiff) { closestDiff = diff; intendedStrike = strike; }
        }

        // Fetch the chosen strike's option contract
        const strikeData = chainData.options[exp][intendedStrike];
        if (strikeData) {
            const opt = isCall ? strikeData.call : strikeData.put;
            if (opt) { realOption = opt; }
        }
        console.log(`[Options] ${symbol}: Δ-targeted strike=$${intendedStrike} (ATR fallback=$${atrFallbackStrike}) @ ${exp}`);
    };

    // Attempt 1: If base chain HAS our exact target expiry, use it.
    if (chain?.options?.[expiry]) {
        tryFindDeltaStrike(chain, expiry);
    }

    // Attempt 2: If we still don't have an option, do a targeted fetch for our explicitly chosen expiry.
    if (!realOption && symbol) {
        try {
            const freshChain = await fetchOptionChainPrimary(symbol, expiry);
            if (freshChain?.options?.[expiry]) tryFindDeltaStrike(freshChain, expiry);
        } catch (_) { }
    }

    // Attempt 3: If standard chain fetch failed, fallback to whatever expiry is available in the base (cached) chain.
    if (!realOption && chain && chain.expirations) {
        const targetTime = Date.now() + dtePref * 24 * 3600 * 1000;
        
        // Find nearest valid expiration >= 14 DTE
        const fallbackExpirations = chain.expirations.filter((e: string) => {
            const days = (new Date(e).getTime() - Date.now()) / (1000 * 3600 * 24);
            return days >= 14 && chain.options?.[e];
        }).sort((a: string, b: string) => Math.abs(new Date(a).getTime() - targetTime) - Math.abs(new Date(b).getTime() - targetTime));

        for (const exp of fallbackExpirations) {
            tryFindDeltaStrike(chain, exp);
            if (realOption) break;
        }
    }

    // Recalculate DTE based exactly on which option we actually ended up finding!
    let finalExpiry = realOption?.expiration || expiry;
    let finalDte = Math.ceil((new Date(finalExpiry).getTime() - Date.now()) / (1000 * 3600 * 24));

    // ── 6. Resolve Greeks for chosen contract ──────────────────────
    if (realOption) {
        if (realOption.greeks?.delta && realOption.greeks.delta !== 0) {
            probabilityITM = Math.abs(realOption.greeks.delta);
        } else {
            // Try Public.com → Schwab for Greeks
            try {
                const greeks = await fetchOptionGreeksPrimary(realOption.symbol);
                if (greeks) {
                    realOption.greeks = greeks;
                    probabilityITM = Math.abs(greeks.delta);
                } else {
                    const distFromPrice = Math.abs(currentPrice - intendedStrike) / currentPrice;
                    probabilityITM = Math.max(0.1, 0.5 - distFromPrice * 2);
                    realOption.greeks = {
                        delta: isCall ? probabilityITM : -probabilityITM,
                        gamma: 0, theta: 0, vega: 0, rho: 0, impliedVolatility: atmIV
                    };
                }
            } catch (_) { }
        }
    }

    // ── 6.5 Tactical Flow Upgrade ──────────────────────────────────────────────
    // Check if the Discovery Engine has a highly liquid contract that matches our direction
    if (symbol) {
        try {
            // Fix: Accept an optional pre-fetched chain parameter in findTopOptions and
            // pass the chain down from the caller to avoid repeat API calls.
            // The Schwab/Public caches mitigate this in practice, but cold-start is expensive.
            // Pass minDte = 14 to prevent lotto plays from hijacking the main signal.
            const discoveryTrend = direction === 'CALL' ? 'bullish' : 'bearish';
            const topCandidates = await findTopOptions(symbol, currentPrice, discoveryTrend, rsi, skipCache, chain, 14);
            if (topCandidates.length > 0) {
                // Look for a top candidate that matches our direction and has massive volume
                const flowUpgrade = topCandidates.find(c =>
                    c.type === direction &&
                    (c.volume || 0) >= Math.max(volumeThreshold * 50, 200) // Demand heavy volume
                );

                if (flowUpgrade) {
                    // Hijack the option selection with the tactical flow pick!
                    realOption = {
                        symbol: flowUpgrade.symbol,
                        strike: flowUpgrade.strike,
                        expiration: flowUpgrade.expiry,
                        bid: flowUpgrade.contractPrice, // approx
                        ask: flowUpgrade.contractPrice,
                        last: flowUpgrade.contractPrice,
                        volume: flowUpgrade.volume,
                        openInterest: flowUpgrade.openInterest,
                        greeks: {
                            delta: isCall ? (flowUpgrade.probabilityITM || 0.5) : -(flowUpgrade.probabilityITM || 0.5),
                            impliedVolatility: flowUpgrade.iv
                        }
                    };

                    intendedStrike = flowUpgrade.strike;
                    probabilityITM = flowUpgrade.probabilityITM || probabilityITM;
                    atmIV = flowUpgrade.iv || atmIV;

                    console.log(`[Options] ${symbol}: Tactical Flow Upgrade! Using $${flowUpgrade.strike} @ ${flowUpgrade.expiry}`);
                }
            }
        } catch (_) { }
    }

    // Recalculate DTE based exactly on which option we actually ended up finding!
    finalExpiry = realOption?.expiration || expiry;
    finalDte = Math.ceil((new Date(finalExpiry).getTime() - Date.now()) / (1000 * 3600 * 24));

    // ── 7. PCR-adjusted confidence (base 50, not 60) ──────────────────────────
    // Requires real convergence of signals to reach 80+
    const rawSpread = Math.abs(bullScore - bearScore);
    let confidence = 50
        + Math.min(15, rawSpread * 0.5)                               // tech spread → up to +15
        + Math.min(9, (fundamentalConfirmations || 0) * 3)           // fundamentals → up to +9
        + Math.min(6, (socialConfirmations || 0) * 2);               // social → up to +6

    // Multi-Timeframe Alignment Bonus
    if (mtc) {
        // Boost confidence based on MT strength (scale 50-100 to 0-15 bonus)
        const mtBonus = direction === 'CALL' 
            ? Math.max(0, (mtc.score - 50) * 0.3)
            : Math.max(0, (50 - mtc.score) * 0.3);
        confidence += mtBonus;
    }

    let pcrNote = '';
    if (pcr && (pcr.totalCalls > 0 || pcr.totalPuts > 0)) {
        const pv = pcr.totalCalls === 0 && pcr.totalPuts > 0 ? 99 : pcr.volumeRatio;
        if (isCall && pv < 0.6) { confidence += 8; pcrNote = ` PCR ${pv} (bullish flow).`; }
        else if (isCall && pv > 1.0) { confidence -= 5; pcrNote = ` PCR ${pv} (bearish flow—caution).`; }
        else if (!isCall && pv > 1.0) { confidence += 8; pcrNote = ` PCR ${pv} (bearish flow aligns).`; }
        else if (!isCall && pv < 0.6) { confidence -= 5; pcrNote = ` PCR ${pv} (bullish flow—caution).`; }
        else { pcrNote = ` PCR ${pv} (neutral).`; }
    }
    // Delta quality bonus: being near optimal 0.40 - 0.45 delta adds confidence
    if (probabilityITM >= 0.35 && probabilityITM <= 0.50) confidence += 5;

    // Tactical Flow Bonus: if we matched a discovery engine pick, massive boost
    let tacticalNote = '';
    if (realOption && realOption.volume >= 200) {
        confidence += 15;
        tacticalNote = ` Validated by heavy Tactical Flow (${realOption.volume} Vol).`;
    }

    // ── Volatility Squeeze Confluence ──
    let squeezeNote = '';
    if (indicators?.squeeze) {
        confidence += 10;
        squeezeNote = ` Volatility Squeeze active (breakout potential).`;
    }

    // ── Multi-Timeframe Trend Confirmation (Weekly Alignment check) ──
    let mtcWarningNote = '';
    let mtcAlignedNote = '';
    if (mtc) {
        const weeklyTrend = mtc.timeframeDetails['1w']?.trend;
        if ((direction === 'CALL' && weeklyTrend === 'BEARISH') || (direction === 'PUT' && weeklyTrend === 'BULLISH')) {
            confidence = Math.max(50, confidence - 15);
            mtcWarningNote = ` ⚠️ Warning: Trade opposes weekly macro trend (${weeklyTrend}).`;
        } else if ((direction === 'CALL' && weeklyTrend === 'BULLISH') || (direction === 'PUT' && weeklyTrend === 'BEARISH')) {
            confidence = Math.min(99, confidence + 5);
            mtcAlignedNote = ` Aligned with weekly macro trend.`;
        }
    }

    // ── Earnings Calendar Warning Check (Earnings within Option Lifespan but > 7 days) ──
    let earningsWarning = false;
    if (daysUntilEarnings > 7 && daysUntilEarnings <= finalDte) {
        confidence -= 15;
        earningsWarning = true;
    }

    // ── Time Decay (Theta) Safeguard Check ──
    let thetaRisk: 'HIGH' | 'MODERATE' | 'NONE' = 'NONE';
    let thetaNote = '';
    if (finalDte < 7) {
        confidence -= 20;
        thetaRisk = 'HIGH';
        thetaNote = ` ⚠️ Theta Warning: Extremely short DTE (${finalDte} days). High time decay active.`;
    } else if (finalDte < 14) {
        confidence -= 10;
        thetaRisk = 'MODERATE';
        thetaNote = ` ⚠️ Theta Warning: Short DTE (${finalDte} days). Active time decay.`;
    }

    confidence = Math.min(99, Math.max(50, Math.round(confidence)));

    // ── Yellow Zone Confidence Threshold Floor ──
    let yellowZoneConfidenceFilterTriggered = false;
    if (zone === 'YELLOW' && confidence < 65) {
        yellowZoneConfidenceFilterTriggered = true;
        direction = 'WAIT';
    }

    if (direction === 'WAIT') {
        let waitReason = `Mixed signals or setup conditions not met.`;
        if (yellowZoneConfidenceFilterTriggered && earningsDateStr) {
            const formattedDate = new Date(earningsDateStr).toLocaleDateString();
            waitReason = `WAIT Setup: Yellow zone (earnings on ${formattedDate}, ${daysUntilEarnings} days away) confidence ${confidence} is below minimum threshold of 65.`;
        }
        return {
            type: 'WAIT',
            strike: realOption?.strike || intendedStrike,
            expiry: realOption?.expiration || expiry,
            confidence: Math.min(confidence, 64),
            reason: waitReason,
            technicalConfirmations: techConfirmations,
            fundamentalConfirmations: fundamentalConfirmations || 1,
            socialConfirmations: socialConfirmations || 1,
            dte: finalDte,
            earningsDate: earningsDateStr || undefined,
            earningsModifier,
            thetaRisk: 'NONE'
        };
    }

    // ── 8. EMA-anchored stop loss ──────────────────────────────────────────────
    // Use EMA-50 as a logical support/resistance floor instead of bare ATR
    let stopLoss: number;
    let takeProfit1: number;
    const spreadSellStrike: number | undefined = undefined;
    const spreadSellPrice: number | undefined = undefined;

    if (isCall) {
        const ema50Floor = (ema50 && ema50 < currentPrice && ema50 > currentPrice * 0.90)
            ? ema50 * 0.99 : currentPrice - effectiveAtr;
        stopLoss = parseFloat(Math.max(ema50Floor, currentPrice - effectiveAtr * 1.5).toFixed(2));
        takeProfit1 = parseFloat((currentPrice + effectiveAtr * 2).toFixed(2));
    } else {
        const ema50Ceiling = (ema50 && ema50 > currentPrice && ema50 < currentPrice * 1.10)
            ? ema50 * 1.01 : currentPrice + effectiveAtr;
        stopLoss = parseFloat(Math.min(ema50Ceiling, currentPrice + effectiveAtr * 1.5).toFixed(2));
        takeProfit1 = parseFloat((currentPrice - effectiveAtr * 2).toFixed(2));
    }

    // ── 9. Rich reason string ──────────────────────────────────────────────────
    const ivDisplay = ` IV ${(atmIV * 100).toFixed(0)}%.`;
    const deltaDisplay = probabilityITM ? ` Δ${probabilityITM.toFixed(2)}` : '';
    let reason = `${direction} Setup: RSI ${Math.round(rsi)}, ${signals.slice(0, 2).join(' + ') || 'Confluent signals'}.${pcrNote}${tacticalNote}${squeezeNote}${mtcAlignedNote}${ivDisplay}${deltaDisplay} ${techConfirmations} tech signals.`;
    if (earningsWarning && earningsDateStr) {
        const formattedDate = new Date(earningsDateStr).toLocaleDateString();
        reason += ` ⚠️ Warning: Option holds through earnings on ${formattedDate} (${daysUntilEarnings} days away). Plan to exit before earnings to avoid IV crush.`;
    }
    if (thetaNote) {
        reason += thetaNote;
    }
    if (mtcWarningNote) {
        reason += mtcWarningNote;
    }

    const fundamentalDetails = (fundamentalConfirmations || 0) >= 2
        ? ["Strong Earnings Growth", "Undervalued P/E Ratio", "Healthy Debt-to-Equity"]
        : ["Stable Fundamentals", "Positive Free Cash Flow"];
    const socialDetails = (socialConfirmations || 0) >= 2
        ? ["High Reddit Mention Frequency", "Positive StockTwits Sentiment", "Bullish Options Flow"]
        : ["Moderate Retail Interest", "Stable Institutional Sentiment"];

    // Sizing Warning
    const positionSizingWarning = atmIV > 0.45 
        ? "High Volatility Regime: Restrict size to 1-2% of portfolio max."
        : "Moderate Volatility: Restrict size to 3-5% of portfolio max.";

    if (!realOption) {
        let waitReason = `No liquid contract at $${intendedStrike} strike.${ivDisplay}`;
        if (earningsWarning && earningsDateStr) {
            const formattedDate = new Date(earningsDateStr).toLocaleDateString();
            waitReason += ` ⚠️ Warning: Option holds through earnings on ${formattedDate} (${daysUntilEarnings} days away).`;
        }
        if (thetaNote) {
            waitReason += thetaNote;
        }
        if (mtcWarningNote) {
            waitReason += mtcWarningNote;
        }
        return {
            type: 'WAIT', strike: intendedStrike, expiry: finalExpiry, confidence: Math.min(confidence, 65),
            reason: waitReason,
            technicalConfirmations: techConfirmations,
            fundamentalConfirmations: fundamentalConfirmations || 1,
            socialConfirmations: socialConfirmations || 1, dte: finalDte,
            earningsDate: earningsDateStr || undefined,
            positionSizingWarning,
            thetaRisk,
            earningsModifier
        };
    }

    if ((realOption.volume || 0) < volumeThreshold) {
        let waitReason = `Low liquidity at $${intendedStrike} strike. Monitoring for volume entry.`;
        if (earningsWarning && earningsDateStr) {
            const formattedDate = new Date(earningsDateStr).toLocaleDateString();
            waitReason += ` ⚠️ Warning: Option holds through earnings on ${formattedDate} (${daysUntilEarnings} days away).`;
        }
        if (thetaNote) {
            waitReason += thetaNote;
        }
        if (mtcWarningNote) {
            waitReason += mtcWarningNote;
        }
        return {
            type: 'WAIT', strike: intendedStrike, expiry: finalExpiry, confidence: Math.min(confidence, 60),
            reason: waitReason,
            technicalConfirmations: techConfirmations,
            fundamentalConfirmations: fundamentalConfirmations || 1,
            socialConfirmations: socialConfirmations || 1, dte: finalDte,
            earningsDate: earningsDateStr || undefined,
            positionSizingWarning,
            thetaRisk,
            earningsModifier
        };
    }

    const midPrice = (realOption.bid && realOption.ask)
        ? (realOption.bid + realOption.ask) / 2
        : (realOption.last || realOption.bid || realOption.ask || 0);

    const optionStopLossPrice = midPrice ? parseFloat((midPrice * 0.50).toFixed(2)) : undefined;
    const optionTakeProfitPrice = midPrice ? parseFloat((midPrice * 1.80).toFixed(2)) : undefined;

    return {
        type: direction,
        strike: realOption.strike || intendedStrike,
        expiry: realOption.expiration || expiry,
        confidence,
        reason,
        entryPrice: currentPrice,
        entryCondition: 'Limit Order',
        stopLoss,
        takeProfit1,
        strategy: strategyName,
        volume: realOption.volume,
        openInterest: realOption.openInterest,
        iv: realOption.greeks?.impliedVolatility || atmIV,
        contractPrice: midPrice,
        rsi,
        isUnusual: false,
        technicalConfirmations: techConfirmations,
        fundamentalConfirmations: fundamentalConfirmations || 1,
        socialConfirmations: socialConfirmations || 1,
        technicalDetails: [
            ...signals,
            ...(mtc ? mtc.reasons : [])
        ],
        fundamentalDetails,
        socialDetails,
        multiTimeframeConfluence: mtc || undefined,
        symbol: realOption.symbol || `${symbol}_${finalExpiry}_${realOption.strike || intendedStrike}${isCall ? 'C' : 'P'}`,
        probabilityITM: realOption.greeks?.delta ? Math.abs(realOption.greeks.delta) : probabilityITM,
        dte: finalDte,
        earningsDate: earningsDateStr || undefined,
        optionStopLossPrice,
        optionTakeProfitPrice,
        positionSizingWarning,
        thetaRisk,
        earningsModifier
    };
}





/**
 * Calculates the Put/Call ratio based on volume and open interest for a given symbol
 */
export async function getPutCallRatio(
    symbol: string,
    skipCache: boolean = false,
    preloadedChain?: Awaited<ReturnType<typeof schwabClient.getOptionChainNormalized>>
): Promise<{ volumeRatio: number, oiRatio: number, totalCalls: number, totalPuts: number } | null> {
    if (!symbol) return null;

    // 1. Check Cache (skip if chain was pre-loaded — caller already paid for the fetch)
    if (!skipCache && !preloadedChain) {
        const cached = global._pcrCache.get(symbol);
        if (cached && (Date.now() - cached.timestamp < PCR_CACHE_TTL)) {
            return cached.data;
        }
    }

    try {
        // Use pre-fetched chain if available, otherwise fetch fresh
        let chain = preloadedChain ?? null;
        if (!chain) {
            chain = await fetchOptionChainPrimary(symbol);
        }
        if (!chain) throw new Error("No chain data");

        let totalCallVolume = 0;
        let totalPutVolume = 0;
        let totalCallOI = 0;
        let totalPutOI = 0;

        for (const exp in chain.options) {
            for (const strike in chain.options[exp]) {
                const data = chain.options[exp][strike];
                if (data.call) {
                    totalCallVolume += data.call.volume || 0;
                    totalCallOI += data.call.openInterest || 0;
                }
                if (data.put) {
                    totalPutVolume += data.put.volume || 0;
                    totalPutOI += data.put.openInterest || 0;
                }
            }
        }

        const volumeRatio = totalCallVolume > 0 ? totalPutVolume / totalCallVolume : 0;
        const oiRatio = totalCallOI > 0 ? totalPutOI / totalCallOI : 0;

        const result = {
            volumeRatio: parseFloat(volumeRatio.toFixed(2)),
            oiRatio: parseFloat(oiRatio.toFixed(2)),
            totalCalls: totalCallVolume,
            totalPuts: totalPutVolume
        };

        // Only cache when we fetched fresh (not pre-loaded, which may be a subset)
        if (!preloadedChain) {
            global._pcrCache.set(symbol, { data: result, timestamp: Date.now() });
        }

        return result;
    } catch (e) {
        console.error('Error calculating Put/Call ratio:', e);
        const cached = global._pcrCache.get(symbol);
        if (cached) {
            console.warn(`[Options] Serving stale PCR data for ${symbol}`);
            return cached.data;
        }
        return null;
    }
}

/**
 * Calculates the probability of a Gamma Squeeze (0-100)
 * @param preloadedChain - Optional pre-fetched options chain. When provided, no additional
 *   network fetch is made, eliminating a redundant round-trip when the caller already has the chain.
 */
export async function calculateGammaSqueezeProbability(
    symbol: string,
    currentPrice: number,
    atr: number,
    fiftyTwoWeekHigh?: number,
    fiftyTwoWeekLow?: number,
    historicalVolatility?: number,
    preloadedChain?: Awaited<ReturnType<typeof schwabClient.getOptionChainNormalized>>
): Promise<{ score: number, details: string[] }> {
    try {
        // Use pre-fetched chain when available — avoids a second full options chain fetch
        let chain = preloadedChain ?? null;
        if (!chain) {
            chain = await fetchOptionChainPrimary(symbol);
        }

        // Compute PCR from the same chain (no separate network call)
        const pcrData = chain ? await getPutCallRatio(symbol, false, chain) : null;

        if (!pcrData || !chain) return { score: 0, details: ["Insufficient data"] };

        let score = 0;
        const details: string[] = [];

        // 1. Put/Call Ratio (40 pts) — only evaluate when call volume is actually positive
        if (pcrData.totalCalls > 0 && pcrData.volumeRatio < 0.6) {
            score += 40;
            details.push(`Heavy Call Bias (PCR ${pcrData.volumeRatio})`);
        } else if (pcrData.totalCalls > 0 && pcrData.volumeRatio < 0.75) {
            score += 20; // Partial credit
            details.push(`Moderate Call Bias (PCR ${pcrData.volumeRatio})`);
        }

        // 2. Relative Volume vs Open Interest (30 pts)
        // "Vol > 100% of Open Interest (New Money)"
        if (pcrData.totalCalls > 0 && currentPrice > 0) {
            const expiry = chain.expirations[0]; // Nearest expiry
            const strikes = chain.options[expiry];
            let nearCallOI = 0;
            let nearCallVol = 0;

            for (const strikeStr in strikes) {
                const strike = parseFloat(strikeStr);
                // Filter for "Near the Money" (+/- 5%)
                if (Math.abs(strike - currentPrice) / currentPrice < 0.05) {
                    const data = strikes[strike];
                    if (data.call) {
                        nearCallOI += data.call.openInterest || 0;
                        nearCallVol += data.call.volume || 0;
                    }
                }
            }

            // Criteria: Vol > 100% of OI with meaningful liquidity
            if (nearCallOI > 0 && nearCallVol >= 50 && nearCallVol > nearCallOI) {
                score += 30;
                details.push("Aggressive New Money (Vol > OI)");
            } else if (nearCallOI > 0 && nearCallVol >= 25 && nearCallVol > nearCallOI * 0.5) {
                score += 15; // Partial credit
                details.push("Strong Volume Flow");
            }
        }

        // 3. IV Percentile (20 pts)
        // "IV > 80th Percentile (Price Explosion Expected)"
        const ivProxy = calculateVolatilityProxy(currentPrice, atr, symbol);

        // If we have historical volatility, compare against it roughly or use raw high IV check
        // Ideally we'd have a true "IV Rank", but for now we can approximate:
        // High IV relative to HV is a sign of "pricing in a move"
        // Or just raw high IV > 60% as a proxy for >80th percentile for most stocks

        let ivScoreMatch = false;

        // Method A: IV vs HV (The "Explosion" Check)
        if (historicalVolatility && historicalVolatility > 0) {
            if (ivProxy > historicalVolatility * 1.5) { // 50% higher than realized vol
                ivScoreMatch = true;
                details.push(`High Implied Volatility (Live ${(ivProxy * 100).toFixed(0)}% vs HV ${(historicalVolatility * 100).toFixed(0)}%)`);
            }
        }

        // Method B: Raw High Volatility (Fallback for "Explosive")
        if (!ivScoreMatch && ivProxy > 0.60) {
            ivScoreMatch = true;
            details.push(`Explosive IV Levels (${(ivProxy * 100).toFixed(0)}%)`);
        }

        if (ivScoreMatch) {
            score += 20;
        }

        // 4. Proximity to Resistance (10 pts)
        // "Price within 1% of Resistance (The Trigger)"
        // We use 52-Week High as the major resistance proxy
        if (fiftyTwoWeekHigh && currentPrice > 0) {
            const distFromHigh = (fiftyTwoWeekHigh - currentPrice) / currentPrice;

            // "Within 1%" means distFromHigh < 0.01. 
            // Also covers breakout (currentPrice > high)
            if (distFromHigh < 0.01 && distFromHigh > -0.05) { // -0.05 protects against massive breakout already happened? No, let's just say "near high"
                score += 10;
                details.push("At 52-Week High Resistance Trigger");
            }
        }

        console.log(`[GammaSqz] ${symbol} calculated: Score ${score}%, Details: ${details.join(', ')}`);

        return {
            score: Math.min(100, score),
            details
        };
    } catch (e) {
        console.error("Gamma Squeeze Calc Error:", e);
        return { score: 0, details: ["Calculation error"] };
    }
}

/**
 * Finds top options plays for broader scanning
 */
export async function findTopOptions(
    symbol: string,
    currentPrice: number,
    trend: 'bullish' | 'bearish' | 'neutral',
    rsi: number = 50,
    skipCache: boolean = false,
    preloadedChain?: any,
    minDte: number = 1
): Promise<OptionRecommendation[]> {
    try {
        let chain = preloadedChain ?? null;
        if (!chain) {
            // Public.com (primary) → Schwab fallback
            chain = await fetchOptionChainPrimary(symbol);
        }
        if (!chain) return []; // Return empty if no chain found

        const candidates: Array<{ recommendation: OptionRecommendation, score: number }> = [];
        const now = new Date();
        const validExpirations = chain.expirations.filter((exp: string) => {
            const d = new Date(exp);
            const diffDays = (d.getTime() - now.getTime()) / (1000 * 3600 * 24);
            // Configurable minimum DTE based on whether this is for the main signal or discovery widget
            return diffDays >= minDte && diffDays <= 65;
        });

        const marketSession = publicClient.getMarketSession();
        const isMarketOpen = marketSession === 'REG' || marketSession === 'PRE' || marketSession === 'POST';

        for (const exp of validExpirations) {
            const strikes = chain.options[exp];
            for (const strikeStr in strikes) {
                const strike = parseFloat(strikeStr);
                const distance = currentPrice > 0 ? Math.abs(strike - currentPrice) / currentPrice : 1;

                // 1. Strict Strike Filter: Only ATM/NTM (within 10%)
                // Deep OTM lotto plays are often noise despite high volume
                if (distance > 0.10) continue;

                const data = strikes[strike];
                const types: Array<'CALL' | 'PUT'> = ['CALL', 'PUT'];
                for (const type of types) {
                    const opt = type === 'CALL' ? data.call : data.put;
                    if (!opt) continue;

                    // 2. High-Liquidity Floor
                    // Significantly higher floors for Top Options List to filter out noise
                    const volFloor = isMarketOpen ? 50 : 20;
                    const oiFloor = 200;
                    if ((opt.volume || 0) < volFloor && (opt.openInterest || 0) < oiFloor) continue;

                    // 3. Directional Alignment
                    if (trend === 'bullish' && type === 'PUT') continue;
                    if (trend === 'bearish' && type === 'CALL') continue;

                    // 4. Speculative Filter
                    const contractPrice = (opt.bid && opt.ask) ? (opt.bid + opt.ask) / 2 : (opt.last || opt.bid || opt.ask || 0);
                    if (contractPrice < 0.05) continue;

                    /**
                     * 5. Refined Scoring Logic v3 (Liquidity Optimized)
                     * - volume: significantly weighted (up to 200 pts)
                     * - openInterest: weighted for baseline liquidity (up to 100 pts)
                     * - moneyness: High weight to stay realistic (up to 100 pts)
                     * - deltaQuality: Bonus for sweet spot (up to 80 pts)
                     */
                    const deltaProxy = 0.5 - distance;
                    const volumeScore = Math.min(opt.volume || 0, 1000) * 0.2; // Up to 200 pts
                    const oiScore = Math.min(opt.openInterest || 0, 5000) * 0.02; // Up to 100 pts
                    const moneynessScore = deltaProxy * 200; // Up to 100 pts
                    
                    // Actual delta quality bonus: reward contracts in the 0.35–0.50 delta "sweet spot"
                    const actualDelta = opt.greeks?.delta ? Math.abs(opt.greeks.delta) : null;
                    const deltaQuality = actualDelta !== null
                        ? (actualDelta >= 0.35 && actualDelta <= 0.50 ? 80 : actualDelta >= 0.20 ? 30 : 0)
                        : 0;

                    const score = volumeScore + oiScore + moneynessScore + deltaQuality;

                    // Rich reason string
                    const deltaStr = actualDelta !== null ? ` Δ${actualDelta.toFixed(2)}` : '';
                    const volStr = opt.volume ? `Vol ${opt.volume.toLocaleString()}` : '';
                    const oiStr = opt.openInterest ? `OI ${opt.openInterest.toLocaleString()}` : '';
                    const reasonStr = `${type} $${strike} — ${[volStr, oiStr, deltaStr].filter(Boolean).join(', ')}.`;

                    candidates.push({
                        recommendation: {
                            type,
                            strike,
                            expiry: exp,
                            confidence: 70,
                            reason: reasonStr,
                            entryPrice: currentPrice,
                            entryCondition: "Limit Order",
                            stopLoss: type === 'CALL' ? currentPrice * 0.97 : currentPrice * 1.03,
                            takeProfit1: type === 'CALL' ? currentPrice * 1.05 : currentPrice * 0.95,
                            strategy: "Tactical Flow",
                            volume: opt.volume,
                            openInterest: opt.openInterest,
                            symbol: opt.symbol,
                            iv: calculateVolatilityProxy(currentPrice, 0, symbol),
                            contractPrice
                        },
                        score
                    });
                }
            }
        }

        const topCandidates = candidates.sort((a, b) => b.score - a.score).slice(0, 5);

        // Parallelize Greek fetching for the top candidates
        // Greeks: Use inline Greeks from chain (Schwab includes them), or fallback to individual lookups
        await Promise.all(topCandidates.map(async (candidate) => {
            const rec = candidate.recommendation;
            if (!rec.symbol) return;

            // If chain came from Schwab, Greeks may already be inline
            // Check if they're populated, otherwise fetch individually
            try {
                // Fetch Greeks via Public.com primary → Schwab fallback
                const greeks = await fetchOptionGreeksPrimary(rec.symbol);

                if (greeks) {
                    rec.iv = greeks.impliedVolatility;
                    rec.probabilityITM = Math.abs(greeks.delta);
                    rec.reason += ` (Live IV: ${(greeks.impliedVolatility * 100).toFixed(1)}%)`;
                } else {
                    rec.iv = calculateVolatilityProxy(currentPrice, 0, symbol);
                    const distFromPrice = currentPrice > 0 ? Math.abs(currentPrice - rec.strike) / currentPrice : 0;
                    rec.probabilityITM = Math.max(0.1, 0.5 - (distFromPrice * 2));
                }
            } catch (e) {
                const distFromPrice = currentPrice > 0 ? Math.abs(currentPrice - rec.strike) / currentPrice : 0;
                rec.probabilityITM = Math.max(0.1, 0.5 - (distFromPrice * 2));
            }
        }));

        const finalResults = topCandidates.map(c => c.recommendation);

        // Final sanity check: Ensure IV is not stuck at exactly 0.35 if we have price
        finalResults.forEach(rec => {
            if (rec.iv === 0.35 || !rec.iv) {
                rec.iv = calculateVolatilityProxy(currentPrice, 0, symbol);
            }
        });

        return finalResults.slice(0, 3);
    } catch (e) {
        return [];
    }
}
