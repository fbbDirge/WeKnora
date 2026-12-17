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

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/Tencent/WeKnora/internal/application/repository"
	"github.com/Tencent/WeKnora/internal/types"
)

func TestDSHManagedGrantUsesCurrentConnectionAndMembership(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.Exec(`CREATE TABLE tenants (id INTEGER PRIMARY KEY);
		CREATE TABLE users (id TEXT PRIMARY KEY,is_active BOOLEAN,deleted_at DATETIME);
		CREATE TABLE tenant_members (id INTEGER PRIMARY KEY,tenant_id INTEGER,user_id TEXT,role TEXT,status TEXT,deleted_at DATETIME);
		CREATE TABLE knowledge_bases (id TEXT PRIMARY KEY,tenant_id INTEGER,deleted_at DATETIME,is_temporary BOOLEAN DEFAULT FALSE);
		INSERT INTO tenants VALUES (17);
		INSERT INTO users VALUES ('alice',true,NULL),('bob',true,NULL);
		INSERT INTO tenant_members VALUES (1,17,'alice','viewer','active',NULL),(2,17,'bob','contributor','active',NULL);
		INSERT INTO knowledge_bases (id,tenant_id) VALUES ('sales',17),('finance',17);`).Error)
	for _, path := range []string{
		"../../migrations/sqlite/000054_permission_groups.up.sql",
		"../../migrations/sqlite/000057_dsh_connections.up.sql",
		"../../migrations/sqlite/000058_dsh_owner_activation.up.sql",
		"../../migrations/sqlite/000059_workspace_permission_policy.up.sql",
	} {
		migration, err := os.ReadFile(path)
		require.NoError(t, err)
		require.NoError(t, db.Exec(string(migration)).Error)
	}
	require.NoError(t, db.Exec(`INSERT INTO permission_groups VALUES ('g1',17,'Sales'),('g2',17,'Finance');
		INSERT INTO permission_group_members VALUES ('g1',1),('g2',2);
		INSERT INTO permission_group_grants VALUES ('g1','sales','viewer'),('g2','finance','editor');`).Error)
	store := repository.NewDSHConnectionRepository(db)
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	require.NoError(t, err)
	der, err := x509.MarshalPKIXPublicKey(pub)
	require.NoError(t, err)
	issuer := types.DSHIssuer{Issuer: "https://id", Audience: "https://kb/api/v1", EnterpriseCode: "corp", AppCode: "DSH"}
	connection := types.DSHConnection{DSHIssuer: issuer, Enabled: true, OwnerActivationAllowed: true, PublicKeyPEM: string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der}))}

	// Keep the legacy file present while the same workspace is migrated.
	legacy := dshGrantTrust{Issuer: issuer.Issuer, Audience: issuer.Audience, AppCode: issuer.AppCode, EnterpriseCode: issuer.EnterpriseCode, PublicKeyPEM: connection.PublicKeyPEM, Users: map[string]dshGrantBinding{"employee-a": {TenantID: 17, UserID: "alice"}}}
	raw, err := json.Marshal(legacy)
	require.NoError(t, err)
	path := filepath.Join(t.TempDir(), "trust.json")
	require.NoError(t, os.WriteFile(path, raw, 0600))
	t.Setenv("WEKNORA_DSH_TRUST_FILE", path)
	people := &dispatchUserService{t: t, users: map[string]*types.User{"alice": {ID: "alice", IsActive: true}, "bob": {ID: "bob", IsActive: true}}}
	members := newFakeMemberService()
	members.seedActive("alice", 17, types.TenantRoleViewer)
	members.seedActive("bob", 17, types.TenantRoleContributor)
	members.members[memberKey("alice", 17)].ID = 1
	members.members[memberKey("bob", 17)].ID = 2
	router := gin.New()
	cfg := cfgWithRBAC(false)
	router.Use(Auth(&fakeTenantService{tenant: &types.Tenant{ID: 17}}, people, members, nil, cfg, store),
		DepartmentPermissions(repository.NewPermissionGroupRepository(db), cfg))
	const list = "/api/v1/knowledge-bases"
	router.GET(list, func(c *gin.Context) {
		ctx := c.Request.Context()
		who := types.CallerFromContext(ctx).UserID
		switch who {
		case "alice":
			require.NoError(t, types.AuthorizeKnowledgeBaseIDs(ctx, "sales"))
			require.Error(t, types.AuthorizeKnowledgeBaseIDs(ctx, "finance"))
		case "bob":
			require.NoError(t, types.AuthorizeKnowledgeBaseIDs(ctx, "finance"))
			require.Error(t, types.AuthorizeKnowledgeBaseIDs(ctx, "sales"))
		default:
			t.Fatalf("unexpected principal %q", who)
		}
		c.String(http.StatusOK, who)
	})
	sign := func(who string, priv ed25519.PrivateKey) string {
		now := time.Now()
		claims := dshGrantClaims{RegisteredClaims: jwt.RegisteredClaims{Issuer: issuer.Issuer, Audience: jwt.ClaimStrings{issuer.Audience}, Subject: who, IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(time.Minute))}, AppCode: issuer.AppCode, EnterpriseCode: issuer.EnterpriseCode}
		token, err := jwt.NewWithClaims(jwt.SigningMethodEdDSA, claims).SignedString(priv)
		require.NoError(t, err)
		return "Bearer dsh1." + token
	}
	call := func(token string, wantCode int, wantUser string) {
		t.Helper()
		req := httptest.NewRequest("GET", list, nil)
		req.Header.Set("Authorization", token)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		require.Equal(t, wantCode, rec.Code)
		if wantUser != "" {
			require.Equal(t, wantUser, rec.Body.String())
		}
	}
	ctx := context.Background()
	alice, bob := sign("employee-a", priv), sign("employee-b", priv)
	call(alice, 200, "alice")
	require.NoError(t, ValidateDSHWorkspaceIssuer(17, issuer))
	require.ErrorIs(t, ValidateDSHWorkspaceIssuer(18, issuer), types.ErrDSHConnectionConflict)
	t.Run("other registered workspace cannot shadow a file binding", func(t *testing.T) {
		tx := db.Begin()
		require.NoError(t, tx.Error)
		defer tx.Rollback()
		require.NoError(t, tx.Exec(`INSERT INTO tenants VALUES(18);
			INSERT INTO users VALUES('other',true,NULL);
			INSERT INTO tenant_members VALUES(3,18,'other','viewer','active',NULL)`).Error)
		otherStore := repository.NewDSHConnectionRepository(tx)
		_, err := otherStore.SaveConnection(ctx, 18, 0, connection)
		require.NoError(t, err)
		_, err = otherStore.SaveMappings(ctx, 18, 1, []types.DSHMemberMapping{{Subject: "employee-a", UserID: "other"}})
		require.NoError(t, err)
		trust, err := loadDSHGrantTrust()
		require.NoError(t, err)
		binding, err := resolveDSHGrant(ctx, otherStore, trust, nil, alice[len("Bearer dsh1."):])
		require.NoError(t, err)
		require.Equal(t, dshGrantBinding{TenantID: 17, UserID: "alice"}, binding)
	})
	_, err = store.SaveConnection(ctx, 17, 0, connection)
	require.NoError(t, err)
	call(alice, 401, "") // Managed trust initially has no mappings.
	_, err = store.SaveMappings(ctx, 17, 1, []types.DSHMemberMapping{{Subject: "employee-a", UserID: "alice"}, {Subject: "employee-b", UserID: "bob"}})
	require.NoError(t, err)
	call(alice, 200, "alice")
	call(bob, 200, "bob")
	_, other, err := ed25519.GenerateKey(rand.Reader)
	require.NoError(t, err)
	call(sign("employee-b", other), 401, "")
	_, err = store.SaveMappings(ctx, 17, 2, []types.DSHMemberMapping{{Subject: "employee-b", UserID: "bob"}})
	require.NoError(t, err)
	call(alice, 401, "")
	call(bob, 200, "bob")
	_, err = store.SetActivation(ctx, 17, 3, false)
	require.NoError(t, err)
	call(bob, 401, "")
	_, err = store.SetActivation(ctx, 17, 4, true)
	require.NoError(t, err)
	call(bob, 200, "bob")
	connection.Issuer = "https://replacement"
	_, err = store.SaveConnection(ctx, 17, 5, connection)
	require.NoError(t, err)
	call(alice, 401, "") // Old issuer still exists in the file, but workspace is managed.
}
