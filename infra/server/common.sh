#!/usr/bin/env bash
# Shared settings for scripts that run on the EC2 instance.
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STATE_DIR=/opt/freshbridge            # root disk: configuration, TLS files and the LLM model
DATA_DIR=/srv/freshbridge             # separate EBS volume: PostgreSQL data
ENV_FILE="$STATE_DIR/app.env"
log() { printf '\n== %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
need_root() { [ "$(id -u)" = 0 ] || die "Run with sudo"; }
dc() { docker compose -p freshbridge -f "$REPO_DIR/infra/compose.yaml" -f "$REPO_DIR/infra/compose.aws.yaml" --env-file "$ENV_FILE" "$@"; }
imds() {
  local token
  token="$(curl -fsS -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60')"
  curl -fsS -H "X-aws-ec2-metadata-token: $token" "http://169.254.169.254/latest/meta-data/$1"
}
set_env() { # set_env KEY VALUE
  if grep -q "^$1=" "$ENV_FILE"; then sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"; else printf '%s=%s\n' "$1" "$2" >>"$ENV_FILE"; fi
}
get_env() { sed -n "s|^$1=||p" "$ENV_FILE" | tail -1; }
