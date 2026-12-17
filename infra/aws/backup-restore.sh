#!/usr/bin/env bash
# EBS backup and restore validation.
#
# Usage: ./backup-restore.sh snapshot               create a snapshot of the data volume and wait for it
#        ./backup-restore.sh restore <snapshot-id>  restore to a NEW temporary volume attached as /dev/sdg
#        ./backup-restore.sh detach                 detach and delete the temporary restore volume only
# The original data volume is never modified or deleted by this script.
source "$(dirname "$0")/common.sh"
RESTORE_NAME="$PROJECT-restore-test"

case "${1:-}" in
  snapshot)
    vol="$(data_volume)"; [ -n "$vol" ] || die "Data volume not found"
    snap="$(aws ec2 create-snapshot --volume-id "$vol" --description "$PROJECT data volume backup" \
            --tag-specifications "$(tags snapshot "$PROJECT-data-backup")" --query SnapshotId --output text)"
    echo "Creating $snap from $vol"
    aws ec2 wait snapshot-completed --snapshot-ids "$snap"
    aws ec2 describe-snapshots --snapshot-ids "$snap" --query 'Snapshots[].{Id:SnapshotId,Volume:VolumeId,State:State,Progress:Progress,Started:StartTime,GiB:VolumeSize}' --output table
    ;;
  restore)
    snap="${2:-}"; [[ "$snap" =~ ^snap-[0-9a-f]+$ ]] || die "Usage: $0 restore <snapshot-id>"
    [ -z "$(volume_by_name "$RESTORE_NAME")" ] || die "A restore volume already exists; run '$0 detach' first"
    id="$(instance_id)"; [ -n "$id" ] || die "Instance not found"
    az="$(aws ec2 describe-instances --instance-ids "$id" --query 'Reservations[0].Instances[0].Placement.AvailabilityZone' --output text)"
    vol="$(aws ec2 create-volume --availability-zone "$az" --snapshot-id "$snap" --volume-type gp3 \
           --tag-specifications "$(tags volume "$RESTORE_NAME")" --query VolumeId --output text)"
    aws ec2 wait volume-available --volume-ids "$vol"
    aws ec2 attach-volume --volume-id "$vol" --instance-id "$id" --device /dev/sdg >/dev/null
    aws ec2 wait volume-in-use --volume-ids "$vol"
    aws ec2 describe-volumes --volume-ids "$vol" --query 'Volumes[].{Id:VolumeId,FromSnapshot:SnapshotId,State:State,Device:Attachments[0].Device,AZ:AvailabilityZone}' --output table
    echo "Now on the server run: sudo fb t5 $vol"
    ;;
  detach)
    vol="$(volume_by_name "$RESTORE_NAME")"; [ -n "$vol" ] || { echo "No restore volume to remove"; exit 0; }
    if [ "$(aws ec2 describe-volumes --volume-ids "$vol" --query 'Volumes[0].State' --output text)" = in-use ]; then
      aws ec2 detach-volume --volume-id "$vol" >/dev/null
      aws ec2 wait volume-available --volume-ids "$vol"
    fi
    aws ec2 delete-volume --volume-id "$vol"
    echo "Deleted temporary restore volume $vol"
    ;;
  *) die "Usage: $0 <snapshot|restore <snapshot-id>|detach>" ;;
esac
