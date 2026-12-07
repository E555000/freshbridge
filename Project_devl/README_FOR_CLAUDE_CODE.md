# FreshBridge Claude Code Implementation Pack

This pack contains:

- `FreshBridge_Implementation_Plan_Claude_Code_v1.0.md` — full execution plan, technology stack, data model, JWT design, API/MCP contracts, phases, tests, AWS deployment and submission gates.
- `CLAUDE.md` — root repository instructions for Claude Code. Copy this file to the root of the actual FreshBridge repository.
- `ADR-001-JWT-Authentication.md` — security decision record explaining the JWT choice and how it amends the prior session-only wording.

## Start

1. Copy all three files to the root of the FreshBridge Git repository (keep the long plan named `IMPLEMENTATION_PLAN.md`).
2. Open that repository in Claude Code.
3. Paste the **First prompt to Claude Code** from Section 17.1 of the implementation plan.
4. Review the Phase 0 report before allowing code changes.
5. Execute only one phase at a time, requiring tests and evidence before moving forward.

Do not put private keys, AWS credentials, LLM API keys, refresh tokens or MCP tokens in these files or in Git.
