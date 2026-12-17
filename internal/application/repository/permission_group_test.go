package repository

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/Tencent/WeKnora/internal/types"
)

func TestPermissionGroupAccessLifecycle(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.Exec(`
		PRAGMA foreign_keys = ON;
		CREATE TABLE tenants (id INTEGER PRIMARY KEY);
		CREATE TABLE tenant_members (id INTEGER PRIMARY KEY, tenant_id INTEGER, user_id TEXT, role TEXT, status TEXT, deleted_at DATETIME);
		CREATE TABLE knowledge_bases (id TEXT PRIMARY KEY, tenant_id INTEGER, deleted_at DATETIME, is_temporary BOOLEAN DEFAULT FALSE);
		INSERT INTO tenants VALUES (1), (2);
		INSERT INTO tenant_members (id, tenant_id, user_id, role, status) VALUES
		  (1, 1, 'alice', 'contributor', 'active'),
		  (2, 1, 'bob', 'viewer', 'active'),
		  (3, 1, 'admin', 'admin', 'active'),
		  (4, 2, 'other', 'admin', 'active');
		INSERT INTO knowledge_bases (id, tenant_id) VALUES ('a', 1), ('b', 1), ('c', 2);`).Error)
	for _, file := range []string{"000054_permission_groups.up.sql", "000059_workspace_permission_policy.up.sql"} {
		migration, err := os.ReadFile(filepath.Join("..", "..", "..", "migrations", "sqlite", file))
		require.NoError(t, err)
		require.NoError(t, db.Exec(string(migration)).Error)
	}
	repo := NewPermissionGroupRepository(db)
	ctx := context.Background()
	checkScope := func(userID string, want map[string]types.OrgMemberRole) {
		t.Helper()
		got, err := repo.GetUserScope(ctx, 1, userID)
		require.NoError(t, err)
		require.Equal(t, want, got)
	}
	checkScope("alice", nil)
	input := types.PermissionGroupInput{
		Name: "Support", MemberIDs: []string{"alice", "bob"},
		KnowledgeBases: []types.PermissionGroupGrant{{KnowledgeBaseID: "a", Permission: types.OrgRoleEditor}},
	}
	group, err := repo.Create(ctx, 1, input)
	require.NoError(t, err)
	checkScope("alice", map[string]types.OrgMemberRole{"a": types.OrgRoleEditor})
	checkScope("bob", map[string]types.OrgMemberRole{"a": types.OrgRoleViewer})
	checkScope("admin", nil)
	checkScope("other", map[string]types.OrgMemberRole{})
	stored, err := repo.List(ctx, 1)
	require.NoError(t, err)
	require.Equal(t, []types.PermissionGroup{*group}, stored)

	_, err = repo.Create(ctx, 1, input)
	require.ErrorIs(t, err, types.ErrPermissionGroupNameTaken)
	_, err = repo.Update(ctx, 2, group.ID, input)
	require.ErrorIs(t, err, types.ErrPermissionGroupNotFound)
	require.ErrorIs(t, repo.Delete(ctx, 2, group.ID), types.ErrPermissionGroupNotFound)

	otherInput := types.PermissionGroupInput{
		Name: "Sales", MemberIDs: []string{"alice"},
		KnowledgeBases: []types.PermissionGroupGrant{
			{KnowledgeBaseID: "a", Permission: types.OrgRoleViewer},
			{KnowledgeBaseID: "b", Permission: types.OrgRoleEditor},
		},
	}
	other, err := repo.Create(ctx, 1, otherInput)
	require.NoError(t, err)
	checkScope("alice", map[string]types.OrgMemberRole{"a": types.OrgRoleEditor, "b": types.OrgRoleEditor})

	invalid := otherInput
	invalid.Name = "Changed"
	invalid.MemberIDs = []string{"other"}
	_, err = repo.Update(ctx, 1, other.ID, invalid)
	require.ErrorIs(t, err, types.ErrInvalidPermissionGroup)
	invalid.MemberIDs = input.MemberIDs
	invalid.KnowledgeBases = []types.PermissionGroupGrant{{KnowledgeBaseID: "c", Permission: types.OrgRoleViewer}}
	_, err = repo.Update(ctx, 1, other.ID, invalid)
	require.ErrorIs(t, err, types.ErrInvalidPermissionGroup)
	checkScope("alice", map[string]types.OrgMemberRole{"a": types.OrgRoleEditor, "b": types.OrgRoleEditor})
	checkScope("bob", map[string]types.OrgMemberRole{"a": types.OrgRoleViewer})

	require.NoError(t, repo.Delete(ctx, 1, group.ID))
	checkScope("alice", map[string]types.OrgMemberRole{"a": types.OrgRoleViewer, "b": types.OrgRoleEditor})
	checkScope("bob", map[string]types.OrgMemberRole{})
	require.NoError(t, db.Exec("UPDATE tenant_members SET deleted_at = CURRENT_TIMESTAMP WHERE id = 1").Error)
	require.NoError(t, db.Exec("INSERT INTO tenant_members VALUES (5, 1, 'alice', 'contributor', 'active', NULL)").Error)
	checkScope("alice", map[string]types.OrgMemberRole{})
	require.NoError(t, db.Exec("UPDATE tenant_members SET status = 'suspended' WHERE id = 3").Error)
	checkScope("admin", map[string]types.OrgMemberRole{})
	_, err = repo.Update(ctx, 1, other.ID, otherInput)
	require.NoError(t, err)
	checkScope("alice", map[string]types.OrgMemberRole{"a": types.OrgRoleViewer, "b": types.OrgRoleEditor})
	require.NoError(t, repo.Delete(ctx, 1, other.ID))
	checkScope("alice", nil)
}

func TestWorkspacePermissionPolicyKBDefaultDirectGrantsAndDeptSync(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.Exec(`
		PRAGMA foreign_keys = ON;
		CREATE TABLE tenants (id INTEGER PRIMARY KEY);
		CREATE TABLE tenant_members (id INTEGER PRIMARY KEY, tenant_id INTEGER, user_id TEXT, role TEXT, status TEXT, deleted_at DATETIME);
		CREATE TABLE knowledge_bases (id TEXT PRIMARY KEY, tenant_id INTEGER, deleted_at DATETIME, is_temporary BOOLEAN DEFAULT FALSE);
		INSERT INTO tenants VALUES (1);
		INSERT INTO tenant_members (id, tenant_id, user_id, role, status) VALUES
		  (1, 1, 'alice', 'contributor', 'active'),
		  (2, 1, 'bob', 'viewer', 'active'),
		  (3, 1, 'carol', 'contributor', 'active'),
		  (4, 1, 'boss', 'admin', 'active');
		INSERT INTO knowledge_bases (id, tenant_id) VALUES ('core', 1), ('product', 1), ('finance', 1);`).Error)
	for _, file := range []string{"000054_permission_groups.up.sql", "000059_workspace_permission_policy.up.sql"} {
		migration, err := os.ReadFile(filepath.Join("..", "..", "..", "migrations", "sqlite", file))
		require.NoError(t, err)
		require.NoError(t, db.Exec(string(migration)).Error)
	}
	repo := NewPermissionGroupRepository(db)
	ctx := context.Background()

	// Explicit isolation=false lets admins draft groups and KB rules before enforcing them.
	pol, err := repo.SetPolicy(ctx, 1, false)
	require.NoError(t, err)
	require.False(t, pol.IsolationEnabled)
	require.True(t, pol.Explicit)

	prodGroup, err := repo.Create(ctx, 1, types.PermissionGroupInput{
		Name:           "产品部",
		MemberIDs:      []string{"alice"},
		KnowledgeBases: []types.PermissionGroupGrant{{KnowledgeBaseID: "product", Permission: types.OrgRoleEditor}},
	})
	require.NoError(t, err)
	scope, err := repo.GetUserScope(ctx, 1, "carol")
	require.NoError(t, err)
	require.Nil(t, scope, "draft mode with explicit isolation=false must remain unrestricted")

	// Enable isolation explicitly.
	pol, err = repo.SetPolicy(ctx, 1, true)
	require.NoError(t, err)
	require.True(t, pol.IsolationEnabled)

	// Company-wide default viewer on 'core', plus direct single-KB admin for alice on 'product'.
	_, err = repo.SaveKnowledgeBasePolicy(ctx, 1, "core", types.KnowledgeBasePermissionInput{
		DefaultPermission: "viewer",
		GroupGrants:       []types.KnowledgeBaseGroupGrant{{GroupID: prodGroup.ID, Permission: types.OrgRoleEditor}},
		MemberGrants:      []types.KnowledgeBaseMemberGrant{},
	})
	require.NoError(t, err)
	_, err = repo.SaveKnowledgeBasePolicy(ctx, 1, "product", types.KnowledgeBasePermissionInput{
		DefaultPermission: "none",
		GroupGrants:       []types.KnowledgeBaseGroupGrant{{GroupID: prodGroup.ID, Permission: types.OrgRoleEditor}},
		MemberGrants: []types.KnowledgeBaseMemberGrant{
			{UserID: "alice", Permission: types.OrgRoleAdmin},
			{UserID: "bob", Permission: types.OrgRoleAdmin},
		},
	})
	require.NoError(t, err)

	// alice (contributor): admin on product, editor on core (via group > default), ZERO on finance.
	aliceScope, err := repo.GetUserScope(ctx, 1, "alice")
	require.NoError(t, err)
	require.Equal(t, map[string]types.OrgMemberRole{
		"core":    types.OrgRoleEditor,
		"product": types.OrgRoleAdmin,
	}, aliceScope)

	// bob (viewer): capped at viewer on both core (default) and product (even though direct grant is admin).
	bobScope, err := repo.GetUserScope(ctx, 1, "bob")
	require.NoError(t, err)
	require.Equal(t, map[string]types.OrgMemberRole{
		"core":    types.OrgRoleViewer,
		"product": types.OrgRoleViewer,
	}, bobScope)

	// carol (contributor, no groups): still sees company-wide 'core' as viewer, cannot see product/finance.
	carolScope, err := repo.GetUserScope(ctx, 1, "carol")
	require.NoError(t, err)
	require.Equal(t, map[string]types.OrgMemberRole{"core": types.OrgRoleViewer}, carolScope)

	// Workspace admin always sees everything.
	bossScope, err := repo.GetUserScope(ctx, 1, "boss")
	require.NoError(t, err)
	require.Nil(t, bossScope)

	// Overview returns policy, groups, and KB policies cleanly.
	overview, err := repo.GetOverview(ctx, 1)
	require.NoError(t, err)
	require.True(t, overview.Policy.IsolationEnabled)
	require.True(t, overview.Policy.Explicit)
	require.Len(t, overview.Groups, 1)
	require.Len(t, overview.KnowledgeBasePolicies, 2)

	// Manual cross-functional group should NOT be clobbered by DSH department sync.
	manual, err := repo.Create(ctx, 1, types.PermissionGroupInput{
		Name:           "专项组",
		MemberIDs:      []string{"alice"},
		KnowledgeBases: []types.PermissionGroupGrant{},
	})
	require.NoError(t, err)

	// DSH department sync: alice moves from 产品部 -> 设计部, carol joins 产品部, 财务部 created empty.
	synced, err := repo.SyncDepartmentMembers(ctx, 1, map[string][]string{
		"产品部": {"carol"},
		"设计部": {"alice"},
		"财务部": {},
	}, []string{"alice", "carol"})
	require.NoError(t, err)
	require.Equal(t, 3, synced)

	groupsAfterSync, err := repo.List(ctx, 1)
	require.NoError(t, err)
	byName := map[string]types.PermissionGroup{}
	for _, g := range groupsAfterSync {
		byName[g.Name] = g
	}
	// 产品部 preserved its KB grants ('core', 'product'), swapped members from alice to carol.
	require.Equal(t, []string{"carol"}, byName["产品部"].MemberIDs)
	require.Len(t, byName["产品部"].KnowledgeBases, 2)
	require.Equal(t, []string{"alice"}, byName["设计部"].MemberIDs)
	require.Empty(t, byName["财务部"].MemberIDs)
	// Manual group untouched.
	require.Equal(t, []string{"alice"}, byName[manual.Name].MemberIDs)

	// Quick member-department assignment immediately updates effective KB permissions.
	require.NoError(t, repo.SetKnowledgeBaseDefaultPermission(ctx, 1, "core", "none"))
	require.NoError(t, repo.SetMemberGroups(ctx, 1, "carol", []string{byName["产品部"].ID}))
	carolInProd, err := repo.GetUserScope(ctx, 1, "carol")
	require.NoError(t, err)
	require.Equal(t, map[string]types.OrgMemberRole{"core": types.OrgRoleEditor, "product": types.OrgRoleEditor}, carolInProd)
	require.NoError(t, repo.SetMemberGroups(ctx, 1, "carol", []string{byName["设计部"].ID}))
	carolInDesign, err := repo.GetUserScope(ctx, 1, "carol")
	require.NoError(t, err)
	require.Empty(t, carolInDesign)
	require.NoError(t, repo.SetKnowledgeBaseDefaultPermission(ctx, 1, "core", "viewer"))

	// Deleting ALL groups when explicit isolation_enabled=true must KEEP isolation enabled!
	for _, g := range groupsAfterSync {
		require.NoError(t, repo.Delete(ctx, 1, g.ID))
	}
	carolAfterDelete, err := repo.GetUserScope(ctx, 1, "carol")
	require.NoError(t, err)
	require.Equal(t, map[string]types.OrgMemberRole{"core": types.OrgRoleViewer}, carolAfterDelete,
		"deleting the last group must never turn off explicit isolation or expose finance KB")
}
