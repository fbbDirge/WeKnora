-- Older workspace keys have no recorded creator. Their owner can bind them after upgrading.
ALTER TABLE tenant_api_keys ADD COLUMN bound_user_id VARCHAR(36) NOT NULL DEFAULT '';
