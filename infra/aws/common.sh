#!/usr/bin/env bash
# Shared settings and helpers for the FreshBridge AWS CLI scripts.
# Credentials come from the caller's environment (CloudShell or the instance role). Nothing is embedded here.
set -euo pipefail

export AWS_REGION="${AWS_REGION:-us-east-1}"
export AWS_DEFAULT_REGION="$AWS_REGION"
export AWS_PAGER=""

PROJECT="${PROJECT:-freshbridge}"
VPC_CIDR="10.20.0.0/16"
PUBLIC_CIDR="10.20.1.0/24"
PRIVATE_CIDR="10.20.2.0/24"
INSTANCE_TYPE="${INSTANCE_TYPE:-t3.medium}"
ROOT_GB=20
DATA_GB=10
DATA_DEVICE="/dev/sdf"
INSTANCE_PROFILE="${INSTANCE_PROFILE:-LabInstanceProfile}"

log() { printf '\n== %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

command -v aws >/dev/null || die "AWS CLI is not installed"
case "$AWS_REGION" in
  us-east-1|us-west-2) ;;
  *) die "Region $AWS_REGION is not permitted in the Learner Lab (use us-east-1 or us-west-2)" ;;
esac
ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)" || die "No valid AWS credentials"
BUCKET="${BUCKET:-${PROJECT}-media-${ACCOUNT_ID}-${AWS_REGION}}"

tags() { # tags <resource-type> <name>
  printf 'ResourceType=%s,Tags=[{Key=Name,Value=%s},{Key=Project,Value=%s}]' "$1" "$2" "$PROJECT"
}

# Every lookup is by Project/Name tag, so each step can be re-run safely.
none_to_empty() { sed 's/^None$//'; }
by_name() { # by_name <describe-command> <jmespath-id> <name>
  aws ec2 "$1" --filters "Name=tag:Project,Values=$PROJECT" "Name=tag:Name,Values=$3" \
    --query "$2" --output text | none_to_empty
}
vpc_id()        { by_name describe-vpcs            'Vpcs[0].VpcId'                       "$PROJECT-vpc"; }
igw_id()        { by_name describe-internet-gateways 'InternetGateways[0].InternetGatewayId' "$PROJECT-igw"; }
public_subnet() { by_name describe-subnets         'Subnets[0].SubnetId'                 "$PROJECT-public"; }
private_subnet(){ by_name describe-subnets         'Subnets[0].SubnetId'                 "$PROJECT-private"; }
public_rt()     { by_name describe-route-tables    'RouteTables[0].RouteTableId'         "$PROJECT-public-rt"; }
private_rt()    { by_name describe-route-tables    'RouteTables[0].RouteTableId'         "$PROJECT-private-rt"; }
app_sg()        { by_name describe-security-groups 'SecurityGroups[0].GroupId'           "$PROJECT-app-sg"; }
instance_id() {
  aws ec2 describe-instances \
    --filters "Name=tag:Project,Values=$PROJECT" "Name=tag:Name,Values=$PROJECT-app" \
              "Name=instance-state-name,Values=pending,running,stopping,stopped" \
    --query 'Reservations[0].Instances[0].InstanceId' --output text | none_to_empty
}
volume_by_name() {
  aws ec2 describe-volumes \
    --filters "Name=tag:Project,Values=$PROJECT" "Name=tag:Name,Values=$1" \
              "Name=status,Values=creating,available,in-use" \
    --query 'Volumes[0].VolumeId' --output text | none_to_empty
}
data_volume() { volume_by_name "$PROJECT-data"; }
