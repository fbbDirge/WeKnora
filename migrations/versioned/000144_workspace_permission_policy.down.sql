DROP TABLE IF EXISTS knowledge_base_member_grants;
DROP TABLE IF EXISTS knowledge_base_permission_policies;
DROP TABLE IF EXISTS workspace_permission_policies;

UPDATE permission_group_grants SET permission = 'editor' WHERE permission = 'admin';
ALTER TABLE permission_group_grants DROP CONSTRAINT IF EXISTS permission_group_grants_permission_check;
ALTER TABLE permission_group_grants ADD CONSTRAINT permission_group_grants_permission_check CHECK (permission IN ('viewer', 'editor'));
