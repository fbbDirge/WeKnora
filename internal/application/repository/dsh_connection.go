package repository

import (
	"context"
	"errors"
	"fmt"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
)

type dshConnectionRepository struct{ db *gorm.DB }

func NewDSHConnectionRepository(db *gorm.DB) interfaces.DSHConnectionRepository {
	return &dshConnectionRepository{db}
}

type dshConnectionRow struct {
	TenantID            uint64 `gorm:"primaryKey;autoIncrement:false"`
	types.DSHConnection `gorm:"embedded"`
	Revision            uint64
}

func (dshConnectionRow) TableName() string { return "dsh_connections" }

func readDSHState(tx *gorm.DB, tenantID uint64) (*types.DSHConnectionState, error) {
	state := &types.DSHConnectionState{Mappings: []types.DSHMemberMapping{}}
	var row dshConnectionRow
	// All writers take the connection row lock before replacing mappings.
	result := tx.Clauses(clause.Locking{Strength: "SHARE"}).Where("tenant_id = ?", tenantID).Limit(1).Find(&row)
	if result.Error != nil || result.RowsAffected == 0 {
		return state, result.Error
	}
	// Older clients use this flag to decide whether to show owner activation.
	row.OwnerActivationAllowed = true
	state.Connection, state.Revision = &row.DSHConnection, row.Revision
	err := tx.Raw(`SELECT b.subject, m.user_id FROM dsh_member_mappings b
		JOIN tenant_members m ON m.id = b.member_id AND m.tenant_id = b.tenant_id AND m.deleted_at IS NULL
		WHERE b.tenant_id = ? ORDER BY b.subject`, tenantID).Scan(&state.Mappings).Error
	return state, err
}

func (r *dshConnectionRepository) State(ctx context.Context, tenantID uint64) (state *types.DSHConnectionState, err error) {
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		state, err = readDSHState(tx, tenantID)
		return err
	})
	return
}

// Advance the revision as the first write, before reading or changing any
// assignments. This also acquires the write lock on SQLite's deferred transactions.
func advanceDSHRevision(tx *gorm.DB, tenantID, revision uint64) error {
	result := tx.Exec("UPDATE dsh_connections SET revision = revision + 1 WHERE tenant_id = ? AND revision = ?", tenantID, revision)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return types.ErrDSHConnectionConflict
	}
	return nil
}

func (r *dshConnectionRepository) SaveConnection(ctx context.Context, tenantID, revision uint64, connection types.DSHConnection) (state *types.DSHConnectionState, err error) {
	if err := connection.Validate(); err != nil {
		return nil, err
	}
	connection.OwnerActivationAllowed = true
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row := dshConnectionRow{TenantID: tenantID, DSHConnection: connection, Revision: revision + 1}
		var result *gorm.DB
		if revision == 0 {
			result = tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&row)
		} else {
			if err := advanceDSHRevision(tx, tenantID, revision); err != nil {
				return err
			}
			// Replacing the external identity namespace invalidates its subjects.
			// A signing-key rotation within the same namespace preserves them.
			if err := tx.Exec(`DELETE FROM dsh_member_mappings WHERE tenant_id = ? AND NOT EXISTS (
				SELECT 1 FROM dsh_connections c WHERE c.tenant_id = ? AND c.issuer = ?
				AND c.audience = ? AND c.enterprise_code = ? AND c.app_code = ?)`,
				tenantID, tenantID, connection.Issuer, connection.Audience, connection.EnterpriseCode, connection.AppCode).Error; err != nil {
				return err
			}
			result = tx.Model(&row).Select("issuer", "audience", "enterprise_code", "app_code", "public_key_pem", "enabled", "owner_activation_allowed").Updates(&row)
		}
		if result.Error != nil {
			if translator, ok := tx.Dialector.(gorm.ErrorTranslator); ok && errors.Is(translator.Translate(result.Error), gorm.ErrDuplicatedKey) {
				return types.ErrDSHConnectionConflict
			}
			return result.Error
		}
		if result.RowsAffected != 1 {
			return types.ErrDSHConnectionConflict
		}
		state, err = readDSHState(tx, tenantID)
		return err
	})
	return
}

func (r *dshConnectionRepository) SetActivation(ctx context.Context, tenantID, revision uint64, enabled bool) (state *types.DSHConnectionState, err error) {
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Exec(`UPDATE dsh_connections SET enabled = ?, revision = revision + 1
			WHERE tenant_id = ? AND revision = ?`, enabled, tenantID, revision)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return types.ErrDSHConnectionConflict
		}
		state, err = readDSHState(tx, tenantID)
		return err
	})
	if err != nil {
		return nil, err
	}
	return state, nil
}

func (r *dshConnectionRepository) SaveMappings(ctx context.Context, tenantID, revision uint64, mappings []types.DSHMemberMapping) (state *types.DSHConnectionState, err error) {
	if revision == 0 {
		return nil, types.ErrDSHConnectionConflict
	}
	subjects, users := make(map[string]bool, len(mappings)), make(map[string]bool, len(mappings))
	for _, link := range mappings {
		if !types.ValidDSHIdentifier(link.Subject, 256) || !types.ValidDSHIdentifier(link.UserID, 36) || subjects[link.Subject] || users[link.UserID] {
			return nil, fmt.Errorf("%w: each mapping requires a distinct employee and workspace member", types.ErrInvalidDSHConnection)
		}
		subjects[link.Subject], users[link.UserID] = true, true
	}
	err = r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := advanceDSHRevision(tx, tenantID, revision); err != nil {
			return err
		}
		if err := tx.Exec("DELETE FROM dsh_member_mappings WHERE tenant_id = ?", tenantID).Error; err != nil {
			return err
		}
		// Bound the number of query parameters for large imports on SQLite.
		const batchSize = 250
		for start := 0; start < len(mappings); start += batchSize {
			batch := mappings[start:min(start+batchSize, len(mappings))]
			ids := make([]string, len(batch))
			for i, link := range batch {
				ids[i] = link.UserID
			}
			var members []struct {
				ID     uint64
				UserID string
			}
			res := tx.Raw(`SELECT m.id,m.user_id FROM tenant_members m
				JOIN users u ON u.id = m.user_id AND u.deleted_at IS NULL AND u.is_active = true
				WHERE m.tenant_id = ? AND m.deleted_at IS NULL AND m.status = 'active' AND m.user_id IN ?`, tenantID, ids).Scan(&members)
			if res.Error != nil {
				return res.Error
			}
			if len(members) != len(batch) {
				return fmt.Errorf("%w: mappings must reference active members in this workspace", types.ErrInvalidDSHConnection)
			}
			memberIDs := make(map[string]uint64, len(members))
			for _, member := range members {
				memberIDs[member.UserID] = member.ID
			}
			type mappingRow struct {
				TenantID uint64
				Subject  string
				MemberID uint64
			}
			rows := make([]mappingRow, len(batch))
			for i, link := range batch {
				rows[i] = mappingRow{tenantID, link.Subject, memberIDs[link.UserID]}
			}
			if err := tx.Table("dsh_member_mappings").Create(&rows).Error; err != nil {
				return err
			}
		}
		state, err = readDSHState(tx, tenantID)
		return err
	})
	return
}

func (r *dshConnectionRepository) GrantTarget(ctx context.Context, issuer types.DSHIssuer, subject string) (*types.DSHGrantTarget, error) {
	var target types.DSHGrantTarget
	res := r.db.WithContext(ctx).Raw(`SELECT c.*, m.id AS member_id, m.user_id FROM dsh_connections c
		LEFT JOIN dsh_member_mappings b ON b.tenant_id = c.tenant_id AND b.subject = ?
		LEFT JOIN tenant_members m ON m.id = b.member_id AND m.tenant_id = c.tenant_id AND m.deleted_at IS NULL AND m.status = 'active'
		WHERE c.issuer = ? AND c.audience = ? AND c.enterprise_code = ? AND c.app_code = ?`, subject, issuer.Issuer, issuer.Audience, issuer.EnterpriseCode, issuer.AppCode).Scan(&target)
	if res.Error != nil || res.RowsAffected == 0 {
		return nil, res.Error
	}
	return &target, nil
}

func (r *dshConnectionRepository) ManagesWorkspace(ctx context.Context, tenantID uint64) (bool, error) {
	var exists bool
	err := r.db.WithContext(ctx).Raw("SELECT EXISTS (SELECT 1 FROM dsh_connections WHERE tenant_id = ?)", tenantID).Scan(&exists).Error
	return exists, err
}
