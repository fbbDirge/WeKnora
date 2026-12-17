package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/Tencent/WeKnora/internal/application/repository"
	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/types"
)

func TestTenantAPIKeyBindingManagement(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&types.TenantAPIKey{}, &types.TenantMember{}))
	require.NoError(t, db.Exec(`
		CREATE TABLE users (id TEXT PRIMARY KEY, is_active BOOLEAN, deleted_at DATETIME);
		INSERT INTO users (id, is_active) VALUES
		  ('owner', TRUE), ('editor', TRUE), ('other', TRUE), ('former', TRUE),
		  ('suspended', TRUE), ('disabled', FALSE), ('deleted', TRUE);
		UPDATE users SET deleted_at = CURRENT_TIMESTAMP WHERE id = 'deleted';
		INSERT INTO tenant_members (tenant_id, user_id, role, status) VALUES
		  (5, 'owner', 'owner', 'active'), (5, 'editor', 'contributor', 'active'),
		  (6, 'other', 'viewer', 'active'), (5, 'suspended', 'viewer', 'suspended'),
		  (5, 'disabled', 'viewer', 'active'), (5, 'deleted', 'viewer', 'active'),
		  (5, 'former', 'viewer', 'active');
		UPDATE tenant_members SET deleted_at = CURRENT_TIMESTAMP WHERE user_id = 'former';`).Error)
	h := TenantHandler{apiKeyService: service.NewTenantAPIKeyService(repository.NewTenantAPIKeyRepository(db))}
	router := gin.New()
	router.Use(errorCapture())
	router.POST("/:id/api-keys", h.CreateAPIKey)
	router.PUT("/:id/api-keys/:key_id", h.UpdateAPIKey)
	router.GET("/:id/api-keys", h.ListAPIKeys)
	call := func(method, path, body string, status int) string {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-External-User-ID", "editor")
		ctx := types.WithCaller(req.Context(), types.Caller{TenantID: 5, UserID: "owner", Role: types.TenantRoleOwner})
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req.WithContext(ctx))
		require.Equal(t, status, rec.Code, rec.Body.String())
		return rec.Body.String()
	}
	const create = "/5/api-keys"
	const edit = "/5/api-keys/1"
	const defaults = `{"name":"integration","full_access":true}`
	created := call(http.MethodPost, create, defaults, http.StatusCreated)
	require.Contains(t, created, `"bound_user_id":"owner"`)
	for _, id := range []string{"", "missing", "system-5", "other", "former", "suspended", "disabled", "deleted"} {
		request := `{"name":"integration","full_access":true,"bound_user_id":"` + id + `"}`
		call(http.MethodPost, create, request, http.StatusBadRequest)
		call(http.MethodPut, edit, request, http.StatusBadRequest)
	}
	updated := call(http.MethodPut, edit, `{"name":"integration","full_access":true,"bound_user_id":"editor"}`, http.StatusOK)
	require.Contains(t, updated, `"bound_user_id":"editor"`)
	unchanged := call(http.MethodPut, edit, defaults, http.StatusOK)
	require.Contains(t, unchanged, `"bound_user_id":"editor"`)
	listed := call(http.MethodGet, create, "", http.StatusOK)
	require.Contains(t, listed, `"bound_user_id":"editor"`)
	require.NotContains(t, listed, `"bound_user_id":"owner"`)
}

func TestTenantAPIKeyManagementRequiresActiveWorkspaceOwner(t *testing.T) {
	for _, tc := range []struct {
		name, source, path string
		role               types.TenantRole
		status             types.TenantMemberStatus
		delegated          bool
		want               int
	}{
		{"owner", types.AuthSourceWeb, "/5", types.TenantRoleOwner, types.TenantMemberStatusActive, false, http.StatusNoContent},
		{"admin", types.AuthSourceWeb, "/5", types.TenantRoleAdmin, types.TenantMemberStatusActive, false, http.StatusForbidden},
		{"suspended owner", types.AuthSourceWeb, "/5", types.TenantRoleOwner, types.TenantMemberStatusSuspended, false, http.StatusForbidden},
		{"another workspace", types.AuthSourceWeb, "/6", types.TenantRoleOwner, types.TenantMemberStatusActive, false, http.StatusForbidden},
		{"workspace key", types.AuthSourceAPITenantKey, "/5", types.TenantRoleOwner, types.TenantMemberStatusActive, false, http.StatusForbidden},
		{"delegated owner", types.AuthSourceWeb, "/5", types.TenantRoleOwner, types.TenantMemberStatusActive, true, http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := TenantHandler{memberService: groupTestMembership{member: &types.TenantMember{
				UserID: "user", TenantID: 5, Role: tc.role, Status: tc.status,
			}}}
			router := gin.New()
			router.Use(errorCapture())
			router.GET("/:id", h.RequireAPIKeyOwner, func(c *gin.Context) { c.Status(http.StatusNoContent) })
			req := httptest.NewRequest(http.MethodGet, tc.path, nil)
			ctx := types.WithCaller(req.Context(), types.Caller{TenantID: 5, UserID: "user", Role: types.TenantRoleOwner})
			if tc.delegated {
				ctx = types.WithInternalDispatch(ctx, types.InternalDispatch{UserID: "user", TenantID: 5})
			}
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req.WithContext(types.WithPrincipalAuthSource(ctx, tc.source)))
			require.Equal(t, tc.want, rec.Code)
		})
	}
}
