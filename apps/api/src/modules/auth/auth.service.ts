import crypto from 'node:crypto';
import argon2 from 'argon2';
import type { Pool, PoolClient } from 'pg';
import type { AuthOrgSummary, AuthUserSummary } from '@freshbridge/contracts';
import type { ApiEnv } from '../../config/env.js';
import { signApiAccessToken, type JwtConfig } from '../../infrastructure/jwt/tokens.js';
import { recordAuditEvent } from '../audit/audit.service.js';

export const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456, // 19 MiB
  timeCost: 2,
  parallelism: 1,
} as const;

export class AuthError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  return argon2.verify(hash, password);
}

export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

// Constant synthetic Argon2id hash used to equalize login timing when the email is unknown.
const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$JsywjSJ2S4V6Hp6Df75ngw$tguEy9gIBC/s3ePdYzThstyDMF5St4gXEodn62IwWQo';

export function hashOpaqueToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  full_name: string;
  status: 'ACTIVE' | 'DISABLED';
  is_platform_admin: boolean;
  authz_version: number;
}

interface OrgMembershipRow {
  org_id: string;
  org_name: string;
  org_type: 'BUSINESS' | 'NGO';
  org_status: 'PENDING' | 'ACTIVE' | 'SUSPENDED';
  verification_status: 'UNVERIFIED' | 'PENDING_REVIEW' | 'VERIFIED' | 'REJECTED';
  role: 'OWNER' | 'OPERATOR' | 'VIEWER';
}

export interface AuthServiceDeps {
  pool: Pool;
  env: ApiEnv;
  jwtConfig: JwtConfig;
}

export interface LoginResult {
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
  expiresIn: number;
  user: AuthUserSummary;
  activeOrganization: AuthOrgSummary | null;
}

async function fetchActiveMembership(
  client: PoolClient,
  userId: string,
  preferredOrgId?: string | null,
): Promise<AuthOrgSummary | null> {
  const params: unknown[] = [userId];
  let orgClause = '';
  if (preferredOrgId) {
    params.push(preferredOrgId);
    orgClause = 'AND o.id = $2';
  }

  const res = await client.query<OrgMembershipRow>(
    `SELECT o.id AS org_id, o.name AS org_name, o.org_type, o.status AS org_status,
            o.verification_status, m.role
     FROM memberships m
     JOIN organizations o ON o.id = m.organization_id
     WHERE m.user_id = $1
       AND m.status = 'ACTIVE'
       AND o.status = 'ACTIVE'
       ${orgClause}
     ORDER BY m.created_at ASC
     LIMIT 1`,
    params,
  );

  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.org_id,
    name: row.org_name,
    orgType: row.org_type,
    status: row.org_status,
    verificationStatus: row.verification_status,
    role: row.role,
  };
}

export function createAuthService({ pool, env, jwtConfig }: AuthServiceDeps) {
  return {
    async login(input: {
      email: string;
      password: string;
      userAgent?: string;
    }): Promise<LoginResult> {
      const client = await pool.connect();
      try {
        const userRes = await client.query<UserRow>(
          `SELECT id, email, password_hash, full_name, status, is_platform_admin, authz_version
           FROM users
           WHERE LOWER(email) = LOWER($1)
           LIMIT 1`,
          [input.email],
        );

        const userRow = userRes.rows[0];
        if (!userRow) {
          // Perform an Argon2id verification against a constant synthetic hash to avoid
          // a timing difference between unknown-email and wrong-password failures.
          await verifyPassword(DUMMY_PASSWORD_HASH, input.password);
          throw new AuthError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
        }

        const validPassword = await verifyPassword(userRow.password_hash, input.password);
        if (!validPassword || userRow.status !== 'ACTIVE') {
          throw new AuthError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
        }

        const activeOrg = await fetchActiveMembership(client, userRow.id);

        await client.query('BEGIN');

        const uaHash = input.userAgent
          ? crypto.createHash('sha256').update(input.userAgent).digest('hex')
          : null;

        const sessionRes = await client.query<{ id: string }>(
          `INSERT INTO auth_sessions (
             user_id, active_organization_id, idle_expires_at, absolute_expires_at,
             authz_version_at_issue, user_agent_hash
           )
           VALUES (
             $1, $2,
             NOW() + ($3 * INTERVAL '1 second'),
             NOW() + ($4 * INTERVAL '1 second'),
             $5, $6
           )
           RETURNING id`,
          [
            userRow.id,
            activeOrg?.id ?? null,
            env.REFRESH_TOKEN_IDLE_TTL_SECONDS,
            env.REFRESH_TOKEN_ABSOLUTE_TTL_SECONDS,
            userRow.authz_version,
            uaHash,
          ],
        );
        const sessionId = sessionRes.rows[0]!.id;

        const rawRefresh = generateOpaqueToken();
        const refreshHash = hashOpaqueToken(rawRefresh);
        const familyId = crypto.randomUUID();

        await client.query(
          `INSERT INTO refresh_tokens (session_id, family_id, token_hash, expires_at)
           VALUES ($1, $2, $3, NOW() + ($4 * INTERVAL '1 second'))`,
          [sessionId, familyId, refreshHash, env.REFRESH_TOKEN_ABSOLUTE_TTL_SECONDS],
        );

        await recordAuditEvent(client, {
          entityType: 'auth_session',
          entityId: sessionId,
          organizationId: activeOrg?.id ?? null,
          actorUserId: userRow.id,
          eventType: 'AUTH_LOGIN',
          payload: { hasActiveOrg: Boolean(activeOrg) },
        });

        await client.query('COMMIT');

        const { token: accessToken, expiresIn } = await signApiAccessToken(
          {
            sub: userRow.id,
            sid: sessionId,
            orgId: activeOrg?.id ?? null,
            authzVer: userRow.authz_version,
          },
          jwtConfig,
        );

        return {
          accessToken,
          refreshToken: rawRefresh,
          csrfToken: generateOpaqueToken(),
          expiresIn,
          user: {
            id: userRow.id,
            email: userRow.email,
            fullName: userRow.full_name,
            isPlatformAdmin: userRow.is_platform_admin,
          },
          activeOrganization: activeOrg,
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async refresh(input: { rawRefreshToken: string }): Promise<LoginResult> {
      const tokenHash = hashOpaqueToken(input.rawRefreshToken);
      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        const tokenRes = await client.query<{
          id: string;
          session_id: string;
          family_id: string;
          expires_at: Date;
          consumed_at: Date | null;
          revoked_at: Date | null;
          user_id: string;
          active_organization_id: string | null;
          idle_expires_at: Date;
          absolute_expires_at: Date;
          session_revoked_at: Date | null;
          email: string;
          full_name: string;
          user_status: 'ACTIVE' | 'DISABLED';
          is_platform_admin: boolean;
          authz_version: number;
        }>(
          `SELECT rt.id, rt.session_id, rt.family_id, rt.expires_at, rt.consumed_at, rt.revoked_at,
                  s.user_id, s.active_organization_id, s.idle_expires_at, s.absolute_expires_at,
                  s.revoked_at AS session_revoked_at,
                  u.email, u.full_name, u.status AS user_status, u.is_platform_admin, u.authz_version
           FROM refresh_tokens rt
           JOIN auth_sessions s ON s.id = rt.session_id
           JOIN users u ON u.id = s.user_id
           WHERE rt.token_hash = $1
           FOR UPDATE OF rt`,
          [tokenHash],
        );

        const row = tokenRes.rows[0];
        if (!row) {
          await client.query('ROLLBACK');
          throw new AuthError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid');
        }

        // Reuse detection: if token was already consumed or revoked, revoke entire family & session
        if (row.consumed_at !== null || row.revoked_at !== null) {
          await client.query(
            `UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, NOW()) WHERE family_id = $1`,
            [row.family_id],
          );
          await client.query(
            `UPDATE auth_sessions
             SET revoked_at = COALESCE(revoked_at, NOW()),
                 revocation_reason = COALESCE(revocation_reason, 'refresh_token_reuse')
             WHERE id = $1`,
            [row.session_id],
          );
          await recordAuditEvent(client, {
            entityType: 'auth_session',
            entityId: row.session_id,
            organizationId: row.active_organization_id,
            actorUserId: row.user_id,
            eventType: 'AUTH_REFRESH_REUSE_DETECTED',
            payload: { familyId: row.family_id },
          });
          await client.query('COMMIT');
          throw new AuthError(401, 'REFRESH_TOKEN_REUSE', 'Session revoked due to token reuse');
        }

        const now = new Date();
        if (
          row.session_revoked_at !== null ||
          row.expires_at <= now ||
          row.idle_expires_at <= now ||
          row.absolute_expires_at <= now ||
          row.user_status !== 'ACTIVE'
        ) {
          await client.query('ROLLBACK');
          throw new AuthError(401, 'SESSION_EXPIRED', 'Session is expired or revoked');
        }

        const activeOrg = row.active_organization_id
          ? await fetchActiveMembership(client, row.user_id, row.active_organization_id)
          : null;

        const nextRawRefresh = generateOpaqueToken();
        const nextHash = hashOpaqueToken(nextRawRefresh);

        const nextRes = await client.query<{ id: string }>(
          `INSERT INTO refresh_tokens (session_id, family_id, token_hash, parent_token_id, expires_at)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id`,
          [row.session_id, row.family_id, nextHash, row.id, row.absolute_expires_at],
        );
        const nextTokenId = nextRes.rows[0]!.id;

        await client.query(
          `UPDATE refresh_tokens
           SET consumed_at = NOW(), replaced_by_token_id = $2
           WHERE id = $1`,
          [row.id, nextTokenId],
        );

        await client.query(
          `UPDATE auth_sessions
           SET last_seen_at = NOW(),
               idle_expires_at = LEAST(absolute_expires_at, NOW() + ($2 * INTERVAL '1 second'))
           WHERE id = $1`,
          [row.session_id, env.REFRESH_TOKEN_IDLE_TTL_SECONDS],
        );

        await recordAuditEvent(client, {
          entityType: 'auth_session',
          entityId: row.session_id,
          organizationId: activeOrg?.id ?? null,
          actorUserId: row.user_id,
          eventType: 'AUTH_REFRESH',
        });

        await client.query('COMMIT');

        const { token: accessToken, expiresIn } = await signApiAccessToken(
          {
            sub: row.user_id,
            sid: row.session_id,
            orgId: activeOrg?.id ?? null,
            authzVer: row.authz_version,
          },
          jwtConfig,
        );

        return {
          accessToken,
          refreshToken: nextRawRefresh,
          csrfToken: generateOpaqueToken(),
          expiresIn,
          user: {
            id: row.user_id,
            email: row.email,
            fullName: row.full_name,
            isPlatformAdmin: row.is_platform_admin,
          },
          activeOrganization: activeOrg,
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async logout(input: { rawRefreshToken?: string }): Promise<void> {
      if (!input.rawRefreshToken) return;
      const tokenHash = hashOpaqueToken(input.rawRefreshToken);
      const client = await pool.connect();

      try {
        await client.query('BEGIN');
        const res = await client.query<{ session_id: string; user_id: string; active_organization_id: string | null }>(
          `SELECT rt.session_id, s.user_id, s.active_organization_id
           FROM refresh_tokens rt
           JOIN auth_sessions s ON s.id = rt.session_id
           WHERE rt.token_hash = $1
           LIMIT 1`,
          [tokenHash],
        );

        const row = res.rows[0];
        if (row) {
          await client.query(
            `UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, NOW()) WHERE session_id = $1`,
            [row.session_id],
          );
          await client.query(
            `UPDATE auth_sessions
             SET revoked_at = COALESCE(revoked_at, NOW()),
                 revocation_reason = COALESCE(revocation_reason, 'user_logout')
             WHERE id = $1`,
            [row.session_id],
          );
          await recordAuditEvent(client, {
            entityType: 'auth_session',
            entityId: row.session_id,
            organizationId: row.active_organization_id,
            actorUserId: row.user_id,
            eventType: 'AUTH_LOGOUT',
          });
        }

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };
}
