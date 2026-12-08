#!/bin/bash
# Daily automated trading — runs forward test + Alpaca paper trade
# Called by macOS launchd at 10:00 AM ET on weekdays
# Note: If scheduled via launchd while this repo lives under ~/Documents,
# macOS TCC may block access unless the runner has Full Disk Access or
# the checkout is relocated outside ~/Documents.
# Also runs manually: ./scripts/daily-trade.sh

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
LOG_DIR="$PROJECT_DIR/data/logs"
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/trade_$(date +%Y-%m-%d).log"
GIT_REMOTE="${GIT_REMOTE:-origin}"
GIT_BRANCH="${GIT_BRANCH:-main}"
SERVER_PID=""
STARTED_SERVER=false

cleanup() {
    if [ "$STARTED_SERVER" = true ] && [ -n "$SERVER_PID" ]; then
        kill "$SERVER_PID" 2>/dev/null || true
    fi
}
trap cleanup EXIT INT TERM

exec >> "$LOG" 2>&1
echo "=========================================="
echo "Daily Trade Run: $(date)"
echo "=========================================="

# Check if dev server is running
if ! curl -s --max-time 3 http://localhost:3000/ -o /dev/null 2>/dev/null; then
    echo "Dev server not running. Starting..."
    cd "$PROJECT_DIR" || exit 1
    npx next dev -p 3000 &>/dev/null &
    SERVER_PID=$!
    STARTED_SERVER=true
    echo "Started dev server (PID: $SERVER_PID)"

    # Wait for server to be ready
    READY=false
    for i in {1..30}; do
        if curl -s --max-time 2 http://localhost:3000/ -o /dev/null 2>/dev/null; then
            echo "Server ready after ${i}s"
            READY=true
            break
        fi
        sleep 1
    done

    if [ "$READY" != true ]; then
        echo "ERROR: Server failed to start after 30s. Aborting."
        exit 1
    fi
else
    echo "Dev server already running"
fi

echo ""
echo "--- Forward Test ---"
"$PROJECT_DIR/scripts/forward-test.sh" run

echo ""
echo "--- Alpaca Paper Trade ---"
"$PROJECT_DIR/scripts/paper-trade.sh" run

echo ""
echo "--- Git save ---"
cd "$PROJECT_DIR" || exit 1
git add data/forward_test.json data/alpaca_paper_test.json 2>/dev/null
if git diff --cached --quiet 2>/dev/null; then
    echo "No data changes to commit"
else
    git commit -m "Daily trading update $(date +%Y-%m-%d)" 2>/dev/null
    git push "$GIT_REMOTE" "$GIT_BRANCH" 2>/dev/null && echo "Pushed to GitHub" || echo "Push failed (will retry next run)"
fi

echo ""
echo "Complete: $(date)"
echo "=========================================="
