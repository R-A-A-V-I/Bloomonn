import { Controller, Inject } from '@nestjs/common';
import {
  Classification,
  DocumentsServiceControllerMethods,
  DocumentStatus,
  type CompleteUploadRequest,
  type CompleteUploadResponse,
  type CreateDownloadUrlRequest,
  type CreateDownloadUrlResponse,
  type CreateUploadRequest,
  type CreateUploadResponse,
  type DeleteDocumentRequest,
  type DeleteDocumentResponse,
  type Document,
  type DocumentsServiceController,
  type GetDocumentRequest,
  type GetDocumentResponse,
} from '@bloomonn/contracts/gen/platform/documents/v1/documents';
import type { DocumentRow } from './documents.repository.js';
import { DocumentsService } from './documents.service.js';

const statusToProto: Record<DocumentRow['status'], DocumentStatus> = {
  pending_upload: DocumentStatus.DOCUMENT_STATUS_PENDING_UPLOAD,
  quarantined: DocumentStatus.DOCUMENT_STATUS_QUARANTINED,
  available: DocumentStatus.DOCUMENT_STATUS_AVAILABLE,
  rejected: DocumentStatus.DOCUMENT_STATUS_REJECTED,
  deleted: DocumentStatus.DOCUMENT_STATUS_DELETED,
};

function toMessage(row: DocumentRow): Document {
  return {
    documentId: row.document_id,
    fileName: row.file_name,
    contentType: row.content_type,
    sizeBytes: String(row.size_bytes),
    classification:
      row.classification === 'sensitive'
        ? Classification.CLASSIFICATION_SENSITIVE
        : Classification.CLASSIFICATION_GENERAL,
    status: statusToProto[row.status],
    dataRegion: row.data_region,
    ownerSubjectId: row.owner_subject_id ?? '',
    createdAt: row.created_at.toISOString(),
  };
}

function fromClassification(value: Classification): 'general' | 'sensitive' | undefined {
  if (value === Classification.CLASSIFICATION_GENERAL) return 'general';
  if (value === Classification.CLASSIFICATION_SENSITIVE) return 'sensitive';
  return undefined;
}

/** Every handler needs tenant context; none are context-free. */
@Controller()
@DocumentsServiceControllerMethods()
export class DocumentsController implements DocumentsServiceController {
  constructor(@Inject(DocumentsService) private readonly documents: DocumentsService) {}

  async createUpload(request: CreateUploadRequest): Promise<CreateUploadResponse> {
    const result = await this.documents.createUpload({
      fileName: request.fileName,
      contentType: request.contentType,
      sizeBytes: Number(request.sizeBytes),
      classification: fromClassification(request.classification),
      ownerSubjectId: request.ownerSubjectId,
    });
    return {
      document: toMessage(result.document),
      uploadUrl: result.uploadUrl,
      uploadHeaders: result.uploadHeaders,
      expiresAt: result.expiresAt.toISOString(),
    };
  }

  async completeUpload(request: CompleteUploadRequest): Promise<CompleteUploadResponse> {
    return { document: toMessage(await this.documents.completeUpload(request.documentId)) };
  }

  async getDocument(request: GetDocumentRequest): Promise<GetDocumentResponse> {
    return { document: toMessage(await this.documents.get(request.documentId)) };
  }

  async createDownloadUrl(request: CreateDownloadUrlRequest): Promise<CreateDownloadUrlResponse> {
    const result = await this.documents.createDownloadUrl(request.documentId);
    return { downloadUrl: result.url, expiresAt: result.expiresAt.toISOString() };
  }

  async deleteDocument(request: DeleteDocumentRequest): Promise<DeleteDocumentResponse> {
    await this.documents.delete(request.documentId);
    return {};
  }
}
