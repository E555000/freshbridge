#!/usr/bin/env bash
# Repeatable checks for the T1-T8 evidence, run on the instance.
#
# Usage: sudo infra/server/evidence.sh <mode>
#   workflow   T1  full Business -> NGO -> donor decision -> pickup flow over public HTTPS
#   stack      T2  containers, health, published ports, non-root users, restart policy, log limits
#   logs       T2  last structured log lines of the API, MCP and Nginx
#   persist    T3  records survive recreating every container
#   boot       T3  state after an instance stop/start
#   storage    T4  S3 versions, presigned URL and refused access
#   network    T6  allowed and blocked network paths
#   role       T6  allowed and denied AWS calls with the instance role
#   failure    T8  stop PostgreSQL, observe the failure, recover
#   agent|mcp  bonus checks
# Passwords, tokens and URL signatures are never printed.
source "$(dirname "$0")/common.sh"
need_root
URL="$(get_env PUBLIC_BASE_URL)"
counts() { dc exec -T db psql -U freshbridge -d freshbridge -Atc "SELECT 'users='||(SELECT count(*) FROM users)||' listings='||(SELECT count(*) FROM listings)||' reservations='||(SELECT count(*) FROM reservations)||' audit_events='||(SELECT count(*) FROM traceability_events)"; }
code() { curl -s -o /dev/null -m "${2:-8}" -w '%{http_code}' "$1" || true; }
probe() { # probe <container> <host> <port> : TCP connect from inside a container
  docker exec "$1" node -e '
    const s=require("net").connect({host:process.argv[1],port:+process.argv[2],timeout:3000});
    s.on("connect",()=>{console.log("CONNECTED");process.exit()}).on("timeout",()=>{console.log("BLOCKED (timeout)");process.exit()}).on("error",e=>{console.log("BLOCKED ("+e.code+")")});' "$2" "$3"
}
node_check() {
  DEMO_PASSWORD="$(get_env DEMO_PASSWORD)" BASE_URL="$URL" docker run --rm -v "$REPO_DIR:/repo:ro" -w /repo \
    -e BASE_URL -e DEMO_PASSWORD node:24.13.0-alpine node "$@"
}

case "${1:-}" in
  workflow) node_check scripts/verify-phase1-6.mjs ;;
  storage|agent|mcp) node_check scripts/verify-phase12.mjs "$1" ;;
  stack)
    log "Containers"; dc ps --format 'table {{.Service}}\t{{.Status}}\t{{.Ports}}'
    log "Runtime settings"
    for s in db api mcp nginx llm; do
      docker inspect "freshbridge-$s-1" --format "$s user={{.Config.User}} restart={{.HostConfig.RestartPolicy.Name}} log={{.HostConfig.LogConfig.Type}} max={{index .HostConfig.LogConfig.Config \"max-size\"}} x{{index .HostConfig.LogConfig.Config \"max-file\"}} mem={{.HostConfig.Memory}}"
    done
    log "Application health through Nginx"; curl -s "$URL/health/ready"; echo
    log "Resource usage"; docker stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}'
    ;;
  logs)
    for s in api mcp nginx; do log "$s"; dc logs --no-log-prefix --tail 4 "$s" | cut -c1-230; done ;;
  persist)
    log "Database files are on the separate EBS volume"; findmnt "$DATA_DIR"; df -h "$DATA_DIR" | tail -1
    log "Before"; counts | tee "$STATE_DIR/records-before"; docker inspect freshbridge-db-1 --format 'db container {{slice .Id 0 12}} created {{.Created}}'
    log "Recreating every container"; dc up -d --force-recreate --wait 2>&1 | grep -E 'Recreated|Healthy' || true
    log "After"; counts | tee "$STATE_DIR/records-after"; docker inspect freshbridge-db-1 --format 'db container {{slice .Id 0 12}} created {{.Created}}'
    cmp -s "$STATE_DIR/records-before" "$STATE_DIR/records-after" && echo "PASS records are identical" || { echo "FAIL records differ"; exit 1; }
    ;;
  boot)
    log "Last boot"; uptime -s; journalctl -u freshbridge -b --no-pager -o cat | grep -E "^(Endpoint name|Ready|Finished)"
    log "EBS volume mounted before Docker"; findmnt "$DATA_DIR"
    log "Containers"; dc ps --format "table {{.Service}}\t{{.Status}}"
    log "Records (compare with the count before the stop)"; counts
    log "Public HTTPS"; echo "$URL/health/ready -> HTTP $(code "$URL/health/ready")"
    ;;
  network)
    log "Listening on the host"; ss -ltnH | awk '{print $4}' | sort -u
    log "Allowed paths"
    echo "public HTTPS -> Nginx            : HTTP $(code "$URL/health/ready")"
    echo "API container -> PostgreSQL:5432 : $(probe freshbridge-api-1 db 5432)"
    log "Blocked paths"
    echo "MCP container -> PostgreSQL:5432 : $(probe freshbridge-mcp-1 db 5432)"
    echo "MCP container -> LLM:8080        : $(probe freshbridge-mcp-1 llm 8080)"
    echo "LLM container -> internet        : $(docker exec freshbridge-llm-1 curl -s -m 4 -o /dev/null -w 'HTTP %{http_code}' https://aws.amazon.com || echo ' BLOCKED (no route)')"
    ;;
  role)
    BUCKET="$(get_env S3_BUCKET)"; export AWS_PAGER=""
    log "Identity used by the instance (no access keys stored)"; aws sts get-caller-identity --query Arn --output text
    [ ! -e /root/.aws/credentials ] && [ ! -e /home/ubuntu/.aws/credentials ] && echo "no AWS credentials file on this server"
    log "Allowed: list the project bucket"; aws s3api list-objects-v2 --bucket "$BUCKET" --max-items 3 --query 'Contents[].{Key:Key,Bytes:Size}' --output table
    log "Denied: create an IAM user"; aws iam create-user --user-name freshbridge-denied-test 2>&1 | cut -c1-260 || true
    ;;
  failure)
    log "Healthy"; echo "/health/ready -> HTTP $(code "$URL/health/ready")"; counts
    log "Failure: stopping PostgreSQL"; dc stop db 2>&1 | tail -1
    echo "/health/live  -> HTTP $(code "$URL/health/live")  (process is up)"
    echo "/health/ready -> HTTP $(code "$URL/health/ready")  (dependency is down)"
    dc ps -a db --format 'db: {{.Status}}'
    dc logs --no-log-prefix --since 30s api | grep -E 'connection lost|Unhandled' | sed -E 's|,"stack".*||' | tail -2 | cut -c1-260 || true
    log "Recovery: starting PostgreSQL"; start=$SECONDS; dc up -d --wait db 2>&1 | tail -1
    until [ "$(code "$URL/health/ready")" = 200 ]; do sleep 1; done
    echo "/health/ready -> HTTP 200 after $((SECONDS - start))s"; counts
    ;;
  *) sed -n '2,17p' "$0"; exit 2 ;;
esac
