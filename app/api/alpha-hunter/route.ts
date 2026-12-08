import { NextResponse } from 'next/server';
import { scanAlphaHunter, getAlphaHunterCacheMeta } from '@/lib/conviction';
import { getMarketSession } from '@/lib/refresh-utils';

// Force dynamic mode so it fetches live data
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    try {
        const { searchParams } = new URL(request.url);
        const forceRefresh = searchParams.get('refresh') === 'true';
        const returnAll = searchParams.get('all') === 'true';

        const data = await scanAlphaHunter(forceRefresh, returnAll);
        const meta = getAlphaHunterCacheMeta();
        const session = getMarketSession();

        return NextResponse.json(data, {
            headers: {
                'X-Data-Updated-At': new Date(meta.timestamp || Date.now()).toISOString(),
                'X-Data-Freshness': session === 'OFF' ? 'POST_CLOSE' : 'LIVE',
                'X-Data-Source': 'Public.com + Alpaca + Yahoo',
            },
        });
    } catch (error) {
        console.error("Error in Alpha Hunter API:", error);
        return NextResponse.json({ error: "Failed to fetch Alpha Hunter scores" }, { status: 500 });
    }
}
