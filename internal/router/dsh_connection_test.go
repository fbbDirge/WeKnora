package router

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/Tencent/WeKnora/internal/handler"
	"github.com/Tencent/WeKnora/internal/middleware"
	"github.com/Tencent/WeKnora/internal/types"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
)

type dshRouteMembership struct {
	interfaces.TenantMemberService
	member *types.TenantMember
}

func (m *dshRouteMembership) GetMembership(_ context.Context, _ string, _ uint64) (*types.TenantMember, error) {
	return m.member, nil
}

type dshRouteStore struct {
	interfaces.DSHConnectionRepository
	tenantID uint64
	state    types.DSHConnectionState
}

func (s *dshRouteStore) SaveConnection(_ context.Context, tenantID, revision uint64, c types.DSHConnection) (*types.DSHConnectionState, error) {
	if revision != s.state.Revision {
		return nil, types.ErrDSHConnectionConflict
	}
	s.tenantID = tenantID
	s.state.Revision++
	s.state.Connection = &c
	return &s.state, nil
}

func TestDSHWorkspaceRoutesOwnerConfiguresOwnSource(t *testing.T) {
	t.Setenv("WEKNORA_DSH_TRUST_FILE", "")
	membership := &dshRouteMembership{member: &types.TenantMember{TenantID: 5, UserID: "me", Role: types.TenantRoleOwner, Status: types.TenantMemberStatusActive}}
	store := &dshRouteStore{}
	engine := gin.New()
	engine.Use(middleware.ErrorHandler())
	registerDSHWorkspaceRoutes(engine.Group("/api/v1"), handler.NewDSHConnectionHandler(store, membership, nil, nil))
	call := func(id, body string) int {
		req := httptest.NewRequest(http.MethodPut, "/api/v1/tenants/"+id+"/dsh-connection", strings.NewReader(body))
		ctx := types.WithCaller(req.Context(), types.Caller{TenantID: 5, UserID: "me", Role: types.TenantRoleOwner})
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req.WithContext(types.WithPrincipalAuthSource(ctx, types.AuthSourceWeb)))
		return rec.Code
	}
	require.Equal(t, http.StatusOK, call("5", `{"revision":0,"connection":{"issuer":"https://identity","enabled":false}}`))
	require.EqualValues(t, 5, store.tenantID)
	require.Equal(t, "https://identity", store.state.Connection.Issuer)
	require.Equal(t, http.StatusOK, call("5", `{"revision":1,"connection":{"issuer":"https://replacement","enabled":true}}`))
	require.True(t, store.state.Connection.Enabled)
	require.Equal(t, "https://replacement", store.state.Connection.Issuer)
	require.Equal(t, http.StatusForbidden, call("6", `{"revision":2,"connection":{}}`))
	membership.member.Status = types.TenantMemberStatusSuspended
	require.Equal(t, http.StatusForbidden, call("5", `{"revision":2,"connection":{}}`))
	require.EqualValues(t, 2, store.state.Revision)
}
