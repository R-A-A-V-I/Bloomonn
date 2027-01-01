import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { AppError, createEvent, isDataRegion, type FieldViolation } from '@bloomonn/contracts';
import type { Database } from '@bloomonn/db';
import { addToOutbox } from '@bloomonn/messaging';
import type { Logger } from '@bloomonn/observability';
import { getTenantContext, tenantStorageKey } from '@bloomonn/tenant-context';
import { documents, type DocumentRow } from './documents.repository.js';
import {
  contentMatches,
  extensionMatches,
  isAllowedContentType,
  isValidFileName,
  SNIFF_BYTES,
} from './files.js';
import { ScannerUnavailableError, type Scanner } from './scanner.js';
import type { Classification, DocumentStorage, Location } from './storage.js';

const UPLOAD_URL_SECONDS = 300;
const DOWNLOAD_URL_SECONDS = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RegionLookup {
  defaultRegion(tenantId: string): Promise<string>;
}

async function readAll(stream: Readable, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.from(chunk as Buffer);
    chunks.push(buffer);
    total += buffer.length;
    if (total >= limit) break;
  }
  stream.destroy();
  return Buffer.concat(chunks).subarray(0, limit);
}

const location = (row: DocumentRow): Location => ({
  bucket: row.storage_bucket,
  key: row.storage_key,
  classification: row.classification,
  region: row.data_region,
});

/**
 * Document lifecycle: pending_upload -> quarantined -> available | rejected, and deleted.
 * Only available documents get download URLs. Every state change writes an audit event to the
 * outbox in the same transaction.
 */
export class DocumentsService {
  constructor(
    private readonly db: Database,
    private readonly storage: DocumentStorage,
    private readonly scanner: Scanner,
    private readonly regions: RegionLookup,
    private readonly maxUploadBytes: number,
    private readonly logger: Logger,
  ) {}

  async createUpload(input: {
    fileName: string;
    contentType: string;
    sizeBytes: number;
    classification: Classification | undefined;
    ownerSubjectId: string;
  }) {
    const violations: FieldViolation[] = [];
    const fileName = input.fileName.normalize('NFC').trim();
    if (!isValidFileName(fileName)) {
      violations.push({
        field: 'file_name',
        reason: 'INVALID_FILE_NAME',
        description: '1 to 255 characters, no slashes',
      });
    }
    if (!isAllowedContentType(input.contentType)) {
      violations.push({
        field: 'content_type',
        reason: 'UNSUPPORTED_TYPE',
        description: 'PDF, images, Word, Excel, CSV or text only',
      });
    } else if (!extensionMatches(fileName, input.contentType)) {
      violations.push({
        field: 'file_name',
        reason: 'EXTENSION_MISMATCH',
        description: 'The file extension does not match its type',
      });
    }
    if (
      !Number.isSafeInteger(input.sizeBytes) ||
      input.sizeBytes < 1 ||
      input.sizeBytes > this.maxUploadBytes
    ) {
      violations.push({
        field: 'size_bytes',
        reason: 'INVALID_SIZE',
        description: `1 byte to ${this.maxUploadBytes} bytes`,
      });
    }
    if (!input.classification) {
      violations.push({
        field: 'classification',
        reason: 'REQUIRED',
        description: 'general or sensitive',
      });
    }
    if (input.ownerSubjectId && !UUID.test(input.ownerSubjectId)) {
      violations.push({
        field: 'owner_subject_id',
        reason: 'INVALID_UUID',
        description: 'Must be a UUID',
      });
    }
    if (violations.length > 0 || !input.classification) {
      throw new AppError('INVALID_ARGUMENT', 'The upload is not valid', {
        fieldViolations: violations,
      });
    }
    const classification = input.classification;

    const context = getTenantContext();
    const region = await this.regions.defaultRegion(context.tenantId);
    if (!isDataRegion(region)) {
      throw new AppError('FAILED_PRECONDITION', 'The organisation has no live data region');
    }
    const documentId = randomUUID();
    const key = tenantStorageKey('documents', documentId);
    const bucket = this.storage.bucketFor(classification, region);
    const row = await this.db.withTenantTransaction(async (tx) => {
      const inserted = await documents.insert(tx, {
        documentId,
        fileName,
        contentType: input.contentType,
        sizeBytes: input.sizeBytes,
        classification,
        dataRegion: region,
        bucket,
        key,
        ownerSubjectId: input.ownerSubjectId || undefined,
        createdBy: `${context.actor.type}:${context.actor.id}`,
      });
      await addToOutbox(
        tx,
        createEvent({
          eventType: 'documents.document.upload_started',
          schemaVersion: 1,
          payload: { documentId, classification, dataRegion: region },
        }),
      );
      return inserted;
    });
    const ticket = await this.storage.createUpload(
      location(row),
      context.tenantId,
      row.content_type,
      UPLOAD_URL_SECONDS,
    );
    return {
      document: row,
      uploadUrl: ticket.url,
      uploadHeaders: ticket.headers,
      expiresAt: new Date(Date.now() + UPLOAD_URL_SECONDS * 1000),
    };
  }

  async completeUpload(documentId: string): Promise<DocumentRow> {
    const row = await this.findOrThrow(documentId);
    if (row.status === 'available' || row.status === 'rejected') return row;
    if (row.status !== 'pending_upload' && row.status !== 'quarantined') {
      throw new AppError('FAILED_PRECONDITION', 'This document cannot be completed');
    }
    const object = await this.storage.head(location(row));
    if (!object) throw new AppError('FAILED_PRECONDITION', 'The file has not been uploaded yet');

    await this.transition(row.document_id, ['pending_upload', 'quarantined'], 'quarantined');

    const head = await readAll(await this.storage.read(location(row), SNIFF_BYTES), SNIFF_BYTES);
    const problem =
      object.size !== row.size_bytes
        ? 'size_mismatch'
        : object.contentType !== row.content_type
          ? 'type_mismatch'
          : !contentMatches(row.content_type, head)
            ? 'content_mismatch'
            : undefined;
    if (problem) return this.reject(row, problem);

    let result;
    try {
      result = await this.scanner.scan(await this.storage.read(location(row)));
    } catch (error) {
      if (error instanceof ScannerUnavailableError) {
        this.logger.warn({ err: error, documentId }, 'scan postponed');
        // Stays quarantined; completing again retries the scan.
        throw new AppError('UNAVAILABLE', 'The file could not be scanned yet. Try again shortly.');
      }
      throw error;
    }
    if (!result.clean) return this.reject(row, 'malware_detected', result.signature);

    return this.db.withTenantTransaction(async (tx) => {
      const current = await documents.findForUpdate(tx, row.document_id);
      if (current?.status !== 'quarantined') {
        throw new AppError('CONFLICT', 'The document changed while it was being scanned');
      }
      const updated = await documents.setStatus(tx, row.document_id, 'available', 'clean');
      await addToOutbox(
        tx,
        createEvent({
          eventType: 'documents.document.available',
          schemaVersion: 1,
          payload: {
            documentId: row.document_id,
            classification: row.classification,
            dataRegion: row.data_region,
          },
        }),
      );
      return updated;
    });
  }

  async get(documentId: string): Promise<DocumentRow> {
    return this.findOrThrow(documentId);
  }

  async createDownloadUrl(documentId: string): Promise<{ url: string; expiresAt: Date }> {
    const row = await this.findOrThrow(documentId);
    if (row.status !== 'available') {
      throw new AppError('FAILED_PRECONDITION', 'This document is not available for download');
    }
    const url = await this.storage.createDownload(
      location(row),
      row.file_name,
      row.content_type,
      DOWNLOAD_URL_SECONDS,
    );
    await this.db.withTenantTransaction((tx) =>
      addToOutbox(
        tx,
        createEvent({
          eventType: 'documents.document.download_issued',
          schemaVersion: 1,
          payload: { documentId: row.document_id, classification: row.classification },
        }),
      ),
    );
    return { url, expiresAt: new Date(Date.now() + DOWNLOAD_URL_SECONDS * 1000) };
  }

  async delete(documentId: string): Promise<void> {
    const row = await this.findOrThrow(documentId);
    if (row.status === 'deleted') return;
    await this.db.withTenantTransaction(async (tx) => {
      await documents.setStatus(tx, row.document_id, 'deleted');
      await addToOutbox(
        tx,
        createEvent({
          eventType: 'documents.document.deleted',
          schemaVersion: 1,
          payload: { documentId: row.document_id, classification: row.classification },
        }),
      );
    });
    await this.storage.delete(location(row));
  }

  private async findOrThrow(documentId: string): Promise<DocumentRow> {
    if (!UUID.test(documentId)) throw new AppError('NOT_FOUND', 'Document not found');
    const row = await this.db.withTenantTransaction((tx) =>
      documents.find(tx, documentId.toLowerCase()),
    );
    if (!row || row.status === 'deleted') throw new AppError('NOT_FOUND', 'Document not found');
    return row;
  }

  private async transition(
    documentId: string,
    from: DocumentRow['status'][],
    to: DocumentRow['status'],
  ): Promise<void> {
    await this.db.withTenantTransaction(async (tx) => {
      const current = await documents.findForUpdate(tx, documentId);
      if (!current || !from.includes(current.status)) {
        throw new AppError('CONFLICT', 'The document changed; reload and try again');
      }
      if (current.status !== to) await documents.setStatus(tx, documentId, to);
    });
  }

  private async reject(row: DocumentRow, reason: string, signature?: string): Promise<DocumentRow> {
    await this.storage.delete(location(row));
    this.logger.warn({ documentId: row.document_id, reason, signature }, 'upload rejected');
    return this.db.withTenantTransaction(async (tx) => {
      const updated = await documents.setStatus(tx, row.document_id, 'rejected', reason);
      await addToOutbox(
        tx,
        createEvent({
          eventType: 'documents.document.rejected',
          schemaVersion: 1,
          payload: { documentId: row.document_id, reason, ...(signature ? { signature } : {}) },
        }),
      );
      return updated;
    });
  }
}
