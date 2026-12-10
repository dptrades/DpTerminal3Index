import { NextRequest, NextResponse } from 'next/server';
import YahooFinance from 'yahoo-finance2';
import { GoogleGenerativeAI } from "@google/generative-ai";
import { calculateIndicators } from '@/lib/indicators';
import { fetchAlpacaBars, fetchAlpacaPrice } from '@/lib/alpaca';
import { publicClient } from '@/lib/public-api';
import { finnhubClient } from '@/lib/finnhub';
import { getPutCallRatio } from '@/lib/options';
import { encodeSymbol } from '@/lib/validation';
import { fetchWithTimeout } from '@/lib/http';
import { isCacheStaleOffHours, isMarketHoliday } from '@/lib/refresh-utils';
import fs from 'fs';
import path from 'path';

const ALLOWED_BENCHMARKS = new Set(['SPY', 'QQQ', 'IWM', 'DIA']);
const ALLOWED_MODES = new Set(['POSITIONAL', 'TACTICAL', 'SWING', 'INTRADAY']);

const yahooFinance = new YahooFinance();
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");

import { saveToBlob, getFromBlob, updateBlobAtomic } from '@/lib/blob-storage';

const RELATIVE_HISTORY_PATH = 'data/terminal_history.json';
const RELATIVE_CACHE_PATH = 'data/terminal_cache.json';

async function loadHistory(): Promise<Record<string, number[]>> {
  return getFromBlob<Record<string, number[]>>(RELATIVE_HISTORY_PATH, {});
}

async function saveHistory(history: Record<string, number[]>) {
  try {
    await saveToBlob(RELATIVE_HISTORY_PATH, history);
  } catch (e) { console.error("[Terminal] Failed to save history", e); }
}

// ── 60-second response cache (key = `${benchmark}-${mode}`) ────────────────────
const CACHE_TTL_MS = 60_000;
const TERMINAL_OFFHOURS_COOLDOWN_MS = 2 * 60 * 1000;
const TERMINAL_LIVE_COOLDOWN_MS = 15_000;
interface CacheEntry { data: any; ts: number; }
const apiCache = new Map<string, CacheEntry>();

function getCachedEntry(key: string): CacheEntry | null {
  const entry = apiCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL_MS) { apiCache.delete(key); return null; }
  return entry;
}
function setCache(key: string, data: any) {
  apiCache.set(key, { data, ts: Date.now() });
}

// ── Alpaca bar → our bar format ──────────────────────────────────────────────
function alpacaToBar(b: any) {
  return { time: new Date(b.t).getTime(), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v };
}

// ── Finnhub single quote (VIX, TNX, DXY proxies) ────────────────────────────
async function fetchFinnhubQuote(symbol: string): Promise<{ price: number; changePercent: number } | null> {
  try {
    const d = await finnhubClient.getQuote(symbol);
    if (!d || !d.c) return null;
    return { price: d.c, changePercent: d.dp ?? 0 };
  } catch { return null; }
}

// ── Alpaca latest quote (ETF price + change%) ────────────────────────────────
async function fetchAlpacaQuote(symbol: string): Promise<{ price: number; changePercent: number; changeAmount: number } | null> {
  try {
    const apiKey = process.env.ALPACA_API_KEY || '';
    const apiSecret = process.env.ALPACA_API_SECRET || '';
    if (!apiKey || !apiSecret) return null;
    const encodedSymbol = encodeSymbol(symbol);
    // Use snapshot which includes prev_daily_bar for change%
    const res = await fetchWithTimeout(
      `https://data.alpaca.markets/v2/stocks/${encodedSymbol}/snapshot?feed=iex`,
      { headers: { 'APCA-API-KEY-ID': apiKey, 'APCA-API-SECRET-KEY': apiSecret }, cache: 'no-store' },
      { timeoutMs: 8000, retries: 1 }
    );
    if (!res.ok) return null;
    const d = await res.json();
    const price = d.latestTrade?.p || d.latestQuote?.ap || null;
    const prevClose = d.prevDailyBar?.c || null;
    if (!price) return null;
    const changeAmount = prevClose ? price - prevClose : 0;
    const changePercent = prevClose ? (changeAmount / prevClose) * 100 : 0;
    return { price, changePercent, changeAmount };
  } catch { return null; }
}

// ── Technical snapshot: Alpaca 1h + daily + weekly bars → indicators ───────────────
async function getTechnicalSnapshot(symbol: string) {
  try {
    // Fetch 1h (400 bars), daily (365 bars), and weekly (260 bars ≈ 5 years) from Alpaca
    const [alpaca1h, alpacaDaily, alpacaWeekly] = await Promise.all([
      fetchAlpacaBars(symbol, '1Hour', 400),
      fetchAlpacaBars(symbol, '1Day', 365),
      fetchAlpacaBars(symbol, '1Week', 260),
    ]);

    // Convert to standard bar format
    const h1Bars = alpaca1h.map(alpacaToBar).filter(b => b.close);
    const dailyBars = alpacaDaily.map(alpacaToBar).filter(b => b.close);
    const weeklyBars = alpacaWeekly.map(alpacaToBar).filter(b => b.close);

    const latestDailyBar = dailyBars[dailyBars.length - 1];
    const isStaleDaily =
      !latestDailyBar || Date.now() - latestDailyBar.time > 5 * 24 * 60 * 60 * 1000;

    if (dailyBars.length < 30 || isStaleDaily) {
      console.warn(
        `[Terminal] Alpaca bars ${dailyBars.length < 30 ? 'insufficient' : 'stale'} for ${symbol}, falling back to Yahoo`
      );
      return getTechnicalSnapshotYahoo(symbol);
    }

    const h1Indicators = calculateIndicators(h1Bars);
    const dailyIndicators = calculateIndicators(dailyBars);
    const weeklyIndicators = calculateIndicators(weeklyBars);

    const latestH1 = h1Indicators[h1Indicators.length - 1];
    const latestDaily = dailyIndicators[dailyIndicators.length - 1];
    const latestWeekly = weeklyIndicators[weeklyIndicators.length - 1];

    const avgVolume = dailyBars.slice(-20).reduce((acc, b) => acc + b.volume, 0) / 20;
    const relVolume = avgVolume > 0 ? latestDaily.volume / avgVolume : 1;

    const bb = latestDaily.bollinger;
    const bbWidth = bb?.upper && bb?.lower && bb?.middle
      ? ((bb.upper - bb.lower) / bb.middle * 100) : null;

    const macd = latestDaily.macd;
    const macdBullish = macd?.MACD !== undefined && macd?.signal !== undefined
      ? macd.MACD > macd.signal : null;

    const divergence = latestDaily.divergence;

    return { 
      h1: latestH1, 
      daily: latestDaily, 
      weekly: latestWeekly, 
      relVolume, 
      bbWidth, 
      macdBullish, 
      divergence,
      multiDivergence: {
        h1: latestH1?.divergence,
        daily: latestDaily?.divergence,
        weekly: latestWeekly?.divergence
      }
    };
  } catch (e) {
    console.error(`[Terminal] Alpaca snapshot failed for ${symbol}, falling back to Yahoo:`, e);
    return getTechnicalSnapshotYahoo(symbol);
  }
}

// ── Fallback: Yahoo Finance bars ─────────────────────────────────────────────
async function getTechnicalSnapshotYahoo(symbol: string) {
  try {
    const [h1Chart, dailyChart, weeklyChart] = await Promise.all([
      yahooFinance.chart(symbol, { period1: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000), interval: '1h' }),
      yahooFinance.chart(symbol, { period1: new Date(Date.now() - 365 * 24 * 60 * 60 * 1000), interval: '1d' }),
      yahooFinance.chart(symbol, { period1: new Date(Date.now() - 365 * 5 * 24 * 60 * 60 * 1000), interval: '1wk' })
    ]);
    const toBar = (q: any) => ({ time: new Date(q.date).getTime(), open: q.open, high: q.high, low: q.low, close: q.close, volume: q.volume });
    
    const h1Bars = (h1Chart.quotes || []).map(toBar).filter(q => q.close) as any[];
    const dailyBars = (dailyChart.quotes || []).map(toBar).filter(q => q.close) as any[];
    const weeklyBars = (weeklyChart.quotes || []).map(toBar).filter(q => q.close) as any[];
    
    const h1Indicators = calculateIndicators(h1Bars);
    const dailyIndicators = calculateIndicators(dailyBars);
    const weeklyIndicators = calculateIndicators(weeklyBars);
    
    const latestH1 = h1Indicators[h1Indicators.length - 1];
    const latestDaily = dailyIndicators[dailyIndicators.length - 1];
    const latestWeekly = weeklyIndicators[weeklyIndicators.length - 1];
    
    const avgVolume = dailyBars.slice(-20).reduce((acc: number, b: any) => acc + b.volume, 0) / 20;
    const relVolume = latestDaily.volume / avgVolume;
    
    const bb = latestDaily.bollinger;
    const bbWidth = bb?.upper && bb?.lower && bb?.middle ? ((bb.upper - bb.lower) / bb.middle * 100) : null;
    
    const macd = latestDaily.macd;
    const macdBullish = macd?.MACD !== undefined && macd?.signal !== undefined ? macd.MACD > macd.signal : null;
    
    const divergence = latestDaily.divergence;
    
    return { 
      h1: latestH1, 
      daily: latestDaily, 
      weekly: latestWeekly, 
      relVolume, 
      bbWidth, 
      macdBullish, 
      divergence,
      multiDivergence: {
        h1: latestH1?.divergence,
        daily: latestDaily?.divergence,
        weekly: latestWeekly?.divergence
      }
    };
  } catch (e) {
    console.error(`Yahoo snapshot failed for ${symbol}:`, e);
    return null;
  }
}

// ── Market Status (ET Time) ──────────────────────────────────────────────────
function getMarketStatus() {
  const now = new Date();
  const nyDate = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const day = nyDate.getDay();
  const isWeekend = day === 0 || day === 6;
  const holiday = isMarketHoliday(nyDate);
  const totalMinutes = nyDate.getHours() * 60 + nyDate.getMinutes();
  const openMinutes = 9 * 60 + 30; // 09:30
  const closeMinutes = 16 * 60; // 16:00

  const isOpen = !isWeekend && !holiday && totalMinutes >= openMinutes && totalMinutes < closeMinutes;
  return { isOpen, label: isOpen ? 'LIVE' : 'MARKET CLOSED' };
}

// ── Persistence: Full Terminal Cache ──────────────────────────────────────────
async function saveTerminalCache(key: string, data: any) {
  try {
    await updateBlobAtomic<Record<string, any>>(RELATIVE_CACHE_PATH, {}, (cache) => ({
      ...cache,
      [key]: { ...data, cachedAt: new Date().toISOString() },
    }));
  } catch (e) {
    console.error("Cache save failed:", e);
  }
}

async function getTerminalCache(key: string) {
  try {
    const cache = await getFromBlob<Record<string, any>>(RELATIVE_CACHE_PATH, {});
    const entry = cache[key];
    if (!entry) return null;
    return entry;
  } catch (e) {
    return null;
  }
}

function isCacheValid(entry: any, ttlMs: number) {
  if (!entry || !entry.cachedAt) return false;
  const age = Date.now() - new Date(entry.cachedAt).getTime();
  return age < ttlMs;
}

// ── Sector trending: use Alpaca 30-day bars → check vs 20d avg ───────────────
async function getSectorTrending(symbol: string): Promise<boolean> {
  try {
    const bars = await fetchAlpacaBars(symbol, '1Day', 25);
    if (bars.length < 21) return false;
    const closes = bars.map(b => b.c);
    const avg20 = closes.slice(-21, -1).reduce((a, c) => a + c, 0) / 20;
    return closes[closes.length - 1] > avg20;
  } catch {
    return false;
  }
}

// ── VIX 52-week percentile via Yahoo ^VIX ──────────────────────────────────────
async function getVixPercentile(currentVix: number): Promise<number> {
  try {
    const chart = await yahooFinance.chart('^VIX', { period1: new Date(Date.now() - 365 * 24 * 60 * 60 * 1000), interval: '1d' });
    if (!chart || !chart.quotes || chart.quotes.length < 50) return 50;
    const closes = chart.quotes.map(q => q.close).filter(c => c !== null && c !== undefined) as number[];
    if (closes.length < 50) return 50;
    const below = closes.filter(c => c < currentVix).length;
    return Math.round((below / closes.length) * 100);
  } catch {
    return 50; // default to median if unavailable
  }
}

// ── S&P 500 breadth internals — computed from a representative 50-stock basket ─
const SP500_BASKET = [
  'AAPL','MSFT','NVDA','AMZN','META','GOOGL','TSLA','AVGO','JPM','WMT',
  'MA','UNH','XOM','PG','ORCL','JNJ','HD','V','COST','MRK',
  'BAC','ABBV','NFLX','CRM','AMD','LLY','CVX','KO','PEP','WFC',
  'ADBE','MCD','CSCO','ABT','ACN','LIN','DHR','NKE','PM','INTC',
  'TXN','QCOM','CMCSA','VZ','IBM','GE','UNP','CAT','HON','RTX',
];

async function getBreadthInternals(): Promise<{ above20: number | null; above50: number | null; above200: number | null }> {
  try {
    // Fetch 205 days of bars to cover 200-day MA + buffer, in batches of 10
    const BATCH_SIZE = 10;
    const batches: string[][] = [];
    for (let i = 0; i < SP500_BASKET.length; i += BATCH_SIZE) {
      batches.push(SP500_BASKET.slice(i, i + BATCH_SIZE));
    }

    const allBars: (any[] | null)[] = [];
    for (const batch of batches) {
      const res = await Promise.all(
        batch.map(sym => fetchAlpacaBars(sym, '1Day', 205).catch(() => null))
      );
      allBars.push(...res);
    }

    let above20Count = 0, above50Count = 0, above200Count = 0, valid = 0;

    allBars.forEach(bars => {
      if (!bars || bars.length < 25) return;
      valid++;
      const closes = bars.map((b: any) => b.c);
      const last = closes[closes.length - 1];

      const avg20  = closes.slice(-21, -1).reduce((a: number, c: number) => a + c, 0) / 20;
      const avg50  = closes.length >= 51  ? closes.slice(-51, -1).reduce((a: number, c: number) => a + c, 0) / 50  : null;
      const avg200 = closes.length >= 201 ? closes.slice(-201, -1).reduce((a: number, c: number) => a + c, 0) / 200 : null;

      if (last > avg20)  above20Count++;
      if (avg50  && last > avg50)  above50Count++;
      if (avg200 && last > avg200) above200Count++;
    });

    if (valid === 0) return { above20: null, above50: null, above200: null };
    
    return {
      above20:  Math.round((above20Count  / valid) * 100),
      above50:  Math.round((above50Count  / valid) * 100),
      above200: Math.round((above200Count / valid) * 100),
    };
  } catch {
    return { above20: null, above50: null, above200: null };
  }
}


export async function GET(request: NextRequest) {
  try {
    const searchParams = request.nextUrl.searchParams;
    const rawBenchmark = (searchParams.get('benchmark') || 'SPY').trim().toUpperCase();
    const rawMode = (searchParams.get('mode') || 'POSITIONAL').trim().toUpperCase();
    if (!ALLOWED_BENCHMARKS.has(rawBenchmark) || !ALLOWED_MODES.has(rawMode)) {
      return NextResponse.json({ error: 'Invalid benchmark or mode parameter' }, { status: 400 });
    }
    const benchmark = rawBenchmark;
    const mode = rawMode;
    const forceRefresh = searchParams.get('refresh') === 'true';
    const cacheKey = `${benchmark}_${mode}`;
    const marketStatus = getMarketStatus();

    // Serve from cache off-hours ONLY if cache is newer than last market close (and respects 2m refresh cooldown)
    if (!marketStatus.isOpen) {
      const cached = await getTerminalCache(cacheKey);
      const cachedTs = cached?.cachedAt ? new Date(cached.cachedAt).getTime() : 0;
      const withinOffCooldown = cachedTs > 0 && Date.now() - cachedTs < TERMINAL_OFFHOURS_COOLDOWN_MS;
      const canServeOffHours =
        Boolean(cached) &&
        !isCacheStaleOffHours(cachedTs) &&
        (!forceRefresh || withinOffCooldown);

      if (canServeOffHours) {
        console.log(`[Terminal] Cache hit for ${cacheKey} (market closed, fresh post-close)`);
        
        // SYNC HEADER: Get the absolute latest market prices from the global cache
        const globalMarket = await getTerminalCache('__GLOBAL_MARKET__');
        
        return NextResponse.json({
          ...cached,
          topBar: globalMarket?.topBar || cached.topBar, // Prefer global sync
          marketStatus, // CURRENT real-time status
        }, {
          headers: {
            'X-Data-Updated-At': cached.cachedAt || new Date().toISOString(),
            'X-Data-Freshness': 'POST_CLOSE',
            'X-Data-Source': 'Alpaca + Yahoo + Public.com',
          },
        });
      }
    }

    // Check 60s in-memory TTL cache during active hours (allow forceRefresh past 15s cooldown)
    const memEntry = getCachedEntry(cacheKey);
    if (memEntry && (!forceRefresh || Date.now() - memEntry.ts < TERMINAL_LIVE_COOLDOWN_MS)) {
      return NextResponse.json({ ...memEntry.data, marketStatus }, {
        headers: {
          'X-Data-Updated-At': new Date(memEntry.ts).toISOString(),
          'X-Data-Freshness': 'CACHED',
          'X-Data-Source': 'Alpaca + Yahoo + Public.com',
        },
      });
    }
    console.log(`[Terminal] Cache miss or market open — fetching fresh data for ${cacheKey}`);

    // ── Shared Market Data Logic ──
    const globalCache = await getTerminalCache('__GLOBAL_MARKET__');
    const useSharedMarket = isCacheValid(globalCache, 60_000); // 60s TTL for shared market data

    const sectorSymbols = ['XLE', 'XLI', 'XLU', 'XLK', 'XLF', 'XLV', 'XLY', 'XLP', 'XLRE', 'XLC', 'XLB'];
    const ETF_QUOTES = ['SPY', 'QQQ', 'IWM', 'VIXY', ...sectorSymbols];

    let techSnapshot, sectorData, etfQuotes, dxyData, yahooVix, yahooDxy, yahooIrx, yahooFvx, yahooTnx, yahooTyx, yahooMain, yahooEtfQuotes, publicEtfQuotes, breadthInternals, putCall: number | null = null;

    if (useSharedMarket) {
      console.log(`[Terminal] Using shared global market data for ${benchmark}`);
      // Only fetch index-specific data
      [techSnapshot, putCall] = await Promise.all([
        getTechnicalSnapshot(benchmark),
        getPutCallRatio(benchmark).then(d => d?.volumeRatio ?? null).catch(() => null)
      ]);
      
      // Map global data back to local variables for processing
      sectorData = globalCache.raw?.sectorData || [];
      etfQuotes = globalCache.raw?.etfQuotes || [];
      dxyData = globalCache.raw?.dxyData || null;
      yahooVix = globalCache.raw?.yahooVix || null;
      yahooDxy = globalCache.raw?.yahooDxy || null;
      yahooIrx = globalCache.raw?.yahooIrx || null;
      yahooFvx = globalCache.raw?.yahooFvx || null;
      yahooTnx = globalCache.raw?.yahooTnx || null;
      yahooTyx = globalCache.raw?.yahooTyx || null;
      yahooMain = globalCache.raw?.yahooMain || [];
      yahooEtfQuotes = globalCache.raw?.yahooEtfQuotes || [];
      publicEtfQuotes = globalCache.raw?.publicEtfQuotes || [];
      breadthInternals = globalCache.raw?.breadthInternals || null;
    } else {
      console.log(`[Terminal] Shared market cache stale/missing — fetching full market state`);
      [techSnapshot, sectorData, yahooEtfQuotes, publicEtfQuotes, etfQuotes, dxyData, yahooVix, yahooDxy, yahooIrx, yahooFvx, yahooTnx, yahooTyx, breadthInternals, putCall] = await Promise.all([
        getTechnicalSnapshot(benchmark),
        Promise.all(sectorSymbols.map(s => getSectorTrending(s))),
        yahooFinance.quote(ETF_QUOTES).catch(() => []),
        publicClient.getQuotes(ETF_QUOTES, forceRefresh).catch(() => []),
        Promise.all(ETF_QUOTES.map(s => fetchAlpacaQuote(s))),
        fetchAlpacaQuote('UUP').catch(() => null),
        yahooFinance.quote('^VIX').catch(() => null),
        yahooFinance.quote('DX-Y.NYB').catch(() => null),
        yahooFinance.quote('^IRX').catch(() => null),
        yahooFinance.quote('^FVX').catch(() => null),
        yahooFinance.quote('^TNX').catch(() => null),
        yahooFinance.quote('^TYX').catch(() => null),
        getBreadthInternals(),
        getPutCallRatio(benchmark).then(d => d?.volumeRatio ?? null).catch(() => null)
      ]);
      yahooMain = [];
    }

    // --- PCR Fallback to Yahoo if Schwab/Public failed ---
    if (!putCall) {
      try {
        const pcq = await yahooFinance.quote('^CPCE').catch(() => null);
        putCall = (pcq as any)?.regularMarketPrice ?? null;
      } catch { putCall = null; }
    }

    const dataMap: Record<string, { price: number; changePercent: number; changeAmount: number }> = {};

    // 1. Consolidated Yahoo quotes as primary baseline across all ETFs & indices
    const normalizedYahooEtfs = Array.isArray(yahooEtfQuotes)
      ? yahooEtfQuotes
      : yahooEtfQuotes
        ? [yahooEtfQuotes]
        : [];
    normalizedYahooEtfs.forEach((q: any) => {
      if (q?.symbol && typeof q.regularMarketPrice === 'number' && q.regularMarketPrice > 0) {
        dataMap[q.symbol] = {
          price: q.regularMarketPrice,
          changePercent: q.regularMarketChangePercent || 0,
          changeAmount: q.regularMarketChange || 0,
        };
      }
    });

    // 2. Overlay live Public.com quotes during active sessions when valid
    (Array.isArray(publicEtfQuotes) ? publicEtfQuotes : []).forEach((pq: any) => {
      if (pq?.symbol && typeof pq.price === 'number' && pq.price > 0) {
        const existing = dataMap[pq.symbol];
        dataMap[pq.symbol] = {
          price: pq.price,
          changePercent: pq.changePercent !== 0 ? pq.changePercent : (existing?.changePercent ?? 0),
          changeAmount: pq.change !== 0 ? pq.change : (existing?.changeAmount ?? 0),
        };
      }
    });

    // 3. Alpaca IEX & legacy yahooMain only as fallbacks when missing
    const fetchResults = etfQuotes as ({ price: number; changePercent: number; changeAmount: number } | null)[];
    ETF_QUOTES.forEach((sym, i) => {
      if (!dataMap[sym] && fetchResults[i]?.price) dataMap[sym] = fetchResults[i]!;
    });

    (Array.isArray(yahooMain) ? yahooMain : []).forEach((q: any) => {
      if (!dataMap[q.symbol] && q.regularMarketPrice) {
        dataMap[q.symbol] = {
          price: q.regularMarketPrice,
          changePercent: q.regularMarketChangePercent || 0,
          changeAmount: q.regularMarketChange || 0,
        };
      }
    });

    let aiData = {
      assessment: "Analyzing market internals...",
      suggestedAction: "Monitor internals.",
      riskLevel: "Moderate" as any,
      score: 5.0,
      signal: "NEUTRAL",
      executionAction: "WAIT" as any,
      entryPrice: dataMap[benchmark]?.price || 0,
      entryReason: "Await confluence confirmation.",
      techDetails: null as any
    };

    // VIX handling: Primary from Yahoo index, then Alpaca VIXY, then fallback
    const vixPrice = (yahooVix as any)?.regularMarketPrice || dataMap['VIXY']?.price || 20;
    const vixChange = (yahooVix as any)?.regularMarketChangePercent || dataMap['VIXY']?.changePercent || 0;
    const vixChangeAmount = (yahooVix as any)?.regularMarketChange || dataMap['VIXY']?.changeAmount || 0;
    const vix = vixPrice;

    const irxPrice = (yahooIrx as any)?.regularMarketPrice || 0;
    const irxChange = (yahooIrx as any)?.regularMarketChangePercent || 0;
    const fvxPrice = (yahooFvx as any)?.regularMarketPrice || 0;
    const fvxChange = (yahooFvx as any)?.regularMarketChangePercent || 0;
    const tnxPrice = (yahooTnx as any)?.regularMarketPrice || 0;
    const tnxChange = (yahooTnx as any)?.regularMarketChangePercent || 0;
    const tyxPrice = (yahooTyx as any)?.regularMarketPrice || 0;
    const tyxChange = (yahooTyx as any)?.regularMarketChangePercent || 0;

    const dxyPrice = (yahooDxy as any)?.regularMarketPrice || dxyData?.price || 100;
    const dxyChange = (yahooDxy as any)?.regularMarketChangePercent || dxyData?.changePercent || 0;

    // VIX percentile (compute after we know vix)
    const vixPercentile = await getVixPercentile(vix);

    let dailyBullEmas = 0;
    let weeklyBullEmas = 0;
    const levels = [9, 21, 50, 100, 200];

    if (!techSnapshot) {
      return NextResponse.json({ error: "Technical analysis failed" }, { status: 500 });
    }

    const { daily, weekly, relVolume, bbWidth, macdBullish, divergence, multiDivergence } = techSnapshot;
    const price = dataMap[benchmark]?.price || daily.close;
    const rsi = daily.rsi14 || 50;

    levels.forEach(lvl => {
      const d = (daily as any)[`ema${lvl}`];
      const w = (weekly as any)[`ema${lvl}`];
      if (d && price > d) dailyBullEmas++;
      if (w && price > w) weeklyBullEmas++;
    });

    const dailyTrendScore = (dailyBullEmas / 5) * 100;
    const weeklyTrendScore = (weeklyBullEmas / 5) * 100;

    let momentumWeight = 50;
    if (rsi > 40 && rsi < 70) momentumWeight = 85;
    else if (rsi >= 70) momentumWeight = 30;
    else if (rsi <= 30) momentumWeight = 60;
    if (relVolume > 1.2 && daily.ema9 && price > daily.ema9) momentumWeight += 10;
    
    // RSI Divergence Impact (Daily)
    if (divergence?.type === 'BULLISH') momentumWeight += 15;
    if (divergence?.type === 'BEARISH') momentumWeight -= 15;

    const momentumScore = Math.max(0, Math.min(100, momentumWeight));

    const volatilityScore = Math.max(0, Math.min(100, 100 - (vix - 15) * (100 / 15)));

    const positiveSectors = sectorSymbols.filter(sym => (dataMap[sym]?.changePercent ?? 0) > 0);
    let breadthScore = (positiveSectors.length / sectorSymbols.length) * 100;
    
    if (breadthInternals && (breadthInternals as any).above50 !== null && (breadthInternals as any).above200 !== null) {
      const internalScore = ((breadthInternals as any).above50 + (breadthInternals as any).above200) / 2;
      breadthScore = (breadthScore * 0.4) + (internalScore * 0.6);
    }

    // Macro Score: Normalize around 50 so falling yields/dollar boost it, and rising drops it
    const avgYieldChange = (irxChange + fvxChange + tnxChange + tyxChange) / 4;
    const yieldPenalty = avgYieldChange * 15;
    const dxyPenalty = dxyChange * 15;
    const macroScore = Math.max(0, Math.min(100, 50 - (yieldPenalty + dxyPenalty)));

    // --- Mode-Aware Scoring Weights ---
    const weights = mode === 'TACTICAL'
      ? { dailyTrend: 0.25, weeklyTrend: 0.10, momentum: 0.25, volatility: 0.20, breadth: 0.10, macro: 0.10 }
      : { dailyTrend: 0.20, weeklyTrend: 0.20, momentum: 0.15, volatility: 0.15, breadth: 0.15, macro: 0.15 };

    const totalScore = Math.round(
      (dailyTrendScore * weights.dailyTrend) +
      (weeklyTrendScore * weights.weeklyTrend) +
      (momentumScore * weights.momentum) +
      (volatilityScore * weights.volatility) +
      (breadthScore * weights.breadth) +
      (macroScore * weights.macro)
    );

    // --- Scoring Weights Breakdown ---
    const scoringWeights = [
      { label: "Daily Trend", score: Math.round(dailyTrendScore), weight: Math.round(weights.dailyTrend * 100), contribution: Math.round(dailyTrendScore * weights.dailyTrend), type: dailyBullEmas >= 4 ? "positive" : dailyBullEmas >= 2 ? "warning" : "negative" },
      { label: "Weekly Trend", score: Math.round(weeklyTrendScore), weight: Math.round(weights.weeklyTrend * 100), contribution: Math.round(weeklyTrendScore * weights.weeklyTrend), type: weeklyBullEmas >= 4 ? "positive" : weeklyBullEmas >= 2 ? "warning" : "negative" },
      { label: "Momentum", score: Math.round(momentumScore), weight: Math.round(weights.momentum * 100), contribution: Math.round(momentumScore * weights.momentum), type: momentumScore >= 60 ? "positive" : momentumScore >= 40 ? "warning" : "negative" },
      { label: "Volatility", score: Math.round(volatilityScore), weight: Math.round(weights.volatility * 100), contribution: Math.round(volatilityScore * weights.volatility), type: volatilityScore >= 60 ? "positive" : "negative" },
      { label: "Breadth", score: Math.round(breadthScore), weight: Math.round(weights.breadth * 100), contribution: Math.round(breadthScore * weights.breadth), type: breadthScore >= 60 ? "positive" : breadthScore >= 40 ? "warning" : "negative" },
      { label: "Macro", score: Math.round(macroScore), weight: Math.round(weights.macro * 100), contribution: Math.round(macroScore * weights.macro), type: macroScore >= 60 ? "positive" : macroScore >= 40 ? "warning" : "negative" },
    ];

    // --- Position Sizing ---
    const positionSize = totalScore >= 70 ? "SCALE IN" : totalScore >= 55 ? "REDUCED EXPOSURE" : "RISK-OFF";
    const deployCapital = totalScore >= 60 ? "DEPLOY" : totalScore >= 45 ? "STANDBY" : "AVOID";

    // --- Signal Readiness (Execution Quality) ---
    const trendingCount = (sectorData as boolean[]).filter(Boolean).length;
    const signalReadiness = [
      { question: "Momentum Confirming?", answer: (macdBullish && rsi > 50) ? "Yes" : "No", status: (macdBullish && rsi > 50) ? "positive" : "negative", detail: macdBullish ? "MACD Aligned" : "MACD Crossed Down" },
      { question: "Structure Intact?", answer: (daily.ema50 && price > daily.ema50 && daily.ema200 && price > daily.ema200) ? "Yes" : "No", status: (daily.ema50 && price > daily.ema50) ? "positive" : "negative", detail: (daily.ema50 && price > daily.ema50) ? "Above Key EMAs" : "Below Key EMAs" },
      { question: "Dip Demand Active?", answer: (breadthScore > 50 && relVolume > 0.8) ? "Yes" : "No", status: (breadthScore > 50) ? "positive" : "negative", detail: breadthScore > 50 ? "Buyers Present" : "Sellers In Control" },
      { question: "Sector Rotation Healthy?", answer: trendingCount >= 6 ? "Yes" : "Weak", status: trendingCount >= 6 ? "positive" : trendingCount >= 4 ? "warning" : "negative", detail: `${trendingCount}/11 sectors trending` },
    ];

    // --- Event Risk Alert ---
    // Only alert if Macro is a Headwind (Rising yields or dollar) AND VIX is elevated
    const isEventRisk = (tnxChange > 2.0 || dxyChange > 0.6) && vix > 22;
    const eventAlert = isEventRisk
      ? { active: true, message: `Macro Headwinds Elevated — Yield spiking ${tnxChange.toFixed(2)}%, DXY strengthening. Reduce leverage.` }
      : null;

    // --- Score History & Delta ---
    // --- History & Delta ---
    const history = await loadHistory();
    if (!history[benchmark]) history[benchmark] = [];
    const prev = history[benchmark];
    const scoreDelta = prev.length > 0 ? totalScore - prev[prev.length - 1] : 0;
    
    // Update and persist
    prev.push(totalScore);
    if (prev.length > 30) prev.shift();
    await saveHistory(history);

    // --- EMA Divergence ---
    const emaDivergence = (dailyBullEmas <= 1 && weeklyBullEmas >= 4) || (dailyBullEmas >= 4 && weeklyBullEmas <= 1);

    // --- Conditions Checklist ---
    const checklist = [
      { label: "Price > Daily EMA50", met: !!(daily.ema50 && price > daily.ema50) },
      { label: "Price > Weekly EMA50", met: !!(weekly.ema50 && price > weekly.ema50) },
      { label: "VIX < 20", met: vix < 20 },
      { label: "RSI 40–70 (Healthy)", met: rsi >= 40 && rsi <= 70 },
      { label: "Breadth > 60%", met: breadthScore >= 60 },
      { label: "MACD Bullish", met: macdBullish === true },
      { label: "Price > D-EMA200 (Uptrend)", met: !!(daily.ema200 && price > daily.ema200) },
      { label: "Rel Volume > 1x", met: relVolume >= 1 },
    ];

    // --- AI Assessment ---
    let assessment = "Analysis in progress...";
    let suggestedAction = "Monitor internals.";
    let riskLevel: "Low" | "Moderate" | "High" | "Extreme" = "Moderate";

    if (totalScore >= 70) {
      assessment = `Market showing strong alignment across Daily and Weekly timeframes. Structural trend is intact.`;
      suggestedAction = "Active Long Exposure";
      if (vix < 20) riskLevel = "Low";
    } else if (totalScore <= 40) {
      assessment = "Trend breakdown identified. Price below major moving averages on high timeframes.";
      suggestedAction = "Preserve Capital";
      riskLevel = "High";
    } else {
      assessment = "Market consolidating near key EMA levels. Sentiment is neutral-to-cautious.";
      suggestedAction = "Wait for Clarity";
    }

    if (process.env.GEMINI_API_KEY) {
      try {
        const currentQuote = dataMap[benchmark] || { price: price, changePercent: 0, changeAmount: 0 };
        const qPct = currentQuote.changePercent;

        const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });
        const promptText = `You are a Senior Quantitative Strategist for a Tier-1 Hedge Fund. 
Analyze ${benchmark} (${mode} mode) using the provided data points. 

CONTEXT:
- Benchmark: ${benchmark}
- Current Price: $${price.toFixed(2)} (${qPct > 0 ? '+' : ''}${qPct.toFixed(2)}% vs prev close)
- Tactical Score: ${totalScore}/100
- VIX: ${vix.toFixed(2)} (${vixPercentile}th percentile - ${vixPercentile > 80 ? 'Extreme Fear/Bottoming' : vixPercentile < 20 ? 'Extreme Complacency/Exhaustion' : 'Normal'})
- Market Breadth: ${breadthScore}% (Stocks > 50MA)
- RSI (14d): ${rsi.toFixed(1)} 
- Divergences: Hourly (${multiDivergence.h1?.type || 'None'}), Daily (${multiDivergence.daily?.type || 'None'}), Weekly (${multiDivergence.weekly?.type || 'None'})
- EMA Status: Daily ${dailyBullEmas}/5 bullish | Weekly ${weeklyBullEmas}/5 bullish

MANDATE:
- Use professional finance terminology: "Secular Bullish Structural Integrity", "Demand-side Exhaustion", "Mean Reversion Bounce", "Liquidity Magnet", "Hard Ceiling Supply".
- Mention any detected RSI divergences across timeframes (Hourly/Daily/Weekly) and explain their significance in your assessment.
- Be decisive and high-conviction.

Return ONLY valid JSON with this exact structure:
{
  "score": (0.0 to 10.0),
  "signal": "STRONG BUY/BUY/NEUTRAL/SELL/STRONG SELL",
  "executionAction": "BUY" or "WAIT",
  "entryPrice": (current or target),
  "entryReason": "2 sentence expert tactical entry guidance",
  "assessment": "1 sentence strategic market regime overview",
  "riskLevel": "Low/Moderate/High/Extreme",
  "techDetails": {
    "emas": [{"text": "...", "sentiment": "positive/negative/neutral"}],
    "rsi": {"text": "...", "sentiment": "positive/negative/neutral"},
    "bb": {"text": "...", "sentiment": "positive/negative/neutral"},
    "fvg": {"text": "...", "sentiment": "positive/negative/neutral"},
    "options": {"text": "Expert interpretation of ${putCall !== null ? 'PCR ' + putCall.toFixed(2) : 'institutional flow'}...", "sentiment": "positive/negative/neutral"}
  }
}`;
        const result = await model.generateContent(promptText);
        const jsonMatch = result.response.text().match(/\{[\s\S]*\}/);
        
        if (jsonMatch) {
          try {
            const aiJson = JSON.parse(jsonMatch[0]);
            aiData = {
              ...aiJson,
              assessment: aiJson.assessment || aiJson.signal,
              suggestedAction: aiJson.signal || aiJson.suggestedAction,
              riskLevel: aiJson.riskLevel || "Moderate"
            };
          } catch (e) {
            console.error("Failed to parse Gemini AI JSON:", e);
          }
        }
      } catch (e) { console.error("Gemini error:", e); }
    }

    const finalResponse = {
      benchmark,
      mode,
      totalScore,
      deployCapital,
      positionSize,
      marketStatus: getMarketStatus(),
      scoringWeights,
      signalReadiness,
      eventAlert,
      scoreDelta,
      scoreHistory: [...(history[benchmark] || [])],
      emaDivergence,
      multiDivergence, // Include the multi-timeframe divergence data
      checklist,
      metrics: {
        dailyTrend: {
          value: Math.round(dailyTrendScore),
          status: dailyBullEmas >= 4 ? "Tactical Bull" : dailyBullEmas >= 2 ? "Neutral" : "Tactical Bear",
          type: dailyBullEmas >= 4 ? "positive" : dailyBullEmas >= 2 ? "warning" : "negative",
          subMetrics: [
            { label: "EMA Stack", value: `${dailyBullEmas}/5 Bullish`, status: dailyBullEmas >= 4 ? "positive" : "warning" },
            { label: `Short (9/21: $${daily.ema9?.toFixed(0)})`, value: (daily.ema9 && price > daily.ema9 && daily.ema21 && price > daily.ema21) ? "Holding" : "Broken", status: (daily.ema9 && price > daily.ema9) ? "positive" : "negative" },
            { label: `Mid (50/100: $${daily.ema50?.toFixed(0)})`, value: (daily.ema50 && price > daily.ema50) ? "Above" : "Below", status: (daily.ema50 && price > daily.ema50) ? "positive" : "negative" },
            { label: `Long (200: $${daily.ema200?.toFixed(0)})`, value: (daily.ema200 && price > daily.ema200) ? "Above" : "Below", status: (daily.ema200 && price > daily.ema200) ? "positive" : "negative" }
          ]
        },
        weeklyTrend: {
          value: Math.round(weeklyTrendScore),
          status: weeklyBullEmas >= 4 ? "Structural Bull" : weeklyBullEmas >= 2 ? "Neutral" : "Structural Bear",
          type: weeklyBullEmas >= 4 ? "positive" : weeklyBullEmas >= 2 ? "warning" : "negative",
          subMetrics: [
            { label: "EMA Stack", value: `${weeklyBullEmas}/5 Bullish`, status: weeklyBullEmas >= 4 ? "positive" : "warning" },
            { label: `Intermediate (21: $${weekly.ema21?.toFixed(0)})`, value: (weekly.ema21 && price > weekly.ema21) ? "Bullish" : "Bearish", status: (weekly.ema21 && price > weekly.ema21) ? "positive" : "negative" },
            { label: `Structural (50: $${weekly.ema50?.toFixed(0)})`, value: (weekly.ema50 && price > weekly.ema50) ? "Holding" : "Broken", status: (weekly.ema50 && price > weekly.ema50) ? "positive" : "negative" },
            { label: `Macro (200: $${weekly.ema200?.toFixed(0)})`, value: (weekly.ema200 && price > weekly.ema200) ? "Bullish" : "Bearish", status: (weekly.ema200 && price > weekly.ema200) ? "positive" : "negative" }
          ]
        },
        momentum: {
          value: Math.round(momentumScore),
          status: rsi > 50 ? "Rising" : "Declining",
          type: rsi > 50 ? "positive" : "negative",
          subMetrics: [
            { label: "RSI(14)", value: rsi.toFixed(1), status: rsi > 40 && rsi < 70 ? "positive" : "warning" },
            { label: "MACD Signal", value: macdBullish === null ? "N/A" : macdBullish ? "Bullish Cross" : "Bearish Cross", status: macdBullish ? "positive" : "negative" },
            { label: "Rel Volume", value: relVolume.toFixed(2) + "x", status: relVolume > 1 ? "positive" : "neutral" },
            { label: "Daily Divergence", value: divergence?.type || "None", status: divergence?.type === "BULLISH" ? "positive" : divergence?.type === "BEARISH" ? "negative" : "neutral" }
          ]
        },
        volatility: {
          value: Math.round(volatilityScore),
          status: vix < 20 ? "Stable" : vix < 28 ? "Elevated" : "Fear",
          type: vix < 20 ? "positive" : vix < 28 ? "warning" : "negative",
          subMetrics: [
            { label: "VIX Level", value: vix.toFixed(2), status: (vix < 20 ? "positive" : vix < 28 ? "warning" : "negative") as any },
            { label: "VIX Percentile", value: `${vixPercentile}th %ile`, statusLabel: vixPercentile < 30 ? "Low Fear" : vixPercentile < 60 ? "Normal" : vixPercentile < 80 ? "Elevated" : "Extreme", status: (vixPercentile < 40 ? "positive" : vixPercentile < 70 ? "warning" : "negative") as any },
            { label: "Put/Call Ratio", value: putCall !== null ? putCall.toFixed(2) : "N/A", statusLabel: putCall !== null ? (putCall > 1.0 ? "Bearish Bias" : putCall < 0.7 ? "Bullish Bias" : "Neutral") : undefined, status: (putCall !== null && putCall > 1.0 ? "negative" : "positive") as any },
            { label: "BB Width", value: bbWidth !== null ? bbWidth.toFixed(2) + "%" : "N/A", status: (bbWidth !== null && bbWidth < 5 ? "warning" : "neutral") as any }
          ]
        },
        breadth: {
          value: Math.round(breadthScore),
          status: breadthScore >= 70 ? "Strong" : breadthScore >= 50 ? "Healthy" : "Weak",
          type: breadthScore >= 50 ? "positive" : "negative",
          subMetrics: [
            { label: "Sectors Positive", value: `${positiveSectors.length}/${sectorSymbols.length}`, status: (breadthScore >= 50 ? "positive" : "negative") as any },
            { label: "Trending > 20d", value: `${(sectorData as boolean[]).filter(Boolean).length}/${sectorSymbols.length}`, status: ((sectorData as boolean[]).filter(Boolean).length >= 6 ? "positive" : "warning") as any },
            { label: "% > 20MA (S&P)", value: (breadthInternals as any).above20 !== null ? (breadthInternals as any).above20.toFixed(1) + "%" : "N/A", status: (breadthInternals as any).above20 !== null && (breadthInternals as any).above20 > 50 ? "positive" : "negative" as any },
            { label: "% > 50MA (S&P)", value: (breadthInternals as any).above50 !== null ? (breadthInternals as any).above50.toFixed(1) + "%" : "N/A", status: (breadthInternals as any).above50 !== null && (breadthInternals as any).above50 > 50 ? "positive" : "negative" as any },
            { label: "% > 200MA (S&P)", value: (breadthInternals as any).above200 !== null ? (breadthInternals as any).above200.toFixed(1) + "%" : "N/A", status: (breadthInternals as any).above200 !== null && (breadthInternals as any).above200 > 50 ? "positive" : "negative" as any },
          ]
        },
        macro: {
          value: Math.round(macroScore),
          status: macroScore < 40 ? "Hostile" : macroScore < 60 ? "Headwind" : "Supportive",
          type: macroScore < 40 ? "negative" : macroScore < 60 ? "warning" : "positive",
          subMetrics: [
            { label: "2Y Yield", value: irxPrice ? `${irxPrice.toFixed(2)}%` : "N/A", status: irxChange > 0 ? "negative" : "positive" },
            { label: "5Y Yield", value: fvxPrice ? `${fvxPrice.toFixed(2)}%` : "N/A", status: fvxChange > 0 ? "negative" : "positive" },
            { label: "10Y Yield", value: tnxPrice ? `${tnxPrice.toFixed(2)}%` : "N/A", status: tnxChange > 0 ? "negative" : "positive" },
            { label: "30Y Yield", value: tyxPrice ? `${tyxPrice.toFixed(2)}%` : "N/A", status: tyxChange > 0 ? "negative" : "positive" },
            { label: "US Dollar (DXY)", value: dxyPrice ? dxyPrice.toFixed(2) : "N/A", status: dxyChange > 0.2 ? "negative" : "positive" }
          ]
        }
      },
      sectors: sectorSymbols.map((sym, i) => ({
        name: sym,
        change: dataMap[sym]?.changePercent ?? 0,
        trending: sectorData[i] as boolean
      })).sort((a: any, b: any) => b.change - a.change),
      ai: aiData,
      topBar: [
        { symbol: 'SPY', price: dataMap['SPY']?.price, change: dataMap['SPY']?.changePercent, changePercent: dataMap['SPY']?.changePercent, changeAmount: dataMap['SPY']?.changeAmount },
        { symbol: 'QQQ', price: dataMap['QQQ']?.price, change: dataMap['QQQ']?.changePercent, changePercent: dataMap['QQQ']?.changePercent, changeAmount: dataMap['QQQ']?.changeAmount },
        { symbol: 'IWM', price: dataMap['IWM']?.price, change: dataMap['IWM']?.changePercent, changePercent: dataMap['IWM']?.changePercent, changeAmount: dataMap['IWM']?.changeAmount },
        { symbol: 'VIX', price: vix, change: vixChange, changePercent: vixChange, changeAmount: vixChangeAmount },
      ]
    };

    // 1. Save/Update the Global Market Cache if we just performed a fresh fetch
    if (!useSharedMarket) {
      console.log(`[Terminal] Updating __GLOBAL_MARKET__ cache (fresher state available)`);
      await saveTerminalCache('__GLOBAL_MARKET__', {
        topBar: finalResponse.topBar,
        marketStatus: finalResponse.marketStatus,
        metrics: {
            macro: finalResponse.metrics.macro,
            volatility: finalResponse.metrics.volatility,
            breadth: finalResponse.metrics.breadth
        },
        raw: {
          sectorData,
          etfQuotes,
          dxyData,
          yahooVix,
          yahooDxy,
          yahooIrx,
          yahooFvx,
          yahooTnx,
          yahooTyx,
          yahooMain,
          yahooEtfQuotes,
          publicEtfQuotes,
          breadthInternals
        }
      });
    }

    // 2. Save the benchmark-specific result whenever market is open or existing cache is stale/missing
    const existingCache = await getTerminalCache(cacheKey);
    const existingTs = existingCache?.cachedAt ? new Date(existingCache.cachedAt).getTime() : 0;
    if (marketStatus.isOpen || !existingCache || isCacheStaleOffHours(existingTs) || forceRefresh) {
      await saveTerminalCache(cacheKey, finalResponse);
    }

    setCache(cacheKey, finalResponse);
    return NextResponse.json(finalResponse, {
      headers: {
        'X-Data-Updated-At': new Date().toISOString(),
        'X-Data-Freshness': marketStatus.isOpen ? 'LIVE' : 'POST_CLOSE',
        'X-Data-Source': 'Alpaca + Yahoo + Public.com',
      },
    });

  } catch (error) {
    console.error("Terminal API Error:", error);
    return NextResponse.json({ error: "Failed to fetch terminal data" }, { status: 500 });
  }
}
