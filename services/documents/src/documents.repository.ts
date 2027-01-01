import { z } from 'zod';
import { sql, type QueryExecutor } from '@bloomonn/db';

export const documentRow = z.object({
  document_id: z.string(),
  file_name: z.string(),
  content_type: z.string(),
  size_bytes: z.coerce.number(),
  classification: z.enum(['general', 'sensitive']),
  status: z.enum(['pending_upload', 'quarantined', 'available', 'rejected', 'deleted']),
  data_region: z.string(),
  storage_bucket: z.string(),
  storage_key: z.string(),
  owner_subject_id: z.string().nullable(),
  created_at: z.date(),
});

export type DocumentRow = z.infer<typeof documentRow>;

const columns = sql`document_id::text, file_name, content_type, size_bytes, classification, status,
  data_region, storage_bucket, storage_key, owner_subject_id::text, created_at`;

/** Queries run in the caller's tenant transaction; RLS scopes every row to the tenant. */
export const documents = {
  async insert(
    tx: QueryExecutor,
    input: {
      documentId: string;
      fileName: string;
      contentType: string;
      sizeBytes: number;
      classification: 'general' | 'sensitive';
      dataRegion: string;
      bucket: string;
      key: string;
      ownerSubjectId: string | undefined;
      createdBy: string;
    },
  ): Promise<DocumentRow> {
    return tx.one(
      documentRow,
      sql`INSERT INTO documents (tenant_id, document_id, file_name, content_type, size_bytes,
                                 classification, status, data_region, storage_bucket, storage_key,
                                 owner_subject_id, created_by)
          VALUES (nullif(current_setting('app.tenant_id', true), '')::uuid, ${input.documentId},
                  ${input.fileName}, ${input.contentType}, ${input.sizeBytes}, ${input.classification},
                  'pending_upload', ${input.dataRegion}, ${input.bucket}, ${input.key},
                  ${input.ownerSubjectId ?? null}, ${input.createdBy})
          RETURNING ${columns}`,
    );
  },

  async find(tx: QueryExecutor, documentId: string): Promise<DocumentRow | undefined> {
    return tx.maybeOne(
      documentRow,
      sql`SELECT ${columns} FROM documents WHERE document_id = ${documentId}`,
    );
  },

  async findForUpdate(tx: QueryExecutor, documentId: string): Promise<DocumentRow | undefined> {
    return tx.maybeOne(
      documentRow,
      sql`SELECT ${columns} FROM documents WHERE document_id = ${documentId} FOR UPDATE`,
    );
  },

  async setStatus(
    tx: QueryExecutor,
    documentId: string,
    status: DocumentRow['status'],
    scanResult?: string,
  ): Promise<DocumentRow> {
    return tx.one(
      documentRow,
      sql`UPDATE documents
             SET status = ${status},
                 scan_result = coalesce(${scanResult ?? null}, scan_result),
                 scanned_at = CASE WHEN ${scanResult ?? null}::text IS NULL THEN scanned_at ELSE now() END,
                 deleted_at = CASE WHEN ${status} = 'deleted' THEN now() ELSE deleted_at END
           WHERE document_id = ${documentId}
       RETURNING ${columns}`,
    );
  },
};
