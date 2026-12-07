# ADR-001 — JWT-based API Authentication

- **Status:** Accepted — team instruction, 7 December 2026
- **Date:** 30 November 2026
- **Decision owner:** Identity & Storage Lead, with Architect review
- **Supersedes:** Session-only browser authentication wording in FreshBridge Baseline v2.0

## Context

The team requested JWT-based authentication. JWT is not an encryption algorithm. A signed JWT (JWS) provides integrity/authenticity for claims, but its payload is readable. JWE is a separate encryption format. FreshBridge needs secure browser/API authentication, revocation, user/org binding, and a clear way for an in-app Agent to call the MCP endpoint with delegated authority.

## Decision

1. Use RS256-signed JWS access JWTs for API authentication.
2. Access JWT lifetime is at most 10 minutes.
3. Keep access JWT in SPA memory only.
4. Use high-entropy opaque refresh tokens in a Secure, HttpOnly, SameSite=Lax `__Host-fb.refresh` cookie.
5. Store only refresh-token hashes in PostgreSQL; rotate on every refresh; detect reuse and revoke the token family.
6. Keep an `auth_sessions` row for idle/absolute expiry, revocation and user/device session control. Validate session and current organization membership server-side; do not rely solely on token claims.
7. Use a separate audience `freshbridge-mcp` for short-lived in-app Agent delegation JWTs. Mint write scope only after explicit user confirmation and bind it to a one-time confirmation reference.
8. External Claude/Codex use opaque user/org/scoped MCP Bearer tokens stored as hashes for immediate revocation. MCP clients need Bearer authentication, not necessarily JWT format.
9. Use TLS for traffic encryption and storage-layer encryption for data at rest. Argon2id hashes passwords.

## JWT claim profile

Required: `iss`, `aud`, `sub`, `iat`, `exp`, `jti`, `sid`, `org_id`, `authz_ver`.

Do not include password, email, phone, address, pickup instructions, document contents, or secrets. Role and resource authorization are checked against current database state.

## Security controls

- Fixed algorithm allowlist (`RS256` only); reject `none` and algorithm confusion.
- Validate issuer, audience, expiry, not-before if present, key ID, token type, subject and session.
- RSA private signing key is API-only; MCP receives public verification key only.
- Key rotation uses `kid` and an overlap window long enough for previous short-lived tokens to expire.
- Refresh token rotation is single-use. Reuse revokes the family and session.
- Refresh/logout endpoints validate request Origin and CSRF token.
- Access tokens never enter browser persistent storage, URLs or logs.
- On account disablement or membership/permission change, revoke sessions or increment authorization version.
- No sensitive payload is entrusted to JWT confidentiality.

## Consequences

- Access JWTs reduce repeated credential exchange, but server-side session/membership validation is intentionally retained for revocation and current authorization.
- Refresh token rotation requires `auth_sessions` and `refresh_tokens` tables plus concurrency-safe rotation transactions.
- The browser needs a refresh bootstrap after reload because the access token is held only in memory.
- This design is more explicit than a simple long-lived JWT in localStorage and supports a short-lived Agent delegation path.

## Acceptance tests

Valid signature; tampered signature; expired token; wrong issuer/audience; `alg=none`; unknown `kid`; revoked session; inactive user; removed membership; refresh rotation; refresh reuse detection; CSRF/Origin failure; no persistent browser storage; no sensitive claims; one-time Agent write scope and confirmation reference.

## References

- OWASP JSON Web Token Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/JSON_Web_Token_Cheat_Sheet.html
- `jose`: https://www.npmjs.com/package/jose
