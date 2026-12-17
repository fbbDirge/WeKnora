CREATE TABLE dsh_connections (
    tenant_id INTEGER PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
    issuer TEXT NOT NULL,
    audience TEXT NOT NULL,
    enterprise_code VARCHAR(128) NOT NULL,
    app_code VARCHAR(128) NOT NULL,
    public_key_pem TEXT NOT NULL,
    enabled BOOLEAN NOT NULL,
    revision BIGINT NOT NULL CHECK (revision > 0),
    UNIQUE (issuer, audience, enterprise_code, app_code)
);

-- The membership row changes on leave/rejoin; a new membership requires a new link.
CREATE TABLE dsh_member_mappings (
    tenant_id INTEGER NOT NULL REFERENCES dsh_connections(tenant_id) ON DELETE CASCADE,
    subject VARCHAR(256) NOT NULL,
    member_id BIGINT NOT NULL REFERENCES tenant_members(id) ON DELETE CASCADE,
    PRIMARY KEY (tenant_id, subject),
    UNIQUE (tenant_id, member_id)
);
