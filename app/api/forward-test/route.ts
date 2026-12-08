import { NextRequest, NextResponse } from 'next/server';
import { runForwardTest, loadState, resetForwardTest } from '@/lib/backtest/forward-test';
import { verifyMutationAuth } from '@/lib/api-auth';

export const maxDuration = 300;

export async function GET() {
    try {
        const state = await loadState();
        return NextResponse.json(state);
    } catch (err) {
        console.error('[ForwardTest API] GET Error:', err);
        return NextResponse.json({ error: 'Failed to load forward test state' }, { status: 500 });
    }
}

export async function POST(req: NextRequest) {
    const authError = await verifyMutationAuth(req);
    if (authError) return authError;

    try {
        const body = await req.json().catch(() => ({}));

        if (body.action === 'reset') {
            const state = await resetForwardTest();
            return NextResponse.json({ status: 'reset', state });
        }

        const { state, summary } = await runForwardTest();
        return NextResponse.json({ status: 'ok', summary, state });
    } catch (err) {
        console.error('[ForwardTest API] POST Error:', err);
        return NextResponse.json({ error: 'Forward test execution failed' }, { status: 500 });
    }
}
