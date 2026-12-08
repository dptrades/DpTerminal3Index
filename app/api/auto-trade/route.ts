import { NextResponse, NextRequest } from 'next/server';
import {
    loadPaperPortfolio,
    updatePositionsAndExits,
    runSimulatedMorningScan,
    executeSimulatedManualTrade,
} from '@/lib/paper-trading';
import { verifyMutationAuth } from '@/lib/api-auth';
import { validateTicker } from '@/lib/validation';

export const dynamic = 'force-dynamic';

/**
 * GET: Returns simulated portfolio status (read-only)
 */
export async function GET(request: NextRequest) {
    if (process.env.VERCEL === '1') {
        return NextResponse.json({ error: 'Auto-trade is disabled in the Vercel production app' }, { status: 403 });
    }

    const authError = await verifyMutationAuth(request);
    if (authError) return authError;

    try {
        const portfolio = await loadPaperPortfolio();

        return NextResponse.json({
            account: {
                equity: portfolio.account.equity,
                buyingPower: portfolio.account.cash,
                cash: portfolio.account.cash,
                portfolioValue: portfolio.account.equity
            },
            positions: portfolio.positions.map(p => ({
                symbol: p.symbol,
                qty: p.qty,
                avgPrice: p.entryPrice,
                currentPrice: p.currentPrice,
                marketValue: p.qty * p.currentPrice,
                unrealizedPL: p.qty * (p.currentPrice - p.entryPrice),
                unrealizedPLPercent: p.entryPrice > 0 ? ((p.currentPrice - p.entryPrice) / p.entryPrice) * 100 : 0
            })),
            recentOrders: portfolio.history.map(h => ({
                id: h.id,
                symbol: h.symbol,
                side: h.side,
                qty: h.qty,
                status: h.status === 'filled' ? 'filled' : h.status.startsWith('closed') ? 'filled' : 'submitted',
                filledPrice: h.status.startsWith('closed') ? h.exitPrice : h.entryPrice,
                createdAt: h.createdAt
            })).reverse()
        });
    } catch (error) {
        console.error('[Auto-Trade API] GET Error:', error);
        return NextResponse.json({ error: 'Failed to fetch simulated portfolio' }, { status: 500 });
    }
}

/**
 * POST: Triggers automated simulated trades OR manual override orders
 */
export async function POST(request: NextRequest) {
    if (process.env.VERCEL === '1') {
        return NextResponse.json({ error: 'Auto-trade is disabled in the Vercel production app' }, { status: 403 });
    }

    const authError = await verifyMutationAuth(request);
    if (authError) return authError;

    try {
        let body: Record<string, unknown> = {};
        try {
            const parsed = await request.json();
            if (parsed && typeof parsed === 'object') {
                body = parsed as Record<string, unknown>;
            }
        } catch {
            // No body provided, default to automated scan
        }

        // Action routing
        if (body.action === 'manual') {
            const symbol = validateTicker(body.symbol);
            const qty = Number(body.qty);
            const parsedStop = body.stopLoss !== undefined && body.stopLoss !== '' ? Number(body.stopLoss) : undefined;
            const parsedTarget = body.targetProfit !== undefined && body.targetProfit !== '' ? Number(body.targetProfit) : undefined;

            if (!symbol || !Number.isInteger(qty) || qty <= 0 || qty > 10000) {
                return NextResponse.json({ error: 'Invalid manual order parameters' }, { status: 400 });
            }
            if (parsedStop !== undefined && (!Number.isFinite(parsedStop) || parsedStop <= 0)) {
                return NextResponse.json({ error: 'Invalid stopLoss parameter' }, { status: 400 });
            }
            if (parsedTarget !== undefined && (!Number.isFinite(parsedTarget) || parsedTarget <= 0)) {
                return NextResponse.json({ error: 'Invalid targetProfit parameter' }, { status: 400 });
            }

            const result = await executeSimulatedManualTrade({
                symbol,
                qty,
                stopLoss: parsedStop,
                targetProfit: parsedTarget,
            });

            if (!result.success) {
                return NextResponse.json({ error: result.error || 'Manual execution failed' }, { status: 400 });
            }

            return NextResponse.json({
                success: true,
                message: `Simulated order placed for ${symbol}`,
                order: result.order
            });
        }

        // Default: Automated daily/morning execution
        console.log('[Auto-Trade API] Running simulated morning scan and execution...');
        await updatePositionsAndExits();
        const { enteredTrades } = await runSimulatedMorningScan();

        return NextResponse.json({
            success: true,
            timestamp: new Date().toISOString(),
            trades: enteredTrades.map(t => ({
                symbol: t.symbol,
                status: 'submitted',
                qty: t.qty,
                estimatedCost: t.qty * t.entryPrice,
                stopLoss: `$${t.stopLoss.toFixed(2)}`,
                takeProfit: `$${t.targetProfit.toFixed(2)}`
            })),
            summary: {
                attempted: enteredTrades.length,
                submitted: enteredTrades.length,
                skipped: 0,
                failed: 0
            }
        });

    } catch (error) {
        console.error('[Auto-Trade API] POST Error:', error);
        return NextResponse.json({ error: 'Failed to execute simulated trades' }, { status: 500 });
    }
}
