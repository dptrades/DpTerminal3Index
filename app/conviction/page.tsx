"use client";

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Sidebar from '../../components/Sidebar';
import ConvictionCard from '../../components/ConvictionCard';
import type { ConvictionStock } from '../../types/stock';
import { X, ChevronRight, Activity, Search, Sparkles } from 'lucide-react';
import { Loading } from '../../components/ui/Loading';
import { ErrorMessage } from '../../components/ui/ErrorMessage';
import SectorDetailModal from '../../components/SectorDetailModal';
import {
    REFRESH_INTERVALS,
    getNextMarketOpen,
    isCacheStaleBy930AM,
    isCacheStaleOffHours,
    isMarketActive,
} from '../../lib/refresh-utils';
import RefreshClock from '@/components/RefreshClock';
import DataFreshnessBadge, { FreshnessStatus, readFreshnessHeaders } from '@/components/DataFreshnessBadge';

const CACHE_KEY = 'alpha_hunter_results';
const CACHE_DURATION = REFRESH_INTERVALS.WIDGETS;

type AlphaSortOption = 'score' | 'technical' | 'volumeDiff' | 'change24h';

export default function ConvictionPage() {
    const router = useRouter();

    // Sidebar Props (Standardized)
    const [symbol, setSymbol] = useState('AAPL');
    const [stockInput, setStockInput] = useState('NVDA');
    const [isSidebarOpen, setIsSidebarOpen] = useState(true);

    const [stocks, setStocks] = useState<ConvictionStock[]>([]);
    const [loading, setLoading] = useState(true);
    const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
    const [freshness, setFreshness] = useState<FreshnessStatus>('CACHED');
    const [dataSource, setDataSource] = useState<string | null>(null);
    const [error, setError] = useState('');
    const [showLogic, setShowLogic] = useState(false);
    const [selectedSectorModal, setSelectedSectorModal] = useState<any>(null);
    const [optionFilter, setOptionFilter] = useState<'ALL' | 'CALL' | 'PUT'>('ALL');
    const [discoveredOnly, setDiscoveredOnly] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [sectorFilter, setSectorFilter] = useState('ALL');
    const [sortBy, setSortBy] = useState<AlphaSortOption>('score');

    const fetchConviction = useCallback(async (forceRefresh = false) => {
        if (!forceRefresh) {
            const cached = localStorage.getItem(CACHE_KEY);
            if (cached) {
                try {
                    const { data, timestamp, freshness: cachedFreshness, source: cachedSource } = JSON.parse(cached);
                    const age = Date.now() - timestamp;
                    const marketActive = isMarketActive();
                    const freshEnough = marketActive
                        ? age < CACHE_DURATION && !isCacheStaleBy930AM(timestamp)
                        : !isCacheStaleOffHours(timestamp);

                    if (Array.isArray(data) && freshEnough) {
                        setStocks(data);
                        setLastUpdated(new Date(timestamp));
                        if (cachedFreshness) setFreshness(cachedFreshness);
                        if (cachedSource) setDataSource(cachedSource);
                        setLoading(false);
                        return;
                    }
                } catch (e) {
                    console.error("Failed to parse cached Alpha Hunter data", e);
                }
            }
        }

        setLoading(true);
        setError('');
        try {
            const url = forceRefresh ? '/api/alpha-hunter?refresh=true' : '/api/alpha-hunter';
            const res = await fetch(url);
            if (!res.ok) throw new Error(`Failed to fetch data (${res.status})`);

            const meta = readFreshnessHeaders(res);
            const data = await res.json();
            if (Array.isArray(data)) {
                setStocks(data);
                setLastUpdated(meta.updatedAt);
                setFreshness(meta.freshness);
                setDataSource(meta.source);

                localStorage.setItem(CACHE_KEY, JSON.stringify({
                    data,
                    timestamp: meta.updatedAt.getTime(),
                    freshness: meta.freshness,
                    source: meta.source,
                }));

                if (data.length === 0) setError('No live setups found at this time. Refresh to try again.');
            } else {
                setError('Invalid data format received from API.');
            }
        } catch (e) {
            console.error("Failed to fetch alpha hunter", e);
            setError('Failed to scan market. Please try again.');
        } finally {
            setLoading(false);
        }
    }, []);

    // Persistence: Load sidebar state on mount & trigger initial scan
    useEffect(() => {
        const t = setTimeout(() => {
            const saved = localStorage.getItem('sidebarExpanded');
            if (saved !== null) {
                setIsSidebarOpen(saved === 'true');
            }
            fetchConviction(false);
        }, 0);
        return () => clearTimeout(t);
    }, [fetchConviction]);

    // Persistence: Save sidebar state on change
    useEffect(() => {
        localStorage.setItem('sidebarExpanded', isSidebarOpen.toString());
    }, [isSidebarOpen]);

    const handleSelect = (sym: string) => {
        router.push(`/?symbol=${sym}`);
    };

    const counts = useMemo(() => {
        let call = 0;
        let put = 0;
        let discovered = 0;
        for (const s of stocks) {
            if (s.suggestedOption?.type === 'CALL') call++;
            else if (s.suggestedOption?.type === 'PUT') put++;
            if (s.discoverySource) discovered++;
        }
        return { all: stocks.length, call, put, discovered };
    }, [stocks]);

    const sectors = useMemo(() => {
        const set = new Set<string>();
        for (const s of stocks) {
            if (s.sector) set.add(s.sector);
        }
        return Array.from(set).sort((a, b) => a.localeCompare(b));
    }, [stocks]);

    const vixLevel = stocks[0]?.vixLevel;
    const vixRegime = stocks[0]?.vixRegime;

    const filteredStocks = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        const list = stocks.filter((stock) => {
            if (optionFilter !== 'ALL' && stock.suggestedOption?.type !== optionFilter) return false;
            if (discoveredOnly && !stock.discoverySource) return false;
            if (sectorFilter !== 'ALL' && (stock.sector || 'Other') !== sectorFilter) return false;
            if (q) {
                const symMatch = stock.symbol.toLowerCase().includes(q);
                const nameMatch = (stock.name || '').toLowerCase().includes(q);
                if (!symMatch && !nameMatch) return false;
            }
            return true;
        });

        return [...list].sort((a, b) => {
            if (sortBy === 'technical') return b.technicalScore - a.technicalScore;
            if (sortBy === 'volumeDiff') return (b.volumeDiff ?? -Infinity) - (a.volumeDiff ?? -Infinity);
            if (sortBy === 'change24h') return b.change24h - a.change24h;
            return b.score - a.score;
        });
    }, [stocks, optionFilter, discoveredOnly, sectorFilter, searchQuery, sortBy]);

    const hasActiveFilters =
        optionFilter !== 'ALL' || discoveredOnly || sectorFilter !== 'ALL' || searchQuery.trim() !== '' || sortBy !== 'score';

    const clearFilters = () => {
        setOptionFilter('ALL');
        setDiscoveredOnly(false);
        setSectorFilter('ALL');
        setSearchQuery('');
        setSortBy('score');
    };

    return (
        <div className="flex h-screen bg-gray-900 text-white font-sans overflow-hidden">
            <div className={`
                fixed inset-y-0 left-0 z-[110] transition-transform duration-300 ease-in-out lg:relative lg:translate-x-0
                ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full'}
                ${isSidebarOpen ? 'w-[20vw] lg:w-[18vw] min-w-[200px]' : 'w-0'} 
                h-full overflow-hidden flex-shrink-0 border-r border-gray-800
            `}>
                <Sidebar
                    currentPage="conviction"
                    symbol={symbol} setSymbol={setSymbol}
                    stockInput={stockInput} setStockInput={setStockInput}
                    isOpen={isSidebarOpen} setIsOpen={setIsSidebarOpen}
                    interval="1d" setInterval={() => { }}
                    data={[]} loading={false} stats={null} sentimentScore={50}
                    onSectorClick={(sector) => {
                        setSelectedSectorModal(sector);
                        if (window.innerWidth < 768) {
                            setIsSidebarOpen(false);
                        }
                    }}
                />
            </div>

            <main className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
                {!isSidebarOpen && (
                    <button
                        onClick={() => setIsSidebarOpen(true)}
                        className="absolute left-0 top-1/2 -translate-y-1/2 z-[70] bg-blue-600/90 hover:bg-blue-500 p-2 pr-3 rounded-r-xl border-y border-r border-blue-400/50 text-white transition-all hover:pl-4 group shadow-[0_0_20px_rgba(37,99,235,0.4)] flex items-center gap-1 overflow-hidden"
                        title="Open Sidebar"
                    >
                        <ChevronRight className="w-6 h-6 animate-pulse" />
                    </button>
                )}

                <div className="flex-1 p-4 lg:p-8 overflow-y-auto transition-all duration-300">
                    <header className="flex flex-col xl:flex-row xl:items-end justify-between mb-8 gap-4">
                        <div className="w-full xl:w-auto">
                            <div className="flex items-center gap-4">
                                <h1 className="text-4xl font-bold tracking-tighter text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-emerald-400">
                                    Alpha Hunter
                                </h1>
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
                                    onRefresh={() => fetchConviction(true)}
                                    refreshing={loading}
                                />
                                {vixRegime && (
                                    <span className="px-2.5 py-1 rounded-full bg-purple-500/10 border border-purple-500/25 text-[10px] font-mono font-bold text-purple-300">
                                        {vixLevel != null ? `VIX ${vixLevel.toFixed(1)} · ` : ''}{vixRegime}
                                    </span>
                                )}
                            </div>
                            <p className="text-sm text-gray-200 mt-2 max-w-2xl">
                                Broad equity &amp; momentum scanner pairing Smart Discovery (volume spikes, top gainers &amp; breakdowns) with directional option plays.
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
                                <button
                                    onClick={() => setDiscoveredOnly((v) => !v)}
                                    className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors border ${
                                        discoveredOnly
                                            ? 'bg-orange-500/20 text-orange-300 border-orange-500/50'
                                            : 'bg-gray-800 text-gray-300 border-gray-700 hover:bg-gray-700 hover:text-white'
                                    }`}
                                >
                                    <Sparkles className="w-3.5 h-3.5" />
                                    Discovered ({counts.discovered})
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
                                    value={sectorFilter}
                                    onChange={(e) => setSectorFilter(e.target.value)}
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
                                    onChange={(e) => setSortBy(e.target.value as AlphaSortOption)}
                                    aria-label="Sort results by"
                                    className="bg-gray-800 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-gray-200 focus:outline-none focus:border-blue-500"
                                >
                                    <option value="score">Sort: Alpha Score</option>
                                    <option value="technical">Sort: Technicals</option>
                                    <option value="volumeDiff">Sort: Volume Surge</option>
                                    <option value="change24h">Sort: 24h Change</option>
                                </select>
                            </div>
                        </div>

                        <div className="flex flex-col items-start xl:items-end gap-2 shrink-0">
                            <RefreshClock total={REFRESH_INTERVALS.WIDGETS / 1000} label="Next Scan" size="sm" color="#3B82F6" isActive={isMarketActive} onComplete={() => fetchConviction(true)} resetKey={lastUpdated?.getTime() || 0} />
                            {isMarketActive() ? (
                                <div className="flex items-center gap-2 px-3 py-1.5 bg-blue-500/10 border border-blue-500/20 rounded-lg text-[10px] text-blue-400 font-bold uppercase tracking-wider animate-pulse">
                                    <Activity className="w-3 h-3" />
                                    Live Matrix Active
                                </div>
                            ) : (
                                <div className="flex flex-col items-start xl:items-end gap-1">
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

                    {error && (
                        <div className="mb-6">
                            <ErrorMessage
                                title="Scan Failed"
                                message={error}
                                onRetry={() => fetchConviction(true)}
                            />
                        </div>
                    )}

                    {loading && stocks.length === 0 ? (
                        <div className="h-96">
                            <Loading message="Scanning Equities & Smart Discovery..." />
                        </div>
                    ) : filteredStocks.length === 0 ? (
                        <div className="flex flex-col items-center justify-center h-64 bg-gray-800/40 border border-gray-800 rounded-xl p-6 text-center">
                            <p className="text-sm font-semibold text-gray-200">
                                No Alpha Hunter setups match your current filters.
                            </p>
                            <p className="text-xs text-gray-400 mt-1">
                                Try switching back to ALL or clearing your discovery/sector/ticker filters.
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
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 pb-12">
                            {filteredStocks.map((stock) => (
                                <ConvictionCard
                                    key={stock.symbol}
                                    stock={stock}
                                    onSelect={(s) => handleSelect(s)}
                                />
                            ))}
                        </div>
                    )}

                    {/* Alpha Hunter Logic Modal */}
                    {showLogic && (
                        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                            <div className="absolute inset-0 bg-black/80 backdrop-blur-md" onClick={() => setShowLogic(false)} />
                            <div className="relative z-50 bg-gray-900 border border-gray-700/50 rounded-2xl max-w-2xl w-full shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-200">
                                <div className="p-1 bg-gradient-to-r from-blue-500 to-emerald-500" />
                                <div className="p-6 md:p-8">
                                    <div className="flex justify-between items-start mb-6">
                                        <div>
                                            <h2 className="text-2xl font-bold text-white mb-1">Alpha Hunter Scoring Logic</h2>
                                            <p className="text-gray-200 text-sm">How directional scores and Smart Discovery boosts work</p>
                                        </div>
                                        <button
                                            onClick={() => setShowLogic(false)}
                                            className="p-2 hover:bg-gray-800 rounded-lg text-gray-200 transition-colors"
                                        >
                                            <X className="w-5 h-5" />
                                        </button>
                                    </div>
                                    <div className="space-y-4">
                                        <p className="text-gray-100 text-sm leading-relaxed">
                                            Base scores are normalized across all four pillars (100% total) using dynamic <strong>VIX-regime weights</strong> and directional <strong>CALL &amp; PUT</strong> scoring, then boosted by up to <strong>+15 points</strong> for Smart Discovery movers and adjusted for upcoming <strong>earnings risk</strong> (-12 within 7d / -5 within 14d).
                                        </p>
                                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                            <div className="p-4 rounded-xl bg-blue-500/10 border border-blue-500/20">
                                                <div className="flex items-center gap-2 mb-2">
                                                    <div className="w-2 h-2 rounded-full bg-blue-400 shadow-[0_0_8px_rgba(96,165,250,0.8)]" />
                                                    <span className="font-bold text-blue-400 text-sm">Technical Confluence</span>
                                                </div>
                                                <p className="text-sm text-gray-100 leading-relaxed">
                                                    Scores trend structure, RSI momentum/divergence, MACD, Bollinger Bands, relative strength vs SPY, and 20-day volume surges for both CALL and PUT trends.
                                                </p>
                                            </div>
                                            <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
                                                <div className="flex items-center gap-2 mb-2">
                                                    <div className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]" />
                                                    <span className="font-bold text-emerald-400 text-sm">Fundamentals &amp; Growth</span>
                                                </div>
                                                <p className="text-sm text-gray-100 leading-relaxed">
                                                    Evaluates Revenue Growth, Profit &amp; FCF Margins, EPS growth, P/E valuation, and leverage ratios.
                                                </p>
                                            </div>
                                            <div className="p-4 rounded-xl bg-yellow-500/10 border border-yellow-500/20">
                                                <div className="flex items-center gap-2 mb-2">
                                                    <div className="w-2 h-2 rounded-full bg-yellow-400 shadow-[0_0_8px_rgba(250,204,21,0.8)]" />
                                                    <span className="font-bold text-yellow-400 text-sm">Analyst &amp; News Sentiment</span>
                                                </div>
                                                <p className="text-sm text-gray-100 leading-relaxed">
                                                    Combines Wall Street ratings, target upside, and recent EPS surprises with Yahoo Finance + Finnhub NLP headline sentiment.
                                                </p>
                                            </div>
                                            <div className="p-4 rounded-xl bg-orange-500/10 border border-orange-500/20">
                                                <div className="flex items-center gap-2 mb-2">
                                                    <div className="w-2 h-2 rounded-full bg-orange-400 shadow-[0_0_8px_rgba(251,146,60,0.8)]" />
                                                    <span className="font-bold text-orange-400 text-sm">Smart Discovery (+15 Boost)</span>
                                                </div>
                                                <p className="text-sm text-gray-100 leading-relaxed">
                                                    Prioritizes liquid stocks (&ge;$5, &ge;500k vol) breaking out on unusual volume, +5% gainers, or -5% breakdowns without penalizing baseline watchlist leaders.
                                                </p>
                                            </div>
                                        </div>
                                    </div>
                                    <div className="mt-8 flex justify-end">
                                        <button onClick={() => setShowLogic(false)} className="bg-gray-800 hover:bg-gray-700 text-white px-6 py-2 rounded-xl border border-gray-700 transition-all font-bold text-sm">I Understand</button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}
                </div>

                <SectorDetailModal
                    sector={selectedSectorModal}
                    onClose={() => setSelectedSectorModal(null)}
                    onSelectStock={(s) => router.push(`/?symbol=${s}`)}
                />
            </main>
        </div>
    );
}
