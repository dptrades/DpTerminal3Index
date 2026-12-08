import { describe, expect, it } from 'vitest';
import {
  encodeSymbol,
  escapeCsvField,
  escapeHtml,
  isValidIsoDate,
  parseCsvLine,
  validateTicker,
} from '@/lib/validation';

describe('validateTicker & encodeSymbol', () => {
  it('accepts valid stock, dot, and index tickers and normalizes to uppercase', () => {
    expect(validateTicker('aapl')).toBe('AAPL');
    expect(validateTicker(' brk.b ')).toBe('BRK.B');
    expect(validateTicker('^vix')).toBe('^VIX');
    expect(validateTicker('^GSPC')).toBe('^GSPC');
  });

  it('rejects path traversal, query params, whitespace, empty, and overly long inputs', () => {
    expect(validateTicker('../etc/passwd')).toBeNull();
    expect(validateTicker('AAPL?foo=1')).toBeNull();
    expect(validateTicker('AAPL#frag')).toBeNull();
    expect(validateTicker('AA PL')).toBeNull();
    expect(validateTicker('')).toBeNull();
    expect(validateTicker(null)).toBeNull();
    expect(validateTicker('ABCDEFGHIJKLMNOP')).toBeNull(); // > 15 chars
  });

  it('encodes valid symbols and throws on invalid symbols', () => {
    expect(encodeSymbol('^vix')).toBe('%5EVIX');
    expect(() => encodeSymbol('../bad')).toThrow('Invalid ticker symbol');
  });
});

describe('escapeHtml, escapeCsvField, parseCsvLine & isValidIsoDate', () => {
  it('escapes HTML special characters', () => {
    expect(escapeHtml(`<script>alert("x&y")</script>`)).toBe(
      '&lt;script&gt;alert(&quot;x&amp;y&quot;)&lt;/script&gt;'
    );
    expect(escapeHtml(null)).toBe('');
  });

  it('escapes CSV fields and neutralizes spreadsheet formula injection', () => {
    expect(escapeCsvField('=CMD|calc')).toBe('"\'=CMD|calc"');
    expect(escapeCsvField('+123')).toBe('"\'+123"');
    expect(escapeCsvField('Hello "World"\nLine2')).toBe('"Hello ""World"" Line2"');
  });

  it('parses quoted RFC-4180 CSV lines with escaped quotes', () => {
    expect(parseCsvLine('"alice@example.com","A, B","say ""hi""",42')).toEqual([
      'alice@example.com',
      'A, B',
      'say "hi"',
      '42',
    ]);
  });

  it('validates real YYYY-MM-DD calendar dates strictly', () => {
    expect(isValidIsoDate('2026-02-28')).toBe(true);
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('02/28/2026')).toBe(false);
  });
});
