import { NextResponse } from 'next/server';
import { login, verifySignupToken, saveUser } from '@/lib/auth';
import { safeEqual } from '@/lib/api-auth';
import { env } from '@/lib/env';

const MAX_FAILED_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED_IPS = 1000;

interface RateLimitEntry {
    failures: number;
    resetAt: number;
}

const failedAttempts = new Map<string, RateLimitEntry>();

function getClientIp(req: Request): string {
    const xff = req.headers.get('x-forwarded-for');
    if (xff) {
        const first = xff.split(',')[0]?.trim();
        if (first) return first;
    }
    const realIp = req.headers.get('x-real-ip')?.trim();
    return realIp || 'unknown';
}

function getRateLimitStatus(ip: string): { blocked: boolean; retryAfterSec: number } {
    const now = Date.now();
    const entry = failedAttempts.get(ip);
    if (!entry) return { blocked: false, retryAfterSec: 0 };
    if (now >= entry.resetAt) {
        failedAttempts.delete(ip);
        return { blocked: false, retryAfterSec: 0 };
    }
    if (entry.failures >= MAX_FAILED_ATTEMPTS) {
        return {
            blocked: true,
            retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
        };
    }
    return { blocked: false, retryAfterSec: 0 };
}

function recordFailure(ip: string) {
    const now = Date.now();
    const entry = failedAttempts.get(ip);
    if (!entry || now >= entry.resetAt) {
        if (failedAttempts.size >= MAX_TRACKED_IPS && !failedAttempts.has(ip)) {
            const oldestKey = failedAttempts.keys().next().value;
            if (oldestKey) failedAttempts.delete(oldestKey);
        }
        failedAttempts.set(ip, { failures: 1, resetAt: now + WINDOW_MS });
    } else {
        entry.failures += 1;
    }
}

export async function POST(req: Request) {
    try {
        const ip = getClientIp(req);
        const limit = getRateLimitStatus(ip);
        if (limit.blocked) {
            return NextResponse.json(
                { error: 'Too many failed attempts. Please try again later.' },
                { status: 429, headers: { 'Retry-After': String(limit.retryAfterSec) } }
            );
        }

        const body = (await req.json().catch(() => ({}))) as {
            code?: unknown;
            email?: unknown;
            signupToken?: unknown;
        };

        const rawCode = typeof body.code === 'string' ? body.code.trim() : '';
        if (!rawCode) {
            return NextResponse.json({ error: 'Access code is required' }, { status: 400 });
        }

        if (!env.TRADER_ACCESS_KEY) {
            console.error('[Auth] TRADER_ACCESS_KEY is not configured');
            return NextResponse.json({ error: 'Authentication not configured' }, { status: 500 });
        }

        if (!safeEqual(rawCode, env.TRADER_ACCESS_KEY)) {
            recordFailure(ip);
            return NextResponse.json({ error: 'Invalid access code' }, { status: 401 });
        }

        // Preserve optional two-step signup verification if both email & signupToken are passed
        const email = typeof body.email === 'string' ? body.email.trim() : '';
        const signupToken = typeof body.signupToken === 'string' ? body.signupToken : '';

        if (email && signupToken) {
            const payload = await verifySignupToken(signupToken);
            if (!payload) {
                return NextResponse.json({ error: 'Session expired. Please start over.' }, { status: 400 });
            }
            if (payload.email !== email) {
                return NextResponse.json({ error: 'Email mismatch. Please start over.' }, { status: 400 });
            }
            await saveUser({ name: payload.name, email: payload.email });
            failedAttempts.delete(ip);
            await login({ name: payload.name, email: payload.email });
            return NextResponse.json({ success: true });
        }

        failedAttempts.delete(ip);
        await login({ name: 'Trader', email: 'trader@dptrade.local' });
        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Verification Error:', error);
        return NextResponse.json({ error: 'Failed to verify access key' }, { status: 500 });
    }
}
