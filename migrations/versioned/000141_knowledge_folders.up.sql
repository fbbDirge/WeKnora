-- Only explicitly created document folders need rows. Uploaded document paths
-- continue to supply the rest of the navigation tree.
CREATE TABLE knowledge_folders (
    tenant_id BIGINT NOT NULL,
    knowledge_base_id VARCHAR(36) NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
    folder_path VARCHAR(1024) NOT NULL,
    PRIMARY KEY (knowledge_base_id, tenant_id, folder_path)
);
