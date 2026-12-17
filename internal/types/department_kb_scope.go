package types

import (
	"context"
	"maps"
	"slices"

	"github.com/Tencent/WeKnora/internal/errors"
)

// WithDepartmentKBScope binds an immutable copy to this request. An empty
// assignment denies every KB. A nil map clears an inherited restriction.
func WithDepartmentKBScope(ctx context.Context, permissions map[string]OrgMemberRole) context.Context {
	if permissions == nil && departmentScope(ctx) == nil {
		return ctx
	}
	return context.WithValue(ctx, DepartmentKBScopeContextKey, maps.Clone(permissions))
}

func departmentScope(ctx context.Context) map[string]OrgMemberRole {
	if ctx == nil {
		return nil
	}
	permissions, _ := ctx.Value(DepartmentKBScopeContextKey).(map[string]OrgMemberRole)
	return permissions
}

// DepartmentKBRestricted reports whether this caller is subject to group grants,
// including members whose groups grant access to zero knowledge bases.
func DepartmentKBRestricted(ctx context.Context) bool {
	return departmentScope(ctx) != nil
}

func DepartmentKBPermission(ctx context.Context, kbID string) (OrgMemberRole, bool) {
	permissions := departmentScope(ctx)
	return permissions[kbID], permissions != nil
}

// CanEditDepartmentKB reports whether a restricted workspace member has
// editor-or-higher permission on the target KB (requiring at least Contributor
// workspace role). Covers document upload/edit/reparse/delete, folder creation
// and rename, chunks, FAQ entries, tags, and wiki pages.
func CanEditDepartmentKB(ctx context.Context, tenantID uint64, kbID string) bool {
	caller := CallerFromContext(ctx)
	permission, restricted := DepartmentKBPermission(ctx, kbID)
	return restricted && permission.HasPermission(OrgRoleEditor) && caller.TenantID == tenantID &&
		caller.Role.HasPermission(TenantRoleContributor)
}

// CanManageDepartmentKB reports whether a restricted workspace member has
// single-KB admin permission (requiring at least Contributor workspace role).
// Covers KB settings, indexing config, index rebuild, activity feed, sharing,
// clearing contents, and deleting the KB without granting access to other KBs.
func CanManageDepartmentKB(ctx context.Context, tenantID uint64, kbID string) bool {
	caller := CallerFromContext(ctx)
	permission, restricted := DepartmentKBPermission(ctx, kbID)
	return restricted && permission == OrgRoleAdmin && caller.TenantID == tenantID &&
		caller.Role.HasPermission(TenantRoleContributor)
}

// CanDeleteDepartmentDocuments applies to documents in a department's own
// workspace. API-key capabilities and the target KB write grant are checked
// separately, just as they are for document uploads.
func CanDeleteDepartmentDocuments(ctx context.Context, tenantID uint64, kbID string) bool {
	return CanEditDepartmentKB(ctx, tenantID, kbID)
}

// KnowledgeBaseScopeIDs returns the intersection of user and API-key limits.
// The boolean distinguishes zero permitted bases from unrestricted access.
func KnowledgeBaseScopeIDs(ctx context.Context) ([]string, bool) {
	permissions := departmentScope(ctx)
	key, hasKey := TenantAPIKeyScopeFromContext(ctx)
	if permissions == nil {
		return key.KnowledgeBaseIDs, hasKey && key.IsKnowledgeBaseRestricted()
	}
	ids := make([]string, 0, len(permissions))
	for id, role := range permissions {
		if role.IsValid() && (!hasKey || key.AllowsKnowledgeBase(id)) {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids, true
}

func AuthorizeKnowledgeBaseIDs(ctx context.Context, ids ...string) error {
	for _, id := range ids {
		if role, restricted := DepartmentKBPermission(ctx, id); restricted && !role.IsValid() {
			return errors.NewForbiddenError("permission group does not allow access to this knowledge base")
		}
	}
	return AuthorizeTenantAPIKeyKnowledgeBases(ctx, ids...)
}

// FilterKnowledgeBaseScope validates explicit requests, then intersects any
// resolved defaults with the same limits. It never widens a caller's selection.
func FilterKnowledgeBaseScope(ctx context.Context, requested, resolved []string) ([]string, error) {
	if err := AuthorizeKnowledgeBaseIDs(ctx, requested...); err != nil {
		return nil, err
	}
	if !DepartmentKBRestricted(ctx) {
		return FilterKnowledgeBasesForTenantAPIKeyScope(ctx, requested, resolved)
	}
	filtered := make([]string, 0, len(resolved))
	for _, id := range resolved {
		if AuthorizeKnowledgeBaseIDs(ctx, id) == nil {
			filtered = append(filtered, id)
		}
	}
	return filtered, nil
}

// VisibleAgentKnowledgeScope removes hidden KB references from the agent's
// response. The saved configuration remains available to ownership checks.
func VisibleAgentKnowledgeScope(ctx context.Context, agent *CustomAgent) *CustomAgent {
	if agent == nil || len(agent.Config.KnowledgeBases) == 0 {
		return agent
	}
	ids, _ := FilterKnowledgeBaseScope(ctx, nil, agent.Config.KnowledgeBases)
	if len(ids) == len(agent.Config.KnowledgeBases) {
		return agent
	}
	view := *agent
	view.Config.KnowledgeBases = ids
	return &view
}

// AuthorizeKnowledgeTargets checks the requested bases and leaves individual
// documents to the caller's persisted document-to-KB binding check. Restricted
// API keys retain their existing prohibition on unverified document selectors.
func AuthorizeKnowledgeTargets(ctx context.Context, kbIDs, docIDs []string) error {
	if err := AuthorizeKnowledgeBaseIDs(ctx, kbIDs...); err != nil {
		return err
	}
	return AuthorizeTenantAPIKeyKnowledgeTargets(ctx, kbIDs, docIDs)
}

// DepartmentScopeReduced reports whether a running worker must stop using
// its pinned tools after rechecking its owner's membership and permissions.
func DepartmentScopeReduced(previous, current context.Context) bool {
	after := departmentScope(current)
	if after == nil {
		return false
	}
	before := departmentScope(previous)
	if before == nil {
		return true
	}
	for id, role := range before {
		if !after[id].HasPermission(role) {
			return true
		}
	}
	return false
}
