package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
)

type registryTestTenants struct{ interfaces.TenantService }

func (registryTestTenants) GetTenantsByIDs(_ context.Context, ids []uint64) (map[uint64]*types.Tenant, error) {
	return map[uint64]*types.Tenant{12: {ID: 12, Name: "Workspace"}}, nil
}

type registryTestStore struct {
	interfaces.DSHConnectionRepository
}

func (registryTestStore) State(_ context.Context, _ uint64) (*types.DSHConnectionState, error) {
	return &types.DSHConnectionState{Revision: 3, Mappings: []types.DSHMemberMapping{{Subject: "private-employee-id", UserID: "member"}}}, nil
}

func TestDSHRegistryScope(t *testing.T) {
	h := NewDSHRegistryHandler(registryTestStore{}, registryTestTenants{})
	engine := gin.New()
	engine.Use(errorCapture(), h.RequireWebAdmin)
	engine.GET("/:id", h.Get)
	for _, tc := range []struct {
		name, path, source string
		admin, dispatch    bool
		status             int
	}{
		{"system admin may register another workspace", "/12", types.AuthSourceWeb, true, false, 200},
		{"absent workspace", "/13", types.AuthSourceWeb, true, false, 404},
		{"owner cannot use central registry", "/12", types.AuthSourceWeb, false, false, 403},
		{"delegated call", "/12", types.AuthSourceWeb, true, true, 403},
		{"machine credentials", "/12", types.AuthSourceAPIPlatformKey, true, false, 403},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.path, nil)
			ctx := types.WithCaller(req.Context(), types.Caller{TenantID: 1, UserID: "operator", Role: types.TenantRoleOwner})
			ctx = types.WithPrincipalAuthSource(ctx, tc.source)
			ctx = context.WithValue(ctx, types.SystemAdminContextKey, tc.admin)
			if tc.dispatch {
				ctx = types.WithInternalDispatch(ctx, types.InternalDispatch{UserID: "operator", TenantID: 1})
			}
			rec := httptest.NewRecorder()
			engine.ServeHTTP(rec, req.WithContext(ctx))
			require.Equal(t, tc.status, rec.Code)
			if rec.Code == http.StatusOK {
				var response struct{ Data map[string]any }
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &response))
				require.Equal(t, map[string]any{"revision": float64(3), "connection": nil, "mapping_count": float64(1)}, response.Data)
			}
		})
	}
}
