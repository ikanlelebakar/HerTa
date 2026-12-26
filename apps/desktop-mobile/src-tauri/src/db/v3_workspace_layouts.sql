-- Version 3: CRDT-synced modular dashboard workspace layouts on app_settings.

ALTER TABLE app_settings ADD COLUMN desktop_layout_json TEXT;
ALTER TABLE app_settings ADD COLUMN mobile_layout_json TEXT;
