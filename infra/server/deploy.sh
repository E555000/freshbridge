#!/usr/bin/env bash
# Builds and starts FreshBridge on the instance.
# Usage: sudo S3_BUCKET=<bucket> infra/server/deploy.sh
# First run generates all secrets on the server (root-only file); they are never printed or committed.
source "$(dirname "$0")/common.sh"
need_root
mountpoint -q "$DATA_DIR" || die "$DATA_DIR is not mounted; run bootstrap.sh first"
mkdir -p "$STATE_DIR"/{secrets,tls,acme,letsencrypt}

if [ ! -f "$ENV_FILE" ]; then
  [ -n "${S3_BUCKET:-}" ] || die "Set S3_BUCKET on the first deployment"
  log "Generating server-side configuration"
  umask 077
  cat >"$ENV_FILE" <<VARS
NODE_ENV=production
COOKIE_SECURE=true
POSTGRES_USER=freshbridge
POSTGRES_DB=freshbridge
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_KEY_ID=key-aws-01
JWT_PRIVATE_KEY_PATH=/run/secrets/jwt-private.pem
JWT_PUBLIC_KEY_PATH=/run/secrets/jwt-public.pem
JWT_KEYS_DIR=$STATE_DIR/secrets
JWT_AGENT_TTL_SECONDS=600
MCP_TOKEN_HASH_PEPPER=$(openssl rand -hex 32)
AWS_REGION=$(imds placement/region)
S3_BUCKET=$S3_BUCKET
S3_OBJECT_PREFIX=freshbridge/
S3_STORAGE_MODE=aws
S3_FORCE_PATH_STYLE=false
LLM_PROVIDER=openai-compatible
LLM_MODEL=qwen3-1.7b
LLM_BASE_URL=http://llm:8080/v1
LLM_API_KEY=$(openssl rand -hex 24)
LLM_TIMEOUT_MS=240000
AGENT_MAX_STEPS=6
DATA_DIR=$DATA_DIR
MODEL_DIR=$STATE_DIR/models
TLS_DIR=$STATE_DIR/tls
ACME_DIR=$STATE_DIR/acme
DEMO_PASSWORD=$(openssl rand -hex 10)
VARS
  umask 022
fi
if [ ! -f "$STATE_DIR/secrets/jwt-private.pem" ]; then
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out "$STATE_DIR/secrets/jwt-private.pem" 2>/dev/null
  openssl pkey -in "$STATE_DIR/secrets/jwt-private.pem" -pubout -out "$STATE_DIR/secrets/jwt-public.pem"
fi
# The API runs as uid 1000 inside the container.
chown 1000:1000 "$STATE_DIR"/secrets/*.pem; chmod 400 "$STATE_DIR"/secrets/*.pem

"$(dirname "$0")/refresh-endpoint.sh" --config-only

log "Building images"
dc build
log "Starting PostgreSQL on the EBS volume"
dc up -d --wait db
psql_db() { dc exec -T db psql -v ON_ERROR_STOP=1 -q -U freshbridge -d freshbridge "$@"; }
if [ -z "$(psql_db -Atc "SELECT to_regclass('public.users')")" ]; then
  log "Applying migrations and synthetic seed data"
  for f in 001_initial_schema 002_audit_append_only 003_agent_run_state; do psql_db <"$REPO_DIR/db/migrations/$f.sql"; done
  psql_db <"$REPO_DIR/db/seeds/seed.sql"
  SEED_PASSWORDS=1
fi

log "Starting the full stack"
"$(dirname "$0")/refresh-endpoint.sh"

if [ -n "${SEED_PASSWORDS:-}" ]; then
  log "Replacing the public demo password from the repository with a server-only one"
  hash="$(get_env DEMO_PASSWORD | dc exec -T api node -e '
    let p=""; process.stdin.on("data",d=>p+=d).on("end",async()=>{const a=(await import("argon2")).default;
    process.stdout.write(await a.hash(p.trim(),{type:a.argon2id,memoryCost:19456,timeCost:2,parallelism:1}))})')"
  [[ "$hash" == \$argon2id\$* ]] || die "Password hashing failed"
  printf "UPDATE users SET password_hash = '%s' WHERE email LIKE '%%.example';\n" "$hash" | psql_db
fi

install -m 644 /dev/stdin /etc/systemd/system/freshbridge.service <<UNIT
[Unit]
Description=FreshBridge stack and public endpoint refresh
Requires=docker.service
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$REPO_DIR/infra/server/refresh-endpoint.sh
TimeoutStartSec=900

[Install]
WantedBy=multi-user.target
UNIT
install -m 644 /dev/stdin /etc/systemd/system/freshbridge-endpoint.service <<UNIT
[Unit]
Description=Use the new public IP and certificate when they change
After=freshbridge.service

[Service]
Type=oneshot
ExecStart=$REPO_DIR/infra/server/refresh-endpoint.sh --if-needed
TimeoutStartSec=900
UNIT
install -m 644 /dev/stdin /etc/systemd/system/freshbridge-endpoint.timer <<UNIT
[Unit]
Description=Check the public IP every two minutes

[Timer]
OnBootSec=2min
OnUnitInactiveSec=2min

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable freshbridge >/dev/null 2>&1
systemctl enable --now freshbridge-endpoint.timer >/dev/null 2>&1
ln -sf "$REPO_DIR/infra/server/fb.sh" /usr/local/bin/fb
dc ps
