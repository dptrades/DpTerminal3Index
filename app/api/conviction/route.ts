import { NextResponse } from 'next/server';
import { scanConviction, getConvictionCacheMeta } from '@/lib/conviction';
import { getMarketSession } from '@/lib/refresh-utils';

// Force dynamic mode so it fetches live data
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    console.log("📥 [API/Conviction] GET request received");
    try {
        const { searchParams } = new URL(request.url);
        const forceRefresh = searchParams.get('refresh') === 'true';
        const returnAll = searchParams.get('all') === 'true';

        const data = await scanConviction(forceRefresh, returnAll);
        const meta = getConvictionCacheMeta();
        const session = getMarketSession();

        return NextResponse.json(data, {
            headers: {
                'X-Data-Updated-At': new Date(meta.timestamp || Date.now()).toISOString(),
                'X-Data-Freshness': session === 'OFF' ? 'POST_CLOSE' : 'LIVE',
                'X-Data-Source': 'Public.com + Alpaca + Yahoo',
            },
        });
    } catch (error) {
        console.error("Error in conviction API:", error);
        return NextResponse.json({ error: "Failed to fetch conviction scores" }, { status: 500 });
    }
}
