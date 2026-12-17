# Research and design decisions

Evidence labels: **measured** = observed by the team's own scripts, **documented** = stated by the cited source, **estimated** = calculated, **opinion** = judgement.

## Decision 1 — Where should listing media be stored: EBS or S3?

| Field | Record |
|---|---|
| Alternatives | (a) Files on the EBS data volume next to PostgreSQL. (b) Objects in a private S3 bucket. |
| Criteria | Version history, controlled sharing, durability, dependence on one instance, effort |
| Sources | [Amazon EBS volumes](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-volumes.html), [S3 data durability](https://docs.aws.amazon.com/AmazonS3/latest/userguide/DataDurability.html), [S3 presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html) |
| Evidence | Documented: an EBS volume must be in the same Availability Zone as its instance, and AWS recommends EBS for data that changes often, such as database storage. Documented: S3 Standard stores objects across at least three Availability Zones and is designed for eleven nines of durability. Measured (T4): replacing one file kept two S3 versions, a presigned URL returned the older one, and the same URL without its signature returned HTTP 403. |
| Choice | **S3 for media, EBS for PostgreSQL.** Media is written once, read by people in other organizations and needs history. Database files change constantly and need a block device. |
| Limitations | The API passes uploads through its own process, which limits file size to 5 MB. Larger files would need direct presigned uploads. |

## Decision 2 — Single-stage or multi-stage API image?

| Field | Record |
|---|---|
| Alternatives | B0: single-stage image. B1: multi-stage. B2: multi-stage with dependency cache mounts. |
| Criteria | Image size, cold and warm build time, tools left in the runtime image |
| Sources | [Docker multi-stage builds](https://docs.docker.com/build/building/multi-stage/), [Docker build best practices](https://docs.docker.com/build/building/best-practices/) |
| Evidence | Measured on linux/amd64, commit `43e56e8`: B0 454.87 MiB and 20.32 s cold; B1 285.74 MiB and 13.13 s; B2 285.64 MiB and 14.44 s. Raw data: [`phase-11-docker-experiment`](../evidence/phase-11-docker-experiment/README.md). |
| Choice | **Multi-stage (B2 layout).** The image is 37% smaller and the compiler stays out of the runtime image. All variants run as uid 1000. |
| Limitations | One run per variant, so small time differences are not meaningful. Cache mounts did not help the warm build here (0.77 s against 0.41 s). |

## Decision 3 — Where does the database run: public-subnet host or private-subnet host?

| Field | Record |
|---|---|
| Alternatives | (a) PostgreSQL container on the single EC2 host in the public subnet, with no published port. (b) A second EC2 instance in the private subnet. (c) Managed RDS. |
| Criteria | Attack surface, cost, ability to pull images without NAT, effort to recover |
| Sources | [Internet gateways and public subnets](https://docs.aws.amazon.com/vpc/latest/userguide/VPC_Internet_Gateway.html), [Amazon VPC pricing](https://aws.amazon.com/vpc/pricing/) |
| Evidence | Documented: a subnet without a route to an Internet Gateway is private, so a host there cannot pull images without NAT or another path. Documented: AWS's pricing example charges $0.045 per NAT Gateway hour. Estimated: about $33 for 730 hours, more than the instance itself ($30.51). Measured (T6): ports 5432, 3000 and 4000 were blocked from outside, and a container outside the database network could not connect to PostgreSQL. |
| Choice | **(a) One host, with the database isolated twice:** no published port, and an internal Compose network. The private subnet exists and is documented for a later internal tier. |
| Limitations | One host is one failure domain, and a compromise of the host exposes the database. With a budget for a second instance we would choose (b). |

## Decision 4 — Which model runs the in-app Agent?

| Field | Record |
|---|---|
| Alternatives | (a) Hosted LLM API. (b) Qwen2.5-1.5B on the instance. (c) Qwen3-1.7B on the instance. |
| Criteria | Cost, data leaving the server, correct tool use, response time |
| Sources | [Burstable instance credits](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/burstable-credits-baseline-concepts.html), [T3 instances](https://aws.amazon.com/ec2/instance-types/t3/) |
| Evidence | Measured: Qwen2.5-1.5B invented listing IDs and stopped after one tool call. Qwen3-1.7B completed the four-tool chain for all three test prompts. Measured on EC2: the first run reached the 4-minute timeout while the CPU credit balance was 0.1. Documented: a `t3.medium` earns 24 credits per hour and falls to 20% per vCPU when they run out. Measured on EC2: with 11 credits a full run took about 5 minutes, and 226 s once the prompt cache was warm. |
| Choice | **(c).** It is free, needs no API key, and no data leaves the server. |
| Limitations | A run takes minutes, not seconds, and depends on CPU credits. For real users a hosted model is the better choice; the provider interface already supports any OpenAI-compatible endpoint. |
