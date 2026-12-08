import { finnhubClient } from './finnhub';
import YahooFinance from 'yahoo-finance2';
import { NewsItem } from '../types';

const yahooFinance = new YahooFinance();

// --- News Cache ---
// Store news results for 30 minutes to heavily reduce Yahoo API load during 300-stock Alpha Hunter scans
interface NewsCacheEntry {
    data: NewsItem[];
    expiry: number;
}
const newsCache = new Map<string, NewsCacheEntry>();
const MAX_NEWS_CACHE = 300;
const NEWS_CACHE_TTL = 30 * 60 * 1000; // 30 minutes

export async function getNewsData(symbol: string, _type: 'news' | 'social' | 'analyst' = 'news'): Promise<NewsItem[]> {
    // Check Cache (normalize by symbol since Yahoo search is identical regardless of type)
    const cacheKey = symbol.trim().toUpperCase();
    const cached = newsCache.get(cacheKey);
    if (cached && Date.now() < cached.expiry) {
        return cached.data;
    }

    try {
        const [results, finnhubSentiment] = await Promise.all([
            yahooFinance.search(symbol, { newsCount: 20 }, { validateResult: false }) as Promise<any>,
            finnhubClient.getNewsSentiment(symbol).catch(() => null),
        ]);

        if (!results.news || results.news.length === 0) {
            return [];
        }

        // Derive overall bias from Finnhub NLP if available
        let nlpBias: 'positive' | 'negative' | 'neutral' = 'neutral';
        if (finnhubSentiment?.sentiment) {
            const { bullishPercent, bearishPercent } = finnhubSentiment.sentiment;
            if (bullishPercent > 0.6) nlpBias = 'positive';
            else if (bearishPercent > 0.6) nlpBias = 'negative';
        }

        const now = Date.now();
        const SEVENTY_TWO_HOURS = 72 * 60 * 60 * 1000;
        const symbolUpper = symbol.toUpperCase();

        const seen = new Set<string>();
        const items: NewsItem[] = results.news
            .filter((article: any) => {
                if (!article.title || !article.link) return false;

                // Deduplicate by title
                const key = article.title.toLowerCase().trim();
                if (seen.has(key)) return false;
                seen.add(key);

                // Filter: only articles from the last 72 hours
                if (article.providerPublishTime) {
                    const publishedMs = new Date(article.providerPublishTime).getTime();
                    if (now - publishedMs > SEVENTY_TWO_HOURS) return false;
                }

                return true;
            })
            .sort((a: any, b: any) => {
                // Prioritize: related articles first, then by recency
                const aTitle = (a.title || '').toLowerCase();
                const bTitle = (b.title || '').toLowerCase();
                const symLower = symbol.toLowerCase();
                const aRelated = aTitle.includes(symLower) ||
                    (a.relatedTickers || []).some((t: string) => t.toUpperCase() === symbolUpper);
                const bRelated = bTitle.includes(symLower) ||
                    (b.relatedTickers || []).some((t: string) => t.toUpperCase() === symbolUpper);

                if (aRelated && !bRelated) return -1;
                if (!aRelated && bRelated) return 1;

                // Then sort by recency
                const aTime = new Date(a.providerPublishTime || 0).getTime();
                const bTime = new Date(b.providerPublishTime || 0).getTime();
                return bTime - aTime;
            })
            .slice(0, 6) // Top 6 articles
            .map((article: any, i: number) => {
                const title = article.title || '';
                const titleLower = title.toLowerCase();
                let sentiment: 'positive' | 'negative' | 'neutral' = 'neutral';

                // Improved Sentiment: Use Finnhub NLP bias as base, then refine with keywords
                const bullishWords = ['surge', 'jump', 'rally', 'gain', 'rise', 'beat', 'bull', 'boost', 'soar', 'upgrade', 'breakout', 'record', 'strong', 'outperform', 'buy'];
                const bearishWords = ['drop', 'fall', 'decline', 'slip', 'loss', 'bear', 'cut', 'warn', 'crash', 'plunge', 'sell', 'downgrade', 'risk', 'concern', 'weak', 'underperform'];

                const hasBullish = bullishWords.some(w => titleLower.includes(w));
                const hasBearish = bearishWords.some(w => titleLower.includes(w));

                if (hasBullish && !hasBearish) sentiment = 'positive';
                else if (hasBearish && !hasBullish) sentiment = 'negative';
                else if (!hasBullish && !hasBearish) sentiment = nlpBias; // Use Finnhub NLP when keywords are ambiguous

                // providerPublishTime is already a Date object
                const publishedAt = article.providerPublishTime
                    ? new Date(article.providerPublishTime)
                    : new Date();

                // Relative time
                const diffMs = now - publishedAt.getTime();
                const diffMins = Math.floor(diffMs / (1000 * 60));
                const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
                let timeStr: string;
                if (diffMins < 60) {
                    timeStr = `${Math.max(1, diffMins)}m ago`;
                } else if (diffHours < 24) {
                    timeStr = `${diffHours}h ago`;
                } else {
                    const diffDays = Math.floor(diffHours / 24);
                    timeStr = `${diffDays}d ago`;
                }

                return {
                    id: `news-${i}-${article.uuid || i}`,
                    title,
                    source: article.publisher || 'Yahoo Finance',
                    time: timeStr,
                    sentiment,
                    url: article.link
                };
            });

        // Save to Cache (bounded)
        if (newsCache.size >= MAX_NEWS_CACHE && !newsCache.has(cacheKey)) {
            const oldestKey = newsCache.keys().next().value;
            if (oldestKey) newsCache.delete(oldestKey);
        }
        newsCache.set(cacheKey, { data: items, expiry: Date.now() + NEWS_CACHE_TTL });

        return items;

    } catch (error) {
        console.error(`Failed to fetch news for ${symbol}:`, error);
        return [];
    }
}

export const calculateSentimentScore = (items: NewsItem[]): { score: number, label: string } => {
    if (!items || items.length === 0) return { score: 50, label: 'Neutral' };

    let score = 50;
    items.forEach(item => {
        if (item.sentiment === 'positive') score += 10;
        if (item.sentiment === 'negative') score -= 10;
    });

    score = Math.max(0, Math.min(100, score));

    let label = 'Neutral';
    if (score >= 75) label = 'Very Bullish';
    else if (score >= 60) label = 'Bullish';
    else if (score <= 25) label = 'Very Bearish';
    else if (score <= 40) label = 'Bearish';

    return { score, label };
};
