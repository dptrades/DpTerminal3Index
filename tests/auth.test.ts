import { afterEach, describe, expect, it } from 'vitest';
import {
  extractBearer,
  safeEqual,
  verifyAdminAuth,
  verifyCronAuth,
  verifyMutationAuth,
} from '@/lib/api-auth';
import { edgeSafeEqual, sanitizeNextPath } from '@/lib/auth-utils';

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
});

describe('safeEqual & extractBearer', () => {
  it('compares secrets safely and rejects missing or mismatched strings', () => {
    expect(safeEqual('secret-token', 'secret-token')).toBe(true);
    expect(safeEqual('secret-token', 'wrong-token')).toBe(false);
    expect(safeEqual('', '')).toBe(false);
    expect(safeEqual(undefined, 'secret-token')).toBe(false);
    expect(safeEqual('secret-token', null)).toBe(false);
  });

  it('extracts case-insensitive Bearer tokens from Authorization header', () => {
    const req1 = new Request('http://localhost/test', {
      headers: { authorization: 'Bearer  abc123  ' },
    });
    const req2 = new Request('http://localhost/test', {
      headers: { authorization: 'bearer xyz789' },
    });
    const req3 = new Request('http://localhost/test', {
      headers: { authorization: 'Basic abc123' },
    });
    expect(extractBearer(req1)).toBe('abc123');
    expect(extractBearer(req2)).toBe('xyz789');
    expect(extractBearer(req3)).toBeNull();
  });
});

describe('verifyCronAuth & verifyAdminAuth', () => {
  it('fails closed (500) when CRON_SECRET is missing', async () => {
    delete process.env.CRON_SECRET;
    const req = new Request('http://localhost/api/cron/test', {
      headers: { authorization: 'Bearer anything' },
    });
    const res = verifyCronAuth(req);
    expect(res?.status).toBe(500);
  });

  it('allows valid cron Bearer token and rejects wrong tokens', () => {
    process.env.CRON_SECRET = 'cron-secret-123';
    const okReq = new Request('http://localhost/api/cron/test', {
      headers: { authorization: 'Bearer cron-secret-123' },
    });
    const badReq = new Request('http://localhost/api/cron/test', {
      headers: { authorization: 'Bearer wrong' },
    });
    expect(verifyCronAuth(okReq)).toBeNull();
    expect(verifyCronAuth(badReq)?.status).toBe(401);
  });

  it('fails closed when admin keys are missing and accepts valid admin header/bearer', () => {
    delete process.env.ADMIN_API_KEY;
    delete process.env.TRADER_ACCESS_KEY;
    delete process.env.CRON_SECRET;

    const missingReq = new Request('http://localhost/api/admin/users');
    expect(verifyAdminAuth(missingReq)?.status).toBe(500);

    process.env.ADMIN_API_KEY = 'admin-key-xyz';
    expect(
      verifyAdminAuth(
        new Request('http://localhost/api/admin/users', {
          headers: { 'x-admin-key': 'admin-key-xyz' },
        })
      )
    ).toBeNull();
    expect(
      verifyAdminAuth(
        new Request('http://localhost/api/admin/users', {
          headers: { authorization: 'Bearer admin-key-xyz' },
        })
      )
    ).toBeNull();
    expect(
      verifyAdminAuth(
        new Request('http://localhost/api/admin/users', {
          headers: { 'x-admin-key': 'bad-key' },
        })
      )?.status
    ).toBe(401);
  });

  it('verifyMutationAuth accepts valid admin/cron bearer without session', async () => {
    process.env.ADMIN_API_KEY = 'mut-admin';
    process.env.CRON_SECRET = 'mut-cron';

    const okAdmin = await verifyMutationAuth(
      new Request('http://localhost/api/paper-trade', {
        method: 'POST',
        headers: { 'x-admin-key': 'mut-admin' },
      })
    );
    const okCron = await verifyMutationAuth(
      new Request('http://localhost/api/paper-trade', {
        method: 'POST',
        headers: { authorization: 'Bearer mut-cron' },
      })
    );
    expect(okAdmin).toBeNull();
    expect(okCron).toBeNull();
  });
});

describe('sanitizeNextPath & edgeSafeEqual', () => {
  it('accepts safe relative paths and rejects open redirects or /login loops', () => {
    expect(sanitizeNextPath('/picks')).toBe('/picks');
    expect(sanitizeNextPath('/paper-trade?tab=open')).toBe('/paper-trade?tab=open');
    expect(sanitizeNextPath('//evil.com')).toBe('/');
    expect(sanitizeNextPath('/\\evil.com')).toBe('/');
    expect(sanitizeNextPath('https://evil.com')).toBe('/');
    expect(sanitizeNextPath('javascript:alert(1)')).toBe('/');
    expect(sanitizeNextPath('/login')).toBe('/');
    expect(sanitizeNextPath('/login?next=/picks')).toBe('/');
    expect(sanitizeNextPath(null)).toBe('/');
  });

  it('compares secrets safely in Edge runtime without leaking length mismatches', () => {
    expect(edgeSafeEqual('alpha-123', 'alpha-123')).toBe(true);
    expect(edgeSafeEqual('alpha-123', 'alpha-124')).toBe(false);
    expect(edgeSafeEqual('alpha-123', 'alpha-12')).toBe(false);
    expect(edgeSafeEqual('', 'alpha')).toBe(false);
    expect(edgeSafeEqual(null, 'alpha')).toBe(false);
    expect(edgeSafeEqual(undefined, undefined)).toBe(false);
  });
});
