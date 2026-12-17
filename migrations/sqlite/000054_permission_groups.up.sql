CREATE TABLE permission_groups (
    id VARCHAR(36) PRIMARY KEY,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(128) NOT NULL,
    UNIQUE (tenant_id, name)
);

-- Link the membership row, so a user who leaves and rejoins the workspace
-- cannot inherit their previous department assignment.
CREATE TABLE permission_group_members (
    group_id VARCHAR(36) NOT NULL REFERENCES permission_groups(id) ON DELETE CASCADE,
    member_id BIGINT NOT NULL REFERENCES tenant_members(id) ON DELETE CASCADE,
    PRIMARY KEY (group_id, member_id)
);

CREATE INDEX idx_permission_group_members_member ON permission_group_members(member_id);

CREATE TABLE permission_group_grants (
    group_id VARCHAR(36) NOT NULL REFERENCES permission_groups(id) ON DELETE CASCADE,
    knowledge_base_id VARCHAR(36) NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
    permission VARCHAR(10) NOT NULL CHECK (permission IN ('viewer', 'editor')),
    PRIMARY KEY (group_id, knowledge_base_id)
);
