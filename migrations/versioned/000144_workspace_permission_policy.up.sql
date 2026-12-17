CREATE TABLE workspace_permission_policies (
    tenant_id INTEGER PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
    isolation_enabled BOOLEAN NOT NULL DEFAULT FALSE
);

INSERT INTO workspace_permission_policies (tenant_id, isolation_enabled)
SELECT DISTINCT tenant_id, TRUE FROM permission_groups;

CREATE TABLE knowledge_base_permission_policies (
    knowledge_base_id VARCHAR(36) PRIMARY KEY REFERENCES knowledge_bases(id) ON DELETE CASCADE,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    default_permission VARCHAR(10) NOT NULL DEFAULT 'none' CHECK (default_permission IN ('none', 'viewer', 'editor'))
);

CREATE INDEX idx_kb_permission_policies_tenant ON knowledge_base_permission_policies(tenant_id);

CREATE TABLE knowledge_base_member_grants (
    knowledge_base_id VARCHAR(36) NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
    member_id BIGINT NOT NULL REFERENCES tenant_members(id) ON DELETE CASCADE,
    permission VARCHAR(10) NOT NULL CHECK (permission IN ('viewer', 'editor', 'admin')),
    PRIMARY KEY (knowledge_base_id, member_id)
);

CREATE INDEX idx_kb_member_grants_member ON knowledge_base_member_grants(member_id);

ALTER TABLE permission_group_grants DROP CONSTRAINT IF EXISTS permission_group_grants_permission_check;
ALTER TABLE permission_group_grants ADD CONSTRAINT permission_group_grants_permission_check CHECK (permission IN ('viewer', 'editor', 'admin'));
