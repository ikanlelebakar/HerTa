-- Version 2: oplog ancestry metadata and the device-local conflict inbox.

ALTER TABLE crdt_oplog ADD COLUMN base_hlc TEXT;
ALTER TABLE crdt_oplog ADD COLUMN batch_id TEXT;
ALTER TABLE crdt_oplog ADD COLUMN supersedes_hlcs_json TEXT;

CREATE TABLE IF NOT EXISTS sync_conflicts (
    id TEXT PRIMARY KEY NOT NULL,
    entity_type TEXT,
    table_name TEXT,
    record_id TEXT,
    local_hlc TEXT,
    remote_hlc TEXT,
    remote_device_id TEXT,
    local_payload_json TEXT,
    remote_payload_json TEXT,
    status TEXT,
    created_at TEXT,
    resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sync_conflicts_status ON sync_conflicts(status, created_at);
CREATE INDEX IF NOT EXISTS idx_sync_conflicts_target ON sync_conflicts(table_name, record_id, status);
