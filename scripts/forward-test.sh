#!/bin/bash
# Forward Test — Run locally against dev server
# Usage: ./scripts/forward-test.sh [run|status|reset]
#
# Requires dev server running on port 3000 (npm run dev)

PORT=3000
BASE="http://localhost:$PORT/api/forward-test"
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

load_auth_key() {
  local env_file="$PROJECT_DIR/.env.local"
  [ -f "$env_file" ] || return 0
  local line
  for key in CRON_SECRET TRADER_ACCESS_KEY ADMIN_API_KEY; do
    line=$(grep -E "^${key}=" "$env_file" | tail -n 1)
    if [ -n "$line" ]; then
      local val="${line#*=}"
      val="${val%\"}"
      val="${val#\"}"
      val="${val%\'}"
      val="${val#\'}"
      if [ -n "$val" ]; then
        printf '%s' "$val"
        return 0
      fi
    fi
  done
}

AUTH_KEY="$(load_auth_key)"
AUTH_HEADER=()
if [ -n "$AUTH_KEY" ]; then
  AUTH_HEADER=(-H "Authorization: Bearer $AUTH_KEY")
fi

ACTION=${1:-run}

case $ACTION in
  run)
    echo "Running forward test..."
    RESULT=$(curl -s --max-time 180 -X POST "$BASE" \
      "${AUTH_HEADER[@]}" \
      -H 'Content-Type: application/json' -d '{}')

    if echo "$RESULT" | python3 -c "import json,sys;d=json.load(sys.stdin);print(d.get('summary','No summary'))" 2>/dev/null; then
      echo ""
      echo "Positions:"
      echo "$RESULT" | python3 -c "
import json,sys
d=json.load(sys.stdin)['state']
for p in d['positions']:
    print(f'  {p[\"symbol\"]:5s} {p[\"qty\"]:3d} @ \${p[\"entryPrice\"]:.2f}  Stop:\${p[\"stopLoss\"]:.2f}  Target:\${p[\"takeProfit\"]:.2f}  Score:{p[\"entryScore\"]}')
if not d['positions']: print('  (none)')
print(f'\nEquity: \${d[\"account\"][\"equity\"]:.2f}  Cash: \${d[\"account\"][\"cash\"]:.2f}  Trades: {len(d[\"trades\"])}')
" 2>/dev/null
    else
      echo "Error: $RESULT"
    fi
    ;;

  status)
    echo "Forward test status:"
    curl -s --max-time 10 "$BASE" | python3 -c "
import json,sys
d=json.load(sys.stdin)
print(f'Runs: {d[\"totalRuns\"]} | Last: {d[\"lastRunDate\"]} | Start: {d[\"startDate\"]}')
print(f'Equity: \${d[\"account\"][\"equity\"]:.2f} | Cash: \${d[\"account\"][\"cash\"]:.2f}')
ret = ((d['account']['equity'] - d['account']['initialBalance']) / d['account']['initialBalance']) * 100
print(f'Return: {ret:+.2f}%')
print(f'\nPositions ({len(d[\"positions\"])}):')
for p in d['positions']:
    print(f'  {p[\"symbol\"]:5s} {p[\"qty\"]:3d} @ \${p[\"entryPrice\"]:.2f}  Stop:\${p[\"stopLoss\"]:.2f}  Target:\${p[\"takeProfit\"]:.2f}')
if not d['positions']: print('  (none)')
print(f'\nTrades ({len(d[\"trades\"])}):')
for t in d['trades'][-5:]:
    print(f'  {t[\"symbol\"]:5s} {t[\"exitReason\"]:10s} PnL:\${t[\"pnl\"]:.2f} ({t[\"pnlPercent\"]:+.1f}%) | {t[\"entryDate\"]} > {t[\"exitDate\"]}')
if not d['trades']: print('  (none yet)')
print(f'\nToday signals ({len([s for s in d[\"signals\"] if s[\"date\"]==d[\"lastRunDate\"]])}):')
for s in d['signals']:
    if s['date'] == d['lastRunDate']:
        print(f'  {s[\"symbol\"]:5s} Score:{s[\"score\"]:3d} {s[\"trend\"]:8s} -> {s[\"action\"]}')
" 2>/dev/null
    ;;

  reset)
    echo "Resetting forward test..."
    curl -s --max-time 10 -X POST "$BASE" \
      "${AUTH_HEADER[@]}" \
      -H 'Content-Type: application/json' -d '{"action":"reset"}' | python3 -c "
import json,sys
d=json.load(sys.stdin)
print(f'Status: {d[\"status\"]}')
print('Forward test reset to \$10,000 initial balance.')
" 2>/dev/null
    ;;

  *)
    echo "Usage: $0 [run|status|reset]"
    ;;
esac
