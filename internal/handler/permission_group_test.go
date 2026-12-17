package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
)

type groupTestMembership struct {
	interfaces.TenantMemberService
	member *types.TenantMember
}

func (s groupTestMembership) GetMembership(_ context.Context, userID string, tenantID uint64) (*types.TenantMember, error) {
	if s.member != nil && s.member.UserID == userID && s.member.TenantID == tenantID {
		return s.member, nil
	}
	return nil, nil
}

func TestPermissionGroupManagementRequiresActiveWorkspaceAdmin(t *testing.T) {
	for _, tc := range []struct {
		name   string
		role   types.TenantRole
		status types.TenantMemberStatus
		source string
		want   int
	}{
		{"admin", types.TenantRoleAdmin, types.TenantMemberStatusActive, types.AuthSourceWeb, http.StatusNoContent},
		{"owner", types.TenantRoleOwner, types.TenantMemberStatusActive, types.AuthSourceWeb, http.StatusNoContent},
		{"stale admin claim", types.TenantRoleContributor, types.TenantMemberStatusActive, types.AuthSourceWeb, http.StatusForbidden},
		{"workspace viewer", types.TenantRoleViewer, types.TenantMemberStatusActive, types.AuthSourceWeb, http.StatusForbidden},
		{"suspended admin", types.TenantRoleAdmin, types.TenantMemberStatusSuspended, types.AuthSourceWeb, http.StatusForbidden},
		{"machine", types.TenantRoleAdmin, types.TenantMemberStatusActive, types.AuthSourceAPITenantKey, http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := NewPermissionGroupHandler(nil, groupTestMembership{member: &types.TenantMember{UserID: "user", TenantID: 5, Role: tc.role, Status: tc.status}}, nil)
			r := gin.New()
			r.Use(errorCapture())
			r.POST("/:id", h.RequireAdmin, func(c *gin.Context) { c.Status(http.StatusNoContent) })
			req := httptest.NewRequest(http.MethodPost, "/5", nil)
			ctx := types.WithPrincipalAuthSource(req.Context(), tc.source)
			ctx = types.WithCaller(ctx, types.Caller{TenantID: 5, UserID: "user", Role: types.TenantRoleAdmin})
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, req.WithContext(ctx))
			require.Equal(t, tc.want, rec.Code)
			if tc.want == http.StatusNoContent {
				otherWorkspace := httptest.NewRequest(http.MethodPost, "/6", nil).WithContext(ctx)
				rec = httptest.NewRecorder()
				r.ServeHTTP(rec, otherWorkspace)
				require.Equal(t, http.StatusForbidden, rec.Code)
			}
		})
	}
}
