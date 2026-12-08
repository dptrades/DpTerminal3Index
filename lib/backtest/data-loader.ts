import YahooFinance from 'yahoo-finance2';
import { fetchAlpacaBars, type AlpacaBar } from '../alpaca';
import type { BacktestBar } from './types';

const yahooFinance = new YahooFinance();
const barCache = new Map<string, BacktestBar[]>();

export async function loadHistoricalBars(
    symbol: string,
    forceRefresh = false
): Promise<BacktestBar[]> {
    const cacheKey = symbol;
    if (!forceRefresh && barCache.has(cacheKey)) {
        return barCache.get(cacheKey)!;
    }

    const raw = await fetchAlpacaBars(symbol, '1Day', 1500);
    if (!raw || raw.length === 0) {
        console.warn(`[Backtest] No data for ${symbol}`);
        return [];
    }

    const bars: BacktestBar[] = raw.map((b: AlpacaBar) => {
        const d = new Date(b.t);
        return {
            time: d.getTime(),
            date: d.toISOString().slice(0, 10),
            open: b.o,
            high: b.h,
            low: b.l,
            close: b.c,
            volume: b.v,
        };
    });

    barCache.set(cacheKey, bars);
    return bars;
}

export async function loadVixBars(
    startDate?: string,
    endDate?: string
): Promise<BacktestBar[]> {
    const cacheKey = '__VIX__';
    if (barCache.has(cacheKey)) {
        return barCache.get(cacheKey)!;
    }

    try {
        const period1 = startDate
            ? new Date(new Date(`${startDate}T00:00:00Z`).getTime() - 90 * 24 * 3600 * 1000)
            : new Date(Date.now() - 4 * 365 * 24 * 3600 * 1000);
        const period2 = endDate ? new Date(`${endDate}T23:59:59Z`) : new Date();

        const chart = await (yahooFinance.chart('^VIX', {
            period1,
            period2,
            interval: '1d',
        }) as Promise<{ quotes?: Array<{ date: Date | string; open?: number | null; high?: number | null; low?: number | null; close?: number | null; volume?: number | null }> }>);

        if (!chart?.quotes || chart.quotes.length === 0) {
            return [];
        }

        const bars: BacktestBar[] = [];
        for (const q of chart.quotes) {
            if (q.close == null || !Number.isFinite(q.close)) continue;
            const d = new Date(q.date);
            if (Number.isNaN(d.getTime())) continue;
            bars.push({
                time: d.getTime(),
                date: d.toISOString().slice(0, 10),
                open: q.open ?? q.close,
                high: q.high ?? q.close,
                low: q.low ?? q.close,
                close: q.close,
                volume: q.volume ?? 0,
            });
        }

        if (bars.length > 0) {
            barCache.set(cacheKey, bars);
        }
        return bars;
    } catch (e) {
        console.warn('[Backtest] Failed to load ^VIX bars from Yahoo:', e);
        return [];
    }
}

export function sliceBarsUpTo(bars: BacktestBar[], date: string, lookback: number): BacktestBar[] {
    const idx = bars.findIndex(b => b.date > date);
    const end = idx === -1 ? bars.length : idx;
    const start = Math.max(0, end - lookback);
    return bars.slice(start, end);
}

export function getBarOnDate(bars: BacktestBar[], date: string): BacktestBar | null {
    return bars.find(b => b.date === date) || null;
}

export function getTradingDates(bars: BacktestBar[], startDate: string, endDate: string): string[] {
    return bars
        .filter(b => b.date >= startDate && b.date <= endDate)
        .map(b => b.date);
}

export function clearBarCache() {
    barCache.clear();
}
