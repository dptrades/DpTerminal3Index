import { NextResponse } from 'next/server';
import { resetPaperPortfolio } from '@/lib/paper-trading';
import { verifyAdminAuth } from '@/lib/api-auth';

/**
 * POST: Reset portfolio (Close all simulated positions, restore cash to $1000)
 */
export async function POST(request: Request) {
    if (process.env.VERCEL === '1') {
        return NextResponse.json({ error: 'Auto-trade is disabled in the Vercel production app' }, { status: 403 });
    }

    const authError = verifyAdminAuth(request);
    if (authError) return authError;

    console.log('[Admin] Resetting simulated portfolio...');

    try {
        await resetPaperPortfolio();

        return NextResponse.json({
            success: true,
            message: 'Simulated portfolio reset successful. Cash balance restored to $1,000.'
        });
    } catch (error) {
        console.error('[Admin] Reset failed:', error);
        return NextResponse.json({ error: 'Failed to reset simulated portfolio' }, { status: 500 });
    }
}
