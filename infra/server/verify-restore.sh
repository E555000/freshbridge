#!/usr/bin/env bash
# Proves that a restored EBS snapshot is usable: mounts the NEW volume, starts a throwaway PostgreSQL on it
# and compares its records with the live database.
# Usage: sudo infra/server/verify-restore.sh <restored-volume-id>
source "$(dirname "$0")/common.sh"
need_root
VOLUME_ID="${1:-}"; [[ "$VOLUME_ID" =~ ^vol-[0-9a-f]+$ ]] || die "Usage: $0 <restored-volume-id>"
DEVICE="/dev/disk/by-id/nvme-Amazon_Elastic_Block_Store_${VOLUME_ID/-/}"
[ -e "$DEVICE" ] || die "Volume $VOLUME_ID is not attached"
[ "$(readlink -f "$DEVICE")" != "$(findmnt -no SOURCE "$DATA_DIR")" ] || die "Refusing to use the live data volume"
MNT=/mnt/freshbridge-restore
cleanup() { docker rm -f fb-restore-check >/dev/null 2>&1 || true; mountpoint -q "$MNT" && umount "$MNT" || true; }
trap cleanup EXIT
mkdir -p "$MNT"; mount "$DEVICE" "$MNT"
findmnt "$MNT"
docker run -d --name fb-restore-check --network none -e PGDATA=/var/lib/postgresql/18/docker \
  -v "$MNT/postgres:/var/lib/postgresql" postgres:18-alpine >/dev/null
for _ in $(seq 1 60); do docker exec fb-restore-check pg_isready -q -U freshbridge && break; sleep 2; done
SQL="SELECT 'users='||(SELECT count(*) FROM users)||' listings='||(SELECT count(*) FROM listings)||' reservations='||(SELECT count(*) FROM reservations)||' latest_listing='||coalesce((SELECT title FROM listings ORDER BY created_at DESC LIMIT 1),'-')"
echo "live     : $(dc exec -T db psql -U freshbridge -d freshbridge -Atc "$SQL")"
echo "restored : $(docker exec fb-restore-check psql -U freshbridge -d freshbridge -Atc "$SQL")"
