#!/usr/bin/env bash
# Creates the FreshBridge AWS environment, one step at a time. Every step is idempotent.
#
# Usage:   ./provision.sh <network|security|storage|compute|volume|summary|all>
# Inputs:  ADMIN_CIDR      authorized SSH source, for example 203.0.113.10/32 (security step)
#          SSH_PUBLIC_KEY  path to a public key file                          (compute step)
# Result:  VPC, public + private subnet, IGW, route tables, security group, private versioned
#          S3 bucket, one t3.medium with LabInstanceProfile, and a separate 10 GiB gp3 data volume.
# Not created on purpose: NAT Gateway, Elastic IP, load balancer, RDS.
source "$(dirname "$0")/common.sh"

step_network() {
  log "VPC"
  local vpc; vpc="$(vpc_id)"
  if [ -z "$vpc" ]; then
    vpc="$(aws ec2 create-vpc --cidr-block "$VPC_CIDR" --tag-specifications "$(tags vpc "$PROJECT-vpc")" --query Vpc.VpcId --output text)"
    aws ec2 wait vpc-available --vpc-ids "$vpc"
    aws ec2 modify-vpc-attribute --vpc-id "$vpc" --enable-dns-hostnames '{"Value":true}'
  fi
  echo "VPC $vpc $VPC_CIDR"

  log "Subnets (same Availability Zone)"
  local az pub priv
  az="$(aws ec2 describe-instance-type-offerings --location-type availability-zone \
        --filters "Name=instance-type,Values=$INSTANCE_TYPE" \
        --query 'sort(InstanceTypeOfferings[].Location)[0]' --output text)"
  pub="$(public_subnet)"
  [ -n "$pub" ] || pub="$(aws ec2 create-subnet --vpc-id "$vpc" --cidr-block "$PUBLIC_CIDR" --availability-zone "$az" \
        --tag-specifications "$(tags subnet "$PROJECT-public")" --query Subnet.SubnetId --output text)"
  aws ec2 modify-subnet-attribute --subnet-id "$pub" --map-public-ip-on-launch
  priv="$(private_subnet)"
  [ -n "$priv" ] || priv="$(aws ec2 create-subnet --vpc-id "$vpc" --cidr-block "$PRIVATE_CIDR" --availability-zone "$az" \
        --tag-specifications "$(tags subnet "$PROJECT-private")" --query Subnet.SubnetId --output text)"
  echo "public $pub $PUBLIC_CIDR | private $priv $PRIVATE_CIDR | $az"

  log "Internet Gateway"
  local igw; igw="$(igw_id)"
  if [ -z "$igw" ]; then
    igw="$(aws ec2 create-internet-gateway --tag-specifications "$(tags internet-gateway "$PROJECT-igw")" --query InternetGateway.InternetGatewayId --output text)"
    aws ec2 attach-internet-gateway --internet-gateway-id "$igw" --vpc-id "$vpc"
  fi
  echo "IGW $igw"

  log "Route tables"
  local prt vrt
  prt="$(public_rt)"
  if [ -z "$prt" ]; then
    prt="$(aws ec2 create-route-table --vpc-id "$vpc" --tag-specifications "$(tags route-table "$PROJECT-public-rt")" --query RouteTable.RouteTableId --output text)"
    aws ec2 create-route --route-table-id "$prt" --destination-cidr-block 0.0.0.0/0 --gateway-id "$igw" >/dev/null
    aws ec2 associate-route-table --route-table-id "$prt" --subnet-id "$pub" >/dev/null
  fi
  vrt="$(private_rt)"
  if [ -z "$vrt" ]; then
    # No default route: the private subnet has no path to the Internet Gateway.
    vrt="$(aws ec2 create-route-table --vpc-id "$vpc" --tag-specifications "$(tags route-table "$PROJECT-private-rt")" --query RouteTable.RouteTableId --output text)"
    aws ec2 associate-route-table --route-table-id "$vrt" --subnet-id "$priv" >/dev/null
  fi
  aws ec2 describe-route-tables --route-table-ids "$prt" "$vrt" \
    --query 'RouteTables[].{Name:Tags[?Key==`Name`]|[0].Value,Routes:join(`, `,Routes[].join(` -> `,[DestinationCidrBlock,GatewayId]))}' --output table
}

step_security() {
  [[ "${ADMIN_CIDR:-}" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}/32$ ]] || die "Set ADMIN_CIDR to a single authorized address, for example 203.0.113.10/32"
  local vpc sg; vpc="$(vpc_id)"; [ -n "$vpc" ] || die "Run the network step first"
  log "Security group"
  sg="$(app_sg)"
  if [ -z "$sg" ]; then
    sg="$(aws ec2 create-security-group --group-name "$PROJECT-app-sg" --vpc-id "$vpc" \
          --description "FreshBridge: public HTTPS, HTTP redirect/ACME, SSH from the team only" \
          --tag-specifications "$(tags security-group "$PROJECT-app-sg")" --query GroupId --output text)"
    aws ec2 authorize-security-group-ingress --group-id "$sg" --ip-permissions \
      'IpProtocol=tcp,FromPort=443,ToPort=443,IpRanges=[{CidrIp=0.0.0.0/0,Description="HTTPS app and MCP"}]' \
      'IpProtocol=tcp,FromPort=80,ToPort=80,IpRanges=[{CidrIp=0.0.0.0/0,Description="Redirect to HTTPS and ACME HTTP-01"}]' >/dev/null
  fi
  # Replace any previous SSH source, so a changed team address never leaves a stale rule behind.
  local old; old="$(aws ec2 describe-security-group-rules --filters "Name=group-id,Values=$sg" \
        --query 'SecurityGroupRules[?IsEgress==`false` && FromPort==`22`].SecurityGroupRuleId' --output text)"
  [ -z "$old" ] || aws ec2 revoke-security-group-ingress --group-id "$sg" --security-group-rule-ids $old >/dev/null
  aws ec2 authorize-security-group-ingress --group-id "$sg" --ip-permissions \
    "IpProtocol=tcp,FromPort=22,ToPort=22,IpRanges=[{CidrIp=$ADMIN_CIDR,Description=\"Authorized team address\"}]" >/dev/null
  echo "Security group $sg (no rule for 5432, 3000, 4000 or 8080)"
  aws ec2 describe-security-group-rules --filters "Name=group-id,Values=$sg" \
    --query 'SecurityGroupRules[?IsEgress==`false`].{Port:FromPort,Source:CidrIpv4,Why:Description}' --output table
}

step_storage() {
  log "Private S3 bucket"
  if ! aws s3api head-bucket --bucket "$BUCKET" 2>/dev/null; then
    if [ "$AWS_REGION" = us-east-1 ]; then
      aws s3api create-bucket --bucket "$BUCKET" >/dev/null
    else
      aws s3api create-bucket --bucket "$BUCKET" --create-bucket-configuration "LocationConstraint=$AWS_REGION" >/dev/null
    fi
  fi
  aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
    BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
  aws s3api put-bucket-versioning --bucket "$BUCKET" --versioning-configuration Status=Enabled
  aws s3api put-bucket-encryption --bucket "$BUCKET" --server-side-encryption-configuration \
    '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
  aws s3api put-bucket-tagging --bucket "$BUCKET" --tagging "TagSet=[{Key=Project,Value=$PROJECT}]"
  echo "Bucket $BUCKET"
  aws s3api get-public-access-block --bucket "$BUCKET" --output table
  echo "Versioning: $(aws s3api get-bucket-versioning --bucket "$BUCKET" --query Status --output text)"
}

step_compute() {
  [ -r "${SSH_PUBLIC_KEY:-}" ] || die "Set SSH_PUBLIC_KEY to a readable public key file"
  local sub sg ami id; sub="$(public_subnet)"; sg="$(app_sg)"
  [ -n "$sub" ] && [ -n "$sg" ] || die "Run the network and security steps first"
  if ! aws ec2 describe-key-pairs --key-names "$PROJECT-key" >/dev/null 2>&1; then
    aws ec2 import-key-pair --key-name "$PROJECT-key" --public-key-material "fileb://$SSH_PUBLIC_KEY" \
      --tag-specifications "$(tags key-pair "$PROJECT-key")" >/dev/null
  fi
  ami="$(aws ssm get-parameter --name /aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id --query Parameter.Value --output text)"
  id="$(instance_id)"
  log "EC2 instance"
  if [ -z "$id" ]; then
    # IMDSv2 is mandatory. Hop limit 2 lets the API container reach the instance role credentials.
    # unlimited keeps the CPU model usable after the credits run out; surplus use costs $0.05 per vCPU-hour.
    id="$(aws ec2 run-instances --image-id "$ami" --instance-type "$INSTANCE_TYPE" --key-name "$PROJECT-key" \
          --subnet-id "$sub" --security-group-ids "$sg" --associate-public-ip-address \
          --iam-instance-profile "Name=$INSTANCE_PROFILE" \
          --credit-specification CpuCredits=unlimited \
          --metadata-options HttpTokens=required,HttpPutResponseHopLimit=2,HttpEndpoint=enabled \
          --block-device-mappings "DeviceName=/dev/sda1,Ebs={VolumeSize=$ROOT_GB,VolumeType=gp3,Encrypted=true,DeleteOnTermination=true}" \
          --tag-specifications "$(tags instance "$PROJECT-app")" "$(tags volume "$PROJECT-root")" \
          --query 'Instances[0].InstanceId' --output text)"
  fi
  aws ec2 wait instance-running --instance-ids "$id"
  aws ec2 describe-instances --instance-ids "$id" --query 'Reservations[0].Instances[0].{Id:InstanceId,AMI:ImageId,Type:InstanceType,AZ:Placement.AvailabilityZone,PublicIp:PublicIpAddress,PrivateIp:PrivateIpAddress,State:State.Name,Profile:IamInstanceProfile.Arn}' --output table
}

step_volume() {
  local id az vol state; id="$(instance_id)"; [ -n "$id" ] || die "Run the compute step first"
  az="$(aws ec2 describe-instances --instance-ids "$id" --query 'Reservations[0].Instances[0].Placement.AvailabilityZone' --output text)"
  log "Separate EBS data volume in $az"
  vol="$(data_volume)"
  if [ -z "$vol" ]; then
    vol="$(aws ec2 create-volume --availability-zone "$az" --size "$DATA_GB" --volume-type gp3 --encrypted \
          --tag-specifications "$(tags volume "$PROJECT-data")" --query VolumeId --output text)"
    aws ec2 wait volume-available --volume-ids "$vol"
  fi
  state="$(aws ec2 describe-volumes --volume-ids "$vol" --query 'Volumes[0].State' --output text)"
  if [ "$state" = available ]; then
    aws ec2 attach-volume --volume-id "$vol" --instance-id "$id" --device "$DATA_DEVICE" >/dev/null
    aws ec2 wait volume-in-use --volume-ids "$vol"
  fi
  aws ec2 describe-volumes --filters "Name=attachment.instance-id,Values=$id" \
    --query 'Volumes[].{Name:Tags[?Key==`Name`]|[0].Value,Id:VolumeId,GiB:Size,Type:VolumeType,AZ:AvailabilityZone,Device:Attachments[0].Device,State:State}' --output table
}

step_summary() {
  local id; id="$(instance_id)"
  echo "REGION=$AWS_REGION"
  echo "VPC=$(vpc_id) PUBLIC_SUBNET=$(public_subnet) PRIVATE_SUBNET=$(private_subnet) IGW=$(igw_id)"
  echo "SECURITY_GROUP=$(app_sg) INSTANCE=$id DATA_VOLUME=$(data_volume)"
  echo "BUCKET=$BUCKET"
  [ -z "$id" ] || echo "PUBLIC_IP=$(aws ec2 describe-instances --instance-ids "$id" --query 'Reservations[0].Instances[0].PublicIpAddress' --output text)"
}

case "${1:-}" in
  network|security|storage|compute|volume|summary) "step_$1" ;;
  all) step_network; step_security; step_storage; step_compute; step_volume; step_summary ;;
  *) die "Usage: $0 <network|security|storage|compute|volume|summary|all>" ;;
esac
