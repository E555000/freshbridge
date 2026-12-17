# Cost estimate and cleanup checklist

Region: `us-east-1`. Linux On-Demand prices checked on 17 December 2026. These are list-price equivalents; the Learner Lab charges its own credit.

| Resource | Price | 730 hours | Lab use, 80 EC2 hours |
|---|---|---:|---:|
| EC2 `t3.medium` | [$0.0418 per hour](https://aws.amazon.com/ec2/instance-types/t3/) | $30.51 | $3.34 |
| Public IPv4 | [$0.005 per hour](https://aws.amazon.com/vpc/pricing/) | $3.65 | $0.40 |
| EBS gp3, 20 + 10 GiB | [$0.08 per GB-month](https://aws.amazon.com/ebs/pricing/) | $2.40 | $2.40 |
| EBS snapshot, about 0.3 GB | [$0.05 per GB-month](https://aws.amazon.com/ebs/pricing/) | $0.02 | $0.02 |
| S3 Standard, 5 GB assumed | about $0.023 per GB-month (from the proposal, not rechecked) | $0.12 | $0.12 |
| **Total** | | **$36.70** | **$6.28** |

One 4-hour session costs about $0.20. The lab dashboard showed **$50** of credit, not $100, and $0 used during the first hour; the dashboard can lag behind real use.

**Charges that are easy to miss**

- EBS volumes and snapshots are billed while the instance is stopped.
- Old S3 object versions are billed until they are deleted.
- A public IPv4 address is billed even when idle. No Elastic IP is used.
- The instance uses T3 Unlimited mode, which adds [$0.05 per vCPU-hour](https://aws.amazon.com/ec2/instance-types/t3/) after the credits run out. At full load that is at most about $0.08 per hour (2 vCPUs minus the 20% baseline of each). It is $0 when idle.
- A NAT Gateway would cost about $33 for 730 hours. None was created.

**Cleanup checklist** (`infra/aws/cleanup.sh`; the dry run was executed on 17 December 2026, the delete step was not, because the server must stay up for the demonstration)

- [x] Temporary restore volume deleted after T5
- [x] Dry run lists only the expected resources: 1 instance, 2 volumes, 1 snapshot, 1 bucket, 0 Elastic IPs, 0 NAT Gateways
- [ ] After grading: `./cleanup.sh --execute`
- [ ] Run the dry run again and confirm every line says `none`
- [ ] Revoke MCP tokens and remove the Claude and Codex connectors
