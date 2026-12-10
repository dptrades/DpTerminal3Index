import { env } from './env';
import { encodeSymbol, validateTicker } from './validation';
import { fetchWithTimeout } from './http';

const BASE_URL = 'https://paper-api.alpaca.markets/v2';
const DATA_URL = 'https://data.alpaca.markets/v2';

// Rate-limit protection
let alpacaThrottledUntil = 0;

export interface AlpacaBar {
    t: string; // Timestamp
    o: number; // Open
    h: number; // High
    l: number; // Low
    c: number; // Close
    v: number; // Volume
}

export async function fetchAlpacaBars(symbol: string, timeframe: '1Day' | '1Week' | '1Hour' | '15Min' | '10Min' | '5Min' = '1Day', limit: number = 100): Promise<AlpacaBar[]> {
    // Check rate-limit cooldown
    if (Date.now() < alpacaThrottledUntil) {
        console.warn(`[Alpaca] Rate limit cool-down active. Skipping ${symbol} ${timeframe}.`);
        return [];
    }
    // Fallback to provided keys if env vars fail
    const apiKey = env.ALPACA_API_KEY;
    const apiSecret = env.ALPACA_API_SECRET;

    if (!apiKey || !apiSecret) {
        if (!apiKey) console.warn(`[Alpaca] Missing API Key for ${symbol}`);
        if (!apiSecret) console.warn(`[Alpaca] Missing API Secret for ${symbol}`);
        return [];
    }

    try {
        // Correct Logic: Request a time window, but ensure API limit is high enough to capture ALL bars in that window.
        // We want the LATEST 'limit' bars.

        // Estimate bars per day based on timeframe to calculate a reasonable start date
        let barsPerDay = 1;
        if (timeframe === '1Hour') barsPerDay = 7; // 9:30 - 4:00
        else if (timeframe === '15Min') barsPerDay = 26;
        else if (timeframe === '10Min') barsPerDay = 39;
        else if (timeframe === '5Min') barsPerDay = 78;
        else if (timeframe === '1Week') barsPerDay = 0.2; // 1 bar per week

        // Calculate days back needed ~ (limit / barsPerDay) * 3.0 (Increased from 1.5 to handle IEX data gaps)
        // Example: 1000 1h bars -> 1000/7 = 142 days -> *3.0 = 426 days back.
        const daysBack = Math.ceil((limit / barsPerDay) * 3.0) + 15;

        const startDate = new Date();
        startDate.setDate(startDate.getDate() - daysBack);
        const startIso = startDate.toISOString();

        // Feed: 'sip' requires paid subscription, 'iex' is free tier.
        const feed = process.env.ALPACA_DATA_FEED === 'sip' ? 'sip' : 'iex';
        const apiLimit = Math.min(10000, Math.max(1, limit));

        const encodedSymbol = encodeSymbol(symbol);
        const url = `${DATA_URL}/stocks/${encodedSymbol}/bars?timeframe=${timeframe}&limit=${apiLimit}&start=${startIso}&sort=desc&adjustment=split&feed=${feed}`;

        console.log(`[Alpaca] Fetching ${url}`);

        const response = await fetchWithTimeout(url, {
            headers: {
                'APCA-API-KEY-ID': apiKey,
                'APCA-API-SECRET-KEY': apiSecret,
                'Content-Type': 'application/json'
            },
            cache: 'no-store'
        }, { timeoutMs: 10000, retries: 1 });

        if (!response.ok) {
            const errorText = await response.text();
            console.error(`[Alpaca] Error ${response.status}: ${errorText}`);
            if (response.status === 429) {
                alpacaThrottledUntil = Date.now() + (30 * 1000);
                console.error('[Alpaca] 🛑 Rate limit hit (429). Cooldown 30s.');
            }
            return [];
        }

        const data = await response.json();
        const allBars = Array.isArray(data.bars) ? data.bars : [];

        // sort=desc returns newest bars first; reverse so callers receive chronological ascending bars
        return [...allBars].reverse();
    } catch (e) {
        console.error("Failed to fetch Alpaca bars:", e);
        return [];
    }
}

export async function fetchAlpacaPrice(symbol: string): Promise<number | null> {
    if (Date.now() < alpacaThrottledUntil) {
        console.warn(`[Alpaca] Rate limit cool-down active. Skipping price for ${symbol}.`);
        return null;
    }
    const apiKey = env.ALPACA_API_KEY;
    const apiSecret = env.ALPACA_API_SECRET;

    if (!apiKey || !apiSecret) return null;

    try {
        const encodedSymbol = encodeSymbol(symbol);
        const url = `${DATA_URL}/stocks/${encodedSymbol}/snapshot?feed=iex`;

        const response = await fetchWithTimeout(url, {
            headers: {
                'APCA-API-KEY-ID': apiKey,
                'APCA-API-SECRET-KEY': apiSecret
            },
            cache: 'no-store'
        }, { timeoutMs: 10000, retries: 1 });

        if (!response.ok) {
            if (response.status === 429) {
                alpacaThrottledUntil = Date.now() + (30 * 1000);
                console.error('[Alpaca] 🛑 Rate limit hit (429). Cooldown 30s.');
            }
            return null;
        }

        const data = await response.json();
        // 1. Try mid-price from latest quote
        if (data.latestQuote && data.latestQuote.ap > 0 && data.latestQuote.bp > 0) {
            return (data.latestQuote.ap + data.latestQuote.bp) / 2;
        }
        // 2. Fallback to latest trade price
        if (data.latestTrade && data.latestTrade.p > 0) {
            return data.latestTrade.p;
        }
        // 3. Fallback to previous daily bar close
        if (data.prevDailyBar && data.prevDailyBar.c > 0) {
            return data.prevDailyBar.c;
        }
        return null;
    } catch (e) {
        console.error("Failed to fetch Alpaca price:", e);
        return null;
    }
}

export async function fetchMultiAlpacaBars(
    symbols: string[],
    timeframe: '1Day' | '1Week' | '1Hour' | '15Min' = '1Day',
    limit: number = 100
): Promise<Record<string, AlpacaBar[]>> {
    if (symbols.length === 0) return {};
    if (Date.now() < alpacaThrottledUntil) {
        console.warn(`[Alpaca] Rate limit cool-down active. Skipping multi bars.`);
        return {};
    }
    const apiKey = env.ALPACA_API_KEY;
    const apiSecret = env.ALPACA_API_SECRET;

    if (!apiKey || !apiSecret) return {};

    try {
        let barsPerDay = 1;
        if (timeframe === '1Hour') barsPerDay = 7;
        else if (timeframe === '15Min') barsPerDay = 26;
        else if (timeframe === '1Week' as any) barsPerDay = 0.2;

        const daysBack = Math.ceil((limit / barsPerDay) * 3.0) + 15;
        const startDate = new Date();
        startDate.setDate(startDate.getDate() - daysBack);
        const startIso = startDate.toISOString();

        const feed = process.env.ALPACA_DATA_FEED === 'sip' ? 'sip' : 'iex';
        const apiLimit = Math.min(10000, limit * 3);

        const validSymbols = symbols
            .map(s => validateTicker(s))
            .filter((s): s is string => Boolean(s));
        if (validSymbols.length === 0) return {};

        const symbolsStr = validSymbols.map(s => encodeURIComponent(s)).join(',');
        const baseUrl = `${DATA_URL}/stocks/bars?symbols=${symbolsStr}&timeframe=${timeframe}&limit=${apiLimit}&start=${startIso}&adjustment=split&feed=${feed}`;

        console.log(`[Alpaca] Fetching multi-bars for ${validSymbols.length} symbols: ${baseUrl}`);

        const barsMap: Record<string, AlpacaBar[]> = {};
        let pageToken: string | null = null;
        let pages = 0;

        do {
            const pagedUrl = pageToken
                ? `${baseUrl}&page_token=${encodeURIComponent(pageToken)}`
                : baseUrl;

            const response = await fetchWithTimeout(pagedUrl, {
                headers: {
                    'APCA-API-KEY-ID': apiKey,
                    'APCA-API-SECRET-KEY': apiSecret,
                    'Content-Type': 'application/json'
                },
                cache: 'no-store'
            }, { timeoutMs: 10000, retries: 1 });

            if (!response.ok) {
                const errorText = await response.text();
                console.error(`[Alpaca] Multi-bars Error ${response.status}: ${errorText}`);
                if (response.status === 429) {
                    alpacaThrottledUntil = Date.now() + (30 * 1000);
                    console.error('[Alpaca] 🛑 Rate limit hit (429). Cooldown 30s.');
                }
                break;
            }

            const data = await response.json();
            if (data.bars) {
                for (const sym of Object.keys(data.bars)) {
                    if (!barsMap[sym]) barsMap[sym] = [];
                    barsMap[sym].push(...data.bars[sym]);
                }
            }
            pageToken = data.next_page_token || null;
            pages++;
        } while (pageToken && pages < 5);

        for (const sym of Object.keys(barsMap)) {
            barsMap[sym] = barsMap[sym].slice(-limit);
        }
        return barsMap;
    } catch (e) {
        console.error("Failed to fetch multi Alpaca bars:", e);
        return {};
    }
}
