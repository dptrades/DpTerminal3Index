import axios from 'axios';
import { env } from './env';
import { OHLCVData } from '../types/financial';
import { PublicOptionChain, PublicOptionData } from './public-api';

const BASE_URL = 'https://api.schwabapi.com/marketdata/v1';
const AUTH_URL = 'https://api.schwabapi.com/v1/oauth/token';

export class SchwabClient {
    private clientId: string;
    private clientSecret: string;
    private refreshToken: string | null = null;
    private accessToken: string | null = null;
    private tokenExpiry: number = 0;
    private throttledUntil: number = 0;
    private refreshPromise: Promise<string> | null = null;

    // 10-minute option chain cache
    private chainCache: Map<string, { data: PublicOptionChain; timestamp: number }> = new Map();
    private readonly CHAIN_CACHE_TTL = 10 * 60 * 1000; // 10 minutes

    // 5-minute Greeks cache
    private greeksCache: Map<string, { data: any; timestamp: number }> = new Map();
    private readonly GREEKS_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

    constructor() {
        this.clientId = env.SCHWAB_CLIENT_ID || '';
        this.clientSecret = env.SCHWAB_CLIENT_SECRET || '';
        this.refreshToken = env.SCHWAB_REFRESH_TOKEN || '';
    }

    isConfigured(): boolean {
        return !!(this.clientId && this.clientSecret && this.refreshToken);
    }

    private async refreshAccessToken(): Promise<string> {
        if (Date.now() < this.throttledUntil) return '';
        if (this.accessToken && Date.now() < this.tokenExpiry) {
            return this.accessToken;
        }

        if (!this.isConfigured()) return '';

        if (this.refreshPromise) {
            return this.refreshPromise;
        }

        this.refreshPromise = (async () => {
            try {
                const start = Date.now();
                const authHeader = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64');
                const response = await axios.post(
                    AUTH_URL,
                    new URLSearchParams({
                        grant_type: 'refresh_token',
                        refresh_token: this.refreshToken!,
                    }),
                    {
                        timeout: 8000,
                        headers: {
                            'Authorization': `Basic ${authHeader}`,
                            'Content-Type': 'application/x-www-form-urlencoded',
                            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
                        }
                    }
                );

                if (response.data.access_token) {
                    this.accessToken = response.data.access_token;
                    if (response.data.refresh_token) {
                        this.refreshToken = response.data.refresh_token;
                    }
                    // Tokens typically last 30 mins
                    this.tokenExpiry = Date.now() + (response.data.expires_in - 60) * 1000;
                    console.log(`[SchwabAPI] Token refreshed in ${Date.now() - start}ms`);
                    return this.accessToken!;
                }
            } catch (error: any) {
                if (error.response?.status === 429) {
                    this.throttledUntil = Date.now() + (30 * 1000);
                }
                console.error('[SchwabAPI] Failed to refresh token:', error.response?.data || error.message);
                if (error.response?.data && typeof error.response.data === 'object') {
                    console.error('[SchwabAPI] Error Details:', JSON.stringify(error.response.data, null, 2));
                }
            } finally {
                this.refreshPromise = null;
            }
            return '';
        })();

        return this.refreshPromise;
    }

    async getPriceHistory(symbol: string, periodType: string, period: number, frequencyType: string, frequency: number): Promise<OHLCVData[]> {
        if (Date.now() < this.throttledUntil) return [];
        const token = await this.refreshAccessToken();
        if (!token) return [];

        try {
            const start = Date.now();
            const response = await axios.get(`${BASE_URL}/pricehistory`, {
                timeout: 8000,
                headers: { 
                    'Authorization': `Bearer ${token}`,
                    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
                },
                params: {
                    symbol,
                    periodType,
                    period,
                    frequencyType,
                    frequency,
                    needExtendedHoursData: true
                }
            });

            if (response.data && response.data.candles) {
                console.log(`[SchwabAPI] Price history for ${symbol} in ${Date.now() - start}ms (${response.data.candles.length} bars)`);
                return response.data.candles.map((c: any) => ({
                    time: c.datetime,
                    open: c.open,
                    high: c.high,
                    low: c.low,
                    close: c.close,
                    volume: c.volume
                }));
            }
        } catch (error: any) {
            if (error.response?.status === 429) {
                this.throttledUntil = Date.now() + (30 * 1000);
            }
            console.error(`[SchwabAPI] Failed to fetch price history for ${symbol}:`, error.message);
        }
        return [];
    }

    /**
     * Fetch option chain from Schwab and normalize to PublicOptionChain format.
     * Cached for 10 minutes.
     */
    async getOptionChainNormalized(symbol: string, targetExpiry?: string): Promise<PublicOptionChain | null> {
        // Check exact cache first
        const cacheKey = `${symbol}:${targetExpiry || 'ALL'}`;
        const cached = this.chainCache.get(cacheKey);
        if (cached && (Date.now() - cached.timestamp) < this.CHAIN_CACHE_TTL) {
            console.log(`[SchwabAPI] ⚡ Serving cached chain for ${symbol} (age: ${Math.round((Date.now() - cached.timestamp) / 1000)}s)`);
            return cached.data;
        }

        // If asking for a specific expiry, see if we have the "ALL" chain cached and fresh
        if (targetExpiry) {
            const allCached = this.chainCache.get(`${symbol}:ALL`);
            if (allCached && (Date.now() - allCached.timestamp) < this.CHAIN_CACHE_TTL) {
                console.log(`[SchwabAPI] ⚡ Extracting ${targetExpiry} from cached ALL chain for ${symbol}`);
                // Extract just that expiry
                const extracted: PublicOptionChain = {
                    symbol: allCached.data.symbol,
                    expirations: allCached.data.expirations.includes(targetExpiry) ? [targetExpiry] : [],
                    strikes: allCached.data.strikes,
                    options: {
                        [targetExpiry]: allCached.data.options[targetExpiry] || {}
                    }
                };
                // Cache this specific slice so next time it hits the exact cache
                this.chainCache.set(cacheKey, { data: extracted, timestamp: Date.now() });
                return extracted;
            }
        }

        if (Date.now() < this.throttledUntil) return null;
        const token = await this.refreshAccessToken();
        if (!token) return null;

        try {
            const start = Date.now();
            const params: any = { symbol, contractType: 'ALL' };
            if (targetExpiry) {
                params.fromDate = targetExpiry;
                params.toDate = targetExpiry;
            }

            const response = await axios.get(`${BASE_URL}/chains`, {
                timeout: 8000,
                headers: { 
                    'Authorization': `Bearer ${token}`,
                    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
                },
                params
            });

            const raw = response.data;
            if (!raw || raw.status === 'FAILED') {
                console.warn(`[SchwabAPI] Option chain failed for ${symbol}`);
                return null;
            }

            // Normalize Schwab format → PublicOptionChain format
            const normalized = this.normalizeSchwabChain(raw, symbol);
            console.log(`[SchwabAPI] Option chain for ${symbol} in ${Date.now() - start}ms (${normalized.expirations.length} expirations, ${normalized.strikes.length} strikes)`);

            // Cache the result
            this.chainCache.set(cacheKey, { data: normalized, timestamp: Date.now() });

            return normalized;
        } catch (error: any) {
            if (error.response?.status === 429) {
                this.throttledUntil = Date.now() + (30 * 1000);
                console.error('[SchwabAPI] 🛑 Rate limit hit (429). Cooldown 30s.');
            }
            console.error(`[SchwabAPI] Failed to fetch option chain for ${symbol}:`, error.message);
            return null;
        }
    }

    /**
     * Convert Schwab's callExpDateMap/putExpDateMap format to the PublicOptionChain format
     * used throughout the app.
     */
    private normalizeSchwabChain(raw: any, symbol: string): PublicOptionChain {
        const options: PublicOptionChain['options'] = {};
        const expirationsSet = new Set<string>();
        const strikesSet = new Set<number>();

        // Process calls
        if (raw.callExpDateMap) {
            for (const expKey in raw.callExpDateMap) {
                // Schwab key format: "2026-03-20:31" (date:daysToExpiration)
                const expDate = expKey.split(':')[0];
                expirationsSet.add(expDate);

                if (!options[expDate]) options[expDate] = {};

                const strikeMap = raw.callExpDateMap[expKey];
                for (const strikeStr in strikeMap) {
                    const strike = parseFloat(strikeStr);
                    strikesSet.add(strike);

                    if (!options[expDate][strike]) {
                        options[expDate][strike] = { call: null, put: null };
                    }

                    const schwabOpt = Array.isArray(strikeMap[strikeStr])
                        ? strikeMap[strikeStr][0]
                        : strikeMap[strikeStr];

                    if (schwabOpt) {
                        options[expDate][strike].call = this.normalizeSchwabOption(schwabOpt, strike, expDate, 'CALL');
                    }
                }
            }
        }

        // Process puts
        if (raw.putExpDateMap) {
            for (const expKey in raw.putExpDateMap) {
                const expDate = expKey.split(':')[0];
                expirationsSet.add(expDate);

                if (!options[expDate]) options[expDate] = {};

                const strikeMap = raw.putExpDateMap[expKey];
                for (const strikeStr in strikeMap) {
                    const strike = parseFloat(strikeStr);
                    strikesSet.add(strike);

                    if (!options[expDate][strike]) {
                        options[expDate][strike] = { call: null, put: null };
                    }

                    const schwabOpt = Array.isArray(strikeMap[strikeStr])
                        ? strikeMap[strikeStr][0]
                        : strikeMap[strikeStr];

                    if (schwabOpt) {
                        options[expDate][strike].put = this.normalizeSchwabOption(schwabOpt, strike, expDate, 'PUT');
                    }
                }
            }
        }

        return {
            symbol,
            expirations: Array.from(expirationsSet).sort(),
            strikes: Array.from(strikesSet).sort((a, b) => a - b),
            options
        };
    }

    private cleanGreek(val: unknown): number {
        return typeof val === 'number' && Number.isFinite(val) && val > -900 && val < 900 ? val : 0;
    }

    private cleanIV(val: unknown): number {
        return typeof val === 'number' && Number.isFinite(val) && val > 0 && val < 900 ? val / 100 : 0;
    }

    /**
     * Normalize a single Schwab option contract to PublicOptionData format
     */
    private normalizeSchwabOption(opt: any, strike: number, expDate: string, type: 'CALL' | 'PUT'): PublicOptionData {
        return {
            symbol: opt.symbol || '',
            strike,
            expiration: expDate,
            type,
            bid: opt.bid || 0,
            ask: opt.ask || 0,
            last: opt.last || opt.lastPrice || 0,
            volume: opt.totalVolume || opt.volume || 0,
            openInterest: opt.openInterest || 0,
            greeks: {
                delta: this.cleanGreek(opt.delta),
                gamma: this.cleanGreek(opt.gamma),
                theta: this.cleanGreek(opt.theta),
                vega: this.cleanGreek(opt.vega),
                rho: this.cleanGreek(opt.rho),
                impliedVolatility: this.cleanIV(opt.volatility ?? opt.impliedVolatility)
            }
        };
    }

    /**
     * Get Greeks for a specific option symbol.
     * Schwab's /quotes endpoint returns Greeks inline.
     */
    async getGreeks(symbol: string): Promise<any> {
        const cached = this.greeksCache.get(symbol);
        if (cached && (Date.now() - cached.timestamp) < this.GREEKS_CACHE_TTL) {
            return cached.data;
        }

        if (Date.now() < this.throttledUntil) return null;
        const token = await this.refreshAccessToken();
        if (!token) return null;

        try {
            const start = Date.now();
            const response = await axios.get(`${BASE_URL}/${encodeURIComponent(symbol)}/quotes`, {
                timeout: 8000,
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
                }
            });
            if (response.data && response.data[symbol]) {
                const quote = response.data[symbol];
                const q = quote.quote;
                console.log(`[SchwabAPI] Greeks for ${symbol} in ${Date.now() - start}ms`);
                const result = {
                    delta: this.cleanGreek(q?.delta),
                    gamma: this.cleanGreek(q?.gamma),
                    theta: this.cleanGreek(q?.theta),
                    vega: this.cleanGreek(q?.vega),
                    rho: this.cleanGreek(q?.rho),
                    impliedVolatility: this.cleanIV(q?.volatility),
                    lastPrice: quote.lastPrice || q?.lastPrice || 0
                };
                this.greeksCache.set(symbol, { data: result, timestamp: Date.now() });
                return result;
            }
        } catch (error: any) {
            if (error.response?.status === 429) {
                this.throttledUntil = Date.now() + (30 * 1000);
            }
            console.error(`[SchwabAPI] Failed to fetch Greeks for ${symbol}:`, error.message);
        }
        return null;
    }

    async getGreeksBatch(symbols: string[]): Promise<Record<string, any>> {
        if (symbols.length === 0) return {};

        const results: Record<string, any> = {};
        const toFetch: string[] = [];

        // Check cache first
        for (const symbol of symbols) {
            const cached = this.greeksCache.get(symbol);
            if (cached && (Date.now() - cached.timestamp) < this.GREEKS_CACHE_TTL) {
                results[symbol] = cached.data;
            } else {
                toFetch.push(symbol);
            }
        }

        if (toFetch.length === 0) return results;

        if (Date.now() < this.throttledUntil) return results;
        const token = await this.refreshAccessToken();
        if (!token) return results;

        try {
            const start = Date.now();
            console.log(`[SchwabAPI] Batch fetching Greeks for ${toFetch.length} options...`);
            const response = await axios.get(`${BASE_URL}/quotes`, {
                headers: { 
                    'Authorization': `Bearer ${token}`,
                    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
                },
                params: {
                    symbols: toFetch.join(',')
                }
            });

            if (response.data) {
                for (const symbol of toFetch) {
                    const quote = response.data[symbol];
                    if (quote) {
                        const q = quote.quote;
                        const result = {
                            delta: q?.delta || 0,
                            gamma: q?.gamma || 0,
                            theta: q?.theta || 0,
                            vega: q?.vega || 0,
                            rho: q?.rho || 0,
                            impliedVolatility: (q?.volatility || 0) / 100,
                            lastPrice: quote.lastPrice || q?.lastPrice || 0
                        };
                        this.greeksCache.set(symbol, { data: result, timestamp: Date.now() });
                        results[symbol] = result;
                    }
                }
                console.log(`[SchwabAPI] Batch Greeks for ${toFetch.length} options in ${Date.now() - start}ms`);
            }
        } catch (error: any) {
            if (error.response?.status === 429) {
                this.throttledUntil = Date.now() + (30 * 1000);
            }
            console.error(`[SchwabAPI] Failed to fetch batch Greeks:`, error.message);
        }

        return results;
    }

    // Legacy method kept for backward compat (used in market-data.ts waterfall)
    async getOptionChain(symbol: string): Promise<any> {
        return this.getOptionChainNormalized(symbol);
    }
}

export const schwabClient = new SchwabClient();
