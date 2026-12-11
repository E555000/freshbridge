@echo off
setlocal
cd /d "%~dp0.."
docker compose -p freshbridge_phase11 --env-file infra/test-config.env -f infra/compose.yaml build mcp --no-cache --progress=plain
