"use client";

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import Sidebar from '@/components/Sidebar';
import {
    Activity,
    AlertTriangle,
    ArrowLeft,
    ChevronDown,
    ChevronRight,
    ChevronUp,
    Clock,
    Loader2,
    Play,
    RefreshCw,
    Shield,
    Trash2,
    XCircle,
} from 'lucide-react';
import type { SatyExitReason, SatyTradeLifecycleEvent } from '@/lib/saty-indicators';
import type {
    SatyEvaluationLog,
    SatyPaperState,
    SatyPaperTrade,
    SatyTradeSource,
} from '@/lib/saty-paper-trader';

type ActiveTab = 'open' | 'closed' | 'signals';
type ClosedSort = 'date' | 'pnl';

function formatSignedPct(val: number | null | undefined, digits = 2): string {
    if (val === null || val === undefined || !Number.isFinite(val)) return '—';
    return `${val >= 0 ? '+' : ''}${val.toFixed(digits)}%`;
}

function formatPrice(val: number | null | undefined): string {
    if (val === null || val === undefined || !Number.isFinite(val) || val <= 0) return '—';
    return `$${val.toFixed(2)}`;
}

function formatTime(iso: string | null | undefined): string {
    if (!iso) return 'Never';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'America/New_York',
    });
}

function MetricCard({
    label,
    value,
    sub,
    positive,
}: {
    label: string;
    value: string;
    sub?: string;
    positive?: boolean | null;
}) {
    const color =
        positive === true ? 'text-emerald-400' : positive === false ? 'text-rose-400' : 'text-white';
    return (
        <div className="bg-[#1a1a2e] border border-gray-800 rounded-lg p-4">
            <div className="text-[11px] text-gray-400 uppercase tracking-wider mb-1">{label}</div>
            <div className={`text-xl font-bold font-mono ${color}`}>{value}</div>
            {sub && <div className="text-xs text-gray-500 mt-1">{sub}</div>}
        </div>
    );
}

function DirectionBadge({ direction }: { direction: 'CALL' | 'PUT' }) {
    const cls =
        direction === 'CALL'
            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
            : 'bg-rose-500/15 text-rose-300 border-rose-500/30';
    return (
        <span className={`px-2 py-0.5 rounded border text-[10px] font-mono font-bold ${cls}`}>
            {direction}
        </span>
    );
}

function SourceBadge({ source }: { source: SatyTradeSource }) {
    const cls =
        source === 'both'
            ? 'bg-purple-500/15 text-purple-300 border-purple-500/30'
            : source === 'top_picks'
              ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30'
              : 'bg-amber-500/15 text-amber-300 border-amber-500/30';
    const label = source === 'both' ? 'Both' : source === 'top_picks' ? 'TP' : 'AH';
    return (
        <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${cls}`}>
            {label}
        </span>
    );
}

function ExitReasonBadge({ reason }: { reason?: SatyExitReason }) {
    const map: Record<SatyExitReason, { label: string; cls: string }> = {
        target_full: {
            label: 'Target Full',
            cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
        },
        ribbon_flip: {
            label: 'Ribbon Flip',
            cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
        },
        breakeven_stop: {
            label: 'Breakeven Stop',
            cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
        },
        stop_loss: {
            label: 'Stop Loss',
            cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
        },
        expiry_exit: {
            label: 'Expiry',
            cls: 'bg-gray-700/40 text-gray-300 border-gray-600/40',
        },
        manual: {
            label: 'Manual',
            cls: 'bg-gray-700/40 text-gray-300 border-gray-600/40',
        },
    };
    const meta = reason ? map[reason] : map.manual;
    return (
        <span className={`px-2 py-0.5 rounded border text-[10px] font-medium ${meta.cls}`}>
            {meta.label}
        </span>
    );
}

function GatePill({ label, pass }: { label: string; pass: boolean }) {
    return (
        <span
            className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${
                pass
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
            }`}
        >
            {label} {pass ? '✓' : '✕'}
        </span>
    );
}

function LifecycleTimeline({ events }: { events: SatyTradeLifecycleEvent[] }) {
    if (!events || events.length === 0) {
        return <div className="text-xs text-gray-500">No lifecycle events recorded.</div>;
    }
    return (
        <div className="space-y-1.5 pt-2 border-t border-gray-800/80">
            <div className="text-[11px] font-semibold text-gray-400 uppercase tracking-wider">
                Lifecycle Journey ({events.length})
            </div>
            {events.map((ev, idx) => {
                const badgeCls =
                    ev.type === 'ENTRY'
                        ? 'text-cyan-300'
                        : ev.type === 'TARGET_MID' || ev.type === 'BREAKEVEN_SHIFT'
                          ? 'text-amber-300'
                          : ev.type === 'EXIT'
                            ? 'text-emerald-300'
                            : 'text-gray-300';
                return (
                    <div
                        key={idx}
                        className="flex flex-wrap items-center justify-between gap-2 text-xs bg-[#0d0d1a]/70 border border-gray-800/60 rounded px-2.5 py-1.5"
                    >
                        <div className="flex items-center gap-2">
                            <span className={`font-mono text-[10px] font-bold ${badgeCls}`}>
                                [{ev.type}]
                            </span>
                            <span className="text-gray-200">{ev.message}</span>
                        </div>
                        <span className="text-[11px] font-mono text-gray-500">
                            {formatTime(ev.timestamp)}
                        </span>
                    </div>
                );
            })}
        </div>
    );
}

function AtrProgressTrack({ trade }: { trade: SatyPaperTrade }) {
    const isCall = trade.direction === 'CALL';
    const span = isCall
        ? trade.fullTarget - trade.stopLoss
        : trade.stopLoss - trade.fullTarget;
    const rawPct =
        span > 0
            ? isCall
                ? ((trade.currentUnderlyingPrice - trade.stopLoss) / span) * 100
                : ((trade.stopLoss - trade.currentUnderlyingPrice) / span) * 100
            : 50;
    const clampedPct = Math.max(0, Math.min(100, rawPct));

    return (
        <div className="bg-[#0d0d1a] border border-gray-800/80 rounded-lg p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="text-rose-400 font-mono">
                    Stop: {formatPrice(trade.stopLoss)}
                    {trade.breakevenActive ? ' (BE)' : ''}
                </span>
                <span className="text-gray-400 font-mono">
                    Entry: {formatPrice(trade.entryUnderlyingPrice)}
                </span>
                <span className="text-amber-300 font-mono">
                    ±0.618 Mid: {formatPrice(trade.midTarget)}
                </span>
                <span className="text-emerald-400 font-mono">
                    ±1.000 Full: {formatPrice(trade.fullTarget)}
                </span>
            </div>
            <div className="w-full h-2 bg-gray-800 rounded-full overflow-hidden">
                <div
                    className={`h-full transition-all ${
                        trade.reachedMidTarget ? 'bg-emerald-500' : 'bg-cyan-500'
                    }`}
                    style={{ width: `${clampedPct}%` }}
                />
            </div>
        </div>
    );
}

export default function PaperTradePage() {
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [state, setState] = useState<SatyPaperState | null>(null);
    const [loading, setLoading] = useState(true);
    const [busyAction, setBusyAction] = useState<string | null>(null);
    const [statusMessage, setStatusMessage] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [activeTab, setActiveTab] = useState<ActiveTab>('open');
    const [closedSort, setClosedSort] = useState<ClosedSort>('date');
    const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

    const toggleExpand = (id: string) => {
        setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
    };

    const fetchState = useCallback(async () => {
        try {
            const res = await fetch('/api/paper-trade');
            const d = await res.json();
            if (!res.ok || d.error) {
                setError(d.error || `Request failed (${res.status})`);
            } else {
                setError(null);
                setState(d as SatyPaperState);
            }
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load paper trade ledger');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchState();
    }, [fetchState]);

    const runAction = useCallback(
        async (
            action: 'sync' | 'monitor' | 'reset' | 'close',
            extra?: { tradeId?: string }
        ) => {
            if (action === 'reset') {
                if (!confirm('Reset the Saty 10m paper trade ledger? This clears open/closed trades and logs.')) {
                    return;
                }
            }

            setBusyAction(extra?.tradeId ? `close:${extra.tradeId}` : action);
            setError(null);
            setStatusMessage(null);

            try {
                const res = await fetch('/api/paper-trade', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action, ...(extra || {}) }),
                });
                if (res.status === 401) {
                    setError('Sign in or provide admin/cron credentials to modify Saty paper trades.');
                    return;
                }
                const d = await res.json();
                if (!res.ok || d.error) {
                    setError(d.error || `Action failed (${res.status})`);
                    return;
                }
                if (d.state) {
                    setState(d.state as SatyPaperState);
                } else {
                    await fetchState();
                }

                if (action === 'sync' && d.summary) {
                    setStatusMessage(d.summary);
                } else if (action === 'monitor') {
                    setStatusMessage(
                        `Monitor updated ${d.updatedCount ?? 0} trade(s), closed ${d.closedCount ?? 0} trade(s).`
                    );
                } else if (action === 'reset') {
                    setStatusMessage('Saty 10m ledger reset.');
                } else if (action === 'close') {
                    setStatusMessage(`Manually closed ${d.closedTrade?.symbol ?? 'trade'}.`);
                }
            } catch (err) {
                setError(err instanceof Error ? err.message : 'Action failed');
            } finally {
                setBusyAction(null);
            }
        },
        [fetchState]
    );

    if (loading) {
        return (
            <div className="min-h-screen bg-[#0d0d1a] flex items-center justify-center">
                <Loader2 size={32} className="text-emerald-400 animate-spin" />
            </div>
        );
    }

    const stats = state?.stats;
    const openTrades = state?.openTrades ?? [];
    const closedTrades = state?.closedTrades ?? [];
    const evaluationLog: SatyEvaluationLog[] = state?.evaluationLog ?? [];

    const sortedClosedTrades = [...closedTrades].sort((a, b) => {
        if (closedSort === 'pnl') {
            const aRet = a.optionPnlPct ?? a.underlyingPnlPct;
            const bRet = b.optionPnlPct ?? b.underlyingPnlPct;
            return bRet - aRet;
        }
        return new Date(b.exitTime || b.entryTime).getTime() - new Date(a.exitTime || a.entryTime).getTime();
    });

    return (
        <div className="min-h-screen bg-[#0d0d1a] text-white flex">
            <Sidebar isOpen={sidebarOpen} setIsOpen={setSidebarOpen} currentPage="paper-trade" />

            {!sidebarOpen && (
                <button
                    onClick={() => setSidebarOpen(true)}
                    className="fixed top-4 left-4 z-40 p-2 bg-[#111128] border border-gray-800 rounded-lg text-gray-300 hover:text-white hover:border-gray-600 transition"
                    title="Open Navigation"
                >
                    <ChevronRight size={18} />
                </button>
            )}

            <div className="flex-1 min-w-0">
                {/* Header */}
                <div className="border-b border-gray-800 bg-[#111128]">
                    <div className="max-w-7xl mx-auto px-6 py-4 flex flex-wrap items-center justify-between gap-4">
                        <div className="flex items-center gap-4 pl-8 md:pl-0">
                            <Link href="/" className="text-gray-400 hover:text-white transition">
                                <ArrowLeft size={20} />
                            </Link>
                            <div>
                                <h1 className="text-xl font-bold flex items-center gap-2">
                                    <Activity size={22} className="text-emerald-400" />
                                    Saty 10m Paper Trade Ledger
                                </h1>
                                <p className="text-xs text-gray-400 mt-0.5">
                                    Top Picks &amp; Alpha Hunter CALL/PUT • 10m Pivot Ribbon Pro + Phase Oscillator + Daily ATR Levels
                                </p>
                            </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            <button
                                onClick={fetchState}
                                disabled={busyAction !== null}
                                className="p-2 text-gray-400 hover:text-white bg-[#1a1a2e] border border-gray-800 rounded-lg transition"
                                title="Refresh"
                            >
                                <RefreshCw size={16} />
                            </button>
                            <button
                                onClick={() => runAction('reset')}
                                disabled={busyAction !== null}
                                className="p-2 text-gray-400 hover:text-rose-400 bg-[#1a1a2e] border border-gray-800 rounded-lg transition"
                                title="Reset Ledger"
                            >
                                <Trash2 size={16} />
                            </button>
                            <button
                                onClick={() => runAction('monitor')}
                                disabled={busyAction !== null}
                                className="flex items-center gap-2 px-4 py-2 bg-[#1a1a2e] hover:bg-gray-800 border border-gray-700 disabled:opacity-50 rounded-lg font-medium transition text-sm"
                            >
                                {busyAction === 'monitor' ? (
                                    <Loader2 size={15} className="animate-spin" />
                                ) : (
                                    <Shield size={15} className="text-amber-400" />
                                )}
                                Monitor Exits
                            </button>
                            <button
                                onClick={() => runAction('sync')}
                                disabled={busyAction !== null}
                                className="flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 rounded-lg font-medium transition text-sm"
                            >
                                {busyAction === 'sync' ? (
                                    <Loader2 size={15} className="animate-spin" />
                                ) : (
                                    <Play size={15} />
                                )}
                                {busyAction === 'sync' ? 'Syncing...' : 'Sync & Scan Now'}
                            </button>
                        </div>
                    </div>
                </div>

                {/* Timestamps strip */}
                <div className="border-b border-gray-800/60 bg-[#0f0f24]">
                    <div className="max-w-7xl mx-auto px-6 py-2 flex flex-wrap items-center gap-6 text-xs text-gray-400">
                        <span className="flex items-center gap-1.5">
                            <Clock size={12} className="text-emerald-400" />
                            Last Scan/Sync: <strong className="text-gray-200">{formatTime(state?.lastSyncAt)}</strong>
                        </span>
                        <span className="flex items-center gap-1.5">
                            <Clock size={12} className="text-cyan-400" />
                            Last Exit Monitor: <strong className="text-gray-200">{formatTime(state?.lastMonitorAt)}</strong>
                        </span>
                        <span>Rule: 10m Pivot Ribbon (8/13/21/48) + Phase (0..±61.8) + Daily ATR (±0.236..±1.0)</span>
                    </div>
                </div>

                {/* Main Content */}
                <div className="max-w-7xl mx-auto px-6 py-6 space-y-6">
                    {error && (
                        <div className="bg-rose-900/25 border border-rose-700/60 rounded-lg p-3.5 flex items-center gap-3 text-sm text-rose-200">
                            <AlertTriangle size={18} className="text-rose-400 shrink-0" />
                            <span>{error}</span>
                        </div>
                    )}

                    {statusMessage && (
                        <div className="bg-emerald-900/20 border border-emerald-700/50 rounded-lg p-3.5 text-sm text-emerald-200">
                            {statusMessage}
                        </div>
                    )}

                    {/* KPI Strip */}
                    {stats && (
                        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
                            <MetricCard label="Open Trades" value={`${stats.openCount}`} sub="Tracked to full exit" />
                            <MetricCard
                                label="Closed Trades"
                                value={`${stats.closedCount}`}
                                sub={`${stats.wins}W / ${stats.losses}L`}
                            />
                            <MetricCard
                                label="Win Rate"
                                value={stats.closedCount > 0 ? `${stats.winRatePct.toFixed(1)}%` : '—'}
                                positive={
                                    stats.closedCount > 0
                                        ? stats.winRatePct >= 50
                                            ? true
                                            : stats.winRatePct < 40
                                              ? false
                                              : null
                                        : null
                                }
                            />
                            <MetricCard
                                label="Avg Option Return"
                                value={stats.closedCount > 0 ? formatSignedPct(stats.avgOptionReturnPct) : '—'}
                                positive={stats.closedCount > 0 ? stats.avgOptionReturnPct >= 0 : null}
                            />
                            <MetricCard
                                label="Avg Stock Move"
                                value={stats.closedCount > 0 ? formatSignedPct(stats.avgUnderlyingReturnPct) : '—'}
                                positive={stats.closedCount > 0 ? stats.avgUnderlyingReturnPct >= 0 : null}
                            />
                            <MetricCard
                                label="CALL / PUT"
                                value={`${stats.callStats.wins}/${stats.callStats.count} · ${stats.putStats.wins}/${stats.putStats.count}`}
                                sub={`CALL ${formatSignedPct(stats.callStats.avgOptionReturnPct, 1)} | PUT ${formatSignedPct(stats.putStats.avgOptionReturnPct, 1)}`}
                            />
                        </div>
                    )}

                    {/* Tabs */}
                    <div className="flex flex-wrap gap-2">
                        <button
                            onClick={() => setActiveTab('open')}
                            className={`px-4 py-2 rounded-lg text-sm font-medium transition ${
                                activeTab === 'open'
                                    ? 'bg-emerald-600 text-white'
                                    : 'bg-[#1a1a2e] text-gray-400 hover:text-white border border-gray-800'
                            }`}
                        >
                            Open Trades ({openTrades.length})
                        </button>
                        <button
                            onClick={() => setActiveTab('closed')}
                            className={`px-4 py-2 rounded-lg text-sm font-medium transition ${
                                activeTab === 'closed'
                                    ? 'bg-emerald-600 text-white'
                                    : 'bg-[#1a1a2e] text-gray-400 hover:text-white border border-gray-800'
                            }`}
                        >
                            Closed Trades ({closedTrades.length})
                        </button>
                        <button
                            onClick={() => setActiveTab('signals')}
                            className={`px-4 py-2 rounded-lg text-sm font-medium transition ${
                                activeTab === 'signals'
                                    ? 'bg-emerald-600 text-white'
                                    : 'bg-[#1a1a2e] text-gray-400 hover:text-white border border-gray-800'
                            }`}
                        >
                            Saty 10m Signal Log ({evaluationLog.length})
                        </button>
                    </div>

                    {/* OPEN TRADES TAB */}
                    {activeTab === 'open' && (
                        <div className="space-y-4">
                            {openTrades.length === 0 ? (
                                <div className="bg-[#111128] border border-gray-800 rounded-lg p-12 text-center space-y-2">
                                    <div className="text-gray-300 font-medium">No open Saty 10m trades right now</div>
                                    <div className="text-xs text-gray-500">
                                        Click <strong>Sync &amp; Scan Now</strong> to evaluate Top Picks &amp; Alpha Hunter CALL/PUT suggestions against the 10m Pivot Ribbon, Phase Oscillator, and ATR Levels.
                                    </div>
                                </div>
                            ) : (
                                openTrades.map((t) => {
                                    const expanded = Boolean(expandedIds[t.id]);
                                    const saty = t.latestSaty || t.entrySaty;
                                    return (
                                        <div
                                            key={t.id}
                                            className="bg-[#111128] border border-gray-800 rounded-xl p-5 space-y-4"
                                        >
                                            <div className="flex flex-wrap items-start justify-between gap-4">
                                                <div className="space-y-1">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <span className="text-lg font-bold text-white">{t.symbol}</span>
                                                        <DirectionBadge direction={t.direction} />
                                                        <SourceBadge source={t.source} />
                                                        <span className="text-xs font-mono text-gray-300 bg-[#1a1a2e] border border-gray-700 rounded px-2 py-0.5">
                                                            ${t.strike} · Exp {t.expiry}
                                                        </span>
                                                        {t.breakevenActive && (
                                                            <span className="px-2 py-0.5 rounded border text-[10px] font-semibold bg-amber-500/15 text-amber-300 border-amber-500/30">
                                                                BE Active
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="text-xs text-gray-400">
                                                        Entered {formatTime(t.entryTime)} · Score {t.convictionScore} · Contract {t.contractSymbol || 'N/A'}
                                                    </div>
                                                </div>

                                                <div className="flex items-center gap-3">
                                                    <div className="text-right">
                                                        <div className="text-[11px] text-gray-400">Option Mark</div>
                                                        <div className="text-sm font-mono text-white">
                                                            {formatPrice(t.entryOptionPrice)} → {formatPrice(t.currentOptionPrice)}{' '}
                                                            <span
                                                                className={
                                                                    (t.optionPnlPct ?? 0) >= 0
                                                                        ? 'text-emerald-400 font-bold'
                                                                        : 'text-rose-400 font-bold'
                                                                }
                                                            >
                                                                ({formatSignedPct(t.optionPnlPct, 1)})
                                                            </span>
                                                        </div>
                                                        <div className="text-xs font-mono text-gray-400">
                                                            Stock: {formatPrice(t.entryUnderlyingPrice)} → {formatPrice(t.currentUnderlyingPrice)}{' '}
                                                            <span
                                                                className={
                                                                    t.underlyingPnlPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                                                }
                                                            >
                                                                ({formatSignedPct(t.underlyingPnlPct)})
                                                            </span>
                                                        </div>
                                                    </div>

                                                    <button
                                                        onClick={() => runAction('close', { tradeId: t.id })}
                                                        disabled={busyAction !== null}
                                                        className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-900/30 hover:bg-rose-800/40 border border-rose-700/50 text-rose-200 text-xs font-medium transition"
                                                        title="Close trade manually"
                                                    >
                                                        {busyAction === `close:${t.id}` ? (
                                                            <Loader2 size={13} className="animate-spin" />
                                                        ) : (
                                                            <XCircle size={13} />
                                                        )}
                                                        Close
                                                    </button>
                                                </div>
                                            </div>

                                            <AtrProgressTrack trade={t} />

                                            <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-gray-300">
                                                <div className="flex flex-wrap items-center gap-4 font-mono">
                                                    <span>
                                                        10m Ribbon: EMA8 <strong className="text-white">{saty.ema8.toFixed(2)}</strong> / EMA21{' '}
                                                        <strong className="text-white">{saty.ema21.toFixed(2)}</strong> / EMA48{' '}
                                                        <strong className="text-white">{saty.ema48.toFixed(2)}</strong>
                                                    </span>
                                                    <span>
                                                        Phase: <strong className="text-cyan-300">{saty.phaseValue.toFixed(1)}</strong> ({saty.phaseZone})
                                                    </span>
                                                    <span>
                                                        ATR Pos: <strong className="text-amber-300">{saty.atrPosition >= 0 ? '+' : ''}{saty.atrPosition.toFixed(2)}x</strong>
                                                    </span>
                                                </div>

                                                <button
                                                    onClick={() => toggleExpand(t.id)}
                                                    className="flex items-center gap-1 text-xs text-cyan-400 hover:text-cyan-300 transition"
                                                >
                                                    {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                                                    {expanded ? 'Hide Lifecycle' : `Lifecycle (${t.lifecycleEvents.length})`}
                                                </button>
                                            </div>

                                            {expanded && <LifecycleTimeline events={t.lifecycleEvents} />}
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    )}

                    {/* CLOSED TRADES TAB */}
                    {activeTab === 'closed' && (
                        <div className="space-y-4">
                            <div className="flex items-center justify-between">
                                <span className="text-sm text-gray-400">
                                    {closedTrades.length} completed trade(s)
                                </span>
                                <div className="flex gap-2">
                                    <button
                                        onClick={() => setClosedSort('date')}
                                        className={`px-3 py-1 rounded text-xs font-medium ${
                                            closedSort === 'date'
                                                ? 'bg-emerald-600 text-white'
                                                : 'bg-[#1a1a2e] text-gray-400 border border-gray-800'
                                        }`}
                                    >
                                        By Exit Date
                                    </button>
                                    <button
                                        onClick={() => setClosedSort('pnl')}
                                        className={`px-3 py-1 rounded text-xs font-medium ${
                                            closedSort === 'pnl'
                                                ? 'bg-emerald-600 text-white'
                                                : 'bg-[#1a1a2e] text-gray-400 border border-gray-800'
                                        }`}
                                    >
                                        By Return %
                                    </button>
                                </div>
                            </div>

                            {sortedClosedTrades.length === 0 ? (
                                <div className="bg-[#111128] border border-gray-800 rounded-lg p-12 text-center text-gray-500 text-sm">
                                    No closed Saty 10m trades yet. Open trades will move here automatically on stop loss, ribbon flip, or profit target exit.
                                </div>
                            ) : (
                                <div className="space-y-3">
                                    {sortedClosedTrades.map((t) => {
                                        const expanded = Boolean(expandedIds[t.id]);
                                        return (
                                            <div
                                                key={t.id}
                                                className="bg-[#111128] border border-gray-800 rounded-xl p-4 space-y-3"
                                            >
                                                <div className="flex flex-wrap items-center justify-between gap-3">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <span className="font-bold text-white">{t.symbol}</span>
                                                        <DirectionBadge direction={t.direction} />
                                                        <SourceBadge source={t.source} />
                                                        <ExitReasonBadge reason={t.exitReason} />
                                                        <span className="text-xs font-mono text-gray-400">
                                                            ${t.strike} · {t.expiry}
                                                        </span>
                                                    </div>

                                                    <div className="flex flex-wrap items-center gap-4 text-xs font-mono">
                                                        <span className="text-gray-300">
                                                            Stock: {formatPrice(t.entryUnderlyingPrice)} → {formatPrice(t.exitUnderlyingPrice)}{' '}
                                                            <strong
                                                                className={
                                                                    t.underlyingPnlPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                                                }
                                                            >
                                                                ({formatSignedPct(t.underlyingPnlPct)})
                                                            </strong>
                                                        </span>
                                                        <span className="text-gray-300">
                                                            Option: {formatPrice(t.entryOptionPrice)} → {formatPrice(t.exitOptionPrice)}{' '}
                                                            <strong
                                                                className={
                                                                    (t.optionPnlPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                                                }
                                                            >
                                                                ({formatSignedPct(t.optionPnlPct, 1)})
                                                            </strong>
                                                        </span>
                                                        <button
                                                            onClick={() => toggleExpand(t.id)}
                                                            className="flex items-center gap-1 text-cyan-400 hover:text-cyan-300 font-sans"
                                                        >
                                                            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                                                            Journey
                                                        </button>
                                                    </div>
                                                </div>

                                                <div className="text-[11px] text-gray-500">
                                                    Entered {formatTime(t.entryTime)} → Exited {formatTime(t.exitTime)}
                                                </div>

                                                {expanded && <LifecycleTimeline events={t.lifecycleEvents} />}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    )}

                    {/* SATY 10M SIGNAL LOG TAB */}
                    {activeTab === 'signals' && (
                        <div className="bg-[#111128] border border-gray-800 rounded-xl p-5">
                            <div className="text-sm text-gray-400 mb-3">
                                Recent Top Picks &amp; Alpha Hunter CALL/PUT evaluations ({evaluationLog.length})
                            </div>
                            {evaluationLog.length === 0 ? (
                                <div className="text-center text-gray-500 py-10 text-sm">
                                    No evaluations logged yet. Run <strong>Sync &amp; Scan Now</strong> to inspect Saty 10m confluence results.
                                </div>
                            ) : (
                                <div className="overflow-x-auto">
                                    <table className="w-full text-xs">
                                        <thead>
                                            <tr className="text-gray-500 border-b border-gray-800">
                                                <th className="text-left py-2 px-2">Time</th>
                                                <th className="text-left py-2 px-2">Symbol</th>
                                                <th className="text-left py-2 px-2">Type</th>
                                                <th className="text-left py-2 px-2">Source</th>
                                                <th className="text-left py-2 px-2">Status</th>
                                                <th className="text-left py-2 px-2">Saty 10m Gates</th>
                                                <th className="text-right py-2 px-2">Price / Opt</th>
                                                <th className="text-right py-2 px-2">Metrics</th>
                                                <th className="text-left py-2 px-2">Notes</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {evaluationLog.map((sig, i) => {
                                                const statusCls =
                                                    sig.status === 'ENTERED'
                                                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                                        : sig.status === 'ALREADY_OPEN'
                                                          ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30'
                                                          : 'bg-gray-800 text-gray-400 border-gray-700';
                                                return (
                                                    <tr key={i} className="border-b border-gray-800/40 align-top">
                                                        <td className="py-2 px-2 text-gray-500 whitespace-nowrap font-mono">
                                                            {formatTime(sig.timestamp)}
                                                        </td>
                                                        <td className="py-2 px-2 font-bold text-white">{sig.symbol}</td>
                                                        <td className="py-2 px-2">
                                                            <DirectionBadge direction={sig.direction} />
                                                        </td>
                                                        <td className="py-2 px-2">
                                                            <SourceBadge source={sig.source} />
                                                        </td>
                                                        <td className="py-2 px-2">
                                                            <span
                                                                className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusCls}`}
                                                            >
                                                                {sig.status}
                                                            </span>
                                                        </td>
                                                        <td className="py-2 px-2">
                                                            <div className="flex flex-wrap gap-1">
                                                                <GatePill label="Ribbon" pass={sig.ribbonPass} />
                                                                <GatePill label="Phase" pass={sig.phasePass} />
                                                                <GatePill label="ATR" pass={sig.atrPass} />
                                                            </div>
                                                        </td>
                                                        <td className="py-2 px-2 text-right font-mono text-gray-200 whitespace-nowrap">
                                                            <div>{formatPrice(sig.underlyingPrice)}</div>
                                                            <div className="text-[11px] text-gray-500">
                                                                Opt: {formatPrice(sig.optionPrice)}
                                                            </div>
                                                        </td>
                                                        <td className="py-2 px-2 text-right font-mono text-[11px] text-gray-400 whitespace-nowrap">
                                                            <div>
                                                                {sig.ema8 !== undefined && sig.ema21 !== undefined
                                                                    ? `8/21: ${sig.ema8.toFixed(1)}/${sig.ema21.toFixed(1)}`
                                                                    : '—'}
                                                            </div>
                                                            <div>
                                                                {sig.phaseValue !== undefined ? `PO: ${sig.phaseValue.toFixed(1)}` : ''}{' '}
                                                                {sig.atrPosition !== undefined
                                                                    ? `ATR: ${sig.atrPosition >= 0 ? '+' : ''}${sig.atrPosition.toFixed(2)}x`
                                                                    : ''}
                                                            </div>
                                                        </td>
                                                        <td className="py-2 px-2 text-gray-400 max-w-xs">
                                                            {sig.rejectReasons.length > 0
                                                                ? sig.rejectReasons.join('; ')
                                                                : 'All 3 Saty 10m gates passed'}
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
