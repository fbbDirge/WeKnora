package interfaces

import (
	"context"

	"github.com/Tencent/WeKnora/internal/types"
)

type DSHConnectionRepository interface {
	State(ctx context.Context, tenantID uint64) (*types.DSHConnectionState, error)
	SaveConnection(ctx context.Context, tenantID, revision uint64, connection types.DSHConnection) (*types.DSHConnectionState, error)
	SetActivation(ctx context.Context, tenantID, revision uint64, enabled bool) (*types.DSHConnectionState, error)
	SaveMappings(ctx context.Context, tenantID, revision uint64, mappings []types.DSHMemberMapping) (*types.DSHConnectionState, error)
	GrantTarget(ctx context.Context, issuer types.DSHIssuer, subject string) (*types.DSHGrantTarget, error)
	ManagesWorkspace(ctx context.Context, tenantID uint64) (bool, error)
}
