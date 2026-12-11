import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { decodeProtectedHeader, jwtVerify, SignJWT, type CryptoKey } from 'jose';
import { z } from 'zod';
import type { AuthOrgSummary, AuthUserSummary } from '@freshbridge/contracts';
import type { ApiEnv } from '../../config/env.js';
import { DomainError } from '../organizations/organizations.service.js';

export const MCP_SCOPES = [
  'listings:read',
  'matches:read',
  'capacity:read',
  'allocations:propose',
  'reservation:create',
] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export function isMcpScope(value: string): value is McpScope {
  return (MCP_SCOPES as readonly string[]).includes(value);
}

export interface McpTokenPrincipal {
  tokenId: string;
  user: AuthUserSummary;
  activeOrganization: AuthOrgSummary;
  scopes: McpScope[];
}

export function generateOpaqueMcpToken(): string {
  return `fbmcp_${crypto.randomBytes(32).toString('base64url')}`;
}

export function hashMcpToken(rawToken: string, pepper: string): string {
  return crypto.createHmac('sha256', pepper).update(rawToken).digest('hex');
}

export function generateConfirmationReference(): string {
  return `fbconfirm_${crypto.randomBytes(24).toString('base64url')}`;
}

export function hashConfirmationReference(rawReference: string, pepper: string): string {
  return crypto.createHmac('sha256', pepper).update(rawReference).digest('hex');
}

interface TokenRow {
  id: string;
  scopes: string[];
  user_id: string;
  email: string;
  full_name: string;
  user_status: 'ACTIVE' | 'DISABLED';
  is_platform_admin: boolean;
  organization_id: string;
  org_name: string;
  org_type: 'BUSINESS' | 'NGO';
  org_status: 'PENDING' | 'ACTIVE' | 'SUSPENDED';
  verification_status: 'UNVERIFIED' | 'PENDING_REVIEW' | 'VERIFIED' | 'REJECTED';
  role: 'OWNER' | 'OPERATOR' | 'VIEWER';
  expires_at: Date;
  revoked_at: Date | null;
}

function mapTokenRow(row: TokenRow): McpTokenPrincipal {
  return {
    tokenId: row.id,
    user: {
      id: row.user_id,
      email: row.email,
      fullName: row.full_name,
      isPlatformAdmin: row.is_platform_admin,
    },
    activeOrganization: {
      id: row.organization_id,
      name: row.org_name,
      orgType: row.org_type,
      status: row.org_status,
      verificationStatus: row.verification_status,
      role: row.role,
    },
    scopes: row.scopes.filter(isMcpScope),
  };
}

export async function issueMcpToken(
  pool: Pool,
  env: ApiEnv,
  input: {
    userId: string;
    organizationId: string;
    scopes: string[];
    label: string;
    ttlSeconds?: number;
  },
): Promise<{ id: string; token: string; expiresAt: string }> {
  const invalidScopes = input.scopes.filter((scope) => !isMcpScope(scope));
  if (invalidScopes.length > 0) {
    throw new DomainError(400, 'INVALID_MCP_SCOPE', `Unsupported MCP scope: ${invalidScopes.join(', ')}`);
  }

  const membership = await pool.query<{ user_id: string; organization_id: string }>(
    `SELECT m.user_id, m.organization_id
     FROM memberships m
     JOIN organizations o ON o.id = m.organization_id
     WHERE m.user_id = $1
       AND m.organization_id = $2
       AND m.status = 'ACTIVE'
       AND o.status = 'ACTIVE'
     LIMIT 1`,
    [input.userId, input.organizationId],
  );
  if (!membership.rows[0]) {
    throw new DomainError(404, 'MCP_MEMBERSHIP_NOT_FOUND', 'Active membership not found for token principal');
  }

  const rawToken = generateOpaqueMcpToken();
  const tokenHash = hashMcpToken(rawToken, env.MCP_TOKEN_HASH_PEPPER);
  const ttlSeconds = input.ttlSeconds ?? env.MCP_TOKEN_TTL_SECONDS;

  const result = await pool.query<{ id: string; expires_at: Date }>(
    `INSERT INTO mcp_access_tokens (user_id, organization_id, token_hash, label, scopes, expires_at)
     VALUES ($1, $2, $3, $4, $5, NOW() + ($6 * INTERVAL '1 second'))
     RETURNING id, expires_at`,
    [input.userId, input.organizationId, tokenHash, input.label, input.scopes, ttlSeconds],
  );
  const row = result.rows[0]!;
  return {
    id: row.id,
    token: rawToken,
    expiresAt: row.expires_at.toISOString(),
  };
}

export async function verifyMcpToken(
  pool: Pool,
  env: ApiEnv,
  rawToken: string,
): Promise<McpTokenPrincipal> {
  const tokenHash = hashMcpToken(rawToken, env.MCP_TOKEN_HASH_PEPPER);
  const result = await pool.query<TokenRow>(
    `SELECT t.id, t.scopes, t.expires_at, t.revoked_at,
            u.id AS user_id, u.email, u.full_name, u.status AS user_status, u.is_platform_admin,
            o.id AS organization_id, o.name AS org_name, o.org_type,
            o.status AS org_status, o.verification_status, m.role
     FROM mcp_access_tokens t
     JOIN users u ON u.id = t.user_id
     JOIN organizations o ON o.id = t.organization_id
     JOIN memberships m ON m.user_id = u.id AND m.organization_id = o.id
     WHERE t.token_hash = $1
       AND m.status = 'ACTIVE'
     LIMIT 1`,
    [tokenHash],
  );

  const row = result.rows[0];
  if (!row) {
    throw new DomainError(401, 'MCP_TOKEN_INVALID', 'MCP token is invalid');
  }
  if (row.revoked_at !== null) {
    throw new DomainError(401, 'MCP_TOKEN_REVOKED', 'MCP token has been revoked');
  }
  if (row.expires_at <= new Date()) {
    throw new DomainError(401, 'MCP_TOKEN_EXPIRED', 'MCP token has expired');
  }
  if (row.user_status !== 'ACTIVE' || row.org_status !== 'ACTIVE') {
    throw new DomainError(401, 'MCP_PRINCIPAL_INACTIVE', 'MCP token principal is inactive');
  }

  return mapTokenRow(row);
}


export async function revokeMcpToken(pool: Pool, tokenId: string): Promise<void> {
  const result = await pool.query(
    `UPDATE mcp_access_tokens
     SET revoked_at = COALESCE(revoked_at, NOW())
     WHERE id = $1
       AND revoked_at IS NULL`,
    [tokenId],
  );
  if ((result.rowCount ?? 0) === 0) {
    throw new DomainError(404, 'MCP_TOKEN_NOT_FOUND', 'MCP token not found or already revoked');
  }
}


export async function createConfirmationReference(
  pool: Pool,
  env: ApiEnv,
  input: {
    userId: string;
    organizationId: string;
    listingId: string;
    requestedQuantity: number;
    planId?: string;
    operation?: string;
  },
): Promise<{
  id: string;
  reference: string;
  listingId: string;
  unit: 'KG' | 'UNIT';
  requestedQuantity: number;
  planId: string | null;
  operation: string;
  expiresAt: string;
}> {
  const operation = input.operation ?? 'create_reservation_request';
  const listing = await pool.query<{ unit: 'KG' | 'UNIT' }>(
    `SELECT unit
     FROM listings
     WHERE id = $1
       AND status = 'PUBLISHED'
       AND available_quantity >= $2
       AND expires_at > NOW()
     LIMIT 1`,
    [input.listingId, input.requestedQuantity],
  );
  const listingRow = listing.rows[0];
  if (!listingRow) {
    throw new DomainError(404, 'LISTING_NOT_FOUND', 'Listing is unavailable for confirmation');
  }

  const rawReference = generateConfirmationReference();
  const referenceHash = hashConfirmationReference(rawReference, env.MCP_TOKEN_HASH_PEPPER);

  const result = await pool.query<{ id: string; expires_at: Date }>(
    `INSERT INTO confirmation_references (
       reference_hash, user_id, organization_id, plan_id, listing_id,
       proposed_quantity, unit, operation, expires_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW() + ($9 * INTERVAL '1 second'))
     RETURNING id, expires_at`,
    [
      referenceHash,
      input.userId,
      input.organizationId,
      input.planId ?? null,
      input.listingId,
      input.requestedQuantity,
      listingRow.unit,
      operation,
      env.MCP_CONFIRMATION_TTL_SECONDS,
    ],
  );
  const row = result.rows[0]!;
  return {
    id: row.id,
    reference: rawReference,
    listingId: input.listingId,
    unit: listingRow.unit,
    requestedQuantity: input.requestedQuantity,
    planId: input.planId ?? null,
    operation,
    expiresAt: row.expires_at.toISOString(),
  };
}


export async function consumeConfirmationReference(
  client: PoolClient,
  env: ApiEnv,
  input: {
    rawReference: string;
    userId: string;
    organizationId: string;
    listingId: string;
    requestedQuantity: number;
    unit: 'KG' | 'UNIT';
    expectedPlanId?: string;
    expectedOperation?: string;
  },
): Promise<void> {
  const referenceHash = hashConfirmationReference(input.rawReference, env.MCP_TOKEN_HASH_PEPPER);
  const result = await client.query<{
    id: string;
    used_at: Date | null;
    expires_at: Date;
    user_id: string;
    organization_id: string;
    listing_id: string;
    proposed_quantity: string | number;
    unit: 'KG' | 'UNIT';
    plan_id: string | null;
    operation: string;
  }>(
    `SELECT id, used_at, expires_at, user_id, organization_id, listing_id,
            proposed_quantity, unit, plan_id, operation
     FROM confirmation_references
     WHERE reference_hash = $1
     LIMIT 1`,
    [referenceHash],
  );
  const row = result.rows[0];
  if (!row) {
    throw new DomainError(404, 'CONFIRMATION_NOT_FOUND', 'Confirmation reference not found');
  }
  if (row.used_at !== null) {
    throw new DomainError(409, 'CONFIRMATION_ALREADY_USED', 'Confirmation reference has already been used');
  }
  if (row.expires_at <= new Date()) {
    throw new DomainError(409, 'CONFIRMATION_EXPIRED', 'Confirmation reference has expired');
  }
  if (
    row.user_id !== input.userId ||
    row.organization_id !== input.organizationId ||
    row.listing_id !== input.listingId ||
    Number(row.proposed_quantity) !== input.requestedQuantity ||
    row.unit !== input.unit
  ) {
    throw new DomainError(409, 'CONFIRMATION_MISMATCH', 'Confirmation reference does not match this operation');
  }
  if (input.expectedOperation && row.operation !== input.expectedOperation) {
    throw new DomainError(409, 'CONFIRMATION_OPERATION_MISMATCH', 'Confirmation reference operation mismatch');
  }
  if (input.expectedPlanId && row.plan_id !== input.expectedPlanId) {
    throw new DomainError(409, 'CONFIRMATION_PLAN_MISMATCH', 'Confirmation reference is bound to a different plan');
  }

  const consumed = await client.query(
    `UPDATE confirmation_references
     SET used_at = NOW()
     WHERE id = $1
       AND used_at IS NULL`,
    [row.id],
  );
  if ((consumed.rowCount ?? 0) === 0) {
    throw new DomainError(409, 'CONFIRMATION_ALREADY_USED', 'Confirmation reference has already been used');
  }
}


export interface AgentMcpTokenClaims {
  sub: string;
  sid: string;
  org_id: string;
  mcp_scopes: string[];
  agent_run_id?: string;
  plan_id?: string;
  jti: string;
  iat: number;
  exp: number;
  iss: string;
  aud: string | string[];
}

export async function signAgentMcpToken(
  input: {
    userId: string;
    sessionId: string;
    organizationId: string;
    scopes: string[];
    agentRunId?: string;
    planId?: string;
  },
  env: ApiEnv,
  keyRing: { currentKid: string; privateKey: CryptoKey },
): Promise<{ token: string; jti: string; expiresIn: number }> {
  const invalidScopes = input.scopes.filter((scope) => !isMcpScope(scope));
  if (invalidScopes.length > 0) {
    throw new DomainError(400, 'INVALID_MCP_SCOPE', `Unsupported MCP scope: ${invalidScopes.join(', ')}`);
  }

  const jti = crypto.randomUUID();
  const ttl = Math.min(env.JWT_AGENT_TTL_SECONDS, 600);

  const claims: Record<string, unknown> = {
    sid: input.sessionId,
    org_id: input.organizationId,
    mcp_scopes: input.scopes,
  };
  if (input.agentRunId) {
    claims['agent_run_id'] = input.agentRunId;
  }
  if (input.planId) {
    claims['plan_id'] = input.planId;
  }

  const token = await new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: keyRing.currentKid })
    .setIssuer(env.JWT_ISSUER)
    .setAudience('freshbridge-mcp')
    .setSubject(input.userId)
    .setJti(jti)
    .setIssuedAt()
    .setExpirationTime(`${ttl}s`)
    .sign(keyRing.privateKey);

  return { token, jti, expiresIn: ttl };
}

export async function verifyAgentMcpToken(
  rawToken: string,
  env: ApiEnv,
  keyRing: { publicKeysByKid: Map<string, CryptoKey> },
): Promise<AgentMcpTokenClaims> {
  const header = decodeProtectedHeader(rawToken);
  if (header.alg !== 'RS256') {
    throw new DomainError(401, 'AGENT_TOKEN_INVALID_ALG', 'Agent MCP token must use RS256');
  }
  if (header.typ && header.typ !== 'JWT') {
    throw new DomainError(401, 'AGENT_TOKEN_INVALID_TYPE', 'Agent MCP token must use typ JWT');
  }
  if (!header.kid) {
    throw new DomainError(401, 'AGENT_TOKEN_MISSING_KID', 'Agent MCP token is missing its key ID');
  }

  const publicKey = keyRing.publicKeysByKid.get(header.kid);
  if (!publicKey) {
    throw new DomainError(401, 'AGENT_TOKEN_UNKNOWN_KID', 'Agent MCP token key ID is unknown');
  }

  const { payload } = await jwtVerify(rawToken, publicKey, {
    algorithms: ['RS256'],
    issuer: env.JWT_ISSUER,
    audience: 'freshbridge-mcp',
    typ: 'JWT',
  });

  const claims = AgentMcpClaimsSchema.parse(payload);
  return claims;
}

const AgentMcpClaimsSchema = z.object({
  sub: z.string().uuid(),
  sid: z.string().uuid(),
  org_id: z.string().uuid(),
  mcp_scopes: z.array(z.string()),
  agent_run_id: z.string().uuid().optional(),
  plan_id: z.string().uuid().optional(),
  jti: z.string().uuid(),
  iat: z.number(),
  exp: z.number(),
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
});

export function looksLikeJwt(rawToken: string): boolean {
  return rawToken.split('.').length === 3;
}

export async function verifyMcpCredential(
  pool: Pool,
  env: ApiEnv,
  rawToken: string,
  keyRing: { currentKid: string; privateKey: CryptoKey; publicKeysByKid: Map<string, CryptoKey> },
): Promise<McpTokenPrincipal> {
  if (!looksLikeJwt(rawToken)) {
    return verifyMcpToken(pool, env, rawToken);
  }

  const claims = await verifyAgentMcpToken(rawToken, env, keyRing);
  const result = await pool.query<{
    user_id: string;
    email: string;
    full_name: string;
    user_status: 'ACTIVE' | 'DISABLED';
    is_platform_admin: boolean;
    organization_id: string;
    org_name: string;
    org_type: 'BUSINESS' | 'NGO';
    org_status: 'PENDING' | 'ACTIVE' | 'SUSPENDED';
    verification_status: 'UNVERIFIED' | 'PENDING_REVIEW' | 'VERIFIED' | 'REJECTED';
    role: 'OWNER' | 'OPERATOR' | 'VIEWER';
  }>(
    `SELECT u.id AS user_id, u.email, u.full_name, u.status AS user_status, u.is_platform_admin,
            o.id AS organization_id, o.name AS org_name, o.org_type,
            o.status AS org_status, o.verification_status, m.role
     FROM auth_sessions s
     JOIN users u ON u.id = s.user_id
     JOIN organizations o ON o.id = $2
     JOIN memberships m ON m.user_id = u.id AND m.organization_id = o.id
     WHERE s.id = $1
       AND s.user_id = $3
       AND s.revoked_at IS NULL
       AND s.idle_expires_at > NOW()
       AND s.absolute_expires_at > NOW()
       AND u.status = 'ACTIVE'
       AND o.status = 'ACTIVE'
       AND m.status = 'ACTIVE'
     LIMIT 1`,
    [claims.sid, claims.org_id, claims.sub],
  );

  const row = result.rows[0];
  if (!row) {
    throw new DomainError(401, 'AGENT_TOKEN_PRINCIPAL_INVALID', 'Agent MCP token principal is inactive');
  }

  return {
    tokenId: claims.jti,
    user: {
      id: row.user_id,
      email: row.email,
      fullName: row.full_name,
      isPlatformAdmin: row.is_platform_admin,
    },
    activeOrganization: {
      id: row.organization_id,
      name: row.org_name,
      orgType: row.org_type,
      status: row.org_status,
      verificationStatus: row.verification_status,
      role: row.role,
    },
    scopes: claims.mcp_scopes.filter(isMcpScope),
  };
}

