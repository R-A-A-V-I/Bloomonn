import type { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { DocumentsConfig } from './config.js';

export type Classification = 'general' | 'sensitive';

export interface Location {
  bucket: string;
  key: string;
  classification: Classification;
  region: string;
}

export interface UploadTicket {
  url: string;
  headers: Record<string, string>;
}

interface Target {
  client: S3Client;
  bucket: string;
  kmsKeyId: string | undefined;
}

export class UnknownRegionError extends Error {
  constructor(region: string) {
    super(`No sensitive storage is configured for data region ${region}`);
    this.name = 'UnknownRegionError';
  }
}

/**
 * Routes each file to its store (ADR-0007): general files to R2, sensitive files to S3 in the
 * file's data region with SSE-KMS under that region's key. The KMS encryption context binds every
 * object to its tenant, so CloudTrail shows which tenant each decryption was for (ADR-0009).
 */
export class DocumentStorage {
  private readonly general: Target;
  private readonly sensitive = new Map<string, Target>();

  constructor(config: DocumentsConfig) {
    const forcePathStyle = config.STORAGE_FORCE_PATH_STYLE;
    this.general = {
      client: new S3Client({
        endpoint: config.GENERAL_STORAGE_ENDPOINT,
        region: config.GENERAL_STORAGE_REGION,
        forcePathStyle,
        credentials: {
          accessKeyId: config.GENERAL_STORAGE_ACCESS_KEY_ID,
          secretAccessKey: config.GENERAL_STORAGE_SECRET_ACCESS_KEY,
        },
      }),
      bucket: config.GENERAL_STORAGE_BUCKET,
      kmsKeyId: undefined,
    };
    for (const [region, storage] of Object.entries(config.SENSITIVE_STORAGE)) {
      this.sensitive.set(region, {
        client: new S3Client({
          region,
          forcePathStyle,
          ...(storage.endpoint ? { endpoint: storage.endpoint } : {}),
          credentials: {
            accessKeyId: config.SENSITIVE_STORAGE_ACCESS_KEY_ID,
            secretAccessKey: config.SENSITIVE_STORAGE_SECRET_ACCESS_KEY,
          },
        }),
        bucket: storage.bucket,
        kmsKeyId: storage.kmsKeyId,
      });
    }
  }

  bucketFor(classification: Classification, region: string): string {
    return this.target(classification, region).bucket;
  }

  async createUpload(
    location: Location,
    tenantId: string,
    contentType: string,
    expiresInSeconds: number,
  ): Promise<UploadTicket> {
    const target = this.target(location.classification, location.region);
    const encryption = this.encryptionParams(target, tenantId);
    const command = new PutObjectCommand({
      Bucket: target.bucket,
      Key: location.key,
      ContentType: contentType,
      ...encryption,
    });
    const url = await getSignedUrl(target.client, command, {
      expiresIn: expiresInSeconds,
      // SSE headers cannot move to the query string: the client must send them as signed.
      signableHeaders: new Set(['content-type']),
    });
    const headers: Record<string, string> = { 'content-type': contentType };
    if (encryption.ServerSideEncryption) {
      headers['x-amz-server-side-encryption'] = encryption.ServerSideEncryption;
      headers['x-amz-server-side-encryption-aws-kms-key-id'] = encryption.SSEKMSKeyId ?? '';
      headers['x-amz-server-side-encryption-context'] = encryption.SSEKMSEncryptionContext ?? '';
    }
    return { url, headers };
  }

  async head(location: Location): Promise<{ size: number; contentType: string } | undefined> {
    const target = this.target(location.classification, location.region);
    try {
      const result = await target.client.send(
        new HeadObjectCommand({ Bucket: target.bucket, Key: location.key }),
      );
      return { size: result.ContentLength ?? -1, contentType: result.ContentType ?? '' };
    } catch (error) {
      if ((error as { name?: string }).name === 'NotFound') return undefined;
      throw error;
    }
  }

  /** The object's bytes, optionally only the first `limit` bytes. */
  async read(location: Location, limit?: number): Promise<Readable> {
    const target = this.target(location.classification, location.region);
    const result = await target.client.send(
      new GetObjectCommand({
        Bucket: target.bucket,
        Key: location.key,
        ...(limit ? { Range: `bytes=0-${limit - 1}` } : {}),
      }),
    );
    if (!result.Body) throw new Error('Object has no body');
    return result.Body as Readable;
  }

  async createDownload(
    location: Location,
    fileName: string,
    contentType: string,
    expiresInSeconds: number,
  ): Promise<string> {
    const target = this.target(location.classification, location.region);
    return getSignedUrl(
      target.client,
      new GetObjectCommand({
        Bucket: target.bucket,
        Key: location.key,
        ResponseContentType: contentType,
        ResponseContentDisposition: contentDisposition(fileName),
        ResponseCacheControl: 'private, no-store',
      }),
      { expiresIn: expiresInSeconds },
    );
  }

  async delete(location: Location): Promise<void> {
    const target = this.target(location.classification, location.region);
    await target.client.send(new DeleteObjectCommand({ Bucket: target.bucket, Key: location.key }));
  }

  private target(classification: Classification, region: string): Target {
    if (classification === 'general') return this.general;
    const target = this.sensitive.get(region);
    if (!target) throw new UnknownRegionError(region);
    return target;
  }

  private encryptionParams(target: Target, tenantId: string) {
    if (!target.kmsKeyId) return {};
    return {
      ServerSideEncryption: 'aws:kms' as const,
      SSEKMSKeyId: target.kmsKeyId,
      SSEKMSEncryptionContext: Buffer.from(
        JSON.stringify({ tenantId, purpose: 'document' }),
      ).toString('base64'),
    };
  }
}

/** RFC 6266 attachment header with an ASCII fallback and the UTF-8 name. */
export function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}
