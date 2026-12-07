import crypto from 'node:crypto';
import { SignJWT } from 'jose';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { createApp } from '../../app.js';
import { loadEnv } from '../../config/env.js';
import { loadJwtKeyRing, type JwtKeyRing } from '../../infrastructure/jwt/keys.js';
import { signApiAccessToken, verifyApiAccessToken, type JwtConfig } from '../../infrastructure/jwt/tokens.js';
import { hashPassword, verifyPassword } from './auth.service.js';

describe('JWT & Auth Security Checklist (Section 7.4)', () => {
  const env = loadEnv({
    NODE_ENV: 'test',
    APP_ORIGIN: 'http://localhost:5173',
    PUBLIC_BASE_URL: 'http://localhost',
    JWT_ISSUER: 'http://localhost',
    JWT_API_AUDIENCE: 'freshbridge-api',
    JWT_KEY_ID: 'key-test-01',
    COOKIE_SECURE: 'false',
  });

  let keyRing: JwtKeyRing;
  let jwtConfig: JwtConfig;

  const userId = '20000000-0000-4000-8000-000000000001';
  const orgId = '10000000-0000-4000-8000-000000000001';
  const sessionId = '30000000-0000-4000-8000-000000000001';

  let sessionRevoked = false;
  let userStatus: 'ACTIVE' | 'DISABLED' = 'ACTIVE';
  let userAuthzVer = 1;
  let membershipActive = true;

  // Minimal in-memory Pool mock for deterministic security unit tests
  const mockPool = {
    query: async (sql: string) => {
      if (sql.includes('FROM auth_sessions s')) {
        return {
          rows: [
            {
              session_id: sessionId,
              active_organization_id: orgId,
              revoked_at: sessionRevoked ? new Date() : null,
              idle_expires_at: new Date(Date.now() + 1800_000),
              absolute_expires_at: new Date(Date.now() + 43200_000),
              user_id: userId,
              email: 'donor@freshmart.example',
              full_name: 'Synthetic Donor',
              user_status: userStatus,
              is_platform_admin: false,
              authz_version: userAuthzVer,
            },
          ],
        };
      }
      if (sql.includes('FROM memberships m')) {
        return {
          rows: membershipActive
            ? [
                {
                  id: orgId,
                  name: 'FreshMart Grocer (Synthetic)',
                  org_type: 'BUSINESS',
                  status: 'ACTIVE',
                  verification_status: 'VERIFIED',
                  role: 'OWNER',
                },
              ]
            : [],
        };
      }
      return { rows: [] };
    },
    connect: async () => ({
      query: async () => ({ rows: [] }),
      release: () => {},
    }),
  } as unknown as Pool;

  beforeAll(async () => {
    keyRing = await loadJwtKeyRing(env);
    jwtConfig = {
      issuer: env.JWT_ISSUER,
      apiAudience: env.JWT_API_AUDIENCE,
      accessTtlSeconds: env.JWT_ACCESS_TTL_SECONDS,
      keyRing,
    };
  });

  it('hashes and verifies passwords with Argon2id', async () => {
    const hash = await hashPassword('FreshBridge!Demo2026');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hash, 'FreshBridge!Demo2026')).toBe(true);
    expect(await verifyPassword(hash, 'wrong-password')).toBe(false);
  });

  it('signs minimal JWT claims with no sensitive PII/pickup data', async () => {
    const { token } = await signApiAccessToken(
      { sub: userId, sid: sessionId, orgId, authzVer: 1 },
      jwtConfig,
    );
    const payloadJson = JSON.parse(
      Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8'),
    ) as Record<string, unknown>;

    expect(Object.keys(payloadJson).sort()).toEqual([
      'aud',
      'authz_ver',
      'exp',
      'iat',
      'iss',
      'jti',
      'org_id',
      'sid',
      'sub',
    ]);
    expect(payloadJson['email']).toBeUndefined();
    expect(payloadJson['password']).toBeUndefined();
    expect(payloadJson['pickup_instructions']).toBeUndefined();
  });

  it('valid JWT succeeds on GET /api/v1/auth/me', async () => {
    sessionRevoked = false;
    userStatus = 'ACTIVE';
    userAuthzVer = 1;
    membershipActive = true;

    const app = createApp({ checkDb: async () => true, pool: mockPool, env, jwtConfig });
    const { token } = await signApiAccessToken(
      { sub: userId, sid: sessionId, orgId, authzVer: 1 },
      jwtConfig,
    );

    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(userId);
    expect(res.body.activeOrganization.id).toBe(orgId);
  });

  it('rejects tampered signature with 401', async () => {
    const app = createApp({ checkDb: async () => true, pool: mockPool, env, jwtConfig });
    const { token } = await signApiAccessToken(
      { sub: userId, sid: sessionId, orgId, authzVer: 1 },
      jwtConfig,
    );
    const parts = token.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${parts[2]!.slice(0, -4)}aaaa`;

    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${tampered}`);
    expect(res.status).toBe(401);
  });

  it('rejects expired JWT with 401', async () => {
    const expired = await new SignJWT({ sid: sessionId, org_id: orgId, authz_ver: 1 })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: keyRing.currentKid })
      .setIssuer(env.JWT_ISSUER)
      .setAudience(env.JWT_API_AUDIENCE)
      .setSubject(userId)
      .setJti(crypto.randomUUID())
      .setIssuedAt(Math.floor(Date.now() / 1000) - 1200)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 600)
      .sign(keyRing.privateKey);

    await expect(verifyApiAccessToken(expired, jwtConfig)).rejects.toThrow();
  });

  it('rejects wrong issuer or audience with 401', async () => {
    const wrongAud = await new SignJWT({ sid: sessionId, org_id: orgId, authz_ver: 1 })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: keyRing.currentKid })
      .setIssuer(env.JWT_ISSUER)
      .setAudience('freshbridge-mcp')
      .setSubject(userId)
      .setJti(crypto.randomUUID())
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(keyRing.privateKey);

    await expect(verifyApiAccessToken(wrongAud, jwtConfig)).rejects.toThrow();
  });

  it('rejects alg=none and unknown kid', async () => {
    const headerNone = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: userId })).toString('base64url');
    await expect(verifyApiAccessToken(`${headerNone}.${payload}.`, jwtConfig)).rejects.toThrow(
      'Invalid JWT algorithm',
    );

    const unknownKid = await new SignJWT({ sid: sessionId, org_id: orgId, authz_ver: 1 })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'unknown-kid-999' })
      .setIssuer(env.JWT_ISSUER)
      .setAudience(env.JWT_API_AUDIENCE)
      .setSubject(userId)
      .setJti(crypto.randomUUID())
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(keyRing.privateKey);

    await expect(verifyApiAccessToken(unknownKid, jwtConfig)).rejects.toThrow('Unknown JWT kid');
  });

  it('rejects revoked session, disabled user, and removed membership', async () => {
    const app = createApp({ checkDb: async () => true, pool: mockPool, env, jwtConfig });
    const { token } = await signApiAccessToken(
      { sub: userId, sid: sessionId, orgId, authzVer: 1 },
      jwtConfig,
    );

    sessionRevoked = true;
    const revokedRes = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(revokedRes.status).toBe(401);
    sessionRevoked = false;

    userStatus = 'DISABLED';
    const disabledRes = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(disabledRes.status).toBe(401);
    userStatus = 'ACTIVE';

    membershipActive = false;
    const removedRes = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(removedRes.status).toBe(403);
    membershipActive = true;
  });

  it('enforces CSRF & Origin validation on refresh and logout', async () => {
    const app = createApp({ checkDb: async () => true, pool: mockPool, env, jwtConfig });

    const missingCsrf = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', 'http://localhost:5173');
    expect(missingCsrf.status).toBe(403);
    expect(missingCsrf.body.error.code).toBe('CSRF_INVALID');

    const badOrigin = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', 'https://evil.example')
      .set('Cookie', [`${env.CSRF_COOKIE_NAME}=abc`])
      .set('x-csrf-token', 'abc');
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.body.error.code).toBe('ORIGIN_FORBIDDEN');
  });

  it('requires an authenticated caller for logout', async () => {
    const app = createApp({ checkDb: async () => true, pool: mockPool, env, jwtConfig });

    const missingAuth = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', [`${env.CSRF_COOKIE_NAME}=abc`])
      .set('x-csrf-token', 'abc');
    expect(missingAuth.status).toBe(401);

    const { token } = await signApiAccessToken(
      { sub: userId, sid: sessionId, orgId, authzVer: 1 },
      jwtConfig,
    );
    const logout = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', [`${env.CSRF_COOKIE_NAME}=abc`])
      .set('x-csrf-token', 'abc')
      .set('Authorization', `Bearer ${token}`);
    expect(logout.status).toBe(204);
  });

  it('rate-limits repeated failed login attempts', async () => {
    const rateLimitEnv = loadEnv({ NODE_ENV: 'development', COOKIE_SECURE: 'false' });
    const app = createApp({
      checkDb: async () => true,
      pool: mockPool,
      env: rateLimitEnv,
      jwtConfig,
    });

    for (let i = 0; i < 20; i += 1) {
      const res = await request(app).post('/api/v1/auth/login').send({});
      expect(res.status).toBe(400);
    }

    const limited = await request(app).post('/api/v1/auth/login').send({});
    expect(limited.status).toBe(429);
  });
});
