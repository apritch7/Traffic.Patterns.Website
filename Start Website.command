#!/bin/bash
cd "$(dirname "$0")"
URL="http://127.0.0.1:5179/"

if curl -sf -o /dev/null --max-time 2 "$URL"; then
  open "$URL"
  exit 0
fi

if [ ! -x .venv/bin/python ]; then
  echo "The website could not start because its existing Python setup is missing."
  echo "Leave this window open."
  read -r
  exit 1
fi

echo "Starting the website. The first open can take a minute."
PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 .venv/bin/python server.py &
SERVER_PID=$!

for _ in $(seq 1 90); do
  if curl -sf -o /dev/null --max-time 2 "$URL"; then
    open "$URL"
    echo ""
    echo "  An Hour at Shell"
    echo "  Leave this window open."
    echo "  $URL"
    echo ""
    wait "$SERVER_PID"
    exit $?
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "The server stopped before the website opened."
    wait "$SERVER_PID"
    read -r
    exit 1
  fi
  sleep 2
done

echo "The website did not respond in time."
kill "$SERVER_PID" 2>/dev/null || true
read -r
exit 1
