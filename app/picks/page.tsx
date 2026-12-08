"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { X, ChevronRight, Search, Activity } from 'lucide-react';
import Sidebar from '@/components/Sidebar';
import type { ConvictionStock } from '@/types/stock';
import PicksCard from '@/components/PicksCard';
import { REFRESH_INTERVALS, isMarketActive, getNextMarketOpen } from '../../lib/refresh-utils';
import RefreshClock from '@/components/RefreshClock';
import DataFreshnessBadge, { FreshnessStatus, readFreshnessHeaders } from '@/components/DataFreshnessBadge';

import { useRouter } from 'next/navigation';

type SortOption = 'score' | 'technical' | 'change24h' | 'upside';

function getUpsidePct(stock: ConvictionStock): number {
    if (!stock.metrics.analystTarget || stock.metrics.analystTarget <= 0 || !stock.price || stock.price <= 0) {
        return -Infinity;
    }
    return ((stock.metrics.analystTarget - stock.price) / stock.price) * 100;
}

export default function TopPicksPage() {
    const router = useRouter();
    const [picks, setPicks] = useState<ConvictionStock[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [showLogic, setShowLogic] = useState(false);
    const [isSidebarOpen, setIsSidebarOpen] = useState(true);
    const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
    const [freshness, setFreshness] = useState<FreshnessStatus>('CACHED');
    const [dataSource, setDataSource] = useState<string | null>(null);
    const [optionFilter, setOptionFilter] = useState<'ALL' | 'CALL' | 'PUT'>('ALL');
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedSector, setSelectedSector] = useState('ALL');
    const [sortBy, setSortBy] = useState<SortOption>('score');
    const hasLoadedRef = useRef(false);

    // Persistence: Load sidebar state on mount
    useEffect(() => {
        const saved = localStorage.getItem('sidebarExpanded');
        if (saved !== null) {
            setIsSidebarOpen(saved === 'true');
        }
    }, []);

    // Persistence: Save sidebar state on change
    useEffect(() => {
        localStorage.setItem('sidebarExpanded', isSidebarOpen.toString());
    }, [isSidebarOpen]);

    const runScan = useCallback(async (forceRefresh = false) => {
        if (!hasLoadedRef.current) {
            setLoading(true);
        }
        setError('');

        try {
            const url = forceRefresh ? '/api/conviction?refresh=true' : '/api/conviction';
            const res = await fetch(url);
            if (!res.ok) throw new Error(`Failed to fetch picks (${res.status})`);
            const meta = readFreshnessHeaders(res);
            const results: ConvictionStock[] = await res.json();
            setPicks(results);
            hasLoadedRef.current = true;
            setLastUpdated(meta.updatedAt);
            setFreshness(meta.freshness);
            setDataSource(meta.source);
        } catch (e: unknown) {
            console.error("Failed to fetch picks", e);
            setError((e as Error)?.message || 'Failed to load Top Picks.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        runScan();
    }, [runScan]);

    const handleSelect = (symbol: string) => {
        router.push(`/?symbol=${symbol}`);
    };

    const counts = useMemo(() => {
        let call = 0;
        let put = 0;
        for (const p of picks) {
            if (p.suggestedOption?.type === 'CALL') call++;
            else if (p.suggestedOption?.type === 'PUT') put++;
        }
        return { all: picks.length, call, put };
    }, [picks]);

    const sectors = useMemo(() => {
        const set = new Set<string>();
        for (const p of picks) {
            if (p.sector) set.add(p.sector);
        }
        return Array.from(set).sort((a, b) => a.localeCompare(b));
    }, [picks]);

    const vixLevel = picks[0]?.vixLevel;
    const vixRegime = picks[0]?.vixRegime;

    const filteredPicks = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        const filtered = picks.filter((pick) => {
            if (optionFilter !== 'ALL' && pick.suggestedOption?.type !== optionFilter) return false;
            if (selectedSector !== 'ALL' && (pick.sector || 'Other') !== selectedSector) return false;
            if (q) {
                const symMatch = pick.symbol.toLowerCase().includes(q);
                const nameMatch = (pick.name || '').toLowerCase().includes(q);
                if (!symMatch && !nameMatch) return false;
            }
            return true;
        });

        return [...filtered].sort((a, b) => {
            if (sortBy === 'technical') return b.technicalScore - a.technicalScore;
            if (sortBy === 'change24h') return b.change24h - a.change24h;
            if (sortBy === 'upside') return getUpsidePct(b) - getUpsidePct(a);
            return b.score - a.score;
        });
    }, [picks, optionFilter, selectedSector, searchQuery, sortBy]);

    const hasActiveFilters =
        optionFilter !== 'ALL' || selectedSector !== 'ALL' || searchQuery.trim() !== '' || sortBy !== 'score';

    const clearFilters = () => {
        setOptionFilter('ALL');
        setSelectedSector('ALL');
        setSearchQuery('');
        setSortBy('score');
    };

    return (
        <div className="flex h-screen bg-gray-900 text-white font-sans overflow-hidden">
            {/* Sidebar with "picks" active */}
            <div className={`
                fixed inset-y-0 left-0 z-[110] transition-transform duration-300 ease-in-out lg:relative lg:translate-x-0
                ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full'}
                ${isSidebarOpen ? 'w-[20vw] lg:w-[18vw] min-w-[200px]' : 'w-0'} 
                h-full overflow-hidden flex-shrink-0 border-r border-gray-800
            `}>
                <Sidebar
                    currentPage="picks"
                    symbol="PICK"
                    setSymbol={() => { }}
                    stockInput=""
                    setStockInput={() => { }}
                    isOpen={isSidebarOpen}
                    setIsOpen={setIsSidebarOpen}
                    interval="1d"
                    setInterval={() => { }}
                    data={[]}
                    loading={false}
                    stats={null}
                    sentimentScore={50}
                    onSectorClick={() => {
                        if (window.innerWidth < 768) {
                            setIsSidebarOpen(false);
                        }
                    }}
                />
            </div>

            <main className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
                {/* Toggle Button for Sidebar when closed */}
                {!isSidebarOpen && (
                    <button
                        onClick={() => setIsSidebarOpen(true)}
                        className="absolute left-0 top-1/2 -translate-y-1/2 z-[70] bg-blue-600/90 hover:bg-blue-500 p-2 pr-3 rounded-r-xl border-y border-r border-blue-400/50 text-white transition-all hover:pl-4 group shadow-[0_0_20px_rgba(37,99,235,0.4)] flex items-center gap-1 overflow-hidden"
                        title="Open Sidebar"
                    >
                        <ChevronRight className="w-6 h-6 animate-pulse" />
                    </button>
                )}

                <div className="flex-1 p-6 flex flex-col overflow-hidden transition-all duration-300">
                    <header className="mb-6 flex flex-col lg:flex-row justify-between items-start gap-4">
                        <div className="w-full lg:w-auto">
                            <div className="flex items-center gap-4">
                                <h2 className="text-3xl font-bold tracking-tight text-blue-400">Top Picks</h2>
                                <button
                                    onClick={() => setShowLogic(true)}
                                    className="text-xs text-blue-400 hover:text-blue-300 transition-colors font-medium underline underline-offset-4 mt-2"
                                >
                                    (How did I do that?)
                                </button>
                            </div>
                            <div className="mt-2 flex items-center gap-2 flex-wrap">
                                <DataFreshnessBadge
                                    updatedAt={lastUpdated}
                                    freshness={freshness}
                                    source={dataSource}
                                    onRefresh={() => runScan(true)}
                                    refreshing={loading}
                                />
                                {vixRegime && (
                                    <span className="px-2.5 py-1 rounded-full bg-purple-500/10 border border-purple-500/25 text-[10px] font-mono font-bold text-purple-300">
                                        {vixLevel != null ? `VIX ${vixLevel.toFixed(1)} · ` : ''}{vixRegime}
                                    </span>
                                )}
                            </div>
                            <p className="text-sm text-gray-200 mt-2">
                                Liquid S&amp;P 500 &amp; Nasdaq 100 leaders scored across Technicals, Fundamentals, Analyst Consensus &amp; News Sentiment
                            </p>

                            {/* Filter & Search Bar */}
                            <div className="flex flex-wrap items-center gap-2 mt-4">
                                <button
                                    onClick={() => setOptionFilter('ALL')}
                                    className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors ${optionFilter === 'ALL' ? 'bg-blue-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700 hover:text-white'}`}
                                >
                                    ALL ({counts.all})
                                </button>
                                <button
                                    onClick={() => setOptionFilter('CALL')}
                                    className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors ${optionFilter === 'CALL' ? 'bg-emerald-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700 hover:text-white'}`}
                                >
                                    CALLS ({counts.call})
                                </button>
                                <button
                                    onClick={() => setOptionFilter('PUT')}
                                    className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors ${optionFilter === 'PUT' ? 'bg-rose-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700 hover:text-white'}`}
                                >
                                    PUTS ({counts.put})
                                </button>

                                <div className="relative">
                                    <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                    <input
                                        type="text"
                                        value={searchQuery}
                                        onChange={(e) => setSearchQuery(e.target.value)}
                                        placeholder="Search ticker..."
                                        aria-label="Search ticker or company"
                                        className="bg-gray-800 border border-gray-700 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white placeholder-gray-400 focus:outline-none focus:border-blue-500 w-36 sm:w-44"
                                    />
                                </div>

                                <select
                                    value={selectedSector}
                                    onChange={(e) => setSelectedSector(e.target.value)}
                                    aria-label="Filter by sector"
                                    className="bg-gray-800 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-gray-200 focus:outline-none focus:border-blue-500"
                                >
                                    <option value="ALL">All Sectors</option>
                                    {sectors.map((sec) => (
                                        <option key={sec} value={sec}>{sec}</option>
                                    ))}
                                </select>

                                <select
                                    value={sortBy}
                                    onChange={(e) => setSortBy(e.target.value as SortOption)}
                                    aria-label="Sort picks by"
                                    className="bg-gray-800 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-gray-200 focus:outline-none focus:border-blue-500"
                                >
                                    <option value="score">Sort: Conviction</option>
                                    <option value="technical">Sort: Technicals</option>
                                    <option value="change24h">Sort: 24h Change</option>
                                    <option value="upside">Sort: Analyst Upside</option>
                                </select>
                            </div>
                        </div>

                        <div className="flex flex-col items-start lg:items-end gap-2 shrink-0">
                            <RefreshClock total={REFRESH_INTERVALS.WIDGETS / 1000} label="Next Scan" size="sm" color="#3B82F6" isActive={isMarketActive} onComplete={runScan} resetKey={lastUpdated?.getTime() || 0} />
                            {isMarketActive() ? (
                                <div className="flex items-center gap-2 px-3 py-1.5 bg-blue-500/10 border border-blue-500/20 rounded-lg text-[10px] text-blue-400 font-bold uppercase tracking-wider animate-pulse">
                                    <Activity className="w-3 h-3" />
                                    Live Matrix Active
                                </div>
                            ) : (
                                <div className="flex flex-col items-start lg:items-end gap-1">
                                    <div className="flex items-center gap-2 px-3 py-1.5 bg-gray-800/80 border border-gray-700/50 rounded-lg text-[10px] text-gray-400 font-bold uppercase tracking-wider">
                                        Market Closed • Displaying Last Analysis
                                    </div>
                                    <div className="text-[9px] text-gray-400 font-mono">
                                        Scan restarts at: {getNextMarketOpen().toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}
                                    </div>
                                </div>
                            )}
                        </div>
                    </header>

                    <div className="flex-1 overflow-y-auto pr-2">
                        {error && (
                            <div className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-300 flex items-center justify-between">
                                <span>{error}</span>
                                <button onClick={() => runScan(true)} className="px-3 py-1 rounded bg-red-500/20 hover:bg-red-500/30 text-white font-semibold">Retry</button>
                            </div>
                        )}
                        {loading ? (
                            <div className="flex flex-col items-center justify-center h-64">
                                <div className="w-12 h-12 border-4 border-blue-500 border-t-transparent rounded-full animate-spin mb-4"></div>
                                <span className="text-lg text-gray-200 animate-pulse">Scanning the Market...</span>
                                <span className="text-xs text-gray-200 mt-2">Analyzing Liquid S&amp;P 500 &amp; Nasdaq 100 Leaders</span>
                            </div>
                        ) : filteredPicks.length === 0 ? (
                            <div className="flex flex-col items-center justify-center h-64 bg-gray-800/40 border border-gray-800 rounded-xl p-6 text-center">
                                <p className="text-sm font-semibold text-gray-200">
                                    No Top Picks match your current filters.
                                </p>
                                <p className="text-xs text-gray-400 mt-1">
                                    Try switching back to ALL or clearing your sector/ticker search.
                                </p>
                                {hasActiveFilters && (
                                    <button
                                        onClick={clearFilters}
                                        className="mt-4 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-bold text-white transition-colors"
                                    >
                                        Clear Filters
                                    </button>
                                )}
                            </div>
                        ) : (
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 pb-6">
                                {filteredPicks.map((pick, index) => (
                                    <PicksCard
                                        key={pick.symbol}
                                        pick={pick}
                                        index={index}
                                        onSelect={(s) => handleSelect(s)}
                                    />
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Top Picks Logic Modal */}
                    {showLogic && (
                        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                            <div className="absolute inset-0 bg-black/80 backdrop-blur-md" onClick={() => setShowLogic(false)} />
                            <div className="relative z-50 bg-gray-900 border border-gray-700/50 rounded-2xl max-w-2xl w-full shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-200">
                                <div className="p-1 bg-gradient-to-r from-blue-500 to-purple-500" />
                                <div className="p-6 md:p-8">
                                    <div className="flex justify-between items-start mb-6">
                                        <div>
                                            <h2 className="text-2xl font-bold text-white mb-1">Top Picks Logic</h2>
                                            <p className="text-gray-200 text-sm">How directional high-conviction setups are ranked</p>
                                        </div>
                                        <button
                                            onClick={() => setShowLogic(false)}
                                            className="p-2 hover:bg-gray-800 rounded-lg text-gray-200 transition-colors"
                                        >
                                            <X className="w-5 h-5" />
                                        </button>
                                    </div>

                                    <div className="space-y-4">
                                        <p className="text-gray-100 text-[15px] font-medium leading-relaxed">
                                            Unlike Alpha Hunter (which includes smaller smart-discovery names), <strong>Top Picks</strong> focuses on liquid S&amp;P 500 &amp; Nasdaq 100 leaders using dynamic <strong>VIX-regime weights</strong>, directional <strong>CALL &amp; PUT</strong> gates, and automatic <strong>earnings event-risk</strong> adjustments.
                                        </p>

                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                            <div className="p-4 rounded-xl bg-blue-500/10 border border-blue-500/20">
                                                <div className="flex items-center gap-2 mb-2">
                                                    <div className="w-2 h-2 rounded-full bg-blue-400 shadow-[0_0_8px_rgba(96,165,250,0.8)]" />
                                                    <span className="font-bold text-blue-400 text-sm">Technical Confluence</span>
                                                </div>
                                                <p className="text-sm text-gray-100 leading-relaxed">
                                                    Evaluates multi-timeframe EMAs, MACD, RSI momentum/divergence, 20-day relative strength vs SPY, and 20-day volume surges for both bullish breakouts and bearish breakdowns.
                                                </p>
                                            </div>

                                            <div className="p-4 rounded-xl bg-purple-500/10 border border-purple-500/20">
                                                <div className="flex items-center gap-2 mb-2">
                                                    <div className="w-2 h-2 rounded-full bg-purple-400 shadow-[0_0_8px_rgba(192,132,252,0.8)]" />
                                                    <span className="font-bold text-purple-400 text-sm">Fundamentals &amp; Value</span>
                                                </div>
                                                <p className="text-sm text-gray-100 leading-relaxed">
                                                    Scores Revenue Growth, P/E valuation, Profit &amp; FCF margins, EPS growth, insider ownership, and leverage ratios (&quot;GARP&quot; quality).
                                                </p>
                                            </div>

                                            <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
                                                <div className="flex items-center gap-2 mb-2">
                                                    <div className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]" />
                                                    <span className="font-bold text-emerald-400 text-sm">Analyst Consensus &amp; Earnings Risk</span>
                                                </div>
                                                <p className="text-sm text-gray-100 leading-relaxed">
                                                    Combines Wall Street ratings, &gt;10% price-target upside, and EPS beats — then applies -12 / -5 event-risk penalties when earnings are ≤7d / ≤14d away (or +5 post-earnings drift).
                                                </p>
                                            </div>

                                            <div className="p-4 rounded-xl bg-yellow-500/10 border border-yellow-500/20">
                                                <div className="flex items-center gap-2 mb-2">
                                                    <div className="w-2 h-2 rounded-full bg-yellow-400 shadow-[0_0_8px_rgba(250,204,21,0.8)]" />
                                                    <span className="font-bold text-yellow-400 text-sm">News Sentiment &amp; VIX Regime</span>
                                                </div>
                                                <p className="text-sm text-gray-100 leading-relaxed">
                                                    Scores recent Yahoo Finance headlines blended with Finnhub NLP sentiment, while shifting pillar weights automatically based on live VIX volatility regimes.
                                                </p>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="mt-8 flex justify-end">
                                        <button
                                            onClick={() => setShowLogic(false)}
                                            className="bg-gray-800 hover:bg-gray-700 text-white px-6 py-2 rounded-xl border border-gray-700 transition-all font-bold text-sm"
                                        >
                                            I Understand
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            </main>
        </div>
    );
}
