#!/usr/bin/env bash
# Points the stack at the instance's current public IP. Runs at every boot (freshbridge.service) and every two
# minutes with --if-needed (freshbridge-endpoint.timer), because a restarted instance receives a new address.
#   1. SERVER_NAME = <public-ip-with-dashes>.sslip.io (public wildcard DNS, no registration)
#   2. start the stack with a temporary self-signed certificate if none exists for that name
#   3. obtain or renew the Let's Encrypt certificate with HTTP-01 and reload Nginx
# Usage: sudo infra/server/refresh-endpoint.sh [--config-only | --if-needed]
#   --if-needed  exits at once when the address is unchanged and the certificate is trusted and not near expiry
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
need_root
[ -f "$ENV_FILE" ] || die "Run deploy.sh first"

# One refresh at a time: the boot service and the timer must never overlap.
exec 9>"$STATE_DIR/refresh.lock"
if [ "${1:-}" = --if-needed ]; then flock -n 9 || exit 0; else flock 9; fi

IP="$(imds public-ipv4)"
[[ "$IP" =~ ^[0-9.]+$ ]] || die "No public IPv4 address"
NAME="${IP//./-}.sslip.io"
TLS="$STATE_DIR/tls"; LIVE="$STATE_DIR/letsencrypt/live/$NAME"
RETRY_AFTER="$STATE_DIR/cert-retry-after"
if [ "${1:-}" = --if-needed ]; then
  if [ "$(get_env SERVER_NAME)" = "$NAME" ]; then
    # 2419200 s = 28 days; certbot renews from 30 days. A self-signed fallback has no file under letsencrypt/live, so it is retried.
    if [ -f "$LIVE/fullchain.pem" ] && openssl x509 -in "$LIVE/fullchain.pem" -noout -checkend 2419200 >/dev/null; then exit 0; fi
    # Wait 20 minutes after a failed request, to stay inside the Let's Encrypt limits.
    [ ! -f "$RETRY_AFTER" ] || [ "$(date +%s)" -ge "$(cat "$RETRY_AFTER")" ] || exit 0
  else
    echo "Public address changed: $(get_env SERVER_NAME) -> $NAME"
  fi
fi
set_env SERVER_NAME "$NAME"
set_env APP_ORIGIN "https://$NAME"
set_env PUBLIC_BASE_URL "https://$NAME"
set_env JWT_ISSUER "https://$NAME"
set_env MCP_ALLOWED_ORIGINS "https://$NAME"

install_cert() { install -m 644 "$LIVE/fullchain.pem" "$TLS/fullchain.pem"; install -m 600 "$LIVE/privkey.pem" "$TLS/privkey.pem"; }
if [ -f "$LIVE/fullchain.pem" ]; then
  install_cert
elif ! openssl x509 -in "$TLS/fullchain.pem" -noout -checkhost "$NAME" 2>/dev/null | grep -q 'does match'; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=$NAME" -addext "subjectAltName=DNS:$NAME" \
    -keyout "$TLS/privkey.pem" -out "$TLS/fullchain.pem" 2>/dev/null
fi
echo "Endpoint name: $NAME"
[ "${1:-}" != --config-only ] || exit 0

dc up -d --wait --wait-timeout 600
# An outage at the certificate authority is not our failure: keep the temporary certificate and let the timer retry.
if ! curl -fsS -m 15 -o /dev/null https://acme-v02.api.letsencrypt.org/directory; then
  echo "Let's Encrypt is unavailable. The site runs with a temporary certificate; next try in two minutes"
  exit 0
fi
echo "$(($(date +%s) + 1200))" >"$RETRY_AFTER"
docker run --rm -v "$STATE_DIR/letsencrypt:/etc/letsencrypt" -v "$STATE_DIR/acme:/var/www/acme" certbot/certbot:latest \
  certonly --webroot -w /var/www/acme -d "$NAME" --agree-tos --register-unsafely-without-email \
  --non-interactive --keep-until-expiring
rm -f "$RETRY_AFTER"
install_cert
dc exec -T nginx nginx -s reload
echo "Ready: https://$NAME  |  MCP: https://$NAME/mcp"
