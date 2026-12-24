#!/usr/bin/env bash
# Run the visual regression suite inside the Playwright Linux container,
# against the e2e mock server running on the host. This is how the
# *-linux.png baselines (used by CI) are generated and verified locally.
#
# Usage:
#   scripts/visual_linux.sh            # verify against linux baselines
#   scripts/visual_linux.sh --update-snapshots   # regenerate baselines
#
# The mock server is this run's own, on E2E_PORT (default 8001) like every other
# suite. A port already in use belongs to someone else: the run stops instead of
# killing it (several sessions share this machine, A1).
#
# Requirements: Docker, a production build in static/ (make build), and
# node_modules installed (linux-compatible packages are resolved inside
# the container via the mounted repo; @playwright/test is pure JS).
set -euo pipefail

cd "$(dirname "$0")/.."

PLAYWRIGHT_VERSION=$(node -p "require('./web/package.json').devDependencies['@playwright/test']")
IMAGE="mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-jammy"

echo "Using image: $IMAGE"

export E2E_PORT="${E2E_PORT:-8001}"
if lsof -tiTCP:"$E2E_PORT" -sTCP:LISTEN >/dev/null; then
  echo "Port $E2E_PORT is in use, maybe by another session's tests - pick another: E2E_PORT=8021 $0"
  exit 1
fi
SERVER_LOG="$(mktemp -t e2e-server-visual-linux.XXXXXX)"
.venv/bin/python tests/e2e-server.py >"$SERVER_LOG" 2>&1 &
SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null || true' EXIT

for _ in $(seq 1 30); do
  if curl -sf -o /dev/null http://localhost:$E2E_PORT/; then break; fi
  sleep 1
done
curl -sf -o /dev/null http://localhost:$E2E_PORT/ || { echo "e2e server failed to start, see $SERVER_LOG"; exit 1; }

# The browser must see the app on localhost, as in CI: any other http:// address
# is not a secure context, and the app never gets past its opening screen. So a
# small forwarder in the container passes localhost on to the host. Docker Desktop
# silently drops some new connections (3% in a load test, Dec 24 2026), and the
# page then waited until its test timed out: one that has not opened in 250 ms is
# opened again. Nothing is sent before it is open, so no request goes out twice.
FORWARD="require('net').createServer((c) => {
  let s;
  const open = () => {
    s = require('net').connect($E2E_PORT, 'host.docker.internal');
    const lost = setTimeout(() => { s.destroy(); open(); }, 250);
    s.once('connect', () => { clearTimeout(lost); c.pipe(s).pipe(c); });
    s.on('error', () => { clearTimeout(lost); c.destroy(); });
    s.once('close', () => clearTimeout(lost));
  };
  open();
  c.on('error', () => s.destroy());
  c.on('close', () => s.destroy());
}).listen($E2E_PORT, '127.0.0.1')"

# --init: a stop request reaches the tests; the container's first process would ignore it.
# Chromium only, like CI: WebKit's Linux baselines are not kept.
# host-gateway maps host.docker.internal on Linux; it is built in on macOS
docker run --rm --init \
  --add-host=host.docker.internal:host-gateway \
  -v "$PWD":/work -w /work/web \
  -e PW_BASE_URL="http://127.0.0.1:$E2E_PORT" \
  -e CI=1 \
  -e FORWARD="$FORWARD" \
  --ipc=host \
  "$IMAGE" \
  bash -c 'node -e "$FORWARD" & exec npx playwright test tests/visual --project=chromium "$@"' _ "$@"
