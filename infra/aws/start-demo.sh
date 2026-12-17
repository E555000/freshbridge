#!/usr/bin/env bash
# Starts the server for a demo session and prints its new address. Run it in CloudShell after "Start Lab".
#
# Usage:    ./start-demo.sh                 start if stopped, wait until the site is ready, print the links
#           ./start-demo.sh <your-ip>/32    the same, and allow SSH from this address only
# Expected: the server updates its own domain, certificate and settings; nothing is edited by hand.
# Failure:  prints what to check when the site is not ready after 10 minutes.
source "$(dirname "$0")/common.sh"
ID="$(instance_id)"; [ -n "$ID" ] || die "No $PROJECT instance found in $AWS_REGION"
show() { aws ec2 describe-instances --instance-ids "$ID" --query "Reservations[0].Instances[0].$1" --output text; }

state="$(show State.Name)"; echo "Server $ID is $state"
if [ "$state" = stopping ]; then aws ec2 wait instance-stopped --instance-ids "$ID"; state=stopped; fi
if [ "$state" = stopped ]; then aws ec2 start-instances --instance-ids "$ID" >/dev/null; fi
aws ec2 wait instance-running --instance-ids "$ID"
if [ -n "${1:-}" ]; then ADMIN_CIDR="$1" "$(dirname "$0")/provision.sh" security; fi

IP="$(show PublicIpAddress)"; NAME="${IP//./-}.sslip.io"
echo "Public IP: $IP"
printf 'Waiting for https://%s ' "$NAME"; warned=
for i in $(seq 1 120); do
  # curl verifies the certificate, so success means both the site and the new certificate are ready.
  if curl -fsS -m 5 "https://$NAME/health/ready" >/dev/null 2>&1; then
    printf '\n\nREADY\n  Website : https://%s\n  MCP URL : https://%s/mcp   (update Claude and Codex with this address)\n' "$NAME" "$NAME"
    exit 0
  fi
  if [ -z "$warned" ] && curl -kfsS -m 5 "https://$NAME/health/ready" >/dev/null 2>&1; then
    printf '\nThe site is up, waiting for its certificate '; warned=1
  fi
  printf '.'; sleep 5
done
printf '\n'; die "Not ready yet. On the server run: sudo journalctl -u freshbridge -u freshbridge-endpoint -b | tail -30"
