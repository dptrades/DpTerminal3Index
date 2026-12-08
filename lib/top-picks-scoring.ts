import { MIN_ANALYST_SCORE, MIN_TECHNICAL_SCORE } from './constants';
import type { OptionRecommendation } from '../types/options';
import type { ConvictionStock } from '../types/stock';

export interface TopPicksWeightConfig {
    W_TECH: number;
    W_FUND: number;
    W_ANALYST: number;
    W_SOCIAL: number;
}

export interface CompositeScoreInput {
    trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    technicalScore: number;
    fundamentalScore: number;
    analystScore: number;
    sentimentScore: number;
    weights: TopPicksWeightConfig;
}

/**
 * Computes a directional 0–100 Top Picks conviction score.
 * For BEARISH trends, inverts the 4 sub-pillars (100 - subScore) so technical
 * breakdowns paired with weak fundamentals/sentiment produce strong PUT conviction
 * instead of collapsing near zero.
 */
export function computeTopPicksCompositeScore(input: CompositeScoreInput): number {
    const { trend, technicalScore, fundamentalScore, analystScore, sentimentScore, weights } = input;
    const isBearish = trend === 'BEARISH';

    const tech = isBearish ? 100 - technicalScore : technicalScore;
    const fund = isBearish ? 100 - fundamentalScore : fundamentalScore;
    const analyst = isBearish ? 100 - analystScore : analystScore;
    const social = isBearish ? 100 - sentimentScore : sentimentScore;

    const raw =
        tech * weights.W_TECH +
        fund * weights.W_FUND +
        analyst * weights.W_ANALYST +
        social * weights.W_SOCIAL;

    return Math.max(0, Math.min(100, Math.round(raw)));
}

/**
 * Quality gate supporting both bullish CALL setups and bearish PUT setups.
 */
export function passesTopPicksQualityGate(
    stock: Pick<ConvictionStock, 'technicalScore' | 'analystScore'> & {
        metrics: { trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' };
    },
    minTech: number = MIN_TECHNICAL_SCORE,
    minAnalyst: number = MIN_ANALYST_SCORE
): boolean {
    if (stock.metrics.trend === 'BEARISH') {
        const bearishTechConviction = 100 - stock.technicalScore;
        return bearishTechConviction >= 65 && stock.analystScore <= 60;
    }
    return stock.technicalScore >= minTech && stock.analystScore >= minAnalyst;
}

/**
 * Applies upcoming earnings risk penalties or post-earnings drift bonuses
 * while keeping scores clamped to [0, 100].
 */
export function applyEarningsRiskAdjustment(
    baseScore: number,
    modifier?: OptionRecommendation['earningsModifier']
): { score: number; reason?: string } {
    if (!modifier) {
        return { score: Math.max(0, Math.min(100, Math.round(baseScore))) };
    }

    if (modifier.zone === 'POST_EARNINGS' && modifier.driftBonus > 0) {
        const next = Math.max(0, Math.min(100, Math.round(baseScore + modifier.driftBonus)));
        return {
            score: next,
            reason: `🚀 Post-Earnings Drift (+${modifier.driftBonus} score bonus)`,
        };
    }

    if (modifier.zone === 'RED') {
        const next = Math.max(0, Math.min(100, Math.round(baseScore - 12)));
        return {
            score: next,
            reason: '⚠️ Earnings in ≤7d (High Event Risk, -12 penalty)',
        };
    }

    if (modifier.zone === 'YELLOW') {
        const next = Math.max(0, Math.min(100, Math.round(baseScore - 5)));
        return {
            score: next,
            reason: '📅 Earnings in 8–14d (Caution, -5 penalty)',
        };
    }

    return { score: Math.max(0, Math.min(100, Math.round(baseScore))) };
}

/**
 * Caps the number of Top Picks entries from any single GICS sector while
 * preserving input sort order.
 */
export function applySectorDiversityCap<T extends Pick<ConvictionStock, 'sector'>>(
    stocks: T[],
    maxPerSector: number
): T[] {
    const sectorCounts: Record<string, number> = {};
    return stocks.filter((stock) => {
        const sector = stock.sector || 'Other';
        sectorCounts[sector] = (sectorCounts[sector] || 0) + 1;
        return sectorCounts[sector] <= maxPerSector;
    });
}
