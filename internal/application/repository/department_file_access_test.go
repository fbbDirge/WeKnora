package repository

import (
	"context"
	"testing"
	"time"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/stretchr/testify/require"
)

func TestDepartmentFileBindingsRespectTemporaryDocumentOwnerAndExpiry(t *testing.T) {
	repo := newResourceContentHashTestRepo(t)
	db := repo.db
	require.NoError(t, db.AutoMigrate(&types.ResourceBinding{}, &types.TemporaryDocument{}, &types.Session{}, &types.KnowledgeBase{}, &types.Knowledge{}))
	require.NoError(t, db.Exec("INSERT INTO sessions(id,tenant_id,user_id) VALUES ('s',1,'alice')").Error)
	doc := &types.TemporaryDocument{ID: "d", SessionID: "s", TenantID: 1, ResourceRef: "file", ExpiresAt: time.Now().Add(time.Hour)}
	require.NoError(t, db.Create(doc).Error)
	require.NoError(t, db.Create(&types.ResourceBinding{ResourceID: "r", TenantID: 1, OwnerType: types.ResourceOwnerTemporaryDocument, OwnerID: "d", Relation: types.ResourceRelationSourceFile}).Error)
	base := types.WithDepartmentKBScope(context.Background(), map[string]types.OrgMemberRole{})
	check := func(user string, allowed bool) {
		ctx := types.WithCaller(base, types.Caller{TenantID: 1, UserID: user, Role: types.TenantRoleViewer})
		bindings, err := repo.GetMessageFileBindings(ctx, 1, "r", "")
		require.NoError(t, err)
		require.Equal(t, allowed, bindings.CallerAttachment)
	}
	check("alice", true)
	check("bob", false)
	// A bound key acts for Alice on KBs, but owns a separate session.
	key := types.WithTenantAPIKeyScope(base, types.TenantAPIKeyScope{KeyID: 5, BoundUserID: "alice"})
	key = types.WithCaller(key, types.Caller{TenantID: 1, UserID: "alice", Role: types.TenantRoleViewer})
	key = types.WithExecutionTenant(key, 1)
	key = types.WithPrincipal(key, types.Principal{Type: types.PrincipalAPITenant, ID: "1"})
	bindings, err := repo.GetMessageFileBindings(key, 1, "r", "")
	require.NoError(t, err)
	require.False(t, bindings.CallerAttachment)
	require.NoError(t, db.Model(doc).Update("expires_at", time.Now().Add(-time.Hour)).Error)
	check("alice", false)
}
