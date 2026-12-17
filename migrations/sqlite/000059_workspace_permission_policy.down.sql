CREATE TABLE permission_group_grants_old (
    group_id VARCHAR(36) NOT NULL REFERENCES permission_groups(id) ON DELETE CASCADE,
    knowledge_base_id VARCHAR(36) NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
    permission VARCHAR(10) NOT NULL CHECK (permission IN ('viewer', 'editor')),
    PRIMARY KEY (group_id, knowledge_base_id)
);

INSERT INTO permission_group_grants_old (group_id, knowledge_base_id, permission)
SELECT group_id, knowledge_base_id, CASE WHEN permission = 'admin' THEN 'editor' ELSE permission END
FROM permission_group_grants;

DROP TABLE permission_group_grants;
ALTER TABLE permission_group_grants_old RENAME TO permission_group_grants;

DROP INDEX IF EXISTS idx_kb_member_grants_member;
DROP TABLE IF EXISTS knowledge_base_member_grants;
DROP INDEX IF EXISTS idx_kb_permission_policies_tenant;
DROP TABLE IF EXISTS knowledge_base_permission_policies;
DROP TABLE IF EXISTS workspace_permission_policies;
