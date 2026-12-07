import type { NextFunction, Request, Response } from 'express';
import type { Pool } from 'pg';
import type { AuthOrgSummary, AuthUserSummary } from '@freshbridge/contracts';
import type { ApiEnv } from '../config/env.js';
import { verifyApiAccessToken, type JwtConfig } from '../infrastructure/jwt/tokens.js';

export interface AuthenticatedContext {
  user: AuthUserSummary;
  activeOrganization: AuthOrgSummary | null;
  sessionId: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthenticatedContext;
  }
}

export function requireCsrfAndOrigin(env: ApiEnv) {
  const allowedOrigins = new Set(
    [env.APP_ORIGIN, env.PUBLIC_BASE_URL].map((o) => o.replace(/\/$/, '')),
  );

  return (req: Request, res: Response, next: NextFunction) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const origin = req.header('origin');
    if (origin && !allowedOrigins.has(origin.replace(/\/$/, ''))) {
      res.status(403).json({
        error: {
          code: 'ORIGIN_FORBIDDEN',
          message: 'Request origin is not allowed',
          requestId,
        },
      });
      return;
    }

    const csrfCookie = req.cookies?.[env.CSRF_COOKIE_NAME] as string | undefined;
    const csrfHeader = req.header('x-csrf-token');
    if (!csrfCookie || !csrfHeader || csrfCookie !== csrfHeader) {
      res.status(403).json({
        error: {
          code: 'CSRF_INVALID',
          message: 'Missing or invalid CSRF token',
          requestId,
        },
      });
      return;
    }

    next();
  };
}

export function requireAuth(deps: { pool: Pool; jwtConfig: JwtConfig }) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const authHeader = req.header('authorization');

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({
        error: {
          code: 'UNAUTHORIZED',
          message: 'Missing Bearer access token',
          requestId,
        },
      });
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();

    try {
      const claims = await verifyApiAccessToken(token, deps.jwtConfig);

      // Server-side session & user check (JWT claims alone never authorize a request)
      const sessionRes = await deps.pool.query<{
        session_id: string;
        active_organization_id: string | null;
        revoked_at: Date | null;
        idle_expires_at: Date;
        absolute_expires_at: Date;
        user_id: string;
        email: string;
        full_name: string;
        user_status: 'ACTIVE' | 'DISABLED';
        is_platform_admin: boolean;
        authz_version: number;
      }>(
        `SELECT s.id AS session_id, s.active_organization_id, s.revoked_at,
                s.idle_expires_at, s.absolute_expires_at,
                u.id AS user_id, u.email, u.full_name, u.status AS user_status,
                u.is_platform_admin, u.authz_version
         FROM auth_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.id = $1 AND s.user_id = $2
         LIMIT 1`,
        [claims.sid, claims.sub],
      );

      const row = sessionRes.rows[0];
      const now = new Date();
      if (
        !row ||
        row.revoked_at !== null ||
        row.idle_expires_at <= now ||
        row.absolute_expires_at <= now ||
        row.user_status !== 'ACTIVE' ||
        row.authz_version !== claims.authz_ver
      ) {
        res.status(401).json({
          error: {
            code: 'SESSION_INVALID',
            message: 'Session is expired, revoked, or authorization version changed',
            requestId,
          },
        });
        return;
      }

      let activeOrganization: AuthOrgSummary | null = null;
      if (claims.org_id) {
        const orgRes = await deps.pool.query<{
          id: string;
          name: string;
          org_type: 'BUSINESS' | 'NGO';
          status: 'PENDING' | 'ACTIVE' | 'SUSPENDED';
          verification_status: 'UNVERIFIED' | 'PENDING_REVIEW' | 'VERIFIED' | 'REJECTED';
          role: 'OWNER' | 'OPERATOR' | 'VIEWER';
        }>(
          `SELECT o.id, o.name, o.org_type, o.status, o.verification_status, m.role
           FROM memberships m
           JOIN organizations o ON o.id = m.organization_id
           WHERE m.user_id = $1
             AND m.organization_id = $2
             AND m.status = 'ACTIVE'
             AND o.status = 'ACTIVE'
           LIMIT 1`,
          [row.user_id, claims.org_id],
        );

        const orgRow = orgRes.rows[0];
        if (!orgRow) {
          res.status(403).json({
            error: {
              code: 'MEMBERSHIP_REVOKED',
              message: 'Active organization membership is no longer valid',
              requestId,
            },
          });
          return;
        }

        activeOrganization = {
          id: orgRow.id,
          name: orgRow.name,
          orgType: orgRow.org_type,
          status: orgRow.status,
          verificationStatus: orgRow.verification_status,
          role: orgRow.role,
        };
      }

      req.auth = {
        user: {
          id: row.user_id,
          email: row.email,
          fullName: row.full_name,
          isPlatformAdmin: row.is_platform_admin,
        },
        activeOrganization,
        sessionId: row.session_id,
      };

      next();
    } catch {
      res.status(401).json({
        error: {
          code: 'INVALID_TOKEN',
          message: 'Access token is invalid or expired',
          requestId,
        },
      });
    }
  };
}
