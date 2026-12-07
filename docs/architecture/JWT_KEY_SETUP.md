# JWT Key Generation & Local Secret Setup

FreshBridge uses **RS256** (RSA-SHA256) signed JWS access tokens (`jose`).
- Only `apps/api` receives the RSA private key for signing.
- `apps/mcp` receives only the RSA public key for verifying short-lived `freshbridge-mcp` Agent tokens.
- Never commit `secrets/`, `*.pem`, or `.env` to Git.

## Local Development Key Generation

Run from the repository root (already gitignored under `secrets/`):

```bash
mkdir -p secrets
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out secrets/jwt-private.pem
openssl pkey -in secrets/jwt-private.pem -pubout -out secrets/jwt-public.pem
chmod 600 secrets/jwt-private.pem
chmod 644 secrets/jwt-public.pem
```

If OpenSSL is not installed on Windows, Node.js `crypto.generateKeyPairSync('rsa', { modulusLength: 3072 })` can also generate the same PKCS#8 private key and SPKI public key into `secrets/jwt-private.pem` and `secrets/jwt-public.pem`.

## Key Rotation Procedure
1. Generate a new key pair with a new `JWT_KEY_ID` (e.g., `key-2026-02`).
2. Configure `JWT_PREVIOUS_PUBLIC_KEY_PATH` / `JWT_PREVIOUS_KEY_ID` so the API and MCP accept tokens signed with either the current or previous `kid`.
3. Switch `JWT_PRIVATE_KEY_PATH` and `JWT_KEY_ID` to the new key.
4. After the maximum access/Agent TTL (10 minutes) has elapsed, remove the previous public key.
