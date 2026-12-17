package middleware

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

type departmentScopeReader func(context.Context, uint64, string) (map[string]types.OrgMemberRole, error)

func (read departmentScopeReader) GetUserScope(ctx context.Context, tenant uint64, user string) (map[string]types.OrgMemberRole, error) {
	return read(ctx, tenant, user)
}

func TestDepartmentPermissionsRefreshesWebSession(t *testing.T) {
	const id = "kb-finance"
	caller := types.Caller{TenantID: 7, Role: types.TenantRoleContributor, UserID: "alice"}
	var grants map[string]types.OrgMemberRole
	var readErr error
	groups := departmentScopeReader(func(_ context.Context, tenantID uint64, userID string) (map[string]types.OrgMemberRole, error) {
		require.Equal(t, caller.TenantID, tenantID)
		require.Equal(t, caller.UserID, userID)
		return grants, readErr
	})
	r := gin.New()
	r.Use(DepartmentPermissions(groups, nil))
	r.GET("/", func(c *gin.Context) {
		permission, restricted := types.DepartmentKBPermission(c.Request.Context(), id)
		switch {
		case !restricted:
			c.String(200, "unrestricted")
		case permission == "":
			c.Status(403)
		default:
			c.String(200, string(permission))
		}
	})
	get := func() *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		ctx := types.WithCaller(req.Context(), caller)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req.WithContext(types.WithPrincipalAuthSource(ctx, types.AuthSourceWeb)))
		return rec
	}
	require.Equal(t, "unrestricted", get().Body.String())
	grants = map[string]types.OrgMemberRole{id: types.OrgRoleEditor}
	require.Equal(t, "editor", get().Body.String())
	delete(grants, id)
	require.Equal(t, http.StatusForbidden, get().Code)
	caller.Role = types.TenantRoleAdmin // A stale or fallback role does not confer admin rights.
	require.Equal(t, http.StatusForbidden, get().Code)
	grants = nil
	require.Equal(t, "unrestricted", get().Body.String())
	readErr = errors.New("database unavailable")
	require.Equal(t, http.StatusServiceUnavailable, get().Code)
}
