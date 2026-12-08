import { NextRequest, NextResponse } from 'next/server';
import { runAlpacaPaper, loadAlpacaState, resetAlpacaPaper } from '@/lib/backtest/alpaca-paper';
import { getAccount, getPositions, getOrders } from '@/lib/alpaca-trading';
import { verifyMutationAuth } from '@/lib/api-auth';

export const maxDuration = 300;

export async function GET(req: NextRequest) {
    const authError = await verifyMutationAuth(req);
    if (authError) return authError;

    try {
        const [state, account, positions, orders] = await Promise.all([
            loadAlpacaState(),
            getAccount(),
            getPositions(),
            getOrders('all', 20),
        ]);
        return NextResponse.json({ state, alpaca: { account, positions, orders } });
    } catch (err) {
        console.error('[PaperTrade API] GET Error:', err);
        return NextResponse.json({ error: 'Failed to load paper trade state' }, { status: 500 });
    }
}

export async function POST(req: NextRequest) {
    const authError = await verifyMutationAuth(req);
    if (authError) return authError;

    try {
        const body = await req.json().catch(() => ({}));

        if (body.action === 'reset') {
            const state = await resetAlpacaPaper();
            return NextResponse.json({ status: 'reset', state });
        }

        const { state, summary } = await runAlpacaPaper();
        return NextResponse.json({ status: 'ok', summary, state });
    } catch (err) {
        console.error('[PaperTrade API] POST Error:', err);
        return NextResponse.json({ error: 'Paper trade execution failed' }, { status: 500 });
    }
}
