/**
 * Edge-safe authentication helpers (zero Node.js built-in imports).
 */

export function sanitizeNextPath(nextParam: string | null | undefined): string {
    if (!nextParam || typeof nextParam !== 'string') return '/';
    const trimmed = nextParam.trim();
    if (!trimmed.startsWith('/')) return '/';
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return '/';
    if (trimmed.includes('\r') || trimmed.includes('\n')) return '/';
    const pathOnly = trimmed.split('?')[0].split('#')[0];
    if (pathOnly === '/login' || pathOnly.startsWith('/login/')) return '/';
    return trimmed;
}

export function edgeSafeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    if (!a || !b) return false;
    const enc = new TextEncoder();
    const bufA = enc.encode(a);
    const bufB = enc.encode(b);
    const maxLen = Math.max(bufA.length, bufB.length);
    let diff = bufA.length ^ bufB.length;
    for (let i = 0; i < maxLen; i++) {
        diff |= (bufA[i] ?? 0) ^ (bufB[i] ?? 0);
    }
    return diff === 0;
}
