package middleware

import (
	"context"
	"net/http"

	"github.com/Tencent/WeKnora/internal/config"
	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
	"github.com/gin-gonic/gin"
)

type departmentScopeLookup interface {
	GetUserScope(context.Context, uint64, string) (map[string]types.OrgMemberRole, error)
}

// DepartmentPermissions attaches the active workspace's current grants after
// authentication, before any KB, chat or file handler can change execution scope.
func DepartmentPermissions(groups departmentScopeLookup, cfg *config.Config) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		caller := types.CallerFromContext(ctx)
		key, isKey := types.TenantAPIKeyScopeFromContext(ctx)
		isWeb := types.PrincipalAuthSourceFromContext(ctx) == types.AuthSourceWeb && !isKey
		isDSH := types.PrincipalAuthSourceFromContext(ctx) == types.AuthSourceDSHEnterprise
		isWorkspaceKey := isKey && !key.IsPlatform()
		if caller.TenantID == 0 || (!isWeb && !isDSH && !isWorkspaceKey) {
			c.Next()
			return
		}
		if isKey && (key.BoundUserID == "" || key.BoundUserID != caller.UserID) {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "Workspace membership required"})
			return
		}
		user, _ := ctx.Value(types.UserContextKey).(*types.User)
		if isWeb && user != nil && user.TenantID != caller.TenantID && IsCrossTenantSuperuser(ctx, cfg) {
			c.Next()
			return
		}
		if groups == nil || caller.UserID == "" {
			c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": "Cannot verify workspace permissions"})
			return
		}
		permissions, err := groups.GetUserScope(ctx, caller.TenantID, caller.UserID)
		if err != nil {
			logger.ErrorWithFields(ctx, err, nil)
			c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"error": "Cannot verify workspace permissions"})
			return
		}
		if permissions != nil && caller.Role.HasPermission(types.TenantRoleAdmin) {
			// A real active admin receives an unrestricted (nil) snapshot.
			// A legacy fallback admin or a concurrently demoted admin must reauthenticate.
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "Workspace membership required"})
			return
		}
		c.Request = c.Request.WithContext(types.WithDepartmentKBScope(ctx, permissions))
		c.Next()
	}
}
