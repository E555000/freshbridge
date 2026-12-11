# Phase 11 — Docker measured experiment

**Commit:** `43e56e837edb30ff0211681acdb7f8b4de4e423d`  
**Architecture:** `linux/amd64`  
**Docker version:** `29.10.2`  
**Buildx version:** `github.com/docker/buildx v0.39.1 334b63fe2bb0f0e89a8fd067704a0d113f57ec25`  
**Lockfile SHA-256:** `ef54c17d93d9859a48aab6f4bd63b753420f44289d6b39dcacc16c626683bedb`  
**Cache protocol:** BuildKit default cache; cold builds use `--no-cache`.

| Variant | Description | Dockerfile | Cold build | Warm build | Image size | UID:GID | Health |
|---|---|---|---:|---:|---:|---|---|
| B0 | Single-stage API image baseline | infra/docker/experiments/api-b0-single-stage.Dockerfile | 20.32s | 0.39s | 454.87 MiB | 1000:1000 | healthy |
| B1 | Multi-stage API build | infra/docker/experiments/api-b1-multistage.Dockerfile | 13.13s | 0.41s | 285.74 MiB | 1000:1000 | healthy |
| B2 | Multi-stage + dependency cache/layer optimization | infra/docker/experiments/api-b2-multistage-cache.Dockerfile | 14.44s | 0.77s | 285.64 MiB | 1000:1000 | healthy |

## Raw outputs

**Note:** the raw `*.log` files are empty (0 bytes). BuildKit emits build
progress on stderr, while the runner captured stdout only. Every measured
value is fully recorded in `summary.json` and the table above, so this does
not affect the validity of the experiment.

- `B0-cold-build.log`
- `B0-warm-build.log`
- `B1-cold-build.log`
- `B1-warm-build.log`
- `B2-cold-build.log`
- `B2-warm-build.log`
- `summary.json`
