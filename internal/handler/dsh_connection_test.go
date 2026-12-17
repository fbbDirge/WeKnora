package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
)

func TestDSHConnectionManagementPermissions(t *testing.T) {
	for _, tc := range []struct {
		name, path, source string
		role               types.TenantRole
		platform, dispatch bool
		want               int
	}{
		{"active owner maps employees", "/5/mappings", types.AuthSourceWeb, types.TenantRoleOwner, false, false, 204},
		{"active owner can request activation", "/5/activation", types.AuthSourceWeb, types.TenantRoleOwner, false, false, 204},
		{"workspace owner cannot activate another workspace", "/6/activation", types.AuthSourceWeb, types.TenantRoleOwner, false, false, 403},
		{"workspace admin cannot activate", "/5/activation", types.AuthSourceWeb, types.TenantRoleAdmin, false, false, 403},
		{"delegated employee cannot activate", "/5/activation", types.AuthSourceDSHEnterprise, types.TenantRoleOwner, false, false, 403},
		{"workspace owner can configure signers", "/5", types.AuthSourceWeb, types.TenantRoleOwner, false, false, 204},
		{"workspace owner cannot replace another workspace signer", "/6", types.AuthSourceWeb, types.TenantRoleOwner, false, false, 403},
		{"workspace admin cannot configure signers", "/5", types.AuthSourceWeb, types.TenantRoleAdmin, false, false, 403},
		{"system admin configures trust", "/5", types.AuthSourceWeb, types.TenantRoleViewer, true, false, 204},
		{"system admin cannot change path tenant", "/6", types.AuthSourceWeb, types.TenantRoleViewer, true, false, 403},
		{"agent cannot configure trust", "/5", types.AuthSourceWeb, types.TenantRoleOwner, true, true, 403},
		{"platform key cannot configure trust", "/5", types.AuthSourceAPIPlatformKey, types.TenantRoleOwner, true, false, 403},
		{"team admin cannot map employees", "/5/mappings", types.AuthSourceWeb, types.TenantRoleAdmin, false, false, 403},
		{"delegated worker cannot map employees", "/5/mappings", types.AuthSourceDSHEnterprise, types.TenantRoleOwner, false, false, 403},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := NewDSHConnectionHandler(nil, groupTestMembership{member: &types.TenantMember{UserID: "actor", TenantID: 5, Role: tc.role, Status: types.TenantMemberStatusActive}}, nil, nil)
			r := gin.New()
			r.Use(errorCapture())
			success := func(c *gin.Context) { c.Status(http.StatusNoContent) }
			group := r.Group("/:id", h.Authorize)
			group.PUT("/mappings", success)
			group.PUT("/activation", success)
			group.PUT("", success)
			req := httptest.NewRequest(http.MethodPut, tc.path, nil)
			ctx := types.WithPrincipalAuthSource(req.Context(), tc.source)
			ctx = types.WithCaller(ctx, types.Caller{TenantID: 5, UserID: "actor", Role: tc.role})
			ctx = context.WithValue(ctx, types.SystemAdminContextKey, tc.platform)
			if tc.dispatch {
				ctx = types.WithInternalDispatch(ctx, types.InternalDispatch{UserID: "actor", TenantID: 5})
			}
			rec := httptest.NewRecorder()
			r.ServeHTTP(rec, req.WithContext(ctx))
			require.Equal(t, tc.want, rec.Code)
		})
	}
}

type activationTestRepository struct {
	interfaces.DSHConnectionRepository
}

func (activationTestRepository) SetActivation(_ context.Context, _ uint64, _ uint64, _ bool) (*types.DSHConnectionState, error) {
	return &types.DSHConnectionState{}, nil
}

func TestDSHActivationRequest(t *testing.T) {
	h := NewDSHConnectionHandler(activationTestRepository{}, nil, nil, nil)
	router := gin.New()
	router.Use(errorCapture())
	router.PUT("/activation", h.SetActivation)
	for _, tc := range []struct {
		body string
		want int
	}{
		{`{"revision":1,"enabled":false}`, http.StatusOK},
		{`{"revision":1,"enabled":true,"issuer":"https://example.com"}`, http.StatusBadRequest},
		{`{"revision":1,"enabled":true,"owner_activation_allowed":true}`, http.StatusBadRequest},
		{`{"revision":1,"enabled":true}{}`, http.StatusBadRequest},
		{`{"revision":1}`, http.StatusBadRequest},
		{`{"enabled":false}`, http.StatusBadRequest},
		{`{"revision":1,"enabled":null}`, http.StatusBadRequest},
	} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPut, "/activation", strings.NewReader(tc.body))
		router.ServeHTTP(rec, req)
		require.Equal(t, tc.want, rec.Code, tc.body)
	}
}
