#!/usr/bin/env node

const BASE_URL = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');

async function main() {
  const url = `${BASE_URL}/api/data-quality?refresh=true`;
  console.log(`\n🔍 Running Data Quality Audit against ${url}...\n`);

  const res = await fetch(url);
  if (!res.ok) {
    console.error(`❌ Audit HTTP error: ${res.status} ${res.statusText}`);
    process.exit(1);
  }

  const report = await res.json();
  console.log(`Overall Status : ${report.status}`);
  console.log(`Generated At   : ${report.generatedAt}`);
  console.log(`Market Session : ${report.marketSession} | Alpaca Feed: ${report.alpacaFeed}\n`);

  console.log('--- Provider Health ---');
  for (const p of report.providers || []) {
    console.log(`  [${p.status}] ${p.provider.padEnd(15)} ${String(p.latencyMs).padStart(5)}ms  ${p.message}`);
  }

  console.log('\n--- Canary Cross-Vendor Price Parity ---');
  for (const row of report.canaryParity || []) {
    const pub = row.publicPrice != null ? `$${row.publicPrice.toFixed(2)}` : '—';
    const alp = row.alpacaClose != null ? `$${row.alpacaClose.toFixed(2)}` : '—';
    const yah = row.yahooPrice != null ? `$${row.yahooPrice.toFixed(2)}` : '—';
    const drift = row.maxDriftPct != null ? `${row.maxDriftPct.toFixed(2)}%` : '—';
    console.log(`  [${row.status}] ${row.symbol.padEnd(6)} Public=${pub.padEnd(9)} Alpaca=${alp.padEnd(9)} Yahoo=${yah.padEnd(9)} Drift=${drift}`);
  }

  console.log('\n--- Cache Completeness ---');
  for (const c of report.caches || []) {
    const age = c.ageMinutes != null ? `${c.ageMinutes}m ago` : 'n/a';
    const notes = c.notes?.length ? ` | Notes: ${c.notes.join('; ')}` : '';
    console.log(`  [${c.status}] ${c.name.padEnd(32)} count=${c.count}/${c.rawCount} age=${age}${notes}`);
  }

  console.log('');
  process.exit(report.status === 'FAIL' ? 1 : 0);
}

main().catch((err) => {
  console.error('❌ Audit script failed:', err.message || err);
  process.exit(1);
});
