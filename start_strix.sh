#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODE="live"

for arg in "$@"; do
  case "$arg" in
    --fake)
      MODE="fake"
      ;;
    -h|--help)
      echo "Usage: ./start_strix.sh [--fake]"
      echo "  default : Real ML mode (USE_FAKE_PIPELINE=0, DATA_DIR=./data_live)"
      echo "  --fake  : Fake pipeline demo mode (USE_FAKE_PIPELINE=1, DATA_DIR=./data_baseline)"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: ./start_strix.sh [--fake]" >&2
      exit 2
      ;;
  esac
done

if [ ! -f "$REPO_ROOT/.venv/bin/activate" ]; then
  echo "ERROR: Python virtualenv not found at $REPO_ROOT/.venv" >&2
  echo "Create it and install requirements before running ./start_strix.sh." >&2
  exit 1
fi

if [ ! -d "$REPO_ROOT/frontend/node_modules" ]; then
  echo "ERROR: frontend/node_modules not found. Run: cd frontend && npm install" >&2
  exit 1
fi

# Load optional .env overrides when present.
if [ -f "$REPO_ROOT/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$REPO_ROOT/.env"
  set +a
fi

if [ "$MODE" = "fake" ]; then
  export USE_FAKE_PIPELINE=1
  export DATA_DIR="./data_baseline"
else
  export DATA_DIR="${DATA_DIR:-./data_live}"
  export USE_FAKE_PIPELINE="${USE_FAKE_PIPELINE:-0}"
  export WARMUP_ON_START="${WARMUP_ON_START:-1}"
fi

export CORS_ORIGINS="${CORS_ORIGINS:-http://localhost:3000,http://127.0.0.1:3000}"

# Activate Python environment.
# shellcheck disable=SC1091
source "$REPO_ROOT/.venv/bin/activate"

# Ensure a >=32-character JWT_SECRET exists for local development.
if [ -z "${JWT_SECRET:-}" ] || [ "${#JWT_SECRET}" -lt 32 ]; then
  export JWT_SECRET
  JWT_SECRET="$(python -c 'import secrets; print(secrets.token_urlsafe(32))')"
  echo "[Strix] Using generated local dev JWT_SECRET for this session."
fi

case "$DATA_DIR" in
  /*) RESOLVED_DATA_DIR="$DATA_DIR" ;;
  *) RESOLVED_DATA_DIR="$REPO_ROOT/$DATA_DIR" ;;
esac
mkdir -p "$RESOLVED_DATA_DIR"
DB_PATH="$RESOLVED_DATA_DIR/strix.db"

if [ ! -f "$DB_PATH" ]; then
  echo "[Strix] Database not found at $DB_PATH; seeding initial users..."
  python "$REPO_ROOT/backend/scripts/seed_users.py"
fi

BACKEND_PID=""
FRONTEND_PID=""

cleanup() {
  trap - INT TERM EXIT
  echo ""
  echo "[Strix] Stopping backend and frontend..."
  if [ -n "$FRONTEND_PID" ] && kill -0 "$FRONTEND_PID" 2>/dev/null; then
    kill "$FRONTEND_PID" 2>/dev/null || true
  fi
  if [ -n "$BACKEND_PID" ] && kill -0 "$BACKEND_PID" 2>/dev/null; then
    kill "$BACKEND_PID" 2>/dev/null || true
  fi
  wait "$FRONTEND_PID" 2>/dev/null || true
  wait "$BACKEND_PID" 2>/dev/null || true
}
trap cleanup INT TERM EXIT

echo "[Strix] Starting backend on http://127.0.0.1:8000 (mode=$MODE, DATA_DIR=$DATA_DIR, USE_FAKE_PIPELINE=$USE_FAKE_PIPELINE)..."
(
  cd "$REPO_ROOT"
  uvicorn backend.app.main:app --host 127.0.0.1 --port 8000
) &
BACKEND_PID=$!

HEALTH_OK=0
for _ in $(seq 1 40); do
  if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    echo "ERROR: Backend exited before becoming healthy." >&2
    exit 1
  fi
  if python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=1)" >/dev/null 2>&1; then
    HEALTH_OK=1
    break
  fi
  sleep 0.5
done

if [ "$HEALTH_OK" -ne 1 ]; then
  echo "ERROR: Backend did not respond at http://127.0.0.1:8000/health within timeout." >&2
  exit 1
fi

echo "[Strix] Backend healthy. Starting Vite frontend on http://localhost:3000 ..."
(
  cd "$REPO_ROOT/frontend"
  VITE_DEMO_MODE=0 VITE_API_BASE_URL=http://127.0.0.1:8000 npm run dev
) &
FRONTEND_PID=$!

echo "[Strix] Live UI ready at http://localhost:3000 (Ctrl+C to stop both services)."
wait -n "$BACKEND_PID" "$FRONTEND_PID" || true
