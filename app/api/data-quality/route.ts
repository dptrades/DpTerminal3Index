import { NextResponse } from 'next/server';
import { DataQualityReport, runDataQualityAudit } from '@/lib/data-quality';

export const dynamic = 'force-dynamic';

const CACHE_TTL_MS = 60_000;
const REFRESH_COOLDOWN_MS = 15_000;

let cachedReport: { report: DataQualityReport; ts: number } | null = null;
let inFlightAudit: Promise<DataQualityReport> | null = null;

export async function GET(request: Request) {
    try {
        const { searchParams } = new URL(request.url);
        const forceRefresh = searchParams.get('refresh') === 'true';
        const now = Date.now();

        if (
            cachedReport &&
            ((!forceRefresh && now - cachedReport.ts < CACHE_TTL_MS) ||
                (forceRefresh && now - cachedReport.ts < REFRESH_COOLDOWN_MS))
        ) {
            return NextResponse.json(cachedReport.report, {
                headers: {
                    'Cache-Control': 'no-store, max-age=0',
                    'X-Cache': 'HIT',
                },
            });
        }

        if (inFlightAudit) {
            const shared = await inFlightAudit;
            return NextResponse.json(shared, {
                headers: { 'Cache-Control': 'no-store, max-age=0' },
            });
        }

        inFlightAudit = runDataQualityAudit().finally(() => {
            inFlightAudit = null;
        });

        const report = await inFlightAudit;
        cachedReport = { report, ts: Date.now() };

        return NextResponse.json(report, {
            headers: {
                'Cache-Control': 'no-store, max-age=0',
                'X-Cache': 'MISS',
            },
        });
    } catch (error) {
        console.error('[API/DataQuality] Audit failed:', error);
        return NextResponse.json({ error: 'Failed to run data quality audit' }, { status: 500 });
    }
}
