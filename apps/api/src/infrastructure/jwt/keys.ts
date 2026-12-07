import crypto from 'node:crypto';
import fs from 'node:fs';
import { importPKCS8, importSPKI, type CryptoKey } from 'jose';
import type { ApiEnv } from '../../config/env.js';

export interface JwtKeyRing {
  currentKid: string;
  privateKey: CryptoKey;
  publicKeysByKid: Map<string, CryptoKey>;
}

export async function loadJwtKeyRing(env: ApiEnv): Promise<JwtKeyRing> {
  const publicKeysByKid = new Map<string, CryptoKey>();

  if (env.JWT_PRIVATE_KEY_PATH && env.JWT_PUBLIC_KEY_PATH) {
    const privPem = fs.readFileSync(env.JWT_PRIVATE_KEY_PATH, 'utf8');
    const pubPem = fs.readFileSync(env.JWT_PUBLIC_KEY_PATH, 'utf8');
    const privateKey = await importPKCS8(privPem, 'RS256');
    const publicKey = await importSPKI(pubPem, 'RS256');
    publicKeysByKid.set(env.JWT_KEY_ID, publicKey);

    if (env.JWT_PREVIOUS_KEY_ID && env.JWT_PREVIOUS_PUBLIC_KEY_PATH) {
      const prevPem = fs.readFileSync(env.JWT_PREVIOUS_PUBLIC_KEY_PATH, 'utf8');
      const prevPub = await importSPKI(prevPem, 'RS256');
      publicKeysByKid.set(env.JWT_PREVIOUS_KEY_ID, prevPub);
    }

    return {
      currentKid: env.JWT_KEY_ID,
      privateKey,
      publicKeysByKid,
    };
  }

  if (env.NODE_ENV === 'production') {
    throw new Error('JWT_PRIVATE_KEY_PATH and JWT_PUBLIC_KEY_PATH are required in production');
  }

  // Non-production ephemeral keypair when local PEM files are not configured
  const { privateKey: privPem, publicKey: pubPem } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const privateKey = await importPKCS8(privPem, 'RS256');
  const publicKey = await importSPKI(pubPem, 'RS256');
  publicKeysByKid.set(env.JWT_KEY_ID, publicKey);

  return {
    currentKid: env.JWT_KEY_ID,
    privateKey,
    publicKeysByKid,
  };
}
