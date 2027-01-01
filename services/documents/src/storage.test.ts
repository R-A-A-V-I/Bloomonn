import { describe, expect, it } from 'vitest';
import type { DocumentsConfig } from './config.js';
import { contentDisposition, DocumentStorage, UnknownRegionError } from './storage.js';

const config = {
  GENERAL_STORAGE_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
  GENERAL_STORAGE_REGION: 'auto',
  GENERAL_STORAGE_BUCKET: 'bloomonn-general',
  GENERAL_STORAGE_ACCESS_KEY_ID: 'general-key',
  GENERAL_STORAGE_SECRET_ACCESS_KEY: 'general-secret',
  SENSITIVE_STORAGE: {
    'ap-south-1': {
      bucket: 'bloomonn-hr-ap-south-1',
      kmsKeyId: 'arn:aws:kms:ap-south-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab',
    },
  },
  SENSITIVE_STORAGE_ACCESS_KEY_ID: 'AKIAEXAMPLE',
  SENSITIVE_STORAGE_SECRET_ACCESS_KEY: 'sensitive-secret',
  STORAGE_FORCE_PATH_STYLE: false,
} as unknown as DocumentsConfig;

const TENANT = '0f8fad5b-d9cb-469f-a165-70867728950e';
const location = (classification: 'general' | 'sensitive') => ({
  bucket: '',
  key: `tenants/${TENANT}/documents/7c9e6679-7425-40de-944b-e07fc1f90ae7`,
  classification,
  region: 'ap-south-1',
});

describe('DocumentStorage', () => {
  it('signs sensitive uploads for S3 in the region with SSE-KMS bound to the tenant', async () => {
    const storage = new DocumentStorage(config);
    const ticket = await storage.createUpload(
      location('sensitive'),
      TENANT,
      'application/pdf',
      300,
    );
    const url = new URL(ticket.url);
    expect(url.host).toBe('bloomonn-hr-ap-south-1.s3.ap-south-1.amazonaws.com');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toContain('x-amz-server-side-encryption');
    expect(ticket.headers['x-amz-server-side-encryption']).toBe('aws:kms');
    expect(ticket.headers['x-amz-server-side-encryption-aws-kms-key-id']).toContain(':key/');
    const context = JSON.parse(
      Buffer.from(
        ticket.headers['x-amz-server-side-encryption-context'] ?? '',
        'base64',
      ).toString(),
    );
    expect(context).toEqual({ tenantId: TENANT, purpose: 'document' });
  });

  it('signs general uploads for R2 without KMS', async () => {
    const storage = new DocumentStorage(config);
    const ticket = await storage.createUpload(location('general'), TENANT, 'image/png', 300);
    expect(new URL(ticket.url).host).toBe('bloomonn-general.account.r2.cloudflarestorage.com');
    expect(ticket.headers).toEqual({ 'content-type': 'image/png' });
  });

  it('refuses regions without sensitive storage', () => {
    const storage = new DocumentStorage(config);
    expect(() => storage.bucketFor('sensitive', 'eu-central-1')).toThrow(UnknownRegionError);
  });

  it('forces downloads with a safe file name', async () => {
    expect(contentDisposition('Offer "final".pdf')).toBe(
      `attachment; filename="Offer _final_.pdf"; filename*=UTF-8''Offer%20%22final%22.pdf`,
    );
    const storage = new DocumentStorage(config);
    const url = new URL(
      await storage.createDownload(location('sensitive'), 'a.pdf', 'application/pdf', 60),
    );
    expect(url.searchParams.get('response-content-disposition')).toContain('attachment');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('60');
  });
});
