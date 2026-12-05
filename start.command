#!/bin/bash
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ]; then
  python3 -m venv .venv
  .venv/bin/pip install -r requirements.txt
fi
echo ""
echo "  IN PASSING"
echo "  Leave this window open."
echo "  Then open http://127.0.0.1:5179"
echo "  Tracked paths are kept in data/movement.json"
echo ""
open "http://127.0.0.1:5179"
exec .venv/bin/python server.py
