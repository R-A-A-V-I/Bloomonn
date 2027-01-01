-- Rollback note: drops all document metadata. Objects in storage are not deleted and become
-- unreachable. Local or empty databases only; anywhere shared, restore from backup instead.
DROP TABLE IF EXISTS documents;
DROP FUNCTION IF EXISTS documents_touch_updated_at();
