#!/usr/bin/env bash
# Issues a 7-day, read-only MCP token (NGO demo user) for an external client such as Claude or Codex.
# The token is written to a root-only file and is not printed.
# Usage: sudo infra/server/mcp-token.sh        then: sudo cat /opt/freshbridge/mcp-token/token.txt
source "$(dirname "$0")/common.sh"
need_root
OUT="$STATE_DIR/mcp-token"; install -d -m 700 "$OUT"
DEMO_PASSWORD="$(get_env DEMO_PASSWORD)" BASE_URL="$(get_env PUBLIC_BASE_URL)" docker run --rm \
  -v "$REPO_DIR:/repo:ro" -v "$OUT:/out" -w /repo -e BASE_URL -e DEMO_PASSWORD \
  node:24.13.0-alpine node scripts/verify-phase12.mjs token /out/token.txt
echo "Server URL : $(get_env PUBLIC_BASE_URL)/mcp"
echo "Show token : sudo cat $OUT/token.txt   (hide it in screenshots and in the demo video)"
