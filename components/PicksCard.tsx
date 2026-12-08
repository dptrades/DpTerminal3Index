"use client";

import React, { useState } from 'react';
import type { ConvictionStock } from '../types/stock';
import { ChevronDown, ChevronUp, ExternalLink } from 'lucide-react';

interface Props {
    pick: ConvictionStock;
    index: number;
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

export default function PicksCard({ pick, index, onSelect }: Props) {
    const [isExpanded, setIsExpanded] = useState(false);

    const optType = pick.suggestedOption?.type;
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
        pick.metrics.analystTarget && pick.metrics.analystTarget > 0 && pick.price > 0
            ? ((pick.metrics.analystTarget - pick.price) / pick.price) * 100
            : null;

    const earningsBadge = getEarningsBadge(pick.suggestedOption?.earningsModifier?.zone);

    const pillars = [
        { key: 'T', label: 'Technical', value: pick.technicalScore, barClass: 'bg-sky-400' },
        { key: 'F', label: 'Fundamental', value: pick.fundamentalScore, barClass: 'bg-purple-400' },
        { key: 'A', label: 'Analyst', value: pick.analystScore, barClass: 'bg-emerald-400' },
        { key: 'N', label: 'News', value: pick.sentimentScore, barClass: 'bg-amber-400' },
    ];

    const handleSelect = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (onSelect) {
            onSelect(pick.symbol);
        }
    };

    // Collapsed View
    if (!isExpanded) {
        return (
            <div
                onClick={() => setIsExpanded(true)}
                className={`bg-[#111827]/95 border ${cardAccentBorder} rounded-xl p-4 transition-all shadow-lg cursor-pointer hover:bg-[#161f30] flex flex-col gap-3 w-full relative overflow-hidden`}
            >
                {/* Rank indicator */}
                <div className="absolute top-0 left-0 bg-gray-950/80 text-gray-300 text-[9px] font-mono font-bold px-2 py-0.5 rounded-br-lg border-b border-r border-gray-800">
                    #{index + 1}
                </div>

                {/* Top Row: Ticker, Sector, Option/Earnings Pills, Score, Chevron */}
                <div className="flex justify-between items-start gap-2 w-full pl-3 mt-1">
                    <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                        <div
                            onClick={handleSelect}
                            className="flex items-center gap-1 bg-gray-950/80 hover:bg-blue-600/25 px-2 py-0.5 rounded border border-gray-700/70 transition-all group shrink-0"
                            title="Open in Live Dashboard"
                        >
                            <span className="text-base font-bold text-white tracking-tight group-hover:text-blue-400 transition-colors">
                                {pick.symbol}
                            </span>
                            <ExternalLink className="w-3 h-3 text-gray-400 group-hover:text-blue-400 shrink-0" />
                        </div>
                        <span className="text-[9px] text-gray-300 bg-gray-800/80 px-1.5 py-0.5 rounded border border-gray-700/60 uppercase tracking-wider truncate max-w-[100px]">
                            {pick.sector || 'Stock'}
                        </span>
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
                        <span className={`text-xs font-mono font-bold ${getScoreColor(pick.score)} bg-gray-950/80 px-2 py-0.5 rounded border border-gray-800`}>
                            {pick.score} <span className="text-[8px] text-gray-400 uppercase font-bold ml-0.5">Score</span>
                        </span>
                        <ChevronDown className="w-4 h-4 text-gray-400 shrink-0" />
                    </div>
                </div>

                {/* Middle Row: Price, 24h Change, Upside, Trend */}
                <div className="flex justify-between items-center w-full pl-3 gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-mono font-bold text-white">
                            ${pick.price?.toFixed(2) ?? 'N/A'}
                        </span>
                        <span className={`text-[10px] font-mono font-bold ${pick.change24h >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {pick.change24h > 0 ? '+' : ''}{pick.change24h?.toFixed(2) ?? '0.00'}%
                        </span>
                        {analystUpsidePct !== null && (
                            <span className={`text-[10px] font-mono ${analystUpsidePct >= 0 ? 'text-sky-300' : 'text-amber-300'}`}>
                                Target {analystUpsidePct >= 0 ? '+' : ''}{analystUpsidePct.toFixed(1)}%
                            </span>
                        )}
                    </div>

                    <span
                        className={`text-[9px] font-bold px-2 py-0.5 rounded uppercase tracking-wider shrink-0 ${
                            pick.metrics.trend === 'BULLISH'
                                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                : pick.metrics.trend === 'BEARISH'
                                    ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                                    : 'bg-gray-800 text-gray-300 border border-gray-700'
                        }`}
                    >
                        {pick.metrics.trend}
                    </span>
                </div>

                {/* Compact 4-Pillar Mini Strip */}
                <div className="grid grid-cols-4 gap-1.5 pl-3 pt-1 border-t border-gray-800/80">
                    {pillars.map((p) => (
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
            className={`bg-[#111827] rounded-xl border ${cardAccentBorder} transition-all shadow-xl relative overflow-hidden cursor-pointer`}
        >
            {/* Rank Badge */}
            <div className="absolute top-0 right-0 bg-gray-800 text-gray-200 text-xs font-mono font-bold px-3 py-1 rounded-bl-xl border-b border-l border-gray-700">
                #{index + 1}
            </div>

            <div className="p-5">
                <div className="flex justify-between items-start mb-4 gap-3">
                    <div className="min-w-0">
                        <div className="flex items-center gap-2 mb-1 flex-wrap">
                            <div
                                onClick={handleSelect}
                                className="flex items-center gap-1 hover:underline cursor-pointer group"
                                title="Go to Live Dashboard"
                            >
                                <h3 className="text-2xl font-bold text-white tracking-tight group-hover:text-blue-400 transition-colors">
                                    {pick.symbol}
                                </h3>
                                <ExternalLink className="w-4 h-4 text-gray-400 group-hover:text-blue-400" />
                            </div>
                            <span className="text-[10px] text-gray-200 bg-gray-800 px-2 py-0.5 rounded border border-gray-700 uppercase tracking-widest leading-normal">
                                {pick.sector || 'Stock'}
                            </span>
                            {earningsBadge && (
                                <span className={`text-[9px] font-bold px-2 py-0.5 rounded border uppercase tracking-wider ${earningsBadge.className}`}>
                                    {earningsBadge.label}
                                </span>
                            )}
                        </div>
                        <p className="text-xs text-gray-300 mb-2 truncate max-w-[210px]">{pick.name}</p>
                        <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded uppercase ${
                                pick.metrics.trend === 'BULLISH'
                                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                    : pick.metrics.trend === 'BEARISH'
                                        ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                                        : 'bg-gray-800 text-gray-300 border border-gray-700'
                            }`}
                        >
                            {pick.metrics.trend}
                        </span>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0 pr-8">
                        <div className="text-right bg-gray-950/70 p-2 rounded-lg border border-gray-800 min-w-16">
                            <div className={`text-2xl font-mono font-bold ${getScoreColor(pick.score)}`}>{pick.score}</div>
                            <div className="text-[9px] text-gray-400 uppercase font-bold tracking-wider">Conviction</div>
                        </div>
                        <div className="p-1.5 bg-gray-800 hover:bg-gray-700 rounded-lg text-gray-300 transition-colors">
                            <ChevronUp className="w-4 h-4" />
                        </div>
                    </div>
                </div>

                {/* Live Price Strip */}
                <div className="flex justify-between items-center mb-4 text-sm font-mono text-gray-200 bg-gray-950/80 border border-gray-800 px-3 py-2 rounded-lg">
                    <span>${pick.price.toFixed(2)}</span>
                    <span className={pick.change24h >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                        {pick.change24h > 0 ? '+' : ''}{pick.change24h.toFixed(2)}%
                    </span>
                </div>

                {/* 4-Pillar Score Bars */}
                <div className="grid grid-cols-2 gap-2.5 mb-4">
                    {pillars.map((p) => (
                        <div key={p.key} className="bg-gray-950/60 border border-gray-800/80 rounded-lg p-2">
                            <div className="flex items-center justify-between text-[10px] mb-1">
                                <span className="text-gray-300 font-medium">{p.label}</span>
                                <span className={`font-mono font-bold ${getScoreColor(p.value)}`}>{Math.round(p.value)}</span>
                            </div>
                            <div className="h-1.5 bg-gray-800 rounded-full overflow-hidden">
                                <div
                                    className={`h-full rounded-full ${p.barClass}`}
                                    style={{ width: `${Math.max(4, Math.min(100, p.value))}%` }}
                                />
                            </div>
                        </div>
                    ))}
                </div>

                {/* Fundamentals & Analyst Target Strip */}
                <div className="grid grid-cols-3 gap-2 mb-4 bg-gray-950/60 border border-gray-800/80 rounded-lg p-2.5 text-[11px]">
                    <div>
                        <span className="text-[9px] uppercase tracking-wider text-gray-400 block">Analyst Target</span>
                        {pick.metrics.analystTarget && pick.metrics.analystTarget > 0 ? (
                            <span className="font-mono font-bold text-white">
                                ${pick.metrics.analystTarget.toFixed(0)}
                                {analystUpsidePct !== null && (
                                    <span className={`ml-1 text-[10px] ${analystUpsidePct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                                        ({analystUpsidePct >= 0 ? '+' : ''}{analystUpsidePct.toFixed(1)}%)
                                    </span>
                                )}
                            </span>
                        ) : (
                            <span className="font-mono text-gray-400">—</span>
                        )}
                    </div>
                    <div>
                        <span className="text-[9px] uppercase tracking-wider text-gray-400 block">P/E Ratio</span>
                        <span className="font-mono font-bold text-white">
                            {pick.metrics.pe != null ? pick.metrics.pe.toFixed(1) : '—'}
                        </span>
                    </div>
                    <div className="text-right">
                        <span className="text-[9px] uppercase tracking-wider text-gray-400 block">Rev Growth</span>
                        <span className="font-mono font-bold text-white">
                            {pick.metrics.revenueGrowth != null ? `${(pick.metrics.revenueGrowth * 100).toFixed(1)}%` : '—'}
                        </span>
                    </div>
                </div>

                {/* Key Signals */}
                <div className="space-y-1.5 mb-4">
                    <p className="text-[10px] text-gray-400 uppercase tracking-wider font-bold mb-1">Key Signals</p>
                    {pick.reasons.map((reason, i) => (
                        <div key={i} className="flex items-center text-xs text-gray-200">
                            <svg className="w-3 h-3 text-blue-400 mr-2 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7" />
                            </svg>
                            {reason}
                        </div>
                    ))}
                </div>

                {/* Suggested Option Strategy */}
                {pick.suggestedOption && (
                    <div className="mb-4 bg-gray-950/70 rounded-lg p-3 border border-gray-800">
                        <div className="flex items-center justify-between mb-1.5">
                            <span className="text-[10px] text-gray-200 font-bold uppercase tracking-wider flex items-center">
                                <svg className="w-3 h-3 mr-1 text-purple-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                                </svg>
                                Suggested Play
                            </span>
                            <span className="text-[10px] font-mono text-gray-300">
                                {pick.suggestedOption.confidence}% conf
                                {pick.suggestedOption.dte != null ? ` · ${pick.suggestedOption.dte}d` : ''}
                            </span>
                        </div>

                        <div className="flex justify-between items-center mb-2">
                            <div className="text-sm font-mono font-bold text-white">
                                <span className="text-gray-300 mr-1.5">{pick.suggestedOption.expiry}</span>
                                ${pick.suggestedOption.strike}
                                {pick.suggestedOption.contractPrice ? (
                                    <span className="text-xs text-gray-400 ml-1.5">
                                        @ ${pick.suggestedOption.contractPrice.toFixed(2)}
                                    </span>
                                ) : null}
                            </div>
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded border uppercase ${optionPillClass}`}>
                                {pick.suggestedOption.type}
                            </span>
                        </div>

                        {(pick.suggestedOption.entryPrice || pick.suggestedOption.stopLoss || pick.suggestedOption.takeProfit1) && (
                            <div className="grid grid-cols-3 gap-2 pt-2 border-t border-gray-800/80 text-[10px] font-mono">
                                <div>
                                    <span className="text-gray-400 block">Entry</span>
                                    <span className="text-white font-bold">
                                        {pick.suggestedOption.entryPrice ? `$${pick.suggestedOption.entryPrice.toFixed(2)}` : '—'}
                                    </span>
                                </div>
                                <div>
                                    <span className="text-gray-400 block">Stop</span>
                                    <span className="text-rose-400 font-bold">
                                        {pick.suggestedOption.stopLoss ? `$${pick.suggestedOption.stopLoss.toFixed(2)}` : '—'}
                                    </span>
                                </div>
                                <div className="text-right">
                                    <span className="text-gray-400 block">Target</span>
                                    <span className="text-emerald-400 font-bold">
                                        {pick.suggestedOption.takeProfit1 ? `$${pick.suggestedOption.takeProfit1.toFixed(2)}` : '—'}
                                    </span>
                                </div>
                            </div>
                        )}

                        {pick.suggestedOption.earningsDate && (
                            <div className="mt-2 pt-2 border-t border-gray-800/80 text-[10px] text-amber-300 font-mono">
                                Next Earnings: {new Date(pick.suggestedOption.earningsDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                            </div>
                        )}
                    </div>
                )}

                <div className="pt-3 border-t border-gray-800 grid grid-cols-2 gap-4 text-xs">
                    <div>
                        <span className="text-gray-400 block mb-1">RSI (14)</span>
                        <span className={`font-mono px-2 py-0.5 rounded ${pick.metrics.rsi > 70 ? 'bg-rose-500/20 text-rose-300' : pick.metrics.rsi < 30 ? 'bg-emerald-500/20 text-emerald-300' : 'bg-gray-800 text-white'}`}>
                            {pick.metrics.rsi.toFixed(1)}
                        </span>
                    </div>
                    <div className="text-right">
                        <span className="text-gray-400 block mb-1">Volume</span>
                        <span className="font-mono text-white block">
                            {(pick.volume / 1000000).toFixed(1)}M
                        </span>
                        {pick.volumeDiff !== undefined && (
                            <span className={`text-[10px] font-bold ${pick.volumeDiff > 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                                {pick.volumeDiff > 0 ? '+' : ''}{Math.round(pick.volumeDiff)}% vs 1y
                            </span>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
