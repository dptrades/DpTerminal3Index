import { NextRequest, NextResponse } from 'next/server';
import { verifyMutationAuth } from '@/lib/api-auth';
import {
    gradePendingSignals,
    loadScorecard,
    recordDailySignalSnapshot,
    runScorecardSync,
    summarizeScorecard,
} from '@/lib/signal-scorecard';

export const dynamic = 'force-dynamic';

export async function GET() {
    try {
        const state = await loadScorecard();
        const summary = summarizeScorecard(state.entries);
        return NextResponse.json(
            {
                summary,
                recentEntries: [...state.entries].slice(-50).reverse(),
                lastSnapshotDate: state.lastSnapshotDate,
                lastGradedAt: state.lastGradedAt,
                totalEntries: state.entries.length,
            },
            { headers: { 'Cache-Control': 'no-store, max-age=0' } }
        );
    } catch (error) {
        console.error('[API/Scorecard] GET error:', error);
        return NextResponse.json({ error: 'Failed to load signal scorecard' }, { status: 500 });
    }
}

export async function POST(req: NextRequest) {
    const authError = await verifyMutationAuth(req);
    if (authError) return authError;

    try {
        const body = await req.json().catch(() => ({}));
        const action = typeof body?.action === 'string' ? body.action : 'sync';

        let recorded = 0;
        let graded = 0;
        let state;

        if (action === 'snapshot') {
            const res = await recordDailySignalSnapshot();
            recorded = res.recorded;
            state = res.state;
        } else if (action === 'grade') {
            const res = await gradePendingSignals();
            graded = res.graded;
            state = res.state;
        } else {
            const res = await runScorecardSync();
            recorded = res.recorded;
            graded = res.graded;
            state = res.state;
        }

        const summary = summarizeScorecard(state.entries);
        return NextResponse.json({
            status: 'ok',
            recorded,
            graded,
            summary,
            recentEntries: [...state.entries].slice(-50).reverse(),
            lastSnapshotDate: state.lastSnapshotDate,
            lastGradedAt: state.lastGradedAt,
            totalEntries: state.entries.length,
        });
    } catch (error) {
        console.error('[API/Scorecard] POST error:', error);
        return NextResponse.json({ error: 'Failed to sync signal scorecard' }, { status: 500 });
    }
}
