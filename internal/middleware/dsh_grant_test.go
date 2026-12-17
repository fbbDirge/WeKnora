package middleware

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/Tencent/WeKnora/internal/agent/tools"
	"github.com/Tencent/WeKnora/internal/application/access"
	"github.com/Tencent/WeKnora/internal/types"
	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/require"
)

func TestDSHGrant(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	require.NoError(t, err)
	der, err := x509.MarshalPKIXPublicKey(pub)
	require.NoError(t, err)
	trust := dshGrantTrust{Issuer: "https://issuer.example", Audience: "https://weknora.example/api/v1",
		AppCode: "dsh", EnterpriseCode: "company", PublicKeyPEM: string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der})),
		Users: map[string]dshGrantBinding{"subject-a": {UserID: "alice", TenantID: 17}}}
	path := filepath.Join(t.TempDir(), "trust.json")
	raw, err := json.Marshal(trust)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(path, raw, 0600))
	t.Setenv("WEKNORA_DSH_TRUST_FILE", path)
	now := time.Now().Truncate(time.Second)
	claims := dshGrantClaims{RegisteredClaims: jwt.RegisteredClaims{
		Issuer: trust.Issuer, Audience: jwt.ClaimStrings{trust.Audience}, Subject: "subject-a",
		IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(4 * time.Minute)),
	}, AppCode: trust.AppCode, EnterpriseCode: trust.EnterpriseCode}
	sign := func(c dshGrantClaims) string {
		s, err := jwt.NewWithClaims(jwt.SigningMethodEdDSA, c).SignedString(priv)
		require.NoError(t, err)
		return "Bearer dsh1." + s
	}
	signed := sign(claims)
	alice := &types.User{ID: "alice", TenantID: 23, IsActive: true, CanAccessAllTenants: true, IsSystemAdmin: true}
	users := &dispatchUserService{t: t, users: map[string]*types.User{"alice": alice}}
	members := newFakeMemberService()
	members.seedActive("alice", 17, types.TenantRoleContributor)
	tenant := &fakeTenantService{tenant: &types.Tenant{ID: 17}}
	grants := map[string]types.OrgMemberRole{"w": types.OrgRoleEditor, "r": types.OrgRoleViewer}
	cfg := cfgWithRBAC(false)
	var caller types.Caller
	var storedOwner string
	const listPath = "/api/v1/knowledge-bases"
	router := func() *gin.Engine {
		r := gin.New()
		r.Use(ErrorHandler(), Auth(tenant, users, members, nil, cfg), DepartmentPermissions(
			departmentScopeReader(func(_ context.Context, tid uint64, uid string) (map[string]types.OrgMemberRole, error) {
				require.Equal(t, uint64(17), tid)
				require.Equal(t, "alice", uid)
				return grants, nil
			}), cfg))
		r.GET(listPath, func(c *gin.Context) {
			ctx := c.Request.Context()
			caller = types.CallerFromContext(ctx)
			user := ctx.Value(types.UserContextKey).(*types.User)
			require.False(t, user.IsSystemAdmin || user.CanAccessAllTenants || types.IsSystemAdminFromContext(ctx))
			require.Equal(t, types.AuthSourceDSHEnterprise, types.PrincipalAuthSourceFromContext(ctx))
			p, ok := types.PrincipalFromContext(ctx)
			require.True(t, ok)
			require.Equal(t, types.Principal{Type: types.PrincipalDSHUser, ID: "alice"}, p)
			_, mayRedispatch := tools.OperationIdentityFromContext(ctx)
			require.False(t, mayRedispatch, "agent chat may not elevate a delegated grant to internal web operations")
			_, isKey := types.TenantAPIKeyScopeFromContext(ctx)
			require.False(t, isKey)
			if grants != nil {
				require.Error(t, types.AuthorizeKnowledgeBaseIDs(ctx, "hidden"))
				require.NoError(t, types.AuthorizeKnowledgeBaseIDs(ctx, "r"))
			}
			c.Status(http.StatusOK)
		})
		r.POST("/api/v1/sessions", func(c *gin.Context) {
			ctx := c.Request.Context()
			s := &types.Session{UserID: types.SessionOwnerIDFromContext(ctx)}
			types.StampSessionOwnerSource(ctx, s)
			storedOwner = s.UserID
			require.Equal(t, types.AuthSourceDSHEnterprise, s.OwnerAuthSource)
			c.Status(http.StatusOK)
		})
		kbs := &stubKBLookup{kbs: map[string]*types.KnowledgeBase{}}
		for _, id := range []string{"r", "w", "hidden"} {
			kbs.kbs[id] = &types.KnowledgeBase{ID: id, TenantID: 17}
		}
		r.POST(listPath+"/:id/knowledge/file", RequireRole(types.TenantRoleContributor, cfg),
			RequireKBAccess(KBIDFromParam("id"), types.OrgRoleEditor, kbs, nil, nil, cfg), func(c *gin.Context) {
				require.NoError(t, access.RequireKBWrite(c.Request.Context(), kbs.kbs[c.Param("id")]))
				c.Status(http.StatusOK)
			})
		r.GET("/api/v1/system/admin/config", func(c *gin.Context) { c.Status(http.StatusOK) })
		r.GET("/api/v1/auth/config", func(c *gin.Context) { c.Status(http.StatusOK) })
		return r
	}
	r := router()
	call := func(method, path, authorization string, headers ...string) int {
		req := httptest.NewRequest(method, path, nil)
		req.Header.Set("Authorization", authorization)
		for i := 0; i < len(headers); i += 2 {
			req.Header.Add(headers[i], headers[i+1])
		}
		response := httptest.NewRecorder()
		r.ServeHTTP(response, req)
		return response.Code
	}

	require.Equal(t, 200, call("GET", listPath, signed))
	require.Equal(t, types.Caller{TenantID: 17, UserID: "alice", Role: types.TenantRoleContributor}, caller)
	require.True(t, alice.IsSystemAdmin && alice.CanAccessAllTenants, "do not change the stored account")
	require.Equal(t, 200, call("POST", "/api/v1/sessions", signed))
	require.Equal(t, "alice", storedOwner)
	require.Equal(t, 200, call("POST", listPath+"/w/knowledge/file", signed))
	require.Equal(t, 403, call("POST", listPath+"/r/knowledge/file", signed))
	require.Equal(t, 403, call("POST", listPath+"/hidden/knowledge/file", signed))
	grants["w"] = types.OrgRoleViewer
	require.Equal(t, 403, call("POST", listPath+"/w/knowledge/file", signed))
	grants = nil
	members.seedActive("alice", 17, types.TenantRoleViewer)
	require.Equal(t, 403, call("POST", listPath+"/w/knowledge/file", signed), "a delegated viewer cannot upload even if global RBAC is disabled")
	require.Equal(t, 403, call("GET", "/api/v1/system/admin/config", signed))
	require.Equal(t, 403, call("GET", "/api/v1/auth/config", signed))
	require.Equal(t, 401, call("GET", listPath, signed, "X-Tenant-ID", "23"))
	require.Equal(t, 401, call("GET", listPath, signed, "X-API-Key", "other"))
	require.Equal(t, 401, call("GET", listPath, "Bearer ordinary", "Authorization", signed))
	require.Equal(t, 401, call("GET", listPath, signed+", Bearer ordinary"))
	for _, tc := range []struct {
		name string
		edit func(*dshGrantClaims)
	}{
		{"issuer", func(c *dshGrantClaims) { c.Issuer = "https://other" }},
		{"audience", func(c *dshGrantClaims) { c.Audience = jwt.ClaimStrings{"https://other"} }},
		{"multiple audiences", func(c *dshGrantClaims) { c.Audience = jwt.ClaimStrings{"https://other", trust.Audience} }},
		{"unmapped subject", func(c *dshGrantClaims) { c.Subject = "alice" }},
		{"enterprise", func(c *dshGrantClaims) { c.EnterpriseCode = "other" }},
		{"app", func(c *dshGrantClaims) { c.AppCode = "other" }},
		{"expires", func(c *dshGrantClaims) { c.ExpiresAt = jwt.NewNumericDate(now.Add(-time.Second)) }},
		{"missing expiry", func(c *dshGrantClaims) { c.ExpiresAt = nil }},
		{"missing issued-at", func(c *dshGrantClaims) { c.IssuedAt = nil }},
		{"not yet issued", func(c *dshGrantClaims) { c.IssuedAt = jwt.NewNumericDate(now.Add(2 * time.Minute)) }},
		{"long validity", func(c *dshGrantClaims) { c.ExpiresAt = jwt.NewNumericDate(now.Add(5*time.Minute + time.Second)) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			changed := claims
			tc.edit(&changed)
			require.Equal(t, 401, call("GET", listPath, sign(changed)))
		})
	}
	_, otherPrivate, err := ed25519.GenerateKey(rand.Reader)
	require.NoError(t, err)
	badSignature, err := jwt.NewWithClaims(jwt.SigningMethodEdDSA, claims).SignedString(otherPrivate)
	require.NoError(t, err)
	require.Equal(t, 401, call("GET", listPath, "Bearer dsh1."+badSignature))
	wrongAlg, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte("test"))
	require.NoError(t, err)
	require.Equal(t, 401, call("GET", listPath, "Bearer dsh1."+wrongAlg))
	alice.IsActive = false
	require.Equal(t, 403, call("GET", listPath, signed))
	alice.IsActive = true
	delete(members.members, memberKey("alice", 17))
	require.Equal(t, 403, call("GET", listPath, signed))
	t.Setenv("WEKNORA_DSH_TRUST_FILE", "")
	r = router()
	require.Equal(t, 401, call("GET", listPath, signed))
	t.Setenv("WEKNORA_DSH_TRUST_FILE", path+".missing")
	r = router()
	require.Equal(t, 503, call("GET", listPath, signed))
}

func TestDSHPluginRouteAllowsPanelManagementOnly(t *testing.T) {
	allowed := [][2]string{
		{"GET", "/api/v1/knowledge-bases"},
		{"GET", "/api/v1/knowledge-bases/:id/knowledge"},
		{"POST", "/api/v1/knowledge-bases/:id/knowledge/file"},
		{"POST", "/api/v1/knowledge-bases/:id/knowledge/manual"},
		{"POST", "/api/v1/knowledge-bases/:id/knowledge/url"},
		{"GET", "/api/v1/knowledge/search"},
		{"GET", "/api/v1/knowledge/:id"},
		{"PUT", "/api/v1/knowledge/:id"},
		{"PUT", "/api/v1/knowledge/manual/:id"},
		{"POST", "/api/v1/knowledge/:id/reparse"},
		{"DELETE", "/api/v1/knowledge/:id"},
		{"GET", "/api/v1/chunks/:knowledge_id"},
		{"PUT", "/api/v1/chunks/:knowledge_id/:id"},
		{"DELETE", "/api/v1/chunks/:knowledge_id/:id"},
		{"POST", "/api/v1/knowledge-search"},
		{"POST", "/api/v1/sessions"},
		{"POST", "/api/v1/knowledge-chat/:session_id"},
		{"POST", "/api/v1/agent-chat/:session_id"},
	}
	for _, tc := range allowed {
		require.True(t, dshPluginRoute(tc[0], tc[1]), "expected allowed: %s %s", tc[0], tc[1])
	}

	denied := [][2]string{
		{"DELETE", "/api/v1/knowledge-bases/:id"},
		{"DELETE", "/api/v1/knowledge-bases/:id/knowledge"},
		{"DELETE", "/api/v1/chunks/:knowledge_id"},
		{"GET", "/api/v1/system/admin/config"},
		{"GET", "/api/v1/auth/config"},
		{"POST", "/api/v1/dsh-connections"},
	}
	for _, tc := range denied {
		require.False(t, dshPluginRoute(tc[0], tc[1]), "expected denied: %s %s", tc[0], tc[1])
	}
}
