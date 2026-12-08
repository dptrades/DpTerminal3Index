import { NextRequest, NextResponse } from 'next/server';
import { runExitMonitor } from '@/lib/backtest/exit-monitor';
import { verifyMutationAuth } from '@/lib/api-auth';

export async function GET() {
    try {
        const { actions, positions, summary } = await runExitMonitor({ execute: false });
        return NextResponse.json({ status: 'ok', actions, positions, summary });
    } catch (err) {
        console.error('[ExitMonitor API] GET Error:', err);
        return NextResponse.json({ error: 'Failed to load exit monitor snapshots' }, { status: 500 });
    }
}

export async function POST(req: NextRequest) {
    const authError = await verifyMutationAuth(req);
    if (authError) return authError;

    try {
        const { actions, positions, summary } = await runExitMonitor({ execute: true });
        return NextResponse.json({ status: 'ok', actions, positions, summary });
    } catch (err) {
        console.error('[ExitMonitor API] POST Error:', err);
        return NextResponse.json({ error: 'Exit monitor execution failed' }, { status: 500 });
    }
}
