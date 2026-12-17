package dto

import (
	"context"

	"github.com/Tencent/WeKnora/internal/types"
)

// RoleFromContext returns the caller's tenant role from ctx.
func RoleFromContext(ctx context.Context) types.TenantRole {
	return types.TenantRoleFromContext(ctx)
}

// CanViewIntegrationSecrets requires both the member's admin role and the
// credential's settings capability for user-bound keys.
func CanViewIntegrationSecrets(ctx context.Context) bool {
	admin := RoleFromContext(ctx).HasPermission(types.TenantRoleAdmin)
	scope, isKey := types.TenantAPIKeyScopeFromContext(ctx)
	if !isKey {
		return admin
	}
	canManage := scope.FullAccess || scope.HasCapability(types.APIKeyCapabilityManageTenantSettings)
	if scope.BoundUserID != "" {
		return admin && canManage
	}
	return canManage
}

// RoleCanViewTenantAPIKey is true for Owner+ only.
func RoleCanViewTenantAPIKey(role types.TenantRole) bool {
	return role.HasPermission(types.TenantRoleOwner)
}

// CanViewTenantAPIKey is true for Owner+ only.
func CanViewTenantAPIKey(ctx context.Context) bool {
	_, isKey := types.TenantAPIKeyScopeFromContext(ctx)
	return !isKey && RoleCanViewTenantAPIKey(RoleFromContext(ctx))
}
