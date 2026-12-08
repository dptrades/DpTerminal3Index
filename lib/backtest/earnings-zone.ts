import type { EarningsZone, EarningsModifier, BacktestBar } from './types';
import { sliceBarsUpTo } from './data-loader';

/**
 * Detects approximate earnings dates from historical price data by finding
 * large gap-ups/downs on high volume (>1.5x avg). This is a point-in-time
 * safe proxy — no future data is used.
 *
 * Returns an array of dates (YYYY-MM-DD) where earnings likely occurred.
 */
export function detectEarningsDates(bars: BacktestBar[]): string[] {
    if (bars.length < 30) return [];

    const earningsDates: string[] = [];

    // Calculate rolling 20-day average volume
    for (let i = 20; i < bars.length; i++) {
        const avgVol = bars.slice(i - 20, i).reduce((s, b) => s + b.volume, 0) / 20;
        const bar = bars[i];
        const prevBar = bars[i - 1];

        // Earnings signature: >4% gap AND >1.5x average volume
        const gapPct = Math.abs((bar.open - prevBar.close) / prevBar.close);
        const volRatio = avgVol > 0 ? bar.volume / avgVol : 0;

        if (gapPct >= 0.04 && volRatio >= 1.5) {
            earningsDates.push(bar.date);
        }
    }

    // Deduplicate: keep only one per 60-day window (quarterly cadence)
    const filtered: string[] = [];
    for (const date of earningsDates) {
        const lastKept = filtered[filtered.length - 1];
        if (!lastKept) {
            filtered.push(date);
            continue;
        }
        const daysBetween = (new Date(date).getTime() - new Date(lastKept).getTime()) / (1000 * 3600 * 24);
        if (daysBetween >= 60) {
            filtered.push(date);
        }
    }

    return filtered;
}

/**
 * Projects the next likely earnings date strictly from PAST detected earnings
 * (t <= currentDate) using modular 90-day quarterly cadence — zero look-ahead.
 */
function getNextEarningsEstimate(detectedDates: string[], currentDate: string): number {
    if (detectedDates.length === 0) return 999;

    const DAY_MS = 24 * 3600 * 1000;
    const current = new Date(`${currentDate}T00:00:00Z`).getTime();

    // Only inspect dates strictly <= currentDate (point-in-time safe)
    let lastEarnings: string | null = null;
    for (const d of detectedDates) {
        const t = new Date(`${d}T00:00:00Z`).getTime();
        if (t <= current) {
            lastEarnings = d;
        }
    }

    if (!lastEarnings) return 999;

    // Advance modularly by 90-day quarters until projected >= current so daysUntil never locks at 0
    let projected = new Date(`${lastEarnings}T00:00:00Z`).getTime() + (90 * DAY_MS);
    while (projected < current) {
        projected += 90 * DAY_MS;
    }

    return Math.ceil((projected - current) / DAY_MS);
}

/**
 * Checks if the stock had a positive >=5% move on its most recent past earnings
 * (for bullish long post-earnings drift detection).
 */
function getPostEarningsDrift(bars: BacktestBar[], detectedDates: string[], currentDate: string): { isDrift: boolean; movePct: number } {
    const DAY_MS = 24 * 3600 * 1000;
    const current = new Date(`${currentDate}T00:00:00Z`).getTime();

    for (let i = detectedDates.length - 1; i >= 0; i--) {
        const eDate = detectedDates[i];
        const eTime = new Date(`${eDate}T00:00:00Z`).getTime();
        const daysSince = (current - eTime) / DAY_MS;

        if (daysSince < 0) continue; // Ignore future dates

        if (daysSince >= 1 && daysSince <= 3) {
            const eIdx = bars.findIndex(b => b.date === eDate);
            if (eIdx > 0) {
                const eBar = bars[eIdx];
                const prevBar = bars[eIdx - 1];
                const signedMovePct = prevBar.close > 0 ? ((eBar.close - prevBar.close) / prevBar.close) * 100 : 0;
                if (signedMovePct >= 5) {
                    return { isDrift: true, movePct: signedMovePct };
                }
            }
            break;
        }
        if (daysSince > 3) break;
    }

    return { isDrift: false, movePct: 0 };
}

export function getEarningsModifier(
    bars: BacktestBar[],
    detectedDates: string[],
    currentDate: string
): EarningsModifier {
    const daysToEarnings = getNextEarningsEstimate(detectedDates, currentDate);
    const drift = getPostEarningsDrift(bars, detectedDates, currentDate);

    // Post-earnings drift opportunity (1-3 days after, >5% move)
    if (drift.isDrift) {
        return {
            zone: 'drift',
            daysToEarnings,
            positionSizeMultiplier: 1.0,
            confidenceFloor: 55,
            driftBonus: 5,
        };
    }

    // Red zone: 0-7 days before earnings — full blackout
    if (daysToEarnings >= 0 && daysToEarnings <= 7) {
        return {
            zone: 'red',
            daysToEarnings,
            positionSizeMultiplier: 0,
            confidenceFloor: 999, // effectively blocks entry
            driftBonus: 0,
        };
    }

    // Yellow zone: 7-14 days before earnings — reduced size, higher threshold
    if (daysToEarnings > 7 && daysToEarnings <= 14) {
        return {
            zone: 'yellow',
            daysToEarnings,
            positionSizeMultiplier: 0.5,
            confidenceFloor: 65,
            driftBonus: 0,
        };
    }

    // Green zone: >14 days — normal
    return {
        zone: 'green',
        daysToEarnings,
        positionSizeMultiplier: 1.0,
        confidenceFloor: 0,
        driftBonus: 0,
    };
}
