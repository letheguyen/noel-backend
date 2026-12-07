#!/usr/bin/env bash
# Run the backend on this machine and publish it to the internet.
#
#   npm run start:public            start (Ctrl+C stops everything)
#   npm run start:public -- --build rebuild the code first
#
# Steps: start local MongoDB (docker compose), start the backend on PORT from
# .env, open a cloudflared quick tunnel and print its public URL.
# The URL changes every run: put it in NEXT_PUBLIC_API_URL on Vercel, redeploy.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT=$(grep -E '^PORT=' .env | cut -d= -f2 | tr -d '[:space:]')
PORT=${PORT:-3000}
CLOUDFLARED=$(command -v cloudflared || echo "$HOME/.local/bin/cloudflared")
mkdir -p logs

if [ ! -x "$CLOUDFLARED" ]; then
  echo "cloudflared not found (looked in PATH and ~/.local/bin)." >&2
  exit 1
fi

echo "▶ MongoDB"
docker compose up -d mongo >/dev/null

if [ "${1:-}" = "--build" ] || [ ! -f dist/src/main.js ]; then
  echo "▶ Build"
  npx nest build
fi

# Stop a previous run, if any.
pkill -f 'node dist/src/main' 2>/dev/null || true
pkill -f 'cloudflared tunnel --no-autoupdate --url' 2>/dev/null || true
sleep 1

echo "▶ Backend on port $PORT (log: logs/backend.log)"
node dist/src/main > logs/backend.log 2>&1 &
BACKEND_PID=$!

TUNNEL_PID=""
cleanup() {
  echo
  echo "■ Stopping backend and tunnel"
  kill "$BACKEND_PID" ${TUNNEL_PID:+"$TUNNEL_PID"} 2>/dev/null || true
}
trap cleanup EXIT INT TERM

for _ in $(seq 1 30); do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break
  if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    echo "Backend failed to start:" >&2
    tail -20 logs/backend.log >&2
    exit 1
  fi
  sleep 1
done

# trycloudflare sometimes fails to hand out a quick tunnel
# ("failed to parse quick Tunnel ID"): try a few times.
URL=""
for attempt in 1 2 3 4 5; do
  echo "▶ Tunnel, attempt $attempt (log: logs/tunnel.log)"
  "$CLOUDFLARED" tunnel --no-autoupdate --url "http://127.0.0.1:$PORT" > logs/tunnel.log 2>&1 &
  TUNNEL_PID=$!
  for _ in $(seq 1 30); do
    URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' logs/tunnel.log | head -1 || true)
    [ -n "$URL" ] && break
    kill -0 "$TUNNEL_PID" 2>/dev/null || break
    sleep 1
  done
  [ -n "$URL" ] && break
  kill "$TUNNEL_PID" 2>/dev/null || true
  TUNNEL_PID=""
  sleep $((attempt * 3))
done
if [ -z "$URL" ]; then
  echo "Tunnel did not start:" >&2
  tail -20 logs/tunnel.log >&2
  exit 1
fi
echo "$URL" > logs/tunnel-url.txt

cat <<EOF

=========================================================
  API URL:  $URL

  Vercel → Settings → Environment Variables:
    NEXT_PUBLIC_API_URL=$URL
  then Redeploy.
=========================================================
Running. Press Ctrl+C to stop.
EOF

wait "$BACKEND_PID" "$TUNNEL_PID"
