import { NextRequest, NextResponse } from 'next/server';
import { verifyMutationAuth } from '@/lib/api-auth';
import {
    closeSatyTradeManually,
    loadSatyPaperState,
    monitorOpenSatyTrades,
    resetSatyPaperState,
    runSatyPaperSync,
    scanAndLogSatyEntries,
} from '@/lib/saty-paper-trader';

export const maxDuration = 300;

export async function GET() {
    try {
        const state = await loadSatyPaperState();
        return NextResponse.json(state);
    } catch (err) {
        console.error('[SatyPaper API] GET Error:', err);
        return NextResponse.json({ error: 'Failed to load Saty paper trade state' }, { status: 500 });
    }
}

export async function POST(req: NextRequest) {
    const authError = await verifyMutationAuth(req);
    if (authError) return authError;

    try {
        const body = (await req.json().catch(() => ({}))) as {
            action?: string;
            tradeId?: string;
        };

        if (body.action === 'reset') {
            const state = await resetSatyPaperState();
            return NextResponse.json({ status: 'reset', state });
        }

        if (body.action === 'close') {
            if (!body.tradeId || typeof body.tradeId !== 'string') {
                return NextResponse.json({ error: 'tradeId is required to close a trade' }, { status: 400 });
            }
            const { state, closedTrade } = await closeSatyTradeManually(body.tradeId);
            if (!closedTrade) {
                return NextResponse.json({ error: 'Open trade not found', state }, { status: 404 });
            }
            return NextResponse.json({ status: 'closed', closedTrade, state });
        }

        if (body.action === 'monitor') {
            const res = await monitorOpenSatyTrades({ execute: true });
            return NextResponse.json({
                status: 'ok',
                closedCount: res.closedCount,
                updatedCount: res.updatedCount,
                actions: res.actions,
                state: res.state,
            });
        }

        if (body.action === 'scan') {
            const res = await scanAndLogSatyEntries();
            return NextResponse.json({
                status: 'ok',
                enteredCount: res.enteredCount,
                rejectedCount: res.rejectedCount,
                evaluatedCount: res.evaluatedCount,
                state: res.state,
            });
        }

        const res = await runSatyPaperSync();
        return NextResponse.json({
            status: 'ok',
            enteredCount: res.enteredCount,
            rejectedCount: res.rejectedCount,
            closedCount: res.closedCount,
            summary: res.summary,
            state: res.state,
        });
    } catch (err) {
        console.error('[SatyPaper API] POST Error:', err);
        return NextResponse.json({ error: 'Saty paper trade execution failed' }, { status: 500 });
    }
}
