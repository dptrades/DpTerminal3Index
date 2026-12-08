#!/bin/bash
# Exit Monitor — checks positions hourly for stop/scale/trail exits
# Runs locally via launchd every hour during market hours
# Lightweight: ~8 API calls, ~2-3 seconds execution

PORT=3000
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
LOG_DIR="$PROJECT_DIR/data/logs"
mkdir -p "$LOG_DIR"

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

# Check if dev server is running
if ! curl -s --max-time 3 http://localhost:$PORT/ -o /dev/null 2>/dev/null; then
    echo "$(date): Dev server not running. Skipping." >> "$LOG_DIR/exit-monitor.log"
    exit 0
fi

AUTH_KEY="$(load_auth_key)"
AUTH_HEADER=()
if [ -n "$AUTH_KEY" ]; then
    AUTH_HEADER=(-H "Authorization: Bearer $AUTH_KEY")
fi

# Run the exit check (POST executes exits)
RESULT=$(curl -s --max-time 30 -X POST "${AUTH_HEADER[@]}" http://localhost:$PORT/api/exit-monitor 2>/dev/null)
SUMMARY=$(echo "$RESULT" | python3 -c "import json,sys;d=json.load(sys.stdin);print(d.get('summary', d.get('error', 'error')))" 2>/dev/null)

echo "$(date): $SUMMARY" >> "$LOG_DIR/exit-monitor.log"
