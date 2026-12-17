package access

import (
	"context"
	"testing"

	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
	"github.com/stretchr/testify/require"
)

func TestDepartmentScopeBoundsExistingGrants(t *testing.T) {
	caller := types.Caller{TenantID: 1, UserID: "editor", Role: types.TenantRoleContributor}
	base := types.WithCaller(context.Background(), caller)
	grants := map[string]types.OrgMemberRole{"read": types.OrgRoleViewer, "upload": types.OrgRoleEditor}
	ctx := logger.CloneContext(types.WithDepartmentKBScope(base, grants))
	grants["private"] = types.OrgRoleEditor
	permissions := NewKBPermissions(ctx, &shareLookup{permission: types.OrgRoleAdmin})
	agents := &agentLookup{any: true}
	for _, tenant := range []uint64{1, 2} {
		kb := &types.KnowledgeBase{ID: "private", TenantID: tenant, CreatorID: caller.UserID}
		_, err := ResolveKB(ctx, KBRequest{Caller: caller}, kb, types.OrgRoleViewer, nil, agents)
		require.Error(t, err)
		allowed, _ := permissions.Check(kb.ID, tenant, types.OrgRoleViewer)
		require.False(t, allowed)
		require.Error(t, AuthorizeKBAccess(ctx, nil, []*types.KnowledgeBase{kb}))
	}
	read := &types.KnowledgeBase{ID: "read", TenantID: 1, CreatorID: caller.UserID}
	_, err := ResolveKB(ctx, KBRequest{Caller: caller}, read, types.OrgRoleEditor, nil, nil)
	require.ErrorIs(t, err, ErrForbidden)
	edit := &types.KnowledgeBase{ID: "upload", TenantID: 1, CreatorID: "other"}
	grant, err := ResolveKB(ctx, KBRequest{Caller: caller}, edit, types.OrgRoleEditor, nil, nil)
	require.NoError(t, err)
	require.Equal(t, types.OrgRoleEditor, grant.Permission)
	require.NoError(t, RequireKBWrite(grant.Context(ctx), edit))
	_, err = ResolveKB(ctx, KBRequest{Caller: caller}, edit, types.OrgRoleAdmin, nil, nil)
	require.ErrorIs(t, err, ErrForbidden)
	edit.CreatorID = caller.UserID
	grant, err = ResolveKB(ctx, KBRequest{Caller: caller}, edit, types.OrgRoleAdmin, nil, nil)
	require.NoError(t, err)
	require.Equal(t, types.OrgRoleAdmin, grant.Permission)
	caller.Role = types.TenantRoleViewer
	_, err = ResolveKB(types.WithCaller(ctx, caller), KBRequest{Caller: caller}, edit, types.OrgRoleEditor, nil, nil)
	require.ErrorIs(t, err, ErrForbidden)
}

func TestDepartmentScopeFiltersSearchAndEmptyAssignments(t *testing.T) {
	base := context.Background()
	ids, restricted := types.KnowledgeBaseScopeIDs(types.WithDepartmentKBScope(base, nil))
	require.False(t, restricted)
	require.Empty(t, ids)
	ctx := types.WithDepartmentKBScope(base, map[string]types.OrgMemberRole{})
	ids, restricted = types.KnowledgeBaseScopeIDs(ctx)
	require.True(t, restricted)
	require.Empty(t, ids)
	cleared := types.WithDepartmentKBScope(ctx, nil)
	_, restricted = types.DepartmentKBPermission(logger.CloneContext(cleared), "a")
	require.False(t, restricted)
	require.NoError(t, types.AuthorizeKnowledgeBaseIDs(cleared, "a"))
	require.True(t, types.DepartmentScopeReduced(cleared, ctx))
	require.False(t, types.DepartmentScopeReduced(ctx, cleared))
	ids, err := types.FilterKnowledgeBaseScope(ctx, nil, []string{"a", "b"})
	require.NoError(t, err)
	require.Empty(t, ids)
	ctx = types.WithDepartmentKBScope(base, map[string]types.OrgMemberRole{"a": types.OrgRoleEditor, "b": types.OrgRoleViewer})
	ctx = types.WithTenantAPIKeyScope(ctx, types.TenantAPIKeyScope{KnowledgeBaseIDs: types.StringArray{"a", "c"}})
	ids, err = types.FilterKnowledgeBaseScope(ctx, nil, []string{"a", "b", "c"})
	require.NoError(t, err)
	require.Equal(t, []string{"a"}, ids)
	_, err = types.FilterKnowledgeBaseScope(ctx, []string{"b"}, []string{"b"})
	require.Error(t, err)
}

type departmentFileBindings struct {
	fileCatalog
	bindings types.MessageFileBindings
}

func (d departmentFileBindings) GetMessageFileBindings(context.Context, uint64, string, string) (*types.MessageFileBindings, error) {
	return &d.bindings, nil
}

func TestDepartmentFilesRequireLiveBinding(t *testing.T) {
	ctx := types.WithDepartmentKBScope(context.Background(), map[string]types.OrgMemberRole{"shared": types.OrgRoleViewer})
	catalog := departmentFileBindings{bindings: types.MessageFileBindings{KnowledgeBaseIDs: []string{"private"}}}
	require.ErrorIs(t, AuthorizeDepartmentFile(ctx, catalog, 1, "resource", ""), ErrForbidden)
	catalog.bindings.KnowledgeBaseIDs = append(catalog.bindings.KnowledgeBaseIDs, "shared")
	require.NoError(t, AuthorizeDepartmentFile(ctx, catalog, 1, "resource", ""))
	catalog.bindings = types.MessageFileBindings{MessageArtifact: true}
	require.ErrorIs(t, AuthorizeDepartmentFile(ctx, catalog, 1, "resource", ""), ErrForbidden)
	require.NoError(t, AuthorizeDepartmentFile(ctx, catalog, 1, "resource", "message"))
	catalog.bindings = types.MessageFileBindings{CallerAttachment: true}
	require.NoError(t, AuthorizeDepartmentFile(ctx, catalog, 1, "resource", ""))
}
