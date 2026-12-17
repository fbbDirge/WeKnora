package interfaces

import (
	"context"

	"github.com/Tencent/WeKnora/internal/types"
)

type PermissionGroupRepository interface {
	List(ctx context.Context, tenantID uint64) ([]types.PermissionGroup, error)
	GetOverview(ctx context.Context, tenantID uint64) (*types.WorkspacePermissionOverview, error)
	SetPolicy(ctx context.Context, tenantID uint64, isolationEnabled bool) (*types.WorkspacePermissionPolicy, error)
	Create(ctx context.Context, tenantID uint64, input types.PermissionGroupInput) (*types.PermissionGroup, error)
	Update(ctx context.Context, tenantID uint64, groupID string, input types.PermissionGroupInput) (*types.PermissionGroup, error)
	Delete(ctx context.Context, tenantID uint64, groupID string) error
	SaveKnowledgeBasePolicy(ctx context.Context, tenantID uint64, kbID string, input types.KnowledgeBasePermissionInput) (*types.KnowledgeBasePermissionPolicy, error)
	SetKnowledgeBaseDefaultPermission(ctx context.Context, tenantID uint64, kbID string, defaultPermission string) error
	SetMemberGroups(ctx context.Context, tenantID uint64, userID string, groupIDs []string) error
	SyncDepartmentMembers(ctx context.Context, tenantID uint64, departments map[string][]string, managedUserIDs []string) (int, error)

	// GetUserScope returns nil when workspace permission isolation is disabled
	// or the user is an active workspace admin/owner. An empty non-nil map
	// means isolation is enabled and this user has no knowledge-base grants.
	GetUserScope(ctx context.Context, tenantID uint64, userID string) (map[string]types.OrgMemberRole, error)
}
