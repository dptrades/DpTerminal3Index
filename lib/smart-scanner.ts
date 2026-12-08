/**
 * Smart Market Scanner
 * Dynamically discovers high-potential stocks using multiple signals
 */

import { fetchWithTimeout } from './http';
import type { DiscoveredStock } from '../types/stock';
export type { DiscoveredStock } from '../types/stock';

// Yahoo Finance predefined screener endpoint
const YAHOO_SCREENER_URL = 'https://query1.finance.yahoo.com/v1/finance/screener/predefined/saved';

export interface ScreenerQuoteCandidate {
    symbol?: string;
    shortName?: string;
    longName?: string;
    regularMarketPrice?: number;
    preMarketPrice?: number;
    regularMarketVolume?: number;
    preMarketVolume?: number;
    averageDailyVolume10Day?: number;
    regularMarketChangePercent?: number;
    preMarketChangePercent?: number;
}

/**
 * Liquidity & quality filter for Smart Discovery candidates.
 * Excludes non-equity symbols, sub-$5 penny stocks, and illiquid micro-caps.
 */
export function isLiquidDiscoveryCandidate(quote: ScreenerQuoteCandidate): boolean {
    const sym = quote.symbol?.trim() || '';
    if (!sym || sym.includes('.') || sym.includes('-') || sym.includes('^') || sym.includes('=')) {
        return false;
    }
    const price = quote.preMarketPrice || quote.regularMarketPrice || 0;
    if (price < 5) return false;

    const avgVol = quote.averageDailyVolume10Day || quote.regularMarketVolume || 0;
    return avgVol >= 500_000;
}

/**
 * Scan for unusual volume stocks (1.5x+ average)
 */
export async function scanUnusualVolume(): Promise<DiscoveredStock[]> {
    const results: DiscoveredStock[] = [];

    try {
        const response = await fetchWithTimeout(
            `${YAHOO_SCREENER_URL}?scrIds=most_actives&count=25`,
            {
                headers: { 'User-Agent': 'Mozilla/5.0' },
                cache: 'no-store'
            },
            { timeoutMs: 8000, retries: 1 }
        );

        if (!response.ok) {
            console.error('[SmartScanner] Volume scan failed:', response.status);
            return results;
        }

        const data = await response.json();
        const quotes: ScreenerQuoteCandidate[] = data?.finance?.result?.[0]?.quotes || [];

        for (const quote of quotes) {
            if (!isLiquidDiscoveryCandidate(quote)) continue;

            const currentVolume = quote.preMarketVolume || quote.regularMarketVolume || 0;
            if (quote.averageDailyVolume10Day && currentVolume > 0) {
                const volumeRatio = currentVolume / quote.averageDailyVolume10Day;
                if (volumeRatio >= 1.5) {
                    results.push({
                        symbol: quote.symbol!,
                        name: quote.shortName || quote.longName,
                        source: 'volume',
                        signal: `${volumeRatio.toFixed(1)}x avg volume`,
                        strength: Math.min(100, Math.round(volumeRatio * 20)),
                        timestamp: new Date()
                    });
                }
            }
        }

        console.log(`[SmartScanner] Volume scan found ${results.length} stocks`);
    } catch (e) {
        console.error('[SmartScanner] Volume scan error:', e);
    }

    return results;
}

/**
 * Scan for top gainers (+5%+ momentum)
 */
export async function scanTopGainers(): Promise<DiscoveredStock[]> {
    const results: DiscoveredStock[] = [];

    try {
        const response = await fetchWithTimeout(
            `${YAHOO_SCREENER_URL}?scrIds=day_gainers&count=25`,
            {
                headers: { 'User-Agent': 'Mozilla/5.0' },
                cache: 'no-store'
            },
            { timeoutMs: 8000, retries: 1 }
        );

        if (!response.ok) return results;

        const data = await response.json();
        const quotes: ScreenerQuoteCandidate[] = data?.finance?.result?.[0]?.quotes || [];

        for (const quote of quotes) {
            if (!isLiquidDiscoveryCandidate(quote)) continue;
            const changePercent = quote.preMarketChangePercent || quote.regularMarketChangePercent || 0;
            if (changePercent >= 5) {
                results.push({
                    symbol: quote.symbol!,
                    name: quote.shortName || quote.longName,
                    source: 'technical',
                    signal: `+${changePercent.toFixed(1)}% surge`,
                    strength: Math.min(100, Math.round(changePercent * 5)),
                    timestamp: new Date()
                });
            }
        }

        console.log(`[SmartScanner] Gainers scan found ${results.length} stocks`);
    } catch (e) {
        console.error('[SmartScanner] Gainers scan error:', e);
    }

    return results;
}

/**
 * Scan for top losers (-5%+ breakdowns for PUT setups)
 */
export async function scanTopLosers(): Promise<DiscoveredStock[]> {
    const results: DiscoveredStock[] = [];

    try {
        const response = await fetchWithTimeout(
            `${YAHOO_SCREENER_URL}?scrIds=day_losers&count=25`,
            {
                headers: { 'User-Agent': 'Mozilla/5.0' },
                cache: 'no-store'
            },
            { timeoutMs: 8000, retries: 1 }
        );

        if (!response.ok) return results;

        const data = await response.json();
        const quotes: ScreenerQuoteCandidate[] = data?.finance?.result?.[0]?.quotes || [];

        for (const quote of quotes) {
            if (!isLiquidDiscoveryCandidate(quote)) continue;
            const changePercent = quote.preMarketChangePercent || quote.regularMarketChangePercent || 0;
            if (changePercent <= -5) {
                results.push({
                    symbol: quote.symbol!,
                    name: quote.shortName || quote.longName,
                    source: 'technical',
                    signal: `${changePercent.toFixed(1)}% breakdown`,
                    strength: Math.min(100, Math.round(Math.abs(changePercent) * 5)),
                    timestamp: new Date()
                });
            }
        }

        console.log(`[SmartScanner] Losers scan found ${results.length} stocks`);
    } catch (e) {
        console.error('[SmartScanner] Losers scan error:', e);
    }

    return results;
}

/**
 * Consolidate and deduplicate discovered stocks
 * Merge signals for same symbol, boost strength for multiple sources
 */
export function consolidateDiscoveries(discoveries: DiscoveredStock[]): DiscoveredStock[] {
    const symbolMap = new Map<string, DiscoveredStock>();

    for (const discovery of discoveries) {
        const existing = symbolMap.get(discovery.symbol);
        if (existing) {
            // Boost strength for multiple signals
            existing.strength = Math.min(100, existing.strength + 15);
            existing.signal = `${existing.signal} + ${discovery.signal}`;
        } else {
            symbolMap.set(discovery.symbol, { ...discovery });
        }
    }

    // Sort by strength descending
    return Array.from(symbolMap.values())
        .sort((a, b) => b.strength - a.strength);
}

/**
 * Run full smart scan - combines volume, gainers, and losers discovery
 */
export async function runSmartScan(): Promise<DiscoveredStock[]> {
    console.log('[SmartScanner] Starting full market scan...');
    const startTime = Date.now();

    const [volumeStocks, gainerStocks, loserStocks] = await Promise.all([
        scanUnusualVolume(),
        scanTopGainers(),
        scanTopLosers()
    ]);

    const allDiscoveries = [
        ...volumeStocks,
        ...gainerStocks,
        ...loserStocks
    ];

    const consolidated = consolidateDiscoveries(allDiscoveries);

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`[SmartScanner] Scan complete in ${elapsed}s. Found ${consolidated.length} unique stocks.`);

    // Return top 30 for deep analysis
    return consolidated.slice(0, 30);
}
