/**
 * Shared HTTP fetch helper with AbortSignal timeouts and opt-in retries for idempotent calls.
 * Never configure retries > 0 on non-idempotent POST order submissions.
 */

export interface FetchWithTimeoutOptions {
    timeoutMs?: number;
    retries?: number;
    retryDelayMs?: number;
}

const RETRYABLE_STATUSES = new Set([502, 503, 504]);

export async function fetchWithTimeout(
    url: string,
    init: RequestInit = {},
    options: FetchWithTimeoutOptions = {}
): Promise<Response> {
    const { timeoutMs = 8000, retries = 0, retryDelayMs = 400 } = options;

    let lastError: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const signal = init.signal
            ? AbortSignal.any([init.signal, timeoutSignal])
            : timeoutSignal;

        try {
            const res = await fetch(url, { ...init, signal });
            if (attempt < retries && RETRYABLE_STATUSES.has(res.status)) {
                await new Promise((r) => setTimeout(r, retryDelayMs * 2 ** attempt));
                continue;
            }
            return res;
        } catch (err) {
            lastError = err;
            if (init.signal?.aborted || attempt >= retries) {
                throw err;
            }
            await new Promise((r) => setTimeout(r, retryDelayMs * 2 ** attempt));
        }
    }

    throw lastError instanceof Error ? lastError : new Error('fetchWithTimeout failed');
}
