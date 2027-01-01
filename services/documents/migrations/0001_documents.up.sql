-- Document metadata (ADR-0007, ADR-0009). The bytes live in object storage under
-- tenants/<tenant_id>/documents/<document_id>: never the file name, never personal data in keys.

CREATE TABLE documents (
  tenant_id        uuid NOT NULL,
  document_id      uuid NOT NULL,
  file_name        text NOT NULL,
  content_type     text NOT NULL,
  size_bytes       bigint NOT NULL,
  classification   text NOT NULL,
  status           text NOT NULL DEFAULT 'pending_upload',
  -- Fixed when the upload is created and never changed silently; a move is an audited operation.
  data_region      text NOT NULL,
  storage_bucket   text NOT NULL,
  storage_key      text NOT NULL,
  owner_subject_id uuid,
  scan_result      text,
  scanned_at       timestamptz,
  created_by       text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz,
  PRIMARY KEY (tenant_id, document_id),
  CONSTRAINT documents_storage_key_unique UNIQUE (storage_bucket, storage_key),
  CONSTRAINT documents_file_name_length CHECK (char_length(file_name) BETWEEN 1 AND 255),
  CONSTRAINT documents_size_positive CHECK (size_bytes > 0),
  CONSTRAINT documents_classification_valid CHECK (classification IN ('general', 'sensitive')),
  CONSTRAINT documents_status_valid CHECK (
    status IN ('pending_upload', 'quarantined', 'available', 'rejected', 'deleted')
  ),
  CONSTRAINT documents_region_format CHECK (data_region ~ '^[a-z]{2}-[a-z]+-[0-9]$'),
  CONSTRAINT documents_key_in_tenant_prefix CHECK (
    storage_key = 'tenants/' || tenant_id::text || '/documents/' || document_id::text
  )
);

CREATE INDEX documents_owner_idx ON documents (tenant_id, owner_subject_id) WHERE owner_subject_id IS NOT NULL;
CREATE INDEX documents_pending_idx ON documents (created_at) WHERE status IN ('pending_upload', 'quarantined');

ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON documents
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

CREATE FUNCTION documents_touch_updated_at() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER documents_touch_updated_at BEFORE UPDATE ON documents
  FOR EACH ROW EXECUTE FUNCTION documents_touch_updated_at();
