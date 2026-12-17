package repository

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/pem"
	"os"
	"testing"

	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/Tencent/WeKnora/internal/types"
)

func TestDSHConnectionLifecycle(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.Exec(`PRAGMA foreign_keys=ON;
		CREATE TABLE tenants (id INTEGER PRIMARY KEY);
		CREATE TABLE users (id TEXT PRIMARY KEY,is_active BOOL,deleted_at DATETIME);
		CREATE TABLE tenant_members (id INTEGER PRIMARY KEY, tenant_id INTEGER, user_id TEXT, status TEXT, deleted_at DATETIME);
		INSERT INTO tenants VALUES(10),(20);
		INSERT INTO users VALUES('a',true,NULL),('b',true,NULL),('c',true,NULL),('d',false,NULL);
		INSERT INTO tenant_members VALUES(1,10,'a','active',NULL),(2,10,'b','active',NULL),(3,20,'c','active',NULL),(4,10,'d','active',NULL);`).Error)
	sql, err := os.ReadFile("../../../migrations/sqlite/000057_dsh_connections.up.sql")
	require.NoError(t, err)
	require.NoError(t, db.Exec(string(sql)).Error)
	// Connections written before owners managed their sources still recognize
	// the existing enabled state and accept the owner's first toggle.
	require.NoError(t, db.Exec(`INSERT INTO dsh_connections
		(tenant_id,issuer,audience,enterprise_code,app_code,public_key_pem,enabled,revision)
		VALUES (20,'https://legacy','https://legacy/api/v1','existing','DSH','old-key',false,2)`).Error)
	sql, err = os.ReadFile("../../../migrations/sqlite/000058_dsh_owner_activation.up.sql")
	require.NoError(t, err)
	require.NoError(t, db.Exec(string(sql)).Error)
	ctx := context.Background()
	store := NewDSHConnectionRepository(db)
	legacy, err := store.State(ctx, 20)
	require.NoError(t, err)
	require.True(t, legacy.Connection.OwnerActivationAllowed)
	require.False(t, legacy.Connection.Enabled)
	legacy, err = store.SetActivation(ctx, 20, legacy.Revision, true)
	require.NoError(t, err)
	require.True(t, legacy.Connection.Enabled)
	_, err = store.SetActivation(ctx, 10, 0, true)
	require.ErrorIs(t, err, types.ErrDSHConnectionConflict)
	require.NoError(t, db.Exec("DELETE FROM dsh_connections WHERE tenant_id=20").Error)
	pub, _, err := ed25519.GenerateKey(rand.Reader)
	require.NoError(t, err)
	der, err := x509.MarshalPKIXPublicKey(pub)
	require.NoError(t, err)
	conn := types.DSHConnection{DSHIssuer: types.DSHIssuer{Issuer: "https://corp", Audience: "https://kb/api/v1", EnterpriseCode: "corp", AppCode: "DSH"}, Enabled: true, PublicKeyPEM: string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der}))}
	empty, err := store.State(ctx, 10)
	require.NoError(t, err)
	require.Equal(t, &types.DSHConnectionState{Mappings: []types.DSHMemberMapping{}}, empty)
	state, err := store.SaveConnection(ctx, 10, 0, conn)
	require.NoError(t, err)
	conn.OwnerActivationAllowed = true
	require.Equal(t, &conn, state.Connection)
	require.EqualValues(t, 1, state.Revision)
	_, err = store.SaveConnection(ctx, 20, 0, conn)
	require.ErrorIs(t, err, types.ErrDSHConnectionConflict)
	links := []types.DSHMemberMapping{{Subject: "employee-a", UserID: "a"}, {Subject: "employee-b", UserID: "b"}}
	state, err = store.SaveMappings(ctx, 10, state.Revision, links)
	require.NoError(t, err)
	require.Equal(t, links, state.Mappings)
	require.EqualValues(t, 2, state.Revision)
	_, err = store.SaveMappings(ctx, 10, 1, nil)
	require.ErrorIs(t, err, types.ErrDSHConnectionConflict)
	for _, bad := range [][]types.DSHMemberMapping{
		{{Subject: "employee-a", UserID: "a"}, {Subject: "employee-a", UserID: "b"}},
		{{Subject: "employee-a", UserID: "a"}, {Subject: "employee-b", UserID: "a"}},
		{{Subject: "employee-a", UserID: "c"}}, // other workspace
		{{Subject: "employee-a", UserID: "d"}}, // disabled user
	} {
		_, err = store.SaveMappings(ctx, 10, 2, bad)
		require.ErrorIs(t, err, types.ErrInvalidDSHConnection)
	}
	state, err = store.State(ctx, 10)
	require.NoError(t, err)
	require.Equal(t, links, state.Mappings)
	target, err := store.GrantTarget(ctx, conn.DSHIssuer, "employee-a")
	require.NoError(t, err)
	require.Equal(t, &types.DSHGrantTarget{DSHConnection: conn, TenantID: 10, MemberID: 1, UserID: "a"}, target)
	require.NoError(t, db.Exec("UPDATE tenant_members SET deleted_at=CURRENT_TIMESTAMP WHERE id=1").Error)
	require.NoError(t, db.Exec("INSERT INTO tenant_members VALUES(5,10,'a','active',NULL)").Error)
	target, err = store.GrantTarget(ctx, conn.DSHIssuer, "employee-a")
	require.NoError(t, err)
	require.NotNil(t, target)
	require.Empty(t, target.UserID, "a new membership must be linked explicitly")
	conn.Enabled = false
	state, err = store.SaveConnection(ctx, 10, 2, conn)
	require.NoError(t, err)
	require.Equal(t, links[1:], state.Mappings)
	require.False(t, state.Connection.Enabled)
	previous := conn.DSHIssuer
	conn.Issuer = "https://new.corp"
	state, err = store.SaveConnection(ctx, 10, 3, conn)
	require.NoError(t, err)
	require.Empty(t, state.Mappings)
	target, err = store.GrantTarget(ctx, previous, "employee-b")
	require.NoError(t, err)
	require.Nil(t, target)
	managed, err := store.ManagesWorkspace(ctx, 10)
	require.NoError(t, err)
	require.True(t, managed)
	conn.OwnerActivationAllowed = true
	state, err = store.SaveConnection(ctx, 10, state.Revision, conn)
	require.NoError(t, err)
	state, err = store.SaveMappings(ctx, 10, state.Revision, links[1:])
	require.NoError(t, err)
	_, err = store.SetActivation(ctx, 20, state.Revision, true)
	require.ErrorIs(t, err, types.ErrDSHConnectionConflict)
	rev := state.Revision
	state, err = store.SetActivation(ctx, 10, rev, true)
	require.NoError(t, err)
	conn.Enabled = true
	require.Equal(t, &conn, state.Connection)
	require.Equal(t, links[1:], state.Mappings)
	require.Equal(t, rev+1, state.Revision)
	_, err = store.SetActivation(ctx, 10, rev, false)
	require.ErrorIs(t, err, types.ErrDSHConnectionConflict)
	conn.OwnerActivationAllowed = false
	conn.Enabled = false
	state, err = store.SaveConnection(ctx, 10, state.Revision, conn)
	require.NoError(t, err)
	_, err = store.SetActivation(ctx, 10, state.Revision, true)
	require.NoError(t, err)
	target, err = store.GrantTarget(ctx, conn.DSHIssuer, "employee-b")
	require.NoError(t, err)
	require.NotNil(t, target)
	require.True(t, target.Enabled)
	conn.PublicKeyPEM = "wrong"
	_, err = store.SaveConnection(ctx, 10, 4, conn)
	require.ErrorIs(t, err, types.ErrInvalidDSHConnection)
}
