import { NextRequest, NextResponse } from 'next/server';
import { runBacktest, DEFAULT_CONFIG } from '@/lib/backtest/engine';
import { verifyMutationAuth } from '@/lib/api-auth';
import { isValidIsoDate, validateTicker } from '@/lib/validation';

export const maxDuration = 300;

function boundNumber(val: unknown, fallback: number, min: number, max: number): number | null {
    if (val === undefined || val === null) return fallback;
    const n = Number(val);
    if (!Number.isFinite(n) || n < min || n > max) return null;
    return n;
}

export async function POST(req: NextRequest) {
    const authError = await verifyMutationAuth(req);
    if (authError) return authError;

    try {
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

        const startDate = typeof body.startDate === 'string' && body.startDate ? body.startDate : DEFAULT_CONFIG.startDate;
        const endDate = typeof body.endDate === 'string' && body.endDate ? body.endDate : DEFAULT_CONFIG.endDate;
        if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate) || startDate >= endDate) {
            return NextResponse.json({ error: 'Invalid startDate/endDate range' }, { status: 400 });
        }

        const symbols: string[] = [];
        if (body.symbols !== undefined) {
            if (!Array.isArray(body.symbols) || body.symbols.length > 60) {
                return NextResponse.json({ error: 'symbols must be an array of at most 60 tickers' }, { status: 400 });
            }
            for (const raw of body.symbols) {
                const valid = validateTicker(raw);
                if (!valid) {
                    return NextResponse.json({ error: 'Invalid ticker symbol in symbols list' }, { status: 400 });
                }
                symbols.push(valid);
            }
        }

        const benchmark = body.benchmark ? validateTicker(body.benchmark) : DEFAULT_CONFIG.benchmark;
        if (!benchmark) {
            return NextResponse.json({ error: 'Invalid benchmark symbol' }, { status: 400 });
        }

        const initialBalance = boundNumber(body.initialBalance, DEFAULT_CONFIG.initialBalance, 100, 10_000_000);
        const maxPositions = boundNumber(body.maxPositions, DEFAULT_CONFIG.maxPositions, 1, 20);
        const maxPerSector = boundNumber(body.maxPerSector, DEFAULT_CONFIG.maxPerSector, 1, 10);
        const riskPerTrade = boundNumber(body.riskPerTrade, DEFAULT_CONFIG.riskPerTrade, 1, 1_000_000);
        const riskPercent = boundNumber(body.riskPercent, DEFAULT_CONFIG.riskPercent, 0, 25);
        const maxNotionalPerTrade = boundNumber(body.maxNotionalPerTrade, DEFAULT_CONFIG.maxNotionalPerTrade, 10, 10_000_000);
        const convictionThreshold = boundNumber(body.convictionThreshold, DEFAULT_CONFIG.convictionThreshold, 0, 100);
        const stopAtrMultiple = boundNumber(body.stopAtrMultiple, DEFAULT_CONFIG.stopAtrMultiple, 0.25, 10);
        const target1AtrMultiple = boundNumber(body.target1AtrMultiple, DEFAULT_CONFIG.target1AtrMultiple, 0.25, 20);
        const maxHoldingDays = boundNumber(body.maxHoldingDays, DEFAULT_CONFIG.maxHoldingDays, 0, 365);
        const scaleOut1Pct = boundNumber(body.scaleOut1Pct, DEFAULT_CONFIG.scaleOut1Pct, 0, 1);
        const scaleOut2Pct = boundNumber(body.scaleOut2Pct, DEFAULT_CONFIG.scaleOut2Pct, 0, 1);
        const trailingStopAtr = boundNumber(body.trailingStopAtr, DEFAULT_CONFIG.trailingStopAtr, 0.25, 10);

        if (
            initialBalance === null || maxPositions === null || maxPerSector === null ||
            riskPerTrade === null || riskPercent === null || maxNotionalPerTrade === null ||
            convictionThreshold === null || stopAtrMultiple === null || target1AtrMultiple === null ||
            maxHoldingDays === null || scaleOut1Pct === null || scaleOut2Pct === null ||
            trailingStopAtr === null
        ) {
            return NextResponse.json({ error: 'Numeric parameter out of allowed bounds' }, { status: 400 });
        }

        const config = {
            startDate,
            endDate,
            initialBalance,
            maxPositions: Math.floor(maxPositions),
            maxPerSector: Math.floor(maxPerSector),
            riskPerTrade,
            riskPercent,
            maxNotionalPerTrade,
            convictionThreshold,
            stopAtrMultiple,
            target1AtrMultiple,
            maxHoldingDays: Math.floor(maxHoldingDays),
            symbols,
            benchmark,
            enableVixRegime: Boolean(body.enableVixRegime ?? DEFAULT_CONFIG.enableVixRegime),
            enableEarningsZones: Boolean(body.enableEarningsZones ?? DEFAULT_CONFIG.enableEarningsZones),
            enableCashMode: Boolean(body.enableCashMode ?? DEFAULT_CONFIG.enableCashMode),
            enableSymbolBlacklist: Boolean(body.enableSymbolBlacklist ?? DEFAULT_CONFIG.enableSymbolBlacklist),
            scanDaily: Boolean(body.scanDaily ?? DEFAULT_CONFIG.scanDaily),
            enableScaleOut: Boolean(body.enableScaleOut ?? DEFAULT_CONFIG.enableScaleOut),
            scaleOut1Pct,
            scaleOut2Pct,
            trailingStopAtr,
        };

        const result = await runBacktest(config);
        return NextResponse.json(result);
    } catch (err) {
        console.error('[Backtest API] Error:', err);
        return NextResponse.json({ error: 'Backtest execution failed' }, { status: 500 });
    }
}
