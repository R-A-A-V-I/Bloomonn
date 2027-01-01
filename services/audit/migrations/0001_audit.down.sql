-- Rollback destroys the audit trail. Only for a database that has never held real data.
DROP TABLE audit_chain_heads;
DROP TABLE audit_events;
DROP FUNCTION audit_events_refuse_change();
