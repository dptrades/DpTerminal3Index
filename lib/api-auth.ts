import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { getSession } from './auth';
import { env } from './env';

/**
 * Constant-time string comparison using SHA-256 digests.
 * Returns false immediately if either value is missing/empty (prevents null === null bypasses).
 */
export function safeEqual(
    provided: string | null | undefined,
    expected: string | null | undefined
): boolean {
    if (!provided || !expected) return false;
    const providedDigest = crypto.createHash('sha256').update(provided, 'utf8').digest();
    const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
    return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

/**
 * Extracts a Bearer token from an Authorization header (case-insensitive scheme).
 */
export function extractBearer(req: Request): string | null {
    const authHeader = req.headers.get('authorization');
    if (!authHeader) return null;
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    return match ? match[1].trim() : null;
}

/**
 * Fail-closed verification for /api/cron/* routes.
 */
export function verifyCronAuth(req: Request): NextResponse | null {
    const cronSecret = process.env.CRON_SECRET;
    if (!cronSecret) {
        console.error('[Auth] CRON_SECRET is not configured');
        return NextResponse.json({ error: 'CRON_SECRET is not configured' }, { status: 500 });
    }
    const token = extractBearer(req);
    if (!safeEqual(token, cronSecret)) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return null;
}

/**
 * Fail-closed verification for /api/admin/* routes.
 * Never accepts arbitrary user session cookies to prevent vertical privilege escalation.
 */
export function verifyAdminAuth(req: Request): NextResponse | null {
    const validKeys = [process.env.ADMIN_API_KEY, env.TRADER_ACCESS_KEY].filter(
        (k): k is string => Boolean(k && k.length > 0)
    );
    if (validKeys.length === 0) {
        console.error('[Auth] No admin access key configured');
        return NextResponse.json({ error: 'Admin access key not configured' }, { status: 500 });
    }

    const headerKey = req.headers.get('x-admin-key');
    const bearer = extractBearer(req);
    const cronSecret = process.env.CRON_SECRET;

    const authorized =
        validKeys.some((expected) => safeEqual(headerKey, expected) || safeEqual(bearer, expected)) ||
        (Boolean(cronSecret) && safeEqual(bearer, cronSecret));

    if (!authorized) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return null;
}

/**
 * Verification for trading, simulation, and heavy compute mutation routes.
 * Accepts valid admin/trader/cron credentials OR an authenticated user session.
 */
export async function verifyMutationAuth(req: Request): Promise<NextResponse | null> {
    const validKeys = [
        process.env.ADMIN_API_KEY,
        env.TRADER_ACCESS_KEY,
        process.env.CRON_SECRET,
    ].filter((k): k is string => Boolean(k && k.length > 0));

    const headerKey = req.headers.get('x-admin-key');
    const bearer = extractBearer(req);

    if (
        validKeys.some((expected) => safeEqual(headerKey, expected) || safeEqual(bearer, expected))
    ) {
        return null;
    }

    const session = await getSession();
    if (session) {
        return null;
    }

    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
}
