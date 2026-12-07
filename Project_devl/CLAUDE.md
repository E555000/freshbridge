# CLAUDE.md — FreshBridge Repository Instructions

Read `IMPLEMENTATION_PLAN.md` completely before coding. The plan is the implementation source of truth, together with the approved FreshBridge Baseline and CSE363 briefs.

## Project guardrails

- Build a TypeScript monorepo: React SPA, Express modular-monolith API, separate MCP protocol adapter, PostgreSQL, Nginx, Docker Compose.
- Preserve the FreshBridge Business-to-Verified-NGO scope and two core workflows.
- Core course scope R1–R8 and optional bonus scope must not be silently removed.
- The API/domain service layer owns all business rules and PostgreSQL access. MCP must call the API/domain service layer and must never connect directly to PostgreSQL.
- Use explicit SQL with `pg` and `node-pg-migrate`. No ORM and no runtime schema synchronization.
- Preserve organization isolation, audit-in-same-transaction, quantity/unit constraints, atomic reservation holds, idempotency and no automatic release of disputed remainder.
- The donor alone may approve/reject a reservation. No MCP tool or Agent action may perform donor approval.

## JWT and security — mandatory

- JWT is **not encryption**. Use signed JWS tokens with RS256 for authentication/integrity. Do not claim the JWT payload is confidential.
- Browser/API access uses a 10-minute RS256 access JWT plus rotating opaque refresh tokens. Refresh tokens are hashed in PostgreSQL and sent only in a Secure, HttpOnly, SameSite=Lax `__Host-fb.refresh` cookie.
- Keep access JWT in memory only. Never put it in localStorage, sessionStorage, URLs, logs or screenshots.
- JWT claims are minimal: `iss`, `aud`, `sub`, `iat`, `exp`, `jti`, `sid`, `org_id`, `authz_ver`. Never place password, PII, address, pickup instructions or secret data in claims.
- Verify fixed algorithm, issuer, audience, expiry, key ID and server-side session/membership status. Never trust a role/org argument supplied by a model or browser.
- Use `jose`; Argon2id for password hashes. Do not encrypt passwords.
- External Claude/Codex MCP tokens are high-entropy opaque Bearer tokens; store only HMAC-SHA-256 hashes and support revocation. The in-app Agent uses a short-lived MCP-audience JWT. Only mint write scope after explicit human confirmation and pair it with a one-time server-validated confirmation reference.
- Never commit `.env`, keys, JWT private key, LLM keys, MCP tokens, AWS credentials, presigned URLs or real personal data.

## Architecture and cloud constraints

- Nginx is the only public ingress. Publish only 80/443; PostgreSQL, API and MCP ports stay internal.
- PostgreSQL is on an EBS-backed path. For PostgreSQL 18 use the `/var/lib/postgresql` mount and `PGDATA=/var/lib/postgresql/18/docker`; verify the official image tag/digest and permissions before deployment.
- S3 stays private with Block Public Access, Versioning and SSE-S3.
- Use EC2 instance profile/LabRole; never embed AWS keys. Do not claim custom IAM permissions if Learner Lab blocks them.
- Public MCP requires trusted DNS/TLS on standard HTTPS/443. A self-signed or localhost endpoint does not prove Claude interoperability.
- Nginx `/mcp` must disable response buffering and use suitable streaming timeouts.
- Do not create paid services, NAT Gateway, RDS, Elastic IP, or mutate/delete AWS resources without explicit human approval.

## Workflow rules for Claude Code

1. Inspect repo, branch, uncommitted changes and tests before editing.
2. Follow phases in `IMPLEMENTATION_PLAN.md`; one phase at a time.
3. Do not rewrite large parts of the codebase without proposing a small reviewed plan.
4. Add tests for every business rule, permission boundary and error condition.
5. Run `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, and relevant Compose tests before claiming completion.
6. Do not execute destructive SQL on deployed data. Migrations must be reviewed and tested on a dedicated database.
7. Do not run AWS create/delete/terminate/snapshot/bucket mutation commands without approval of the exact command and cost/risk.
8. Never fabricate success, AWS IDs, test output, measurements, pricing or external-client interoperability.
9. After each task report files changed, migrations, commands, tests, outcomes, security impact and evidence paths.
10. Update `docs/IMPLEMENTATION_STATUS.md` with `NOT_STARTED`, `IN_PROGRESS`, `BLOCKED`, or `PASS`. `PASS` requires passing tests and attached evidence.
11. If any requirement conflicts with the course guide, flag it. Do not silently choose the easier option.

## First action

Read `IMPLEMENTATION_PLAN.md`, inspect the existing repository without editing, and provide a Phase 0 gap report. Wait for human review before Phase 1.
