package middleware

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

type boundKeyStore struct {
	interfaces.TenantAPIKeyService
	key *types.TenantAPIKey
}

func (s boundKeyStore) AuthenticateAPIKey(context.Context, string) (*types.TenantAPIKey, error) {
	return s.key, nil
}

func TestBoundKeyUsesCurrentMemberAndGroupOnEveryCall(t *testing.T) {
	tenantID := uint64(17)
	tenant := &types.Tenant{ID: tenantID, APIPrincipalConfig: &types.APIPrincipalConfig{Mode: types.APIPrincipalModeDirect}}
	key := &types.TenantAPIKey{ID: 12, TenantID: &tenantID, BoundUserID: "alice", FullAccess: true}
	users := &dispatchUserService{t: t, users: map[string]*types.User{
		"alice": {ID: "alice", IsActive: true, IsSystemAdmin: true, CanAccessAllTenants: true},
		"bob":   {ID: "bob", IsActive: true},
	}}
	members := newFakeMemberService()
	members.seedActive("alice", tenantID, types.TenantRoleViewer)
	members.seedActive("bob", tenantID, types.TenantRoleContributor)
	grants := map[string]types.OrgMemberRole{"a": types.OrgRoleViewer, "b": types.OrgRoleViewer}
	r := gin.New()
	r.Use(Auth(&fakeTenantService{tenant: tenant}, users, members, boundKeyStore{key: key}, cfgWithRBAC(false)))
	r.Use(DepartmentPermissions(departmentScopeReader(func(_ context.Context, tid uint64, uid string) (map[string]types.OrgMemberRole, error) {
		require.Equal(t, tenantID, tid)
		require.Equal(t, key.BoundUserID, uid)
		return grants, nil
	}), nil))
	var caller types.Caller
	var sessionOwner, credentialID string
	r.GET("/api/v1/knowledge-bases/:id", func(c *gin.Context) {
		ctx := c.Request.Context()
		caller = types.CallerFromContext(ctx)
		require.Equal(t, key.BoundUserID, caller.UserID)
		require.False(t, types.IsSystemAdminFromContext(ctx))
		machine := ctx.Value(types.UserContextKey).(*types.User)
		require.True(t, types.IsSyntheticUserID(machine.ID))
		require.False(t, machine.IsSystemAdmin || machine.CanAccessAllTenants)
		credentialID = types.MCPOAuthPrincipalFromContext(ctx).StorageID()
		sessionOwner = types.SessionOwnerIDFromContext(ctx)
		if err := types.AuthorizeKnowledgeBaseIDs(ctx, c.Param("id")); err != nil {
			c.Status(http.StatusForbidden)
			return
		}
		c.Status(http.StatusOK)
	})
	get := func(id, external string) int {
		req := httptest.NewRequest("GET", "/api/v1/knowledge-bases/"+id, nil)
		req.Header.Set("X-API-Key", "test")
		req.Header.Set("X-External-User-ID", external)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w.Code
	}
	require.Equal(t, 200, get("a", "bob"))
	require.Equal(t, types.TenantRoleViewer, caller.Role)
	aliceExternalSession, aliceExternalCredentials := sessionOwner, credentialID
	require.Equal(t, 200, get("a", ""))
	aliceSession := sessionOwner
	require.NotEqual(t, aliceSession, aliceExternalSession)
	require.Equal(t, 403, get("hidden", "bob"))

	key.KnowledgeBaseIDs = types.StringArray{"b", "hidden"}
	require.Equal(t, 403, get("a", ""))
	require.Equal(t, 403, get("hidden", ""))
	require.Equal(t, 200, get("b", ""))
	delete(grants, "b")
	require.Equal(t, 403, get("b", ""))
	members.seedActive("alice", tenantID, types.TenantRoleContributor)
	grants["b"] = types.OrgRoleEditor
	require.Equal(t, 200, get("b", ""))
	require.Equal(t, types.TenantRoleContributor, caller.Role)
	users.users["alice"].IsActive = false
	require.Equal(t, 403, get("b", ""))
	users.users["alice"].IsActive = true
	delete(members.members, memberKey("alice", tenantID))
	require.Equal(t, 403, get("b", ""))
	key.BoundUserID = ""
	require.Equal(t, 403, get("b", ""))
	key.BoundUserID = "bob"
	require.Equal(t, 200, get("b", ""))
	require.NotEqual(t, aliceSession, sessionOwner)
	require.Equal(t, 200, get("b", "bob"))
	require.NotEqual(t, aliceExternalSession, sessionOwner)
	require.NotEqual(t, aliceExternalCredentials, credentialID)
}
