#!/usr/bin/env bash
# R7 reusable operations report. Read-only: EC2, EBS, snapshots, CloudWatch and S3.
#
# Usage:    ./ops-report.sh [s3-prefix]      (default prefix: freshbridge/)
# Expected: instance state and status checks, attached volumes, snapshots, recent CPU, object versions.
# Failure:  missing credentials or a disallowed region stops the script before any call is made;
#           a blocked optional call is printed as BLOCKED and the report continues.
source "$(dirname "$0")/common.sh"
PREFIX="${1:-freshbridge/}"
[[ "$PREFIX" =~ ^[A-Za-z0-9/_.-]+$ ]] || die "Invalid S3 prefix"
try() { "$@" || echo "BLOCKED or unavailable: ${*:1:3}"; }

ID="$(instance_id)"; [ -n "$ID" ] || die "No $PROJECT instance found in $AWS_REGION"
echo "FreshBridge operations report $(date -u +%FT%TZ) region=$AWS_REGION"

log "1. EC2 instance and status checks"
try aws ec2 describe-instances --instance-ids "$ID" --query 'Reservations[].Instances[].{Id:InstanceId,Type:InstanceType,AZ:Placement.AvailabilityZone,State:State.Name,PublicIp:PublicIpAddress,Launched:LaunchTime}' --output table
try aws ec2 describe-instance-status --instance-ids "$ID" --query 'InstanceStatuses[].{System:SystemStatus.Status,Instance:InstanceStatus.Status,AttachedEbs:AttachedEbsStatus.Status}' --output table

log "2. EBS volumes"
try aws ec2 describe-volumes --filters "Name=tag:Project,Values=$PROJECT" --query 'Volumes[].{Name:Tags[?Key==`Name`]|[0].Value,Id:VolumeId,GiB:Size,Type:VolumeType,State:State,Encrypted:Encrypted}' --output table

log "3. EBS snapshots"
try aws ec2 describe-snapshots --owner-ids self --filters "Name=tag:Project,Values=$PROJECT" --query 'Snapshots[].{Id:SnapshotId,Volume:VolumeId,State:State,Progress:Progress,Started:StartTime}' --output table

log "4. CloudWatch CPU, last hour"
try aws cloudwatch get-metric-statistics --namespace AWS/EC2 --metric-name CPUUtilization --dimensions "Name=InstanceId,Value=$ID" \
  --start-time "$(date -u -d '-1 hour' +%FT%TZ)" --end-time "$(date -u +%FT%TZ)" --period 600 --statistics Average Maximum \
  --query 'sort_by(Datapoints,&Timestamp)[].{Time:Timestamp,Avg:Average,Max:Maximum}' --output table

log "5. S3 protection and object versions"
try aws s3api get-public-access-block --bucket "$BUCKET" --output table
try aws s3api list-object-versions --bucket "$BUCKET" --prefix "$PREFIX" --max-items 20 --query 'Versions[].{Key:Key,Version:VersionId,Latest:IsLatest,Bytes:Size,Modified:LastModified}' --output table
