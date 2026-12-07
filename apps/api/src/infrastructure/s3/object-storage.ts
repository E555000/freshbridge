import crypto from 'node:crypto';
import {
  GetObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { ApiEnv } from '../../config/env.js';

export interface ObjectStoragePutInput {
  bucket: string;
  key: string;
  body: Buffer;
  contentType: string;
}

export interface ObjectStoragePutResult {
  versionId: string | null;
}

export interface ObjectStorageGetInput {
  bucket: string;
  key: string;
  versionId?: string | null;
}

export interface ObjectStorageGetResult {
  body: Buffer;
  contentType?: string;
  versionId: string | null;
}

export interface ObjectVersionSummary {
  versionId: string;
  sizeBytes: number;
  lastModified: Date;
  isLatest: boolean;
}

export interface ObjectStorage {
  put(input: ObjectStoragePutInput): Promise<ObjectStoragePutResult>;
  get(input: ObjectStorageGetInput): Promise<ObjectStorageGetResult>;
  listVersions(input: { bucket: string; key: string }): Promise<ObjectVersionSummary[]>;
  createPresignedGet(input: {
    bucket: string;
    key: string;
    versionId?: string | null;
    expiresIn: number;
  }): Promise<string>;
}

interface MemoryVersion {
  versionId: string;
  body: Buffer;
  contentType: string;
  sizeBytes: number;
  lastModified: Date;
}

export class MemoryObjectStorage implements ObjectStorage {
  private readonly objects = new Map<string, MemoryVersion[]>();

  async put(input: ObjectStoragePutInput): Promise<ObjectStoragePutResult> {
    const storageKey = `${input.bucket}/${input.key}`;
    const versions = this.objects.get(storageKey) ?? [];
    const version: MemoryVersion = {
      versionId: crypto.randomUUID(),
      body: input.body,
      contentType: input.contentType,
      sizeBytes: input.body.byteLength,
      lastModified: new Date(),
    };
    versions.unshift(version);
    this.objects.set(storageKey, versions);
    return { versionId: version.versionId };
  }

  async get(input: ObjectStorageGetInput): Promise<ObjectStorageGetResult> {
    const storageKey = `${input.bucket}/${input.key}`;
    const versions = this.objects.get(storageKey) ?? [];
    const version = input.versionId
      ? versions.find((candidate) => candidate.versionId === input.versionId)
      : versions[0];
    if (!version) {
      throw new Error('Object version not found');
    }
    return {
      body: version.body,
      contentType: version.contentType,
      versionId: version.versionId,
    };
  }

  async listVersions(input: { bucket: string; key: string }): Promise<ObjectVersionSummary[]> {
    const storageKey = `${input.bucket}/${input.key}`;
    const versions = this.objects.get(storageKey) ?? [];
    return versions.map((version, index) => ({
      versionId: version.versionId,
      sizeBytes: version.sizeBytes,
      lastModified: version.lastModified,
      isLatest: index === 0,
    }));
  }

  async createPresignedGet(input: {
    bucket: string;
    key: string;
    versionId?: string | null;
    expiresIn: number;
  }): Promise<string> {
    const query = input.versionId ? `?versionId=${encodeURIComponent(input.versionId)}` : '';
    return `memory://${input.bucket}/${input.key}${query}`;
  }
}

export class AwsS3ObjectStorage implements ObjectStorage {
  private readonly client: S3Client;

  constructor(private readonly env: ApiEnv) {
    this.client = new S3Client({
      region: env.AWS_REGION,
      ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
    });
  }

  async put(input: ObjectStoragePutInput): Promise<ObjectStoragePutResult> {
    const result = await this.client.send(
      new PutObjectCommand({
        Bucket: input.bucket,
        Key: input.key,
        Body: input.body,
        ContentType: input.contentType,
        ServerSideEncryption: 'AES256',
      }),
    );
    return { versionId: result.VersionId ?? null };
  }

  async get(input: ObjectStorageGetInput): Promise<ObjectStorageGetResult> {
    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: input.bucket,
        Key: input.key,
        ...(input.versionId ? { VersionId: input.versionId } : {}),
      }),
    );

    const body = result.Body as
      | { transformToByteArray?: () => Promise<Uint8Array> }
      | undefined;
    if (!body?.transformToByteArray) {
      throw new Error('S3 object body could not be read');
    }
    const bytes = await body.transformToByteArray();
    return {
      body: Buffer.from(bytes),
      contentType: result.ContentType,
      versionId: result.VersionId ?? null,
    };
  }

  async listVersions(input: { bucket: string; key: string }): Promise<ObjectVersionSummary[]> {
    const result = await this.client.send(
      new ListObjectVersionsCommand({
        Bucket: input.bucket,
        Prefix: input.key,
      }),
    );

    const versions = (result.Versions ?? []).filter((version) => version.Key === input.key);
    return versions.map((version, index) => ({
      versionId: version.VersionId ?? crypto.randomUUID(),
      sizeBytes: version.Size ?? 0,
      lastModified: version.LastModified ?? new Date(),
      isLatest: index === 0,
    }));
  }

  async createPresignedGet(input: {
    bucket: string;
    key: string;
    versionId?: string | null;
    expiresIn: number;
  }): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: input.bucket,
      Key: input.key,
      ...(input.versionId ? { VersionId: input.versionId } : {}),
    });
    return getSignedUrl(this.client, command, { expiresIn: input.expiresIn });
  }
}

export function createObjectStorage(env: ApiEnv): ObjectStorage {
  if (env.S3_STORAGE_MODE === 'memory') {
    return new MemoryObjectStorage();
  }
  return new AwsS3ObjectStorage(env);
}
