#!/usr/bin/env bash
# Cleanup checklist for everything tagged Project=freshbridge.
#
# Usage: ./cleanup.sh             list what would be removed (default, changes nothing)
#        ./cleanup.sh --execute   remove it; asks for the project name first
# Data is permanently lost with --execute: database volume, snapshots and every S3 object version.
source "$(dirname "$0")/common.sh"
MODE="${1:-}"
[ -z "$MODE" ] || [ "$MODE" = --execute ] || die "Usage: $0 [--execute]"

ids() { aws ec2 "$1" --filters "Name=tag:Project,Values=$PROJECT" "${@:3}" --query "$2" --output text; }
INSTANCES="$(ids describe-instances 'Reservations[].Instances[].InstanceId' Name=instance-state-name,Values=pending,running,stopping,stopped)"
VOLUMES="$(ids describe-volumes 'Volumes[].VolumeId')"
SNAPSHOTS="$(aws ec2 describe-snapshots --owner-ids self --filters "Name=tag:Project,Values=$PROJECT" --query 'Snapshots[].SnapshotId' --output text)"
EIPS="$(ids describe-addresses 'Addresses[].AllocationId')"
NATS="$(aws ec2 describe-nat-gateways --filter "Name=tag:Project,Values=$PROJECT" Name=state,Values=pending,available --query 'NatGateways[].NatGatewayId' --output text)"
HAS_BUCKET=no; aws s3api head-bucket --bucket "$BUCKET" 2>/dev/null && HAS_BUCKET=yes

echo "Cleanup checklist for Project=$PROJECT in $AWS_REGION"
printf '  [chargeable] EC2 instances : %s\n' "${INSTANCES:-none}"
printf '  [chargeable] EBS volumes   : %s\n' "${VOLUMES:-none}"
printf '  [chargeable] Snapshots     : %s\n' "${SNAPSHOTS:-none}"
printf '  [chargeable] S3 bucket     : %s\n' "$([ $HAS_BUCKET = yes ] && echo "$BUCKET" || echo none)"
printf '  [chargeable] Elastic IPs   : %s (expected: none)\n' "${EIPS:-none}"
printf '  [chargeable] NAT gateways  : %s (expected: none)\n' "${NATS:-none}"
printf '  [free]       VPC           : %s\n' "$(vpc_id)"
if [ "$MODE" != --execute ]; then echo "Dry run only. Nothing was changed."; exit 0; fi

read -r -p "Type the project name to delete all of the above permanently: " answer
[ "$answer" = "$PROJECT" ] || die "Confirmation did not match; nothing was deleted"

if [ -n "$INSTANCES" ]; then aws ec2 terminate-instances --instance-ids $INSTANCES >/dev/null; aws ec2 wait instance-terminated --instance-ids $INSTANCES; fi
for v in $(ids describe-volumes 'Volumes[].VolumeId'); do aws ec2 wait volume-available --volume-ids "$v"; aws ec2 delete-volume --volume-id "$v"; done
for s in $SNAPSHOTS; do aws ec2 delete-snapshot --snapshot-id "$s"; done
if [ $HAS_BUCKET = yes ]; then
  while :; do
    batch="$(aws s3api list-object-versions --bucket "$BUCKET" --max-items 500 --output json \
      | jq -c '{Objects: [((.Versions // []) + (.DeleteMarkers // []))[] | {Key, VersionId}], Quiet: true}')"
    [ "$(jq '.Objects | length' <<<"$batch")" -gt 0 ] || break
    aws s3api delete-objects --bucket "$BUCKET" --delete "$batch" >/dev/null
  done
  aws s3api delete-bucket --bucket "$BUCKET"
fi
aws ec2 delete-key-pair --key-name "$PROJECT-key" >/dev/null || true
VPC="$(vpc_id)"
if [ -n "$VPC" ]; then
  SG="$(app_sg)"; [ -z "$SG" ] || aws ec2 delete-security-group --group-id "$SG" >/dev/null
  for s in $(public_subnet) $(private_subnet); do aws ec2 delete-subnet --subnet-id "$s"; done
  for r in $(public_rt) $(private_rt); do aws ec2 delete-route-table --route-table-id "$r"; done
  IGW="$(igw_id)"; [ -z "$IGW" ] || { aws ec2 detach-internet-gateway --internet-gateway-id "$IGW" --vpc-id "$VPC"; aws ec2 delete-internet-gateway --internet-gateway-id "$IGW"; }
  aws ec2 delete-vpc --vpc-id "$VPC"
fi
echo "Cleanup finished. Run this script again without arguments to confirm that nothing is left."
