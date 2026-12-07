import crypto from 'node:crypto';
import { decodeProtectedHeader, jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import type { JwtKeyRing } from './keys.js';

export interface AccessTokenClaimsInput {
  sub: string;
  sid: string;
  orgId: string | null;
  authzVer: number;
}

const VerifiedClaimsSchema = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  sub: z.string().uuid(),
  jti: z.string().uuid(),
  sid: z.string().uuid(),
  org_id: z.string().uuid().nullable(),
  authz_ver: z.number().int().nonnegative(),
  iat: z.number(),
  exp: z.number(),
});

export type VerifiedAccessTokenClaims = z.infer<typeof VerifiedClaimsSchema>;

export interface JwtConfig {
  issuer: string;
  apiAudience: string;
  accessTtlSeconds: number;
  keyRing: JwtKeyRing;
}

export async function signApiAccessToken(
  input: AccessTokenClaimsInput,
  config: JwtConfig,
): Promise<{ token: string; jti: string; expiresIn: number }> {
  const jti = crypto.randomUUID();
  const ttl = Math.min(config.accessTtlSeconds, 600);

  const token = await new SignJWT({
    sid: input.sid,
    org_id: input.orgId,
    authz_ver: input.authzVer,
  })
    .setProtectedHeader({
      alg: 'RS256',
      typ: 'JWT',
      kid: config.keyRing.currentKid,
    })
    .setIssuer(config.issuer)
    .setAudience(config.apiAudience)
    .setSubject(input.sub)
    .setJti(jti)
    .setIssuedAt()
    .setExpirationTime(`${ttl}s`)
    .sign(config.keyRing.privateKey);

  return { token, jti, expiresIn: ttl };
}

export async function verifyApiAccessToken(
  token: string,
  config: JwtConfig,
): Promise<VerifiedAccessTokenClaims> {
  const header = decodeProtectedHeader(token);

  // Strict algorithm & key ID checks (rejects alg=none, HS256, unknown kid)
  if (header.alg !== 'RS256') {
    throw new Error('Invalid JWT algorithm');
  }
  if (header.typ && header.typ !== 'JWT') {
    throw new Error('Invalid JWT type');
  }
  if (!header.kid) {
    throw new Error('Missing JWT kid');
  }

  const publicKey = config.keyRing.publicKeysByKid.get(header.kid);
  if (!publicKey) {
    throw new Error('Unknown JWT kid');
  }

  const { payload } = await jwtVerify(token, publicKey, {
    algorithms: ['RS256'],
    issuer: config.issuer,
    audience: config.apiAudience,
    typ: 'JWT',
  });

  return VerifiedClaimsSchema.parse(payload);
}
