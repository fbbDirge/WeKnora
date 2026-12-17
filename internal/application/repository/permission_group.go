package repository

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
)

type permissionGroupRepository struct {
	db *gorm.DB
}

func NewPermissionGroupRepository(db *gorm.DB) interfaces.PermissionGroupRepository {
	return &permissionGroupRepository{db: db}
}

func validKBGrantPermission(p types.OrgMemberRole) bool {
	return p == types.OrgRoleViewer || p == types.OrgRoleEditor || p == types.OrgRoleAdmin
}

func validKBDefaultPermission(p string) bool {
	return p == "none" || p == string(types.OrgRoleViewer) || p == string(types.OrgRoleEditor)
}

// GetUserScope resolves effective KB permissions in one statement so toggling
// isolation or modifying grants cannot race. The empty KB ID marks an active
// isolation policy even when the caller has zero grants. Only live memberships
// (including for workspace admin/owner bypass) participate in authorization.
func (r *permissionGroupRepository) GetUserScope(ctx context.Context, tenantID uint64, userID string) (map[string]types.OrgMemberRole, error) {
	var rows []types.PermissionGroupGrant
	err := r.db.WithContext(ctx).Raw(`
		WITH member AS (
			SELECT id, role FROM tenant_members
			WHERE tenant_id = ? AND user_id = ? AND deleted_at IS NULL AND status = 'active'
		), explicit_policy AS (
			SELECT isolation_enabled FROM workspace_permission_policies WHERE tenant_id = ?
		), managed AS (
			SELECT 1
			WHERE (
				EXISTS (SELECT 1 FROM explicit_policy WHERE isolation_enabled = true)
				OR (
					NOT EXISTS (SELECT 1 FROM explicit_policy)
					AND EXISTS (SELECT 1 FROM permission_groups WHERE tenant_id = ?)
				)
			)
			AND NOT EXISTS (SELECT 1 FROM member WHERE role IN ('owner', 'admin'))
		)
		SELECT '' AS knowledge_base_id, '' AS permission FROM managed
		UNION ALL
		SELECT k.id, CASE WHEN m.role = 'contributor' THEN p.default_permission ELSE 'viewer' END
		FROM managed CROSS JOIN member m
		JOIN knowledge_base_permission_policies p ON p.tenant_id = ? AND p.default_permission <> 'none'
		JOIN knowledge_bases k ON k.id = p.knowledge_base_id AND k.tenant_id = p.tenant_id
		WHERE k.deleted_at IS NULL AND k.is_temporary = false
		UNION ALL
		SELECT k.id, CASE WHEN m.role = 'contributor' THEN a.permission ELSE 'viewer' END
		FROM managed CROSS JOIN member m
		JOIN permission_group_members gm ON gm.member_id = m.id
		JOIN permission_groups g ON g.id = gm.group_id AND g.tenant_id = ?
		JOIN permission_group_grants a ON a.group_id = g.id
		JOIN knowledge_bases k ON k.id = a.knowledge_base_id AND k.tenant_id = g.tenant_id
		WHERE k.deleted_at IS NULL AND k.is_temporary = false
		UNION ALL
		SELECT k.id, CASE WHEN m.role = 'contributor' THEN mg.permission ELSE 'viewer' END
		FROM managed CROSS JOIN member m
		JOIN knowledge_base_member_grants mg ON mg.member_id = m.id
		JOIN knowledge_bases k ON k.id = mg.knowledge_base_id AND k.tenant_id = ?
		WHERE k.deleted_at IS NULL AND k.is_temporary = false`,
		tenantID, userID, tenantID, tenantID, tenantID, tenantID, tenantID).Scan(&rows).Error
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	scope := make(map[string]types.OrgMemberRole)
	for _, grant := range rows {
		if grant.KnowledgeBaseID != "" && grant.Permission.HasPermission(scope[grant.KnowledgeBaseID]) {
			scope[grant.KnowledgeBaseID] = grant.Permission
		}
	}
	return scope, nil
}

func (r *permissionGroupRepository) List(ctx context.Context, tenantID uint64) ([]types.PermissionGroup, error) {
	// Fetch the two sets of associations independently in the same snapshot.
	// A join of members with grants would multiply rows for large departments.
	var rows []struct {
		ID, Name, UserID           string
		types.PermissionGroupGrant `gorm:"embedded"`
	}
	err := r.db.WithContext(ctx).Raw(`
		WITH groups AS (SELECT id, name, tenant_id FROM permission_groups WHERE tenant_id = ?)
		SELECT id, name, '' AS user_id, '' AS knowledge_base_id, '' AS permission FROM groups
		UNION ALL
		SELECT g.id, g.name, m.user_id, '', '' FROM groups g
		JOIN permission_group_members gm ON gm.group_id = g.id
		JOIN tenant_members m ON m.id = gm.member_id AND m.tenant_id = g.tenant_id
		WHERE m.deleted_at IS NULL AND m.status = 'active'
		UNION ALL
		SELECT g.id, g.name, '', k.id, a.permission FROM groups g
		JOIN permission_group_grants a ON a.group_id = g.id
		JOIN knowledge_bases k ON k.id = a.knowledge_base_id AND k.tenant_id = g.tenant_id
		WHERE k.deleted_at IS NULL AND k.is_temporary = false
		ORDER BY name, id, user_id, knowledge_base_id`, tenantID).Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	groups := []types.PermissionGroup{}
	for _, row := range rows {
		if len(groups) == 0 || groups[len(groups)-1].ID != row.ID {
			groups = append(groups, types.PermissionGroup{ID: row.ID, PermissionGroupInput: types.PermissionGroupInput{
				Name: row.Name, MemberIDs: []string{}, KnowledgeBases: []types.PermissionGroupGrant{},
			}})
		}
		group := &groups[len(groups)-1]
		if row.UserID != "" {
			group.MemberIDs = append(group.MemberIDs, row.UserID)
		}
		if row.KnowledgeBaseID != "" {
			group.KnowledgeBases = append(group.KnowledgeBases, row.PermissionGroupGrant)
		}
	}
	return groups, nil
}

func (r *permissionGroupRepository) GetOverview(ctx context.Context, tenantID uint64) (*types.WorkspacePermissionOverview, error) {
	groups, err := r.List(ctx, tenantID)
	if err != nil {
		return nil, err
	}

	var policyRows []struct {
		IsolationEnabled bool
	}
	if err := r.db.WithContext(ctx).Raw(
		"SELECT isolation_enabled FROM workspace_permission_policies WHERE tenant_id = ?",
		tenantID,
	).Scan(&policyRows).Error; err != nil {
		return nil, err
	}
	policy := types.WorkspacePermissionPolicy{
		IsolationEnabled: len(groups) > 0,
		Explicit:         false,
	}
	if len(policyRows) > 0 {
		policy.IsolationEnabled = policyRows[0].IsolationEnabled
		policy.Explicit = true
	}

	var defaultRows []struct {
		KnowledgeBaseID   string
		DefaultPermission string
	}
	if err := r.db.WithContext(ctx).Raw(`
		SELECT p.knowledge_base_id, p.default_permission
		FROM knowledge_base_permission_policies p
		JOIN knowledge_bases k ON k.id = p.knowledge_base_id AND k.tenant_id = p.tenant_id
		WHERE p.tenant_id = ? AND k.deleted_at IS NULL AND k.is_temporary = false
		ORDER BY p.knowledge_base_id`, tenantID).Scan(&defaultRows).Error; err != nil {
		return nil, err
	}

	var memberGrantRows []struct {
		KnowledgeBaseID string
		UserID          string
		Permission      types.OrgMemberRole
	}
	if err := r.db.WithContext(ctx).Raw(`
		SELECT mg.knowledge_base_id, m.user_id, mg.permission
		FROM knowledge_base_member_grants mg
		JOIN tenant_members m ON m.id = mg.member_id AND m.tenant_id = ?
		JOIN knowledge_bases k ON k.id = mg.knowledge_base_id AND k.tenant_id = ?
		WHERE m.deleted_at IS NULL AND m.status = 'active'
		  AND k.deleted_at IS NULL AND k.is_temporary = false
		ORDER BY mg.knowledge_base_id, m.user_id`, tenantID, tenantID).Scan(&memberGrantRows).Error; err != nil {
		return nil, err
	}

	byKB := make(map[string]*types.KnowledgeBasePermissionPolicy)
	ensureKB := func(kbID string) *types.KnowledgeBasePermissionPolicy {
		if existing, ok := byKB[kbID]; ok {
			return existing
		}
		entry := &types.KnowledgeBasePermissionPolicy{
			KnowledgeBaseID:   kbID,
			DefaultPermission: "none",
			MemberGrants:      []types.KnowledgeBaseMemberGrant{},
		}
		byKB[kbID] = entry
		return entry
	}
	for _, row := range defaultRows {
		ensureKB(row.KnowledgeBaseID).DefaultPermission = row.DefaultPermission
	}
	for _, row := range memberGrantRows {
		entry := ensureKB(row.KnowledgeBaseID)
		entry.MemberGrants = append(entry.MemberGrants, types.KnowledgeBaseMemberGrant{
			UserID:     row.UserID,
			Permission: row.Permission,
		})
	}
	kbIDs := make([]string, 0, len(byKB))
	for id := range byKB {
		kbIDs = append(kbIDs, id)
	}
	sort.Strings(kbIDs)
	kbPolicies := make([]types.KnowledgeBasePermissionPolicy, 0, len(kbIDs))
	for _, id := range kbIDs {
		kbPolicies = append(kbPolicies, *byKB[id])
	}

	return &types.WorkspacePermissionOverview{
		Policy:                policy,
		Groups:                groups,
		KnowledgeBasePolicies: kbPolicies,
	}, nil
}

func (r *permissionGroupRepository) SetPolicy(ctx context.Context, tenantID uint64, isolationEnabled bool) (*types.WorkspacePermissionPolicy, error) {
	err := r.db.WithContext(ctx).Exec(`
		INSERT INTO workspace_permission_policies (tenant_id, isolation_enabled)
		VALUES (?, ?)
		ON CONFLICT (tenant_id) DO UPDATE SET isolation_enabled = excluded.isolation_enabled`,
		tenantID, isolationEnabled,
	).Error
	if err != nil {
		return nil, err
	}
	return &types.WorkspacePermissionPolicy{
		IsolationEnabled: isolationEnabled,
		Explicit:         true,
	}, nil
}

func (r *permissionGroupRepository) SaveKnowledgeBasePolicy(
	ctx context.Context,
	tenantID uint64,
	kbID string,
	input types.KnowledgeBasePermissionInput,
) (*types.KnowledgeBasePermissionPolicy, error) {
	kbID = strings.TrimSpace(kbID)
	if kbID == "" {
		return nil, fmt.Errorf("%w: knowledge base id is required", types.ErrInvalidPermissionGroup)
	}
	defaultPerm := strings.TrimSpace(input.DefaultPermission)
	if defaultPerm == "" {
		defaultPerm = "none"
	}
	if !validKBDefaultPermission(defaultPerm) {
		return nil, fmt.Errorf("%w: default permission must be none, viewer or editor", types.ErrInvalidPermissionGroup)
	}

	seenGroups := make(map[string]bool, len(input.GroupGrants))
	groupIDs := make([]string, 0, len(input.GroupGrants))
	for _, g := range input.GroupGrants {
		if g.GroupID == "" || seenGroups[g.GroupID] || !validKBGrantPermission(g.Permission) {
			return nil, fmt.Errorf("%w: group grants must specify distinct groups with viewer, editor or admin permission", types.ErrInvalidPermissionGroup)
		}
		seenGroups[g.GroupID] = true
		groupIDs = append(groupIDs, g.GroupID)
	}

	seenUsers := make(map[string]bool, len(input.MemberGrants))
	userIDs := make([]string, 0, len(input.MemberGrants))
	for _, m := range input.MemberGrants {
		if m.UserID == "" || seenUsers[m.UserID] || !validKBGrantPermission(m.Permission) {
			return nil, fmt.Errorf("%w: member grants must specify distinct active members with viewer, editor or admin permission", types.ErrInvalidPermissionGroup)
		}
		seenUsers[m.UserID] = true
		userIDs = append(userIDs, m.UserID)
	}

	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var kbCount int64
		if err := tx.Table("knowledge_bases").
			Where("tenant_id = ? AND id = ? AND deleted_at IS NULL AND is_temporary = false", tenantID, kbID).
			Count(&kbCount).Error; err != nil {
			return err
		}
		if kbCount == 0 {
			return fmt.Errorf("%w: knowledge base not found in this workspace", types.ErrInvalidPermissionGroup)
		}

		if defaultPerm == "none" {
			if err := tx.Exec("DELETE FROM knowledge_base_permission_policies WHERE knowledge_base_id = ? AND tenant_id = ?", kbID, tenantID).Error; err != nil {
				return err
			}
		} else {
			if err := tx.Exec(`
				INSERT INTO knowledge_base_permission_policies (knowledge_base_id, tenant_id, default_permission)
				VALUES (?, ?, ?)
				ON CONFLICT (knowledge_base_id) DO UPDATE SET default_permission = excluded.default_permission`,
				kbID, tenantID, defaultPerm,
			).Error; err != nil {
				return err
			}
		}

		if err := tx.Exec(`
			DELETE FROM permission_group_grants
			WHERE knowledge_base_id = ?
			  AND group_id IN (SELECT id FROM permission_groups WHERE tenant_id = ?)`,
			kbID, tenantID,
		).Error; err != nil {
			return err
		}
		if len(groupIDs) > 0 {
			var groupCount int64
			if err := tx.Table("permission_groups").
				Where("tenant_id = ? AND id IN ?", tenantID, groupIDs).
				Count(&groupCount).Error; err != nil {
				return err
			}
			if groupCount != int64(len(groupIDs)) {
				return fmt.Errorf("%w: group IDs must belong to this workspace", types.ErrInvalidPermissionGroup)
			}
			for _, g := range input.GroupGrants {
				if err := tx.Exec(
					"INSERT INTO permission_group_grants (group_id, knowledge_base_id, permission) VALUES (?, ?, ?)",
					g.GroupID, kbID, g.Permission,
				).Error; err != nil {
					return err
				}
			}
		}

		if err := tx.Exec("DELETE FROM knowledge_base_member_grants WHERE knowledge_base_id = ?", kbID).Error; err != nil {
			return err
		}
		if len(userIDs) > 0 {
			var memberRows []struct {
				ID     uint64
				UserID string
			}
			if err := tx.Raw(`
				SELECT id, user_id FROM tenant_members
				WHERE tenant_id = ? AND user_id IN ? AND deleted_at IS NULL AND status = 'active'`,
				tenantID, userIDs,
			).Scan(&memberRows).Error; err != nil {
				return err
			}
			memberByUser := make(map[string]uint64, len(memberRows))
			for _, row := range memberRows {
				memberByUser[row.UserID] = row.ID
			}
			if len(memberByUser) != len(userIDs) {
				return fmt.Errorf("%w: member IDs must be distinct active workspace members", types.ErrInvalidPermissionGroup)
			}
			for _, m := range input.MemberGrants {
				if err := tx.Exec(
					"INSERT INTO knowledge_base_member_grants (knowledge_base_id, member_id, permission) VALUES (?, ?, ?)",
					kbID, memberByUser[m.UserID], m.Permission,
				).Error; err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	grants := make([]types.KnowledgeBaseMemberGrant, len(input.MemberGrants))
	copy(grants, input.MemberGrants)
	return &types.KnowledgeBasePermissionPolicy{
		KnowledgeBaseID:   kbID,
		DefaultPermission: defaultPerm,
		MemberGrants:      grants,
	}, nil
}

// SetKnowledgeBaseDefaultPermission updates only the workspace-wide default
// access level ("none" | "viewer" | "editor") for one KB, leaving all
// department and direct grants untouched.
func (r *permissionGroupRepository) SetKnowledgeBaseDefaultPermission(
	ctx context.Context,
	tenantID uint64,
	kbID string,
	defaultPermission string,
) error {
	kbID = strings.TrimSpace(kbID)
	defaultPerm := strings.TrimSpace(defaultPermission)
	if defaultPerm == "" {
		defaultPerm = "none"
	}
	if kbID == "" || !validKBDefaultPermission(defaultPerm) {
		return fmt.Errorf("%w: default permission must be none, viewer or editor", types.ErrInvalidPermissionGroup)
	}
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var kbCount int64
		if err := tx.Table("knowledge_bases").
			Where("tenant_id = ? AND id = ? AND deleted_at IS NULL AND is_temporary = false", tenantID, kbID).
			Count(&kbCount).Error; err != nil {
			return err
		}
		if kbCount == 0 {
			return fmt.Errorf("%w: knowledge base not found in this workspace", types.ErrInvalidPermissionGroup)
		}
		if defaultPerm == "none" {
			return tx.Exec("DELETE FROM knowledge_base_permission_policies WHERE knowledge_base_id = ? AND tenant_id = ?", kbID, tenantID).Error
		}
		return tx.Exec(`
			INSERT INTO knowledge_base_permission_policies (knowledge_base_id, tenant_id, default_permission)
			VALUES (?, ?, ?)
			ON CONFLICT (knowledge_base_id) DO UPDATE SET default_permission = excluded.default_permission`,
			kbID, tenantID, defaultPerm,
		).Error
	})
}

// SetMemberGroups atomically assigns one active workspace member to the exact
// list of department groups inside this tenant so their KB access updates
// immediately from the member roster.
func (r *permissionGroupRepository) SetMemberGroups(
	ctx context.Context,
	tenantID uint64,
	userID string,
	groupIDs []string,
) error {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return fmt.Errorf("%w: user id is required", types.ErrInvalidPermissionGroup)
	}
	seen := make(map[string]bool, len(groupIDs))
	cleanIDs := make([]string, 0, len(groupIDs))
	for _, gid := range groupIDs {
		gid = strings.TrimSpace(gid)
		if gid != "" && !seen[gid] {
			seen[gid] = true
			cleanIDs = append(cleanIDs, gid)
		}
	}
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var memberRows []struct {
			ID uint64
		}
		if err := tx.Raw(`
			SELECT id FROM tenant_members
			WHERE tenant_id = ? AND user_id = ? AND deleted_at IS NULL AND status = 'active'`,
			tenantID, userID,
		).Scan(&memberRows).Error; err != nil {
			return err
		}
		if len(memberRows) == 0 {
			return fmt.Errorf("%w: member must be an active workspace member", types.ErrInvalidPermissionGroup)
		}
		memberID := memberRows[0].ID

		if len(cleanIDs) > 0 {
			var groupCount int64
			if err := tx.Table("permission_groups").
				Where("tenant_id = ? AND id IN ?", tenantID, cleanIDs).
				Count(&groupCount).Error; err != nil {
				return err
			}
			if groupCount != int64(len(cleanIDs)) {
				return fmt.Errorf("%w: group IDs must belong to this workspace", types.ErrInvalidPermissionGroup)
			}
		}

		if err := tx.Exec(`
			DELETE FROM permission_group_members
			WHERE member_id = ?
			  AND group_id IN (SELECT id FROM permission_groups WHERE tenant_id = ?)`,
			memberID, tenantID,
		).Error; err != nil {
			return err
		}
		for _, gid := range cleanIDs {
			if err := tx.Exec(
				"INSERT INTO permission_group_members (group_id, member_id) VALUES (?, ?)",
				gid, memberID,
			).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

// SyncDepartmentMembers creates or updates permission groups matching DSH
// department names without altering any KB grants or manually created groups.
// Managed users who moved to another DSH department are removed from their
// previous DSH department group in the same batch.
func (r *permissionGroupRepository) SyncDepartmentMembers(
	ctx context.Context,
	tenantID uint64,
	departments map[string][]string,
	managedUserIDs []string,
) (int, error) {
	cleanDepts := make(map[string][]string, len(departments))
	for rawName, users := range departments {
		name := strings.TrimSpace(rawName)
		if name == "" || utf8.RuneCountInString(name) > 128 {
			continue
		}
		seen := make(map[string]bool, len(users))
		dedup := make([]string, 0, len(users))
		for _, uid := range users {
			uid = strings.TrimSpace(uid)
			if uid != "" && !seen[uid] {
				seen[uid] = true
				dedup = append(dedup, uid)
			}
		}
		cleanDepts[name] = dedup
	}
	if len(cleanDepts) == 0 {
		return 0, nil
	}

	allUserSet := make(map[string]bool, len(managedUserIDs))
	for _, uid := range managedUserIDs {
		if uid = strings.TrimSpace(uid); uid != "" {
			allUserSet[uid] = true
		}
	}
	for _, users := range cleanDepts {
		for _, uid := range users {
			allUserSet[uid] = true
		}
	}
	allUserIDs := make([]string, 0, len(allUserSet))
	for uid := range allUserSet {
		allUserIDs = append(allUserIDs, uid)
	}

	deptNames := make([]string, 0, len(cleanDepts))
	for name := range cleanDepts {
		deptNames = append(deptNames, name)
	}
	sort.Strings(deptNames)

	syncedCount := 0
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		memberByUser := make(map[string]uint64)
		if len(allUserIDs) > 0 {
			var memberRows []struct {
				ID     uint64
				UserID string
			}
			if err := tx.Raw(`
				SELECT id, user_id FROM tenant_members
				WHERE tenant_id = ? AND user_id IN ? AND deleted_at IS NULL AND status = 'active'`,
				tenantID, allUserIDs,
			).Scan(&memberRows).Error; err != nil {
				return err
			}
			for _, row := range memberRows {
				memberByUser[row.UserID] = row.ID
			}
		}

		var existingGroups []struct {
			ID   string
			Name string
		}
		if err := tx.Raw(
			"SELECT id, name FROM permission_groups WHERE tenant_id = ? AND name IN ?",
			tenantID, deptNames,
		).Scan(&existingGroups).Error; err != nil {
			return err
		}
		groupByName := make(map[string]string, len(existingGroups))
		for _, g := range existingGroups {
			groupByName[g.Name] = g.ID
		}

		managedMemberIDs := make([]uint64, 0, len(managedUserIDs))
		managedSeen := make(map[uint64]bool, len(managedUserIDs))
		for _, uid := range managedUserIDs {
			if mid, ok := memberByUser[strings.TrimSpace(uid)]; ok && !managedSeen[mid] {
				managedSeen[mid] = true
				managedMemberIDs = append(managedMemberIDs, mid)
			}
		}

		for _, name := range deptNames {
			groupID, exists := groupByName[name]
			if !exists {
				groupID = uuid.NewString()
				if err := tx.Exec(
					"INSERT INTO permission_groups (id, tenant_id, name) VALUES (?, ?, ?)",
					groupID, tenantID, name,
				).Error; err != nil {
					return err
				}
				groupByName[name] = groupID
			}

			desiredMembers := make(map[uint64]bool, len(cleanDepts[name]))
			for _, uid := range cleanDepts[name] {
				if mid, ok := memberByUser[uid]; ok {
					desiredMembers[mid] = true
				}
			}

			if len(managedMemberIDs) > 0 {
				toRemove := make([]uint64, 0)
				for _, mid := range managedMemberIDs {
					if !desiredMembers[mid] {
						toRemove = append(toRemove, mid)
					}
				}
				if len(toRemove) > 0 {
					if err := tx.Exec(
						"DELETE FROM permission_group_members WHERE group_id = ? AND member_id IN ?",
						groupID, toRemove,
					).Error; err != nil {
						return err
					}
				}
			}

			for mid := range desiredMembers {
				if err := tx.Exec(
					"INSERT INTO permission_group_members (group_id, member_id) VALUES (?, ?) ON CONFLICT (group_id, member_id) DO NOTHING",
					groupID, mid,
				).Error; err != nil {
					return err
				}
			}
			syncedCount++
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	return syncedCount, nil
}

func (r *permissionGroupRepository) Create(ctx context.Context, tenantID uint64, input types.PermissionGroupInput) (*types.PermissionGroup, error) {
	return r.save(ctx, tenantID, "", input)
}

func (r *permissionGroupRepository) Update(ctx context.Context, tenantID uint64, groupID string, input types.PermissionGroupInput) (*types.PermissionGroup, error) {
	if groupID == "" {
		return nil, types.ErrPermissionGroupNotFound
	}
	return r.save(ctx, tenantID, groupID, input)
}

func (r *permissionGroupRepository) save(ctx context.Context, tenantID uint64, groupID string, input types.PermissionGroupInput) (*types.PermissionGroup, error) {
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" || utf8.RuneCountInString(input.Name) > 128 {
		return nil, fmt.Errorf("%w: name must be between 1 and 128 characters", types.ErrInvalidPermissionGroup)
	}
	kbIDs := make([]string, 0, len(input.KnowledgeBases))
	for _, grant := range input.KnowledgeBases {
		if !validKBGrantPermission(grant.Permission) {
			return nil, fmt.Errorf("%w: knowledge base permission must be viewer, editor or admin", types.ErrInvalidPermissionGroup)
		}
		kbIDs = append(kbIDs, grant.KnowledgeBaseID)
	}
	err := r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var result *gorm.DB
		if groupID == "" {
			groupID = uuid.NewString()
			result = tx.Exec("INSERT INTO permission_groups (id, tenant_id, name) VALUES (?, ?, ?)", groupID, tenantID, input.Name)
		} else {
			// Updating the parent first serializes concurrent replacements on Postgres.
			result = tx.Exec("UPDATE permission_groups SET name = ? WHERE id = ? AND tenant_id = ?", input.Name, groupID, tenantID)
		}
		if result.Error != nil {
			if translator, ok := tx.Dialector.(gorm.ErrorTranslator); ok && errors.Is(translator.Translate(result.Error), gorm.ErrDuplicatedKey) {
				return types.ErrPermissionGroupNameTaken
			}
			return result.Error
		}
		if result.RowsAffected == 0 {
			return types.ErrPermissionGroupNotFound
		}
		if err := clearGroupAssignments(tx, groupID); err != nil {
			return err
		}
		if len(input.MemberIDs) > 0 {
			assigned := tx.Exec(`INSERT INTO permission_group_members (group_id, member_id)
				SELECT ?, id FROM tenant_members WHERE tenant_id = ? AND user_id IN ?
				AND deleted_at IS NULL AND status = 'active'`, groupID, tenantID, input.MemberIDs)
			if assigned.Error != nil {
				return assigned.Error
			}
			if assigned.RowsAffected != int64(len(input.MemberIDs)) {
				return fmt.Errorf("%w: member IDs must be distinct active workspace members", types.ErrInvalidPermissionGroup)
			}
		}
		if len(kbIDs) > 0 {
			var count int64
			if err := tx.Table("knowledge_bases").Where("tenant_id = ? AND id IN ? AND deleted_at IS NULL AND is_temporary = false", tenantID, kbIDs).Count(&count).Error; err != nil {
				return err
			}
			if count != int64(len(kbIDs)) {
				return fmt.Errorf("%w: knowledge base IDs must be distinct workspace knowledge bases", types.ErrInvalidPermissionGroup)
			}
			type grantRow struct {
				GroupID                    string
				types.PermissionGroupGrant `gorm:"embedded"`
			}
			grants := make([]grantRow, 0, len(kbIDs))
			for _, grant := range input.KnowledgeBases {
				grants = append(grants, grantRow{GroupID: groupID, PermissionGroupGrant: grant})
			}
			return tx.Table("permission_group_grants").CreateInBatches(&grants, 250).Error
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &types.PermissionGroup{ID: groupID, PermissionGroupInput: input}, nil
}

// Explicit cleanup also covers SQLite connections where FK cascades are off.
func clearGroupAssignments(tx *gorm.DB, groupID string) error {
	if err := tx.Exec("DELETE FROM permission_group_grants WHERE group_id = ?", groupID).Error; err != nil {
		return err
	}
	return tx.Exec("DELETE FROM permission_group_members WHERE group_id = ?", groupID).Error
}

func (r *permissionGroupRepository) Delete(ctx context.Context, tenantID uint64, groupID string) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		deleted := tx.Exec("DELETE FROM permission_groups WHERE tenant_id = ? AND id = ?", tenantID, groupID)
		if deleted.Error != nil {
			return deleted.Error
		}
		if deleted.RowsAffected == 0 {
			return types.ErrPermissionGroupNotFound
		}
		return clearGroupAssignments(tx, groupID)
	})
}
