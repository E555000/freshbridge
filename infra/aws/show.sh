#!/usr/bin/env bash
# Short read-only views for the discussion. Each view prints the real AWS CLI command, then its result.
# Usage: ./show.sh <whoami|ec2|credits|vpc|subnets|routes|igw|firewall|volumes|snapshots|bucket|versions|role|cpu|extras|ports>
source "$(dirname "$0")/common.sh"
run() {
  local out='$' arg
  for arg in "$@"; do case "$arg" in *[!A-Za-z0-9_./:=,@-]*) out+=" '$arg'" ;; *) out+=" $arg" ;; esac; done
  printf '\n%s\n' "$out"; "$@"
}
T="Name=tag:Project,Values=$PROJECT"
case "${1:-}" in
  whoami)    run aws sts get-caller-identity --output table ;;
  ec2)       run aws ec2 describe-instances --filters "$T" --output table --query 'Reservations[].Instances[].{Id:InstanceId,Type:InstanceType,State:State.Name,Zone:Placement.AvailabilityZone,PublicIp:PublicIpAddress,Image:ImageId,Role:IamInstanceProfile.Arn,IMDS:MetadataOptions.HttpTokens}' ;;
  credits)   run aws ec2 describe-instance-credit-specifications --instance-ids "$(instance_id)" --output table ;;
  vpc)       run aws ec2 describe-vpcs --filters "$T" --output table --query 'Vpcs[].{Id:VpcId,Cidr:CidrBlock,State:State}' ;;
  subnets)   run aws ec2 describe-subnets --filters "$T" --output table --query 'Subnets[].{Name:Tags[?Key==`Name`]|[0].Value,Id:SubnetId,Cidr:CidrBlock,Zone:AvailabilityZone}' ;;
  routes)    run aws ec2 describe-route-tables --filters "$T" --output table --query 'RouteTables[].{Name:Tags[?Key==`Name`]|[0].Value,Routes:Routes[].{To:DestinationCidrBlock,Via:GatewayId}}' ;;
  igw)       run aws ec2 describe-internet-gateways --filters "$T" --output table --query 'InternetGateways[].{Id:InternetGatewayId,Vpc:Attachments[0].VpcId,State:Attachments[0].State}' ;;
  firewall)  run aws ec2 describe-security-group-rules --filters "Name=group-id,Values=$(app_sg)" --output table --query 'SecurityGroupRules[?IsEgress==`false`].{Port:FromPort,Source:CidrIpv4,Why:Description}' ;;
  volumes)   run aws ec2 describe-volumes --filters "$T" --output table --query 'Volumes[].{Name:Tags[?Key==`Name`]|[0].Value,Id:VolumeId,GiB:Size,Type:VolumeType,State:State,Encrypted:Encrypted,Device:Attachments[0].Device}' ;;
  snapshots) run aws ec2 describe-snapshots --owner-ids self --filters "$T" --output table --query 'Snapshots[].{Id:SnapshotId,OfVolume:VolumeId,State:State,Progress:Progress,Started:StartTime}' ;;
  bucket)    run aws s3api get-public-access-block --bucket "$BUCKET" --output table
             run aws s3api get-bucket-versioning --bucket "$BUCKET" --output table
             run aws s3api get-bucket-encryption --bucket "$BUCKET" --output table --query 'ServerSideEncryptionConfiguration.Rules[].ApplyServerSideEncryptionByDefault' ;;
  versions)  run aws s3api list-object-versions --bucket "$BUCKET" --prefix freshbridge/ --output table --query 'Versions[].{File:Key,Version:VersionId,Latest:IsLatest,Bytes:Size}' ;;
  role)      run aws iam list-attached-role-policies --role-name LabRole --output table --query 'AttachedPolicies[].PolicyName' ;;
  cpu)       run aws cloudwatch get-metric-statistics --namespace AWS/EC2 --metric-name CPUUtilization --dimensions "Name=InstanceId,Value=$(instance_id)" \
               --start-time "$(date -u -d '-1 hour' +%FT%TZ)" --end-time "$(date -u +%FT%TZ)" --period 300 --statistics Average Maximum \
               --output table --query 'sort_by(Datapoints,&Timestamp)[].{Time:Timestamp,Average:Average,Maximum:Maximum}' ;;
  extras)    run aws ec2 describe-nat-gateways --filter Name=state,Values=pending,available --query 'length(NatGateways)'
             run aws ec2 describe-addresses --query 'length(Addresses)' ;;
  ports)     ip="$(aws ec2 describe-instances --instance-ids "$(instance_id)" --query 'Reservations[0].Instances[0].PublicIpAddress' --output text)"
             echo "From CloudShell, outside the VPC, to $ip"
             for p in 443 80 22 5432 3000 4000; do
               if timeout 4 bash -c "</dev/tcp/$ip/$p" 2>/dev/null; then echo "port $p : OPEN"; else echo "port $p : BLOCKED"; fi
             done ;;
  *) sed -n '2,3p' "$0"; exit 2 ;;
esac
