import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { jwtVerify } from 'jose';

const STATIC_ASSET_REGEX = /\.(?:ico|png|jpg|jpeg|svg|webp|gif|css|js|map|woff2?|ttf|txt|xml)$/i;

function isProtectedApiRequest(pathname: string, method: string): boolean {
    if (pathname.startsWith('/api/admin')) return true;
    if (pathname.startsWith('/api/auto-trade')) return true;
    if (pathname.startsWith('/api/paper-trade') && method !== 'GET') return true;
    if (pathname.startsWith('/api/backtest/run')) return true;
    if (pathname.startsWith('/api/exit-monitor') && method !== 'GET') return true;
    if (pathname.startsWith('/api/forward-test') && method !== 'GET') return true;
    if (pathname.startsWith('/api/scorecard') && method !== 'GET') return true;
    return false;
}

export async function middleware(request: NextRequest) {
    const { pathname } = request.nextUrl;
    const method = request.method.toUpperCase();

    // Paths that don't require authentication
    if (
        pathname.startsWith('/api/auth') ||
        pathname.startsWith('/api/live-price') ||
        pathname.startsWith('/api/cron') ||
        pathname.startsWith('/_next') ||
        (!pathname.startsWith('/api') && STATIC_ASSET_REGEX.test(pathname))
    ) {
        return NextResponse.next();
    }

    // Beta features ringfencing
    const enableBetaFeatures = process.env.NEXT_PUBLIC_ENABLE_BETA_FEATURES === 'true';
    if (!enableBetaFeatures && (pathname.startsWith('/performance') || pathname.startsWith('/daydream'))) {
        return NextResponse.redirect(new URL('/', request.url));
    }

    const protectedApi = isProtectedApiRequest(pathname, method);
    const session = request.cookies.get('session')?.value;
    const hasKeyHeader = Boolean(
        request.headers.get('x-admin-key') || request.headers.get('authorization')
    );

    const secret = process.env.JWT_SECRET;
    if (!secret) {
        if (protectedApi) {
            return NextResponse.json({ error: 'Server authentication not configured' }, { status: 500 });
        }
        return NextResponse.next();
    }

    let validSession = false;
    let invalidSessionCookie = false;

    if (session) {
        try {
            const key = new TextEncoder().encode(secret);
            const { payload } = await jwtVerify(session, key, { algorithms: ['HS256'] });
            if (payload.typ === 'session' && payload.user) {
                validSession = true;
            } else {
                invalidSessionCookie = true;
            }
        } catch {
            invalidSessionCookie = true;
        }
    }

    if (protectedApi && !validSession && !hasKeyHeader) {
        const res = NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        if (invalidSessionCookie) res.cookies.delete('session');
        return res;
    }

    if (invalidSessionCookie) {
        const res = NextResponse.next();
        res.cookies.delete('session');
        return res;
    }

    return NextResponse.next();
}

export const config = {
    matcher: [
        '/((?!_next/static|_next/image|favicon.ico).*)',
    ],
};
