"use client";

import React, { useState } from 'react';
import type { ConvictionStock } from '../types/stock';
import { TrendingUp, Users, BarChart3, PieChart, ChevronDown, ChevronUp, ExternalLink, Sparkles } from 'lucide-react';

interface Props {
    stock: ConvictionStock;
    onSelect?: (symbol: string) => void;
}

function getScoreColor(s: number) {
    if (s >= 80) return 'text-emerald-400';
    if (s >= 60) return 'text-sky-400';
    if (s >= 40) return 'text-amber-400';
    return 'text-rose-400';
}

function getEarningsBadge(zone?: string) {
    if (zone === 'RED') {
        return {
            label: 'EARNINGS ≤7D',
            className: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
        };
    }
    if (zone === 'YELLOW') {
        return {
            label: 'EARNINGS ≤14D',
            className: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
        };
    }
    if (zone === 'POST_EARNINGS') {
        return {
            label: 'POST-EARNINGS',
            className: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
        };
    }
    return null;
}

export default function ConvictionCard({ stock, onSelect }: Props) {
    const [isExpanded, setIsExpanded] = useState(false);

    const optType = stock.suggestedOption?.type;
    const isCall = optType === 'CALL';
    const isPut = optType === 'PUT';

    const cardAccentBorder = isCall
        ? 'border-l-4 border-l-emerald-400 border-t-gray-800 border-r-gray-800 border-b-gray-800 hover:border-t-emerald-500/40 hover:border-r-emerald-500/40 hover:border-b-emerald-500/40'
        : isPut
            ? 'border-l-4 border-l-rose-400 border-t-gray-800 border-r-gray-800 border-b-gray-800 hover:border-t-rose-500/40 hover:border-r-rose-500/40 hover:border-b-rose-500/40'
            : 'border-gray-800 hover:border-blue-500/50';

    const optionPillClass = isCall
        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
        : isPut
            ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
            : 'bg-gray-800 text-gray-300 border-gray-700';

    const analystUpsidePct =
        stock.metrics.analystTarget && stock.metrics.analystTarget > 0 && stock.price > 0
            ? ((stock.metrics.analystTarget - stock.price) / stock.price) * 100
            : null;

    const earningsBadge = getEarningsBadge(stock.suggestedOption?.earningsModifier?.zone);
    const isDiscovered = Boolean(stock.discoverySource);

    const miniPillars = [
        { key: 'T', value: stock.technicalScore },
        { key: 'F', value: stock.fundamentalScore },
        { key: 'A', value: stock.analystScore },
        { key: 'N', value: stock.sentimentScore },
    ];

    const handleSelect = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (onSelect) {
            onSelect(stock.symbol);
        }
    };

    // Collapsed View
    if (!isExpanded) {
        return (
            <div
                onClick={() => setIsExpanded(true)}
                className={`bg-[#111827]/95 border ${cardAccentBorder} rounded-xl p-4 transition-all shadow-lg cursor-pointer hover:bg-[#161f30] flex flex-col gap-3 w-full relative overflow-hidden`}
            >
                {/* Top Row: Ticker, Sector, Discovery/Option/Earnings Pills, Score, Chevron */}
                <div className="flex justify-between items-start gap-2 w-full">
                    <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                        <div
                            onClick={handleSelect}
                            className="flex items-center gap-1 bg-gray-950/80 hover:bg-blue-600/25 px-2 py-0.5 rounded border border-gray-700/70 transition-all group shrink-0"
                            title="Go to Live Dashboard"
                        >
                            <span className="text-base font-bold text-white tracking-tight group-hover:text-blue-400 transition-colors">
                                {stock.symbol}
                            </span>
                            <ExternalLink className="w-3 h-3 text-gray-400 group-hover:text-blue-400 shrink-0" />
                        </div>
                        <span className="text-[9px] text-gray-300 bg-gray-800/80 px-1.5 py-0.5 rounded border border-gray-700/60 uppercase tracking-wider truncate max-w-[100px]">
                            {stock.sector || 'Stock'}
                        </span>
                        {isDiscovered && (
                            <span className="inline-flex items-center gap-0.5 text-[9px] font-bold px-1.5 py-0.5 rounded border bg-orange-500/15 text-orange-300 border-orange-500/30 uppercase tracking-wider">
                                <Sparkles className="w-2.5 h-2.5" />
                                Discovered
                            </span>
                        )}
                        {optType && (
                            <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border uppercase tracking-wider ${optionPillClass}`}>
                                {optType}
                            </span>
                        )}
                        {earningsBadge && (
                            <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border uppercase tracking-wider ${earningsBadge.className}`}>
                                {earningsBadge.label}
                            </span>
                        )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                        <span className={`text-xs font-mono font-bold ${getScoreColor(stock.score)} bg-gray-950/80 px-2 py-0.5 rounded border border-gray-800`}>
                            {stock.score} <span className="text-[8px] text-gray-400 uppercase font-bold ml-0.5">Alpha</span>
                        </span>
                        <ChevronDown className="w-4 h-4 text-gray-400 shrink-0" />
                    </div>
                </div>

                {/* Middle Row: Price, 24h Change, Upside, Trend */}
                <div className="flex justify-between items-center w-full gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-mono font-bold text-white">
                            ${stock.price?.toFixed(2) ?? 'N/A'}
                        </span>
                        <span className={`text-[10px] font-mono font-bold ${stock.change24h >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {stock.change24h > 0 ? '+' : ''}{stock.change24h?.toFixed(2) ?? '0.00'}%
                        </span>
                        {analystUpsidePct !== null && (
                            <span className={`text-[10px] font-mono ${analystUpsidePct >= 0 ? 'text-sky-300' : 'text-amber-300'}`}>
                                Target {analystUpsidePct >= 0 ? '+' : ''}{analystUpsidePct.toFixed(1)}%
                            </span>
                        )}
                    </div>

                    <span
                        className={`text-[9px] font-bold px-2 py-0.5 rounded uppercase tracking-wider shrink-0 ${
                            stock.metrics.trend === 'BULLISH'
                                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                : stock.metrics.trend === 'BEARISH'
                                    ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                                    : 'bg-gray-800 text-gray-300 border border-gray-700'
                        }`}
                    >
                        {stock.metrics.trend}
                    </span>
                </div>

                {/* Compact 4-Pillar Mini Strip */}
                <div className="grid grid-cols-4 gap-1.5 pt-1 border-t border-gray-800/80">
                    {miniPillars.map((p) => (
                        <div key={p.key} className="flex items-center justify-between bg-gray-950/60 px-2 py-1 rounded text-[10px] font-mono">
                            <span className="text-gray-400 font-bold">{p.key}</span>
                            <span className={getScoreColor(p.value)}>{Math.round(p.value)}</span>
                        </div>
                    ))}
                </div>
            </div>
        );
    }

    // Expanded View
    return (
        <div
            onClick={() => setIsExpanded(false)}
            className={`bg-[#111827] border ${cardAccentBorder} rounded-xl p-5 transition-all shadow-xl cursor-pointer`}
        >
            {/* Header */}
            <div className="flex justify-between items-start mb-4 gap-3">
                <div className="min-w-0">
                    <div className="flex items-center gap-2 mb-1 flex-wrap">
                        <div
                            onClick={handleSelect}
                            className="flex items-center gap-1 hover:underline cursor-pointer group"
                            title="Go to Live Dashboard"
                        >
                            <h3 className="text-2xl font-bold text-white tracking-tight group-hover:text-blue-400 transition-colors">
                                {stock.symbol}
                            </h3>
                            <ExternalLink className="w-4 h-4 text-gray-400 group-hover:text-blue-400" />
                        </div>
                        <span className="text-[10px] text-gray-200 bg-gray-800 px-2 py-0.5 rounded border border-gray-700 uppercase tracking-widest">
                            {stock.sector || 'Stock'}
                        </span>
                        {isDiscovered && (
                            <span className="inline-flex items-center gap-1 text-[9px] font-bold px-2 py-0.5 rounded border bg-orange-500/15 text-orange-300 border-orange-500/30 uppercase tracking-wider">
                                <Sparkles className="w-3 h-3" />
                                Discovered
                            </span>
                        )}
                        {earningsBadge && (
                            <span className={`text-[9px] font-bold px-2 py-0.5 rounded border uppercase tracking-wider ${earningsBadge.className}`}>
                                {earningsBadge.label}
                            </span>
                        )}
                    </div>
                    <p className="text-xs text-gray-300 mb-2 truncate max-w-[210px]">{stock.name}</p>
                    <div className="flex items-baseline gap-3">
                        <div className="text-2xl font-mono font-bold text-white">
                            ${stock.price?.toFixed(2) ?? 'N/A'}
                        </div>
                        <div className={`text-xs font-mono font-bold px-2 py-0.5 rounded ${stock.change24h >= 0 ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'}`}>
                            {stock.change24h > 0 ? '+' : ''}{stock.change24h?.toFixed(2) ?? '0.00'}%
                        </div>
                    </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                    <div className="text-center bg-gray-950/80 p-2 rounded-lg border border-gray-800 min-w-16">
                        <div className={`text-2xl font-mono font-bold ${getScoreColor(stock.score)}`}>{stock.score}</div>
                        <div className="text-[9px] text-gray-400 uppercase font-bold tracking-wider">Alpha Score</div>
                    </div>
                    <div className="p-1.5 bg-gray-800 hover:bg-gray-700 rounded-lg text-gray-300 transition-colors">
                        <ChevronUp className="w-4 h-4" />
                    </div>
                </div>
            </div>

            {/* Metrics Grid */}
            <div className="grid grid-cols-2 gap-3 mb-4">
                <ScoreBar label="Technicals" score={stock.technicalScore} icon={<TrendingUp className="w-3 h-3" />} />
                <ScoreBar label="Fundamentals" score={stock.fundamentalScore} icon={<PieChart className="w-3 h-3" />} />
                <ScoreBar label="Analyst Ratings" score={stock.analystScore} icon={<BarChart3 className="w-3 h-3" />} />
                <ScoreBar label="News Sentiment" score={stock.sentimentScore} icon={<Users className="w-3 h-3" />} />
            </div>

            {/* Deep Dive Details */}
            <div className="bg-gray-950/60 rounded-lg p-3 text-xs space-y-2 mb-4 border border-gray-800/80">
                <div className="flex justify-between">
                    <span className="text-gray-400">Trend Structure</span>
                    <span
                        className={`font-mono font-bold ${
                            stock.metrics.trend === 'BULLISH'
                                ? 'text-emerald-400'
                                : stock.metrics.trend === 'BEARISH'
                                    ? 'text-rose-400'
                                    : 'text-gray-300'
                        }`}
                    >
                        {stock.metrics.trend}
                    </span>
                </div>
                <div className="flex justify-between">
                    <span className="text-gray-400">Analyst Target</span>
                    {stock.metrics.analystTarget && stock.metrics.analystTarget > 0 ? (
                        <span className="font-mono text-white">
                            ${stock.metrics.analystTarget.toFixed(0)}
                            {analystUpsidePct !== null && (
                                <span className={`ml-1 ${analystUpsidePct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                                    ({analystUpsidePct >= 0 ? '+' : ''}{analystUpsidePct.toFixed(1)}%)
                                </span>
                            )}
                        </span>
                    ) : (
                        <span className="font-mono text-gray-400">—</span>
                    )}
                </div>
                <div className="flex justify-between">
                    <span className="text-gray-400">P/E Ratio</span>
                    <span className="text-gray-200 font-mono">{stock.metrics.pe != null ? stock.metrics.pe.toFixed(1) : '—'}</span>
                </div>
                <div className="flex justify-between">
                    <span className="text-gray-400">Rev Growth (YoY)</span>
                    <span className={`font-mono ${stock.metrics.revenueGrowth != null && stock.metrics.revenueGrowth < 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                        {stock.metrics.revenueGrowth != null ? `${stock.metrics.revenueGrowth >= 0 ? '+' : ''}${(stock.metrics.revenueGrowth * 100).toFixed(1)}%` : '—'}
                    </span>
                </div>
                <div className="flex justify-between">
                    <span className="text-gray-400">Analyst View</span>
                    <span className="text-sky-300 font-bold">{stock.metrics.analystRating || 'Neutral'}</span>
                </div>
                <div className="flex justify-between">
                    <span className="text-gray-400">Volume</span>
                    <div className="text-right">
                        <span className="text-white font-mono block">{(stock.volume / 1000000).toFixed(1)}M</span>
                        {stock.volumeDiff !== undefined && (
                            <span className={`text-[10px] font-bold block ${stock.volumeDiff > 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                                {stock.volumeDiff > 0 ? '+' : ''}{Math.round(stock.volumeDiff)}% vs 1y
                            </span>
                        )}
                    </div>
                </div>
            </div>

            {/* Reasons / Badges */}
            <div className="flex flex-wrap gap-1.5">
                {stock.reasons.map((r, i) => (
                    <span key={i} className="text-[10px] bg-blue-500/10 text-blue-300 px-2 py-0.5 rounded border border-blue-500/20">
                        {r}
                    </span>
                ))}
            </div>

            {/* Option Play Suggestion */}
            {stock.suggestedOption && (
                <div className="mt-4 pt-3 border-t border-gray-800">
                    <div className="flex items-center justify-between mb-1.5">
                        <span className="text-[10px] uppercase font-bold tracking-wider text-purple-300 flex items-center gap-1.5">
                            <span className="w-1.5 h-1.5 bg-purple-400 rounded-full animate-pulse" />
                            AI Option Play
                        </span>
                        <span className="text-[10px] font-mono text-gray-300">
                            {stock.suggestedOption.confidence}% conf
                            {stock.suggestedOption.dte != null ? ` · ${stock.suggestedOption.dte}d` : ''}
                        </span>
                    </div>
                    <div className="bg-gray-950/70 rounded-lg p-3 border border-gray-800">
                        <div className="flex justify-between items-center mb-2">
                            <div className="font-mono text-sm font-bold text-white">
                                <span className="text-gray-300 mr-1.5">{stock.suggestedOption.expiry}</span>
                                ${stock.suggestedOption.strike}
                                {stock.suggestedOption.contractPrice ? (
                                    <span className="text-xs text-gray-400 ml-1.5">
                                        @ ${stock.suggestedOption.contractPrice.toFixed(2)}
                                    </span>
                                ) : null}
                            </div>
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded border uppercase ${optionPillClass}`}>
                                {stock.suggestedOption.type}
                            </span>
                        </div>

                        {(stock.suggestedOption.entryPrice || stock.suggestedOption.stopLoss || stock.suggestedOption.takeProfit1) && (
                            <div className="grid grid-cols-3 gap-2 pt-2 border-t border-gray-800/80 text-[10px] font-mono">
                                <div>
                                    <span className="text-gray-400 block">Entry</span>
                                    <span className="text-white font-bold">
                                        {stock.suggestedOption.entryPrice ? `$${stock.suggestedOption.entryPrice.toFixed(2)}` : '—'}
                                    </span>
                                </div>
                                <div>
                                    <span className="text-gray-400 block">Stop</span>
                                    <span className="text-rose-400 font-bold">
                                        {stock.suggestedOption.stopLoss ? `$${stock.suggestedOption.stopLoss.toFixed(2)}` : '—'}
                                    </span>
                                </div>
                                <div className="text-right">
                                    <span className="text-gray-400 block">Target</span>
                                    <span className="text-emerald-400 font-bold">
                                        {stock.suggestedOption.takeProfit1 ? `$${stock.suggestedOption.takeProfit1.toFixed(2)}` : '—'}
                                    </span>
                                </div>
                            </div>
                        )}

                        {stock.suggestedOption.earningsDate && (
                            <div className="mt-2 pt-2 border-t border-gray-800/80 text-[10px] text-amber-300 font-mono">
                                Next Earnings: {new Date(stock.suggestedOption.earningsDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

function ScoreBar({ label, score, icon }: { label: string; score: number; icon: React.ReactNode }) {
    const getColor = (s: number) => {
        if (s >= 75) return 'bg-emerald-500';
        if (s >= 50) return 'bg-sky-500';
        if (s >= 30) return 'bg-amber-500';
        return 'bg-rose-500';
    };

    return (
        <div className="bg-gray-950/60 border border-gray-800/80 rounded-lg p-2">
            <div className="flex justify-between items-center mb-1 text-[10px]">
                <span className="text-gray-300 flex items-center gap-1 font-medium">{icon} {label}</span>
                <span className={`font-mono font-bold ${getScoreColor(score)}`}>{Math.round(score)}</span>
            </div>
            <div className="h-1.5 bg-gray-800 rounded-full overflow-hidden">
                <div
                    className={`h-full ${getColor(score)} rounded-full transition-all duration-500`}
                    style={{ width: `${Math.max(4, Math.min(100, score))}%` }}
                />
            </div>
        </div>
    );
}
