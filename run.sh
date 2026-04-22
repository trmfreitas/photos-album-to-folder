#!/usr/bin/env bash
# photos-album-to-folder/run.sh — daemon launcher for album-to-folder.js (JXA / osascript)
#
# Usage:
#   ./run.sh              # daemon mode — sync every SYNC_INTERVAL seconds
#   ./run.sh --once       # run a single sync cycle and exit
#   ./run.sh --no-log     # do not write a log file
#   ./run.sh --interval N # override sync interval in seconds
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

# ── Config ────────────────────────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
JS_SCRIPT="$SCRIPT_DIR/photos-album-to-folder.js"
LOG_DIR="$SCRIPT_DIR/logs"
SYNC_INTERVAL=900    # 15 minutes — overridable via .env or --interval
WRITE_LOG=true
RUN_ONCE=false
LOCK_FILE="/tmp/photos-album-to-folder.lock"

# ── Colours ───────────────────────────────────────────────────────────────────
if [[ -t 1 ]]; then
  C_RESET='\033[0m'
  C_GRAY='\033[0;90m'
  C_CYAN='\033[0;36m'
  C_GREEN='\033[0;32m'
  C_YELLOW='\033[0;33m'
  C_RED='\033[0;31m'
  C_BOLD='\033[1m'
else
  C_RESET='' C_GRAY='' C_CYAN='' C_GREEN='' C_YELLOW='' C_RED='' C_BOLD=''
fi

# ── Load .env ─────────────────────────────────────────────────────────────────
ENV_FILE="$SCRIPT_DIR/.env"
if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck source=.env
  source "$ENV_FILE"
  set +a
else
  echo -e "${C_YELLOW}  Warning: .env not found — using defaults baked into the script.${C_RESET}"
  echo -e "${C_YELLOW}  Copy .env.template to .env and fill in your values.${C_RESET}"
fi

# ── Argument parsing ──────────────────────────────────────────────────────────
while [[ $# -gt 0 ]]; do
  case "$1" in
    --once)      RUN_ONCE=true; shift ;;
    --no-log)    WRITE_LOG=false; shift ;;
    --interval)  SYNC_INTERVAL="$2"; shift 2 ;;
    *)           echo "Unknown argument: $1"; exit 1 ;;
  esac
done

# ── Validate ──────────────────────────────────────────────────────────────────
if [[ ! -f "$JS_SCRIPT" ]]; then
  echo -e "${C_RED}Error: script not found: $JS_SCRIPT${C_RESET}"
  exit 1
fi

if ! command -v osascript &>/dev/null; then
  echo -e "${C_RED}Error: osascript not found (macOS only)${C_RESET}"
  exit 1
fi

# ── Log file setup ────────────────────────────────────────────────────────────
# One log file per daemon session (named with the daemon start time).
LOG_FILE=""
if $WRITE_LOG; then
  mkdir -p "$LOG_DIR"
  LOG_FILE="$LOG_DIR/sync_$(date +%Y%m%d_%H%M%S).log"
fi

# ── Colourising filter ────────────────────────────────────────────────────────
# Reads lines from stdin, applies colour based on log-level marker, and also
# tees to the log file (plain text, no escape codes) when enabled.
colorize() {
  while IFS= read -r line; do
    # Write plain line to log file
    if $WRITE_LOG && [[ -n "$LOG_FILE" ]]; then
      echo "$line" >> "$LOG_FILE"
    fi

    # Apply colour to terminal
    if [[ "$line" == *"  x  "* ]]; then
      echo -e "${C_RED}${line}${C_RESET}"
    elif [[ "$line" == *"  !  "* ]]; then
      echo -e "${C_YELLOW}${line}${C_RESET}"
    elif [[ "$line" == *"  v  "* ]]; then
      echo -e "${C_GREEN}${line}${C_RESET}"
    elif [[ "$line" == *"  i  "* ]]; then
      echo -e "${C_CYAN}${line}${C_RESET}"
    elif [[ "$line" == *"─────"* ]]; then
      echo -e "${C_GRAY}${line}${C_RESET}"
    else
      echo -e "${C_GRAY}${line}${C_RESET}"
    fi
  done
}

# ── Lock helpers ──────────────────────────────────────────────────────────────
# Prevents two sync cycles from running simultaneously (e.g. if one cycle
# takes longer than SYNC_INTERVAL, the next timer tick is a no-op).

acquire_lock() {
  if [[ -f "$LOCK_FILE" ]]; then
    local pid
    pid=$(cat "$LOCK_FILE" 2>/dev/null || echo "")
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      echo -e "${C_YELLOW}  [$(date '+%Y-%m-%d %H:%M:%S')]  !  Sync already running (PID $pid) — skipping this cycle.${C_RESET}"
      return 1
    fi
    # Stale lock — previous run crashed without cleaning up
    rm -f "$LOCK_FILE"
  fi
  echo $$ > "$LOCK_FILE"
  return 0
}

release_lock() {
  rm -f "$LOCK_FILE"
}

# ── Sync runner ───────────────────────────────────────────────────────────────
run_sync() {
  osascript -l JavaScript "$JS_SCRIPT" 2>&1 | colorize
}

# ── Cleanup on exit ───────────────────────────────────────────────────────────
trap 'release_lock' EXIT

# ── Banner ────────────────────────────────────────────────────────────────────
echo -e ""
echo -e "${C_BOLD}  Photos-Album-to-Folder Sync  ${C_RESET}"
echo -e "${C_GRAY}  Script   : $JS_SCRIPT${C_RESET}"
if $WRITE_LOG; then
  echo -e "${C_GRAY}  Log      : $LOG_FILE${C_RESET}"
fi
if $RUN_ONCE; then
  echo -e "${C_GRAY}  Mode     : single run${C_RESET}"
else
  echo -e "${C_GRAY}  Interval : ${SYNC_INTERVAL}s (every $(( SYNC_INTERVAL / 60 ))m)${C_RESET}"
fi
echo -e ""

# ── Main daemon loop ──────────────────────────────────────────────────────────
while true; do
  if acquire_lock; then
    run_sync
    release_lock
  fi

  if $RUN_ONCE; then
    break
  fi

  echo -e "${C_GRAY}  Next sync in ${SYNC_INTERVAL}s…${C_RESET}"
  sleep "$SYNC_INTERVAL"
done
