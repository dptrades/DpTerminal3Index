import { NextRequest, NextResponse } from 'next/server';
import { runForwardTest } from '@/lib/backtest/forward-test';
import { verifyCronAuth } from '@/lib/api-auth';

export const maxDuration = 300;

export async function GET(req: NextRequest) {
    const authError = verifyCronAuth(req);
    if (authError) return authError;

    try {
        const { state, summary } = await runForwardTest();
        return NextResponse.json({
            status: 'ok',
            date: state.lastRunDate,
            run: state.totalRuns,
            equity: state.account.equity,
            positions: state.positions.length,
            trades: state.trades.length,
            summary,
        });
    } catch (err) {
        console.error('[ForwardTest Cron] Error:', err);
        return NextResponse.json({ error: 'Forward test cron failed' }, { status: 500 });
    }
}
