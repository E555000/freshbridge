# Phase 11 — Running the B0/B1/B2 Docker Experiment on a Linux VPS

The measured experiment (cold/warm build durations, image sizes, UID/GID,
health) must run on a Linux host. On Windows Docker Desktop, `npm ci` inside
the build stalls, which makes the measurements unusable.

## 1. Prepare the VPS (Ubuntu 22.04/24.04)

The experiment runner (`scripts/measure-docker.mjs`) is a Node.js script, so
the VPS needs both Docker Engine and Node.js 20+.

```bash
# Node.js 22 LTS
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node --version

# Docker Engine from the official repository
sudo apt-get update
sudo apt-get install -y ca-certificates curl git
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin
sudo usermod -aG docker "$USER"
newgrp docker   # or log out and back in
docker version
```

## 2. Get the project

```bash
git clone https://github.com/Mustafa700aa/freshbridge.git
cd freshbridge
```

## 3. Run the experiment

```bash
npm run docker:experiment
```

This builds all three API image variants:

| Variant | Description | Dockerfile |
|---|---|---|
| B0 | Single-stage baseline | `infra/docker/experiments/api-b0-single-stage.Dockerfile` |
| B1 | Multi-stage build | `infra/docker/experiments/api-b1-multistage.Dockerfile` |
| B2 | Multi-stage + dependency cache mounts | `infra/docker/experiments/api-b2-multistage-cache.Dockerfile` |

For each variant it measures:

- cold build duration (`docker build --no-cache`)
- warm build duration (layer cache reuse)
- image size (bytes/MiB)
- configured user and runtime UID/GID (non-root check)
- container health via the built-in `/health/live` health check

The standalone health smoke test runs with `-e NODE_ENV=test`, because the
image sets `NODE_ENV=production`, which requires JWT key files that a
standalone container does not mount. `/health/live` itself does not touch the
database or JWT keys, so the smoke test is still a valid liveness check.

## 4. Collect the evidence

Results are written to `docs/evidence/phase-11-docker-experiment/`:

- `summary.json` — machine-readable results and metadata (commit, architecture,
  Docker/Buildx versions, lockfile SHA-256)
- `README.md` — results table (durations, sizes, UID:GID, health)
- `B{0,1,2}-{cold,warm}-build.log` — raw build outputs

Copy the folder back to the workstation and commit it:

```bash
# on the workstation
scp -r user@vps:~/freshbridge/docs/evidence/phase-11-docker-experiment \
    Cloud_Project/docs/evidence/
git add docs/evidence/phase-11-docker-experiment
git commit -m "Record Phase 11 measured Docker experiment results"
git push
```

## 5. Acceptance criteria

Phase 11 flips to PASS when `summary.json` contains, for every variant:

- cold and warm build durations
- image size
- runtime UID/GID (must be non-root: `1000:1000`)
- health status `healthy`
