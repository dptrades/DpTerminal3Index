import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { jwtVerify } from 'jose';
import { edgeSafeEqual, sanitizeNextPath } from '@/lib/auth-utils';

const STATIC_ASSET_REGEX = /\.(?:ico|png|jpg|jpeg|svg|webp|gif|css|js|map|woff2?|ttf|txt|xml)$/i;

function extractBearerToken(headerValue: string | null): string | null {
    if (!headerValue) return null;
    const match = headerValue.match(/^Bearer\s+(.+)$/i);
    return match ? match[1].trim() : null;
}

function hasValidMachineCredential(request: NextRequest): boolean {
    const validSecrets = [
        process.env.CRON_SECRET,
        process.env.ADMIN_API_KEY,
        process.env.TRADER_ACCESS_KEY,
    ].filter((s): s is string => typeof s === 'string' && s.length > 0);

    if (validSecrets.length === 0) return false;

    const bearer = extractBearerToken(request.headers.get('authorization'));
    const adminHeader = request.headers.get('x-admin-key')?.trim() || null;

    return validSecrets.some(
        (secret) => edgeSafeEqual(bearer, secret) || edgeSafeEqual(adminHeader, secret)
    );
}

export async function middleware(request: NextRequest) {
    const { pathname, search } = request.nextUrl;
    const isApi = pathname.startsWith('/api');

    // Public infrastructure, static assets, auth endpoints, and cron endpoints
    // (cron routes perform their own strict verifyCronAuth check internally)
    if (
        pathname.startsWith('/_next') ||
        pathname === '/favicon.ico' ||
        (!isApi && STATIC_ASSET_REGEX.test(pathname)) ||
        pathname.startsWith('/api/auth') ||
        pathname.startsWith('/api/cron')
    ) {
        return NextResponse.next();
    }

    const secret = process.env.JWT_SECRET;
    if (!secret) {
        if (isApi) {
            return NextResponse.json({ error: 'Server authentication not configured' }, { status: 500 });
        }
        return new NextResponse('Server authentication not configured', { status: 500 });
    }

    const session = request.cookies.get('session')?.value;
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

    // Handle /login route
    if (pathname === '/login' || pathname.startsWith('/login/')) {
        if (validSession) {
            const nextDest = sanitizeNextPath(request.nextUrl.searchParams.get('next'));
            return NextResponse.redirect(new URL(nextDest, request.url));
        }
        const res = NextResponse.next();
        if (invalidSessionCookie) res.cookies.delete('session');
        return res;
    }

    // Handle all protected API routes
    if (isApi) {
        const validMachineKey = hasValidMachineCredential(request);
        if (!validSession && !validMachineKey) {
            const res = NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
            if (invalidSessionCookie) res.cookies.delete('session');
            return res;
        }
        const res = NextResponse.next();
        if (invalidSessionCookie) res.cookies.delete('session');
        return res;
    }

    // Handle all page routes (redirect to /login if unauthenticated)
    if (!validSession) {
        const loginUrl = new URL('/login', request.url);
        const target = `${pathname}${search}`;
        if (pathname !== '/' || search) {
            loginUrl.searchParams.set('next', target);
        }
        const res = NextResponse.redirect(loginUrl);
        if (invalidSessionCookie) res.cookies.delete('session');
        return res;
    }

    // Beta features ringfencing (authenticated users)
    const enableBetaFeatures = process.env.NEXT_PUBLIC_ENABLE_BETA_FEATURES === 'true';
    if (
        !enableBetaFeatures &&
        (pathname.startsWith('/performance') ||
            pathname.startsWith('/daydream') ||
            pathname.startsWith('/backtest') ||
            pathname.startsWith('/forward-test'))
    ) {
        return NextResponse.redirect(new URL('/', request.url));
    }

    const res = NextResponse.next();
    if (invalidSessionCookie) res.cookies.delete('session');
    return res;
}

export const config = {
    matcher: [
        '/((?!_next/static|_next/image|favicon.ico).*)',
    ],
};
