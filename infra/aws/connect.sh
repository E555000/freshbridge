#!/usr/bin/env bash
# Opens a shell on the server from CloudShell through Session Manager. No SSH port or key is needed.
# Usage: ./connect.sh        then for example: sudo fb ps        leave with: exit
source "$(dirname "$0")/common.sh"
ID="$(instance_id)"; [ -n "$ID" ] || die "No $PROJECT instance found in $AWS_REGION"
exec aws ssm start-session --target "$ID"
