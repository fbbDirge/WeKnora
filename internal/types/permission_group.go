package types

import "errors"

// A permission group is a department inside one workspace. Memberships and
// knowledge-base grants are replaced atomically when the group is updated.
type PermissionGroup struct {
	ID string `json:"id"`
	PermissionGroupInput
}

type PermissionGroupInput struct {
	Name           string                 `json:"name"`
	MemberIDs      []string               `json:"member_ids"`
	KnowledgeBases []PermissionGroupGrant `json:"knowledge_bases"`
}

type PermissionGroupGrant struct {
	KnowledgeBaseID string        `json:"knowledge_base_id"`
	Permission      OrgMemberRole `json:"permission"`
}

// WorkspacePermissionPolicy controls whether knowledge-base isolation is
// enforced for non-admin members in a workspace. Explicit distinguishes an
// administrator-saved switch from legacy implicit group-count behavior.
type WorkspacePermissionPolicy struct {
	IsolationEnabled bool `json:"isolation_enabled"`
	Explicit         bool `json:"explicit"`
}

type KnowledgeBaseMemberGrant struct {
	UserID     string        `json:"user_id"`
	Permission OrgMemberRole `json:"permission"`
}

type KnowledgeBaseGroupGrant struct {
	GroupID    string        `json:"group_id"`
	Permission OrgMemberRole `json:"permission"`
}

// KnowledgeBasePermissionPolicy stores workspace-wide default access (e.g.
// company-wide readable KB) and direct per-member overrides/KB-admins.
type KnowledgeBasePermissionPolicy struct {
	KnowledgeBaseID   string                     `json:"knowledge_base_id"`
	DefaultPermission string                     `json:"default_permission"` // none | viewer | editor
	MemberGrants      []KnowledgeBaseMemberGrant `json:"member_grants"`
}

// KnowledgeBasePermissionInput replaces the full access configuration of one
// knowledge base from the KB-centric perspective.
type KnowledgeBasePermissionInput struct {
	DefaultPermission string                     `json:"default_permission"`
	GroupGrants       []KnowledgeBaseGroupGrant  `json:"group_grants"`
	MemberGrants      []KnowledgeBaseMemberGrant `json:"member_grants"`
}

// WorkspacePermissionOverview returns all permission state for one workspace
// in a single consistent snapshot.
type WorkspacePermissionOverview struct {
	Policy                WorkspacePermissionPolicy       `json:"policy"`
	Groups                []PermissionGroup               `json:"groups"`
	KnowledgeBasePolicies []KnowledgeBasePermissionPolicy `json:"knowledge_base_policies"`
}

var (
	ErrInvalidPermissionGroup   = errors.New("invalid permission group")
	ErrPermissionGroupNotFound  = errors.New("permission group not found")
	ErrPermissionGroupNameTaken = errors.New("a permission group with that name already exists")
)
