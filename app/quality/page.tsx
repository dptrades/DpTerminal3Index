"use client";

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import Sidebar from '@/components/Sidebar';
import { ChevronRight, RefreshCw, ShieldCheck, Activity, BarChart3, AlertTriangle } from 'lucide-react';
import type { CheckStatus, DataQualityReport } from '@/lib/data-quality';
import type { BucketMetrics, GroupSummaryRow, ScorecardSummary, SignalSnapshotEntry } from '@/lib/signal-scorecard';

type ActiveTab = 'audit' | 'scorecard';
type HorizonKey = 'd5' | 'd10' | 'd20';

interface ScorecardApiResponse {
    summary: ScorecardSummary;
    recentEntries: SignalSnapshotEntry[];
    lastSnapshotDate: string | null;
    lastGradedAt: string | null;
    totalEntries: number;
}

function StatusBadge({ status }: { status: CheckStatus }) {
    const cls =
        status === 'PASS'
            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
            : status === 'WARN'
                ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                : 'bg-rose-500/15 text-rose-300 border-rose-500/30';
    return (
        <span className={`px-2 py-0.5 rounded border text-[10px] font-mono font-bold uppercase ${cls}`}>
            {status}
        </span>
    );
}

function GroupMetricsTable({
    title,
    rows,
    horizon,
}: {
    title: string;
    rows: GroupSummaryRow[];
    horizon: HorizonKey;
}) {
    return (
        <div className="bg-[#111827]/95 border border-gray-800 rounded-xl p-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gray-300 mb-3">{title}</h3>
            {rows.length === 0 ? (
                <p className="text-xs text-gray-400">No grouped signals yet.</p>
            ) : (
                <div className="overflow-x-auto">
                    <table className="w-full text-xs font-mono">
                        <thead>
                            <tr className="text-gray-400 border-b border-gray-800">
                                <th className="text-left py-2 pr-3 font-sans">Group</th>
                                <th className="text-right py-2 px-2">Graded</th>
                                <th className="text-right py-2 px-2">Win %</th>
                                <th className="text-right py-2 px-2">Avg Return</th>
                                <th className="text-right py-2 px-2">Alpha vs SPY</th>
                                <th className="text-right py-2 pl-2">Target Hit %</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row) => {
                                const m: BucketMetrics = row[horizon];
                                return (
                                    <tr key={row.label} className="border-b border-gray-800/50 last:border-0">
                                        <td className="py-2 pr-3 font-sans font-semibold text-white">{row.label}</td>
                                        <td className="py-2 px-2 text-right text-gray-300">{m.count}</td>
                                        <td className={`py-2 px-2 text-right font-bold ${m.count === 0 ? 'text-gray-500' : m.winRatePct >= 50 ? 'text-emerald-400' : 'text-rose-400'}`}>
                                            {m.count > 0 ? `${m.winRatePct.toFixed(1)}%` : '—'}
                                        </td>
                                        <td className={`py-2 px-2 text-right ${m.count === 0 ? 'text-gray-500' : m.avgReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                                            {m.count > 0 ? `${m.avgReturnPct >= 0 ? '+' : ''}${m.avgReturnPct.toFixed(2)}%` : '—'}
                                        </td>
                                        <td className={`py-2 px-2 text-right ${m.count === 0 ? 'text-gray-500' : m.avgAlphaPct >= 0 ? 'text-sky-400' : 'text-amber-400'}`}>
                                            {m.count > 0 ? `${m.avgAlphaPct >= 0 ? '+' : ''}${m.avgAlphaPct.toFixed(2)}%` : '—'}
                                        </td>
                                        <td className="py-2 pl-2 text-right text-gray-300">
                                            {m.count > 0 ? `${m.targetHitRatePct.toFixed(1)}%` : '—'}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}

export default function QualityPage() {
    const [isSidebarOpen, setIsSidebarOpen] = useState(true);
    const [activeTab, setActiveTab] = useState<ActiveTab>('audit');
    const [horizon, setHorizon] = useState<HorizonKey>('d5');

    const [audit, setAudit] = useState<DataQualityReport | null>(null);
    const [auditLoading, setAuditLoading] = useState(true);
    const [auditError, setAuditError] = useState<string | null>(null);

    const [scorecard, setScorecard] = useState<ScorecardApiResponse | null>(null);
    const [scorecardLoading, setScorecardLoading] = useState(true);
    const [syncingScorecard, setSyncingScorecard] = useState(false);
    const [scorecardMsg, setScorecardMsg] = useState<string | null>(null);

    const fetchAudit = useCallback(async (forceRefresh = false) => {
        setAuditLoading(true);
        setAuditError(null);
        try {
            const url = forceRefresh ? '/api/data-quality?refresh=true' : '/api/data-quality';
            const res = await fetch(url);
            if (!res.ok) throw new Error(`Audit failed (${res.status})`);
            const data: DataQualityReport = await res.json();
            setAudit(data);
        } catch (e: unknown) {
            setAuditError((e as Error)?.message || 'Failed to run data quality audit');
        } finally {
            setAuditLoading(false);
        }
    }, []);

    const fetchScorecard = useCallback(async () => {
        setScorecardLoading(true);
        try {
            const res = await fetch('/api/scorecard');
            if (!res.ok) throw new Error(`Scorecard load failed (${res.status})`);
            const data: ScorecardApiResponse = await res.json();
            setScorecard(data);
        } catch (e: unknown) {
            setScorecardMsg((e as Error)?.message || 'Failed to load signal scorecard');
        } finally {
            setScorecardLoading(false);
        }
    }, []);

    const syncScorecard = async () => {
        setSyncingScorecard(true);
        setScorecardMsg(null);
        try {
            const res = await fetch('/api/scorecard', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'sync' }),
            });
            const data = await res.json();
            if (!res.ok) {
                setScorecardMsg(
                    res.status === 401
                        ? 'Sign in or supply ADMIN_API_KEY / CRON_SECRET to snapshot and grade signals.'
                        : data.error || `Sync failed (${res.status})`
                );
                return;
            }
            setScorecard(data);
            setScorecardMsg(`Recorded ${data.recorded} new signal(s), graded ${data.graded} entry(ies).`);
        } catch (e: unknown) {
            setScorecardMsg((e as Error)?.message || 'Failed to sync signal scorecard');
        } finally {
            setSyncingScorecard(false);
        }
    };

    useEffect(() => {
        const t = setTimeout(() => {
            const saved = localStorage.getItem('sidebarExpanded');
            if (saved !== null) setIsSidebarOpen(saved === 'true');
            fetchAudit(false);
            fetchScorecard();
        }, 0);
        return () => clearTimeout(t);
    }, [fetchAudit, fetchScorecard]);

    useEffect(() => {
        localStorage.setItem('sidebarExpanded', isSidebarOpen.toString());
    }, [isSidebarOpen]);

    const horizonSummary = scorecard?.summary?.overall?.[horizon];

    return (
        <div className="flex h-screen bg-gray-900 text-white font-sans overflow-hidden">
            <div className={`
                fixed inset-y-0 left-0 z-[110] transition-transform duration-300 ease-in-out lg:relative lg:translate-x-0
                ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full'}
                ${isSidebarOpen ? 'w-[20vw] lg:w-[18vw] min-w-[200px]' : 'w-0'}
                h-full overflow-hidden flex-shrink-0 border-r border-gray-800
            `}>
                <Sidebar isOpen={isSidebarOpen} setIsOpen={setIsSidebarOpen} currentPage="quality" />
            </div>

            <main className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
                {!isSidebarOpen && (
                    <button
                        onClick={() => setIsSidebarOpen(true)}
                        className="absolute left-0 top-1/2 -translate-y-1/2 z-[70] bg-blue-600/90 hover:bg-blue-500 p-2 pr-3 rounded-r-xl border-y border-r border-blue-400/50 text-white transition-all hover:pl-4 shadow-lg flex items-center"
                        title="Open Sidebar"
                    >
                        <ChevronRight className="w-6 h-6" />
                    </button>
                )}

                <div className="flex-1 p-6 overflow-y-auto">
                    <header className="mb-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                        <div>
                            <h1 className="text-3xl font-bold tracking-tight text-sky-400 flex items-center gap-2.5">
                                <ShieldCheck className="w-7 h-7" />
                                Data Quality &amp; Signal Scorecard
                            </h1>
                            <p className="text-sm text-gray-300 mt-1">
                                Verify cross-vendor data parity, cache completeness, and realized forward returns across Top Picks &amp; Alpha Hunter.
                            </p>
                        </div>

                        <div className="flex items-center gap-2 bg-gray-800/80 p-1 rounded-xl border border-gray-700/70 self-start">
                            <button
                                onClick={() => setActiveTab('audit')}
                                className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold transition-colors ${
                                    activeTab === 'audit' ? 'bg-sky-600 text-white' : 'text-gray-300 hover:text-white'
                                }`}
                            >
                                <Activity className="w-3.5 h-3.5" />
                                Data Quality Audit
                            </button>
                            <button
                                onClick={() => setActiveTab('scorecard')}
                                className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold transition-colors ${
                                    activeTab === 'scorecard' ? 'bg-emerald-600 text-white' : 'text-gray-300 hover:text-white'
                                }`}
                            >
                                <BarChart3 className="w-3.5 h-3.5" />
                                Signal Scorecard ({scorecard?.totalEntries ?? 0})
                            </button>
                        </div>
                    </header>

                    {/* ── TAB 1: DATA QUALITY AUDIT ── */}
                    {activeTab === 'audit' && (
                        <div className="space-y-6 pb-8">
                            <div className="bg-[#111827]/95 border border-gray-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
                                <div className="flex items-center gap-3 flex-wrap">
                                    {audit ? <StatusBadge status={audit.status} /> : null}
                                    <span className="text-sm font-semibold text-white">
                                        {auditLoading
                                            ? 'Running live cross-vendor checks...'
                                            : audit
                                                ? `Session: ${audit.marketSession} · Alpaca Feed: ${audit.alpacaFeed}`
                                                : 'No audit loaded'}
                                    </span>
                                    {audit?.generatedAt && (
                                        <span className="text-xs font-mono text-gray-400">
                                            Checked {new Date(audit.generatedAt).toLocaleTimeString('en-US', { timeZone: 'America/New_York' })} ET
                                        </span>
                                    )}
                                </div>
                                <button
                                    onClick={() => fetchAudit(true)}
                                    disabled={auditLoading}
                                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-xs font-bold text-white transition-colors"
                                >
                                    <RefreshCw className={`w-3.5 h-3.5 ${auditLoading ? 'animate-spin' : ''}`} />
                                    Run Live Audit
                                </button>
                            </div>

                            {auditError && (
                                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300 flex items-center gap-2">
                                    <AlertTriangle className="w-4 h-4 shrink-0" />
                                    <span>{auditError}</span>
                                </div>
                            )}

                            {audit && (
                                <>
                                    {/* Provider Health */}
                                    <section>
                                        <h2 className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-3">
                                            Upstream Provider Health
                                        </h2>
                                        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                                            {audit.providers.map((p) => (
                                                <div key={p.provider} className="bg-[#111827]/95 border border-gray-800 rounded-xl p-4">
                                                    <div className="flex items-center justify-between mb-1">
                                                        <span className="font-bold text-white text-sm">{p.provider}</span>
                                                        <div className="flex items-center gap-2">
                                                            <span className="text-[10px] font-mono text-gray-400">{p.latencyMs}ms</span>
                                                            <StatusBadge status={p.status} />
                                                        </div>
                                                    </div>
                                                    <p className="text-[11px] text-gray-400 mb-2">{p.role}</p>
                                                    <p className="text-xs font-mono text-gray-200">{p.message}</p>
                                                </div>
                                            ))}
                                        </div>
                                    </section>

                                    {/* Cross-Vendor Price Parity */}
                                    <section className="bg-[#111827]/95 border border-gray-800 rounded-xl p-4">
                                        <h2 className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-3">
                                            Canary Cross-Vendor Price Parity
                                        </h2>
                                        <div className="overflow-x-auto">
                                            <table className="w-full text-xs font-mono">
                                                <thead>
                                                    <tr className="text-gray-400 border-b border-gray-800">
                                                        <th className="text-left py-2 pr-3 font-sans">Symbol</th>
                                                        <th className="text-right py-2 px-3">Public.com Live</th>
                                                        <th className="text-right py-2 px-3">Alpaca Last Close</th>
                                                        <th className="text-right py-2 px-3">Yahoo Quote</th>
                                                        <th className="text-right py-2 px-3">Max Drift %</th>
                                                        <th className="text-right py-2 pl-3 font-sans">Status</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {audit.canaryParity.map((row) => (
                                                        <tr key={row.symbol} className="border-b border-gray-800/50 last:border-0">
                                                            <td className="py-2 pr-3 font-bold text-white">{row.symbol}</td>
                                                            <td className="py-2 px-3 text-right text-gray-200">
                                                                {row.publicPrice != null ? `$${row.publicPrice.toFixed(2)}` : '—'}
                                                            </td>
                                                            <td className="py-2 px-3 text-right text-gray-200">
                                                                {row.alpacaClose != null ? `$${row.alpacaClose.toFixed(2)}` : '—'}
                                                            </td>
                                                            <td className="py-2 px-3 text-right text-gray-200">
                                                                {row.yahooPrice != null ? `$${row.yahooPrice.toFixed(2)}` : '—'}
                                                            </td>
                                                            <td className="py-2 px-3 text-right text-gray-200">
                                                                {row.maxDriftPct != null ? `${row.maxDriftPct.toFixed(2)}%` : '—'}
                                                            </td>
                                                            <td className="py-2 pl-3 text-right">
                                                                <StatusBadge status={row.status} />
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    </section>

                                    {/* Cache Completeness */}
                                    <section>
                                        <h2 className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-3">
                                            Persisted Module Cache Completeness
                                        </h2>
                                        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                                            {audit.caches.map((c) => (
                                                <div key={c.name} className="bg-[#111827]/95 border border-gray-800 rounded-xl p-4 space-y-2">
                                                    <div className="flex items-center justify-between">
                                                        <span className="font-bold text-sm text-white">{c.name}</span>
                                                        <StatusBadge status={c.status} />
                                                    </div>
                                                    <div className="text-[11px] font-mono text-gray-400">
                                                        {c.path} · {c.ageMinutes != null ? `${c.ageMinutes}m old` : 'no timestamp'}
                                                    </div>
                                                    <div className="grid grid-cols-2 gap-2 text-xs pt-2 border-t border-gray-800">
                                                        <div>
                                                            <span className="text-gray-400 block text-[10px]">Items / Raw</span>
                                                            <span className="font-mono text-white">{c.count} / {c.rawCount}</span>
                                                        </div>
                                                        <div>
                                                            <span className="text-gray-400 block text-[10px]">Options Coverage</span>
                                                            <span className="font-mono text-white">
                                                                {c.optionsPopulatedPct != null ? `${c.optionsPopulatedPct}%` : '—'}
                                                            </span>
                                                        </div>
                                                        <div>
                                                            <span className="text-gray-400 block text-[10px]">Missing P/E %</span>
                                                            <span className="font-mono text-white">
                                                                {c.missingPePct != null ? `${c.missingPePct}%` : '—'}
                                                            </span>
                                                        </div>
                                                        <div>
                                                            <span className="text-gray-400 block text-[10px]">Unverified Prices</span>
                                                            <span className="font-mono text-white">{c.unverifiedPriceCount}</span>
                                                        </div>
                                                    </div>
                                                    {c.notes.length > 0 && (
                                                        <div className="pt-2 border-t border-gray-800 text-[11px] text-amber-300 space-y-1">
                                                            {c.notes.map((n, idx) => (
                                                                <p key={idx}>• {n}</p>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                    </section>
                                </>
                            )}
                        </div>
                    )}

                    {/* ── TAB 2: SIGNAL SCORECARD ── */}
                    {activeTab === 'scorecard' && (
                        <div className="space-y-6 pb-8">
                            <div className="bg-[#111827]/95 border border-gray-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
                                <div className="flex items-center gap-4 flex-wrap">
                                    <div>
                                        <span className="text-[10px] uppercase text-gray-400 block">Tracked Signals</span>
                                        <span className="text-lg font-mono font-bold text-white">
                                            {scorecard?.totalEntries ?? 0}
                                        </span>
                                    </div>
                                    <div>
                                        <span className="text-[10px] uppercase text-gray-400 block">Last Snapshot</span>
                                        <span className="text-sm font-mono text-gray-200">
                                            {scorecard?.lastSnapshotDate ?? 'Never'}
                                        </span>
                                    </div>
                                    <div>
                                        <span className="text-[10px] uppercase text-gray-400 block">
                                            {horizon.toUpperCase()} Win Rate ({horizonSummary?.count ?? 0} graded)
                                        </span>
                                        <span className="text-sm font-mono font-bold text-emerald-400">
                                            {horizonSummary && horizonSummary.count > 0 ? `${horizonSummary.winRatePct.toFixed(1)}%` : '—'}
                                        </span>
                                    </div>
                                    <div>
                                        <span className="text-[10px] uppercase text-gray-400 block">
                                            {horizon.toUpperCase()} Avg Alpha vs SPY
                                        </span>
                                        <span className="text-sm font-mono font-bold text-sky-400">
                                            {horizonSummary && horizonSummary.count > 0
                                                ? `${horizonSummary.avgAlphaPct >= 0 ? '+' : ''}${horizonSummary.avgAlphaPct.toFixed(2)}%`
                                                : '—'}
                                        </span>
                                    </div>
                                </div>

                                <div className="flex items-center gap-3 flex-wrap">
                                    <div className="flex items-center gap-1 bg-gray-800 p-1 rounded-lg border border-gray-700">
                                        {(['d5', 'd10', 'd20'] as HorizonKey[]).map((h) => (
                                            <button
                                                key={h}
                                                onClick={() => setHorizon(h)}
                                                className={`px-3 py-1 rounded text-xs font-mono font-bold ${
                                                    horizon === h ? 'bg-blue-600 text-white' : 'text-gray-300 hover:text-white'
                                                }`}
                                            >
                                                {h.toUpperCase()}
                                            </button>
                                        ))}
                                    </div>
                                    <button
                                        onClick={syncScorecard}
                                        disabled={syncingScorecard}
                                        className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-bold text-white transition-colors"
                                    >
                                        <RefreshCw className={`w-3.5 h-3.5 ${syncingScorecard ? 'animate-spin' : ''}`} />
                                        Snapshot &amp; Grade Now
                                    </button>
                                </div>
                            </div>

                            {scorecardMsg && (
                                <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-xs text-sky-200">
                                    {scorecardMsg}
                                </div>
                            )}

                            {scorecardLoading && !scorecard ? (
                                <p className="text-sm text-gray-400">Loading signal scorecard...</p>
                            ) : scorecard ? (
                                <>
                                    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                                        <GroupMetricsTable
                                            title="Score-Bucket Calibration (Should rise with score)"
                                            rows={scorecard.summary.byScoreBucket}
                                            horizon={horizon}
                                        />
                                        <GroupMetricsTable
                                            title="Source & Strategy Attribution"
                                            rows={scorecard.summary.bySource}
                                            horizon={horizon}
                                        />
                                    </div>

                                    <GroupMetricsTable
                                        title="VIX Regime Performance Breakdown"
                                        rows={scorecard.summary.byVixRegime}
                                        horizon={horizon}
                                    />

                                    <div className="bg-[#111827]/95 border border-gray-800 rounded-xl p-4">
                                        <h3 className="text-xs font-bold uppercase tracking-wider text-gray-300 mb-3">
                                            Recent Tracked Signals
                                        </h3>
                                        {scorecard.recentEntries.length === 0 ? (
                                            <p className="text-xs text-gray-400">
                                                No signals recorded yet. Click &quot;Snapshot &amp; Grade Now&quot; (or let the weekday workflow run) to log Top Picks &amp; Alpha Hunter outputs.
                                            </p>
                                        ) : (
                                            <div className="overflow-x-auto">
                                                <table className="w-full text-xs font-mono">
                                                    <thead>
                                                        <tr className="text-gray-400 border-b border-gray-800">
                                                            <th className="text-left py-2 pr-3 font-sans">Date</th>
                                                            <th className="text-left py-2 px-2 font-sans">Symbol</th>
                                                            <th className="text-left py-2 px-2 font-sans">Source</th>
                                                            <th className="text-left py-2 px-2 font-sans">Dir</th>
                                                            <th className="text-right py-2 px-2">Score</th>
                                                            <th className="text-right py-2 px-2">Entry</th>
                                                            <th className="text-right py-2 px-2">5D Ret</th>
                                                            <th className="text-right py-2 px-2">10D Ret</th>
                                                            <th className="text-right py-2 pl-2">20D Ret</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {scorecard.recentEntries.map((entry) => {
                                                            const fmtRet = (ret?: number) =>
                                                                ret == null ? (
                                                                    <span className="text-gray-500">pending</span>
                                                                ) : (
                                                                    <span className={ret >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                                                                        {ret >= 0 ? '+' : ''}{ret.toFixed(2)}%
                                                                    </span>
                                                                );
                                                            return (
                                                                <tr key={entry.id} className="border-b border-gray-800/50 last:border-0">
                                                                    <td className="py-2 pr-3 text-gray-300">{entry.date}</td>
                                                                    <td className="py-2 px-2 font-bold">
                                                                        <Link href={`/?symbol=${entry.symbol}`} className="text-blue-400 hover:underline">
                                                                            {entry.symbol}
                                                                        </Link>
                                                                    </td>
                                                                    <td className="py-2 px-2 text-gray-300 font-sans">
                                                                        {entry.source === 'top_picks'
                                                                            ? 'Top Picks'
                                                                            : entry.discoverySource
                                                                                ? 'Alpha Disc.'
                                                                                : 'Alpha List'}
                                                                    </td>
                                                                    <td className="py-2 px-2">
                                                                        <span className={entry.direction === 'PUT' ? 'text-rose-400' : 'text-emerald-400'}>
                                                                            {entry.direction}
                                                                        </span>
                                                                    </td>
                                                                    <td className="py-2 px-2 text-right text-white">{entry.score}</td>
                                                                    <td className="py-2 px-2 text-right text-gray-200">${entry.entryPrice.toFixed(2)}</td>
                                                                    <td className="py-2 px-2 text-right">{fmtRet(entry.outcomes.d5?.directionalReturnPct)}</td>
                                                                    <td className="py-2 px-2 text-right">{fmtRet(entry.outcomes.d10?.directionalReturnPct)}</td>
                                                                    <td className="py-2 pl-2 text-right">{fmtRet(entry.outcomes.d20?.directionalReturnPct)}</td>
                                                                </tr>
                                                            );
                                                        })}
                                                    </tbody>
                                                </table>
                                            </div>
                                        )}
                                    </div>
                                </>
                            ) : null}
                        </div>
                    )}
                </div>
            </main>
        </div>
    );
}
