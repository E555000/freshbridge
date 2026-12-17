#!/usr/bin/env bash
# One-time host preparation for Ubuntu 24.04 on EC2: packages, swap, EBS data volume, LLM model.
# Usage: sudo infra/server/bootstrap.sh <data-volume-id>      for example vol-0123456789abcdef0
# Safe to re-run. The data volume is formatted only when it holds no filesystem at all.
source "$(dirname "$0")/common.sh"
need_root
VOLUME_ID="${1:-}"
[[ "$VOLUME_ID" =~ ^vol-[0-9a-f]+$ ]] || die "Usage: $0 <data-volume-id>"

MODEL_FILE=Qwen3-1.7B-Q8_0.gguf
MODEL_URL="https://huggingface.co/Qwen/Qwen3-1.7B-GGUF/resolve/main/$MODEL_FILE"
MODEL_SHA256=061b54daade076b5d3362dac252678d17da8c68f07560be70818cace6590cb1a

log "Packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q docker.io docker-buildx docker-compose-v2 jq unzip >/dev/null
command -v aws >/dev/null || snap install aws-cli --classic
usermod -aG docker ubuntu
docker --version; docker compose version

log "Swap (2 GiB, only for image builds)"
if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile; chmod 600 /swapfile; mkswap /swapfile >/dev/null
  echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi
swapon --show | grep -q /swapfile || swapon /swapfile
swapon --show

log "EBS data volume"
DEVICE="/dev/disk/by-id/nvme-Amazon_Elastic_Block_Store_${VOLUME_ID/-/}"
for _ in $(seq 1 30); do [ -e "$DEVICE" ] && break; sleep 2; done
[ -e "$DEVICE" ] || die "Volume $VOLUME_ID is not attached"
if [ -z "$(blkid -o value -s TYPE "$DEVICE" || true)" ]; then
  [ -z "$(lsblk -nro FSTYPE "$DEVICE" | tr -d '[:space:]')" ] || die "$DEVICE already has partitions; refusing to format"
  mkfs.ext4 -q -L freshbridge "$DEVICE"
fi
UUID="$(blkid -o value -s UUID "$DEVICE")"
mkdir -p "$DATA_DIR"
grep -q "UUID=$UUID" /etc/fstab || echo "UUID=$UUID $DATA_DIR ext4 defaults,nofail 0 2" >>/etc/fstab
systemctl daemon-reload
mountpoint -q "$DATA_DIR" || mount "$DATA_DIR"
mkdir -p "$DATA_DIR/postgres"
grep "$DATA_DIR" /etc/fstab
findmnt "$DATA_DIR"; df -h "$DATA_DIR"

log "Docker must not start before the EBS volume is mounted"
mkdir -p /etc/systemd/system/docker.service.d
printf '[Unit]\nRequiresMountsFor=%s\n' "$DATA_DIR" >/etc/systemd/system/docker.service.d/freshbridge-data.conf
systemctl daemon-reload
systemctl enable --now docker >/dev/null

log "Local LLM model for the in-app Agent"
mkdir -p "$STATE_DIR/models"
if ! echo "$MODEL_SHA256  $STATE_DIR/models/$MODEL_FILE" | sha256sum -c --status 2>/dev/null; then
  curl -fL --retry 3 -sS -o "$STATE_DIR/models/$MODEL_FILE" "$MODEL_URL"
  echo "$MODEL_SHA256  $STATE_DIR/models/$MODEL_FILE" | sha256sum -c
fi
echo "Bootstrap complete"
