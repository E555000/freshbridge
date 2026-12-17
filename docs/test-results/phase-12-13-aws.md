# Phases 12–13 — AWS test record (T1–T8 and bonus)

- **Date:** 17 December 2026, 18:38–20:08 UTC
- **Target:** EC2 `i-0f1ba970d739b5542`, `us-east-1a`. Address `54-198-108-139.sslip.io` until the stop/start test at 19:12 UTC, then `18-209-99-226.sslip.io`, and `98-85-221-154.sslip.io` after a second one at 20:28 UTC
- **Source:** commit `81c98f3` plus the uncommitted Phase 12–13 changes
- **Method:** `sudo infra/server/evidence.sh <mode>` on the instance, `infra/aws/*.sh` from CloudShell. Screenshot numbers refer to the appendix of the project report.

| ID | Goal | Steps | Expected | Actual | Result | Screenshots |
|---|---|---|---|---|---|---|
| T1 | Reach the app and finish a workflow | `evidence.sh workflow` over public HTTPS | Every step passes | 40/40: login, listing, match, reservation, donor approval, handover, receipt, logout | PASS | 12, 13, 42 |
| T2 | Containers cooperate | `evidence.sh stack`, `logs` | 5 healthy services, API reaches the database | All healthy; `/health/ready` reports `database: up`; only 80 and 443 published | PASS | 11, 18 |
| T3 | Data survives | `evidence.sh persist`, then EC2 stop/start and `evidence.sh boot` | Same record counts | 5 users, 13 listings, 2 reservations, 65 audit events before and after both. Stack and a new certificate came back without manual steps 57 s after boot | PASS | 23, 39, 41 |
| T4 | Versioning and protected sharing | `evidence.sh storage` | Older version readable only with a signature | 2 versions; presigned URL returned the older one; unsigned request 403; no login 401 | PASS | 14, 33, 34 |
| T5 | Backup and restore | `backup-restore.sh snapshot`, `restore`, `verify-restore.sh`, `detach` | Restored records equal live records | Users, listings, reservations and latest listing match; temporary volume deleted | PASS | 22, 24, 25, 27, 38 |
| T6 | Network boundaries and IAM | `evidence.sh network`, `role`, port check from CloudShell | Allowed paths work, others are blocked | Allowed: 443, API to database. Blocked from outside: 22, 5432, 3000, 4000. Blocked inside: MCP to database, MCP to LLM, LLM to internet. LabRole: S3 list allowed, `iam:CreateUser` AccessDenied | PASS | 16, 17, 19 |
| T7 | Repeatable AWS CLI operations | `ops-report.sh`, `cleanup.sh` | EC2, EBS, CloudWatch and S3 data | Report complete; cleanup dry run listed only project resources | PASS | 36, 37, 38 |
| T8 | Failure and recovery | `evidence.sh failure` stops PostgreSQL | API stays up, readiness fails, service recovers | **First run failed:** the API process crashed (502). After the fix: live 200, ready 503, recovered 11 s after the restart command with all records | PASS after fix | 20, 21 |
| B1 | MCP authentication and tools | `evidence.sh mcp` | 401 without a valid token, 5 tools | 401 for missing and invalid token, 5 typed tools, out-of-scope call refused, invalid input rejected | PASS | 15 |
| B2 | In-app Agent on EC2 | `evidence.sh agent` | At least two chained calls, write only after confirmation | Third run: 4 chained calls in 226 s, stopped at `AWAITING_CONFIRMATION`, request created after confirmation, donor sees it. Run 1 timed out (defect 8); run 2 finished on the server but the test client gave up (defect 9) | PASS | 47, 48, 50 |
| B3 | Codex as an external client | `codex mcp add` with a bearer-token environment variable, then one `codex exec` request in a read-only sandbox | Tools listed and used | Codex CLI 0.178.0-alpha.5 listed 5 tools, called `get_recipient_capacity`, `search_listings` and `propose_split_plan`, and split 20 KG over 3 listings. No reservation was created | PASS | 53 |
| B4 | Claude custom connector | Added by the owner with API key sign-in; tools called from a Claude session | Claude lists and calls the tools | Called `search_listings`, `get_recipient_capacity` and `propose_split_plan`; 20 KG split over 3 listings. No reservation was created | PASS | 54 |

**Address watcher.** `freshbridge-endpoint.timer` runs every two minutes. Test 1: a wrong `SERVER_NAME` was written on purpose and was repaired in about two minutes. Test 2: a real stop/start changed the IP, and the server took the new name by itself (screenshot 52). All tests were then repeated on the new address with `sudo fb t1` to `t8`, `mcp` and `agent`, and passed.

## Defects found and fixed during this work

| # | Symptom | Cause | Fix |
|---|---|---|---|
| 1 | Agent run returned HTTP 500 on real PostgreSQL | One SQL parameter was used with two types in the trace update. Unit tests use a fake pool, so Phase 10 tests passed | Explicit casts in `agent.service.ts` |
| 2 | Real model could not chain tools | The provider sent tool names only, without schemas or earlier results | Native tool calling in `openai-compatible.provider.ts` |
| 3 | Agent stopped on the first tool error | `isError` results ended the run | The error is recorded and returned to the model within the step limit |
| 4 | Plan ignored the chosen listing and repeated the full quantity for each one | `propose_split_plan` did not allocate | `split-plan.ts`: one unit and category, never above request, stock or capacity; 3 tests |
| 5 | Unknown filter IDs returned an empty list, so the model kept guessing | No validation | `400 UNKNOWN_FILTER_ID` |
| 6 | API crashed when PostgreSQL stopped (T8) | No `error` listener on the connection pool | Listener in `pool.ts`; 1 test |
| 7 | Long Agent request returned 504 on the local stack | Nginx default 60 s timeout on `/api/` | 600 s in both Nginx files |
| 8 | First Agent run on EC2 timed out after 4 minutes | CPU credits were at 0.1 after the image build, so the instance ran at 20% | Waited for credits. The owner later approved unlimited mode |
| 9 | Second Agent run failed in the test script after 5 minutes | Node.js `fetch` stops waiting for response headers after 300 s; the run itself completed | The script uses the plain HTTPS client |
| 10 | No certificate for 8 minutes after the second stop/start | Let's Encrypt returned 503 to the server and to another network until 20:35 UTC | `refresh-endpoint.sh` keeps a temporary certificate and a timer retries every two minutes |
| 11 | `search_listings` returned every listing whatever `pageSize` was | The value was validated but never applied; found while testing the Claude connector | Paging in `mcp.routes.ts`, `total` in the response, and a live check in `verify-phase12.mjs mcp` |
