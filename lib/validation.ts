/**
 * Shared input validation and output sanitization utilities.
 */

export const TICKER_REGEX = /^[A-Z0-9^][A-Z0-9.\-^=]{0,14}$/i;

/**
 * Normalizes and validates a ticker symbol.
 * Rejects path traversal, whitespace, query/fragment characters, and invalid formats.
 */
export function validateTicker(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim().toUpperCase();
    if (!trimmed || trimmed.length > 15) return null;
    if (
        trimmed.includes('..') ||
        trimmed.includes('/') ||
        trimmed.includes('\\') ||
        trimmed.includes('?') ||
        trimmed.includes('#') ||
        trimmed.includes('&') ||
        /\s/.test(trimmed)
    ) {
        return null;
    }
    return TICKER_REGEX.test(trimmed) ? trimmed : null;
}

/**
 * Validates and URL-encodes a ticker symbol for upstream path interpolation.
 */
export function encodeSymbol(symbol: string): string {
    const valid = validateTicker(symbol);
    if (!valid) {
        throw new Error('Invalid ticker symbol');
    }
    return encodeURIComponent(valid);
}

/**
 * Escapes HTML special characters to prevent injection in email/HTML templates.
 */
export function escapeHtml(value: unknown): string {
    const str = value == null ? '' : String(value);
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * Escapes a single CSV field per RFC 4180 and neutralizes formula injection.
 */
export function escapeCsvField(value: unknown): string {
    let str = value == null ? '' : String(value);
    str = str.replace(/[\r\n]+/g, ' ').trim();
    if (/^[=+\-@\t]/.test(str)) {
        str = `'${str}`;
    }
    return `"${str.replace(/"/g, '""')}"`;
}

/**
 * Parses a single RFC-4180 CSV line, supporting quoted fields and escaped quotes.
 */
export function parseCsvLine(line: string): string[] {
    const fields: string[] = [];
    let current = '';
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
            if (ch === '"') {
                if (i + 1 < line.length && line[i + 1] === '"') {
                    current += '"';
                    i++;
                } else {
                    inQuotes = false;
                }
            } else {
                current += ch;
            }
        } else if (ch === '"') {
            inQuotes = true;
        } else if (ch === ',') {
            fields.push(current);
            current = '';
        } else if (ch !== '\r') {
            current += ch;
        }
    }
    fields.push(current);
    return fields;
}

/**
 * Validates YYYY-MM-DD calendar date strings.
 */
export function isValidIsoDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }
    const parsed = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime())) return false;
    return parsed.toISOString().slice(0, 10) === value;
}
