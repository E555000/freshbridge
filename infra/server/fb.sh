#!/usr/bin/env bash
# One short command for the discussion: sudo fb <view>. deploy.sh installs it as /usr/local/bin/fb.
# Each view prints the real command before its result. Tests t1-t8 run the same checks as evidence.sh.
#
#   Tests   : t1 t2 t3 t4 t5 <volume-id> t6 t8 | mcp agent | boot logs
#   Docker  : ps images networks nonroot limits stats
#   Storage : disks pgfiles
#   Data    : listings reservations audit agent-runs mcp-calls
#   Security: role-keys cert no-token secrets
#   Address : url watcher
source "$(dirname "$(readlink -f "$0")")/common.sh"
need_root
cd "$REPO_DIR"
EV=infra/server/evidence.sh
run() {
  local out='$' arg
  for arg in "$@"; do case "$arg" in *[!A-Za-z0-9_./:=,@-]*) out+=" '$arg'" ;; *) out+=" $arg" ;; esac; done
  printf '\n%s\n' "$out"; "$@"
}
sql() { run docker exec freshbridge-db-1 psql -U freshbridge -d freshbridge -c "$1"; }
URL="$(get_env PUBLIC_BASE_URL)"; HOST="$(get_env SERVER_NAME)"

case "${1:-}" in
  t1) $EV workflow ;;
  t2) $EV stack ;;
  t3) $EV persist ;;
  t4) $EV storage ;;
  t5) infra/server/verify-restore.sh "${2:-}" ;;
  t6) $EV network; $EV role ;;
  t8) $EV failure ;;
  mcp|agent|boot|logs) $EV "$1" ;;
  ps)       run docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}' ;;
  images)   run docker images ;;
  networks) for n in edge db_net llm_net; do run docker network inspect "freshbridge_$n" --format '{{.Name}} internal={{.Internal}} members={{range .Containers}}{{.Name}} {{end}}'; done ;;
  nonroot)  run docker exec freshbridge-api-1 id
            run docker exec freshbridge-api-1 touch /app/test || true ;;
  limits)   for s in api mcp db nginx llm; do run docker inspect "freshbridge-$s-1" --format 'restart={{.HostConfig.RestartPolicy.Name}} memory={{.HostConfig.Memory}} health={{.State.Health.Status}}'; done ;;
  stats)    run docker stats --no-stream ;;
  disks)    run lsblk -e 7 -o NAME,SIZE,FSTYPE,MOUNTPOINT,UUID
            run grep "$DATA_DIR" /etc/fstab
            run df -h "$DATA_DIR" ;;
  pgfiles)  run ls "$DATA_DIR/postgres/18/docker"
            run docker inspect freshbridge-db-1 --format '{{range .Mounts}}{{.Type}} {{.Source}} -> {{.Destination}}{{println}}{{end}}' ;;
  listings)     sql "SELECT title, status, available_quantity, unit, created_at::timestamp(0) FROM listings ORDER BY created_at DESC LIMIT 10" ;;
  reservations) sql "SELECT l.title, r.status, r.requested_quantity, r.unit, r.created_at::timestamp(0) FROM reservations r JOIN listings l ON l.id = r.listing_id ORDER BY r.created_at DESC LIMIT 10" ;;
  audit)        sql "SELECT event_type, entity_type, created_at::timestamp(0) FROM traceability_events ORDER BY created_at DESC LIMIT 12" ;;
  agent-runs)   sql "SELECT status, jsonb_array_length(steps_json) AS tool_calls, created_at::timestamp(0) FROM ai_agent_runs ORDER BY created_at DESC LIMIT 10" ;;
  mcp-calls)    sql "SELECT tool_name, principal_type, outcome, duration_ms, created_at::timestamp(0) FROM mcp_tool_invocations ORDER BY created_at DESC LIMIT 12" ;;
  role-keys) run aws sts get-caller-identity
             run find / -xdev -path "*/.aws/credentials" -print
             echo "(an empty result means no AWS key file exists on this server)" ;;
  cert)     echo "\$ openssl s_client -connect $HOST:443 | openssl x509 -noout -subject -issuer -dates"
            echo | openssl s_client -connect "$HOST:443" -servername "$HOST" 2>/dev/null | openssl x509 -noout -subject -issuer -dates
            run curl -sI "http://$HOST/" ;;
  no-token) for h in "X-None: 1" "Authorization: Bearer wrong-token"; do
              run curl -s -w '\nHTTP %{http_code}\n' -X POST "$URL/mcp" -H "$h" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
            done ;;
  secrets)  run ls -l "$ENV_FILE" "$STATE_DIR/secrets"
            echo; echo "Names only, values hidden:"; cut -d= -f1 "$ENV_FILE" | grep -E 'PASSWORD|KEY|PEPPER' ;;
  url)      echo "Website : $URL"; echo "MCP URL : $URL/mcp" ;;
  watcher)  run systemctl list-timers freshbridge-endpoint.timer --no-pager
            run journalctl -u freshbridge -u freshbridge-endpoint --no-pager -o short -g 'Ready|changed|unavailable' -n 8 ;;
  *) sed -n '2,10p' "$(readlink -f "$0")"; exit 2 ;;
esac
