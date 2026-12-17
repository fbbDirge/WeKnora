package handler

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/gin-gonic/gin"

	apperrors "github.com/Tencent/WeKnora/internal/errors"
	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/middleware"
	"github.com/Tencent/WeKnora/internal/types"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
)

type DSHConnectionHandler struct {
	connections interfaces.DSHConnectionRepository
	members     interfaces.TenantMemberService
	users       interfaces.UserRepository
	groups      interfaces.PermissionGroupRepository
	syncClient  *http.Client
}

func NewDSHConnectionHandler(
	connections interfaces.DSHConnectionRepository,
	members interfaces.TenantMemberService,
	users interfaces.UserRepository,
	groups interfaces.PermissionGroupRepository,
) *DSHConnectionHandler {
	return &DSHConnectionHandler{connections: connections, members: members, users: users, groups: groups}
}

// Owners manage enterprise sign-in for their active workspace. Check the
// current membership even when tenant RBAC is disabled.
func (h *DSHConnectionHandler) Authorize(c *gin.Context) {
	ctx := c.Request.Context()
	tenantID, ok := parseTenantIDFromPath(c)
	if !ok {
		c.Abort()
		return
	}
	caller := types.CallerFromContext(ctx)
	_, dispatched := types.InternalDispatchFromContext(ctx)
	if dispatched || caller.TenantID != tenantID || caller.UserID == "" || types.PrincipalAuthSourceFromContext(ctx) != types.AuthSourceWeb {
		c.Abort()
		c.Error(apperrors.NewForbiddenError("an interactive administrator in the active workspace is required"))
		return
	}
	if types.IsSystemAdminFromContext(ctx) {
		c.Next()
		return
	}
	member, err := h.members.GetMembership(ctx, caller.UserID, tenantID)
	if err != nil {
		c.Abort()
		recordDSHConnectionError(c, err)
		return
	}
	if member == nil || member.UserID != caller.UserID || member.TenantID != tenantID ||
		member.Status != types.TenantMemberStatusActive || member.Role != types.TenantRoleOwner {
		c.Abort()
		c.Error(apperrors.NewForbiddenError("workspace owner required"))
		return
	}
	c.Next()
}

func (h *DSHConnectionHandler) Get(c *gin.Context) {
	ctx := c.Request.Context()
	state, err := h.connections.State(ctx, types.CallerFromContext(ctx).TenantID)
	respondDSHState(c, state, err)
}

type dshConnectionInput struct {
	Revision   *uint64              `json:"revision"`
	Connection *types.DSHConnection `json:"connection"`
}

func readDSHConnectionInput(c *gin.Context) *dshConnectionInput {
	var input dshConnectionInput
	if err := c.ShouldBindJSON(&input); err != nil || input.Revision == nil || input.Connection == nil {
		c.Error(apperrors.NewValidationError("expected revision and connection"))
		return nil
	}
	return &input
}

func (h *DSHConnectionHandler) SaveConnection(c *gin.Context) {
	input := readDSHConnectionInput(c)
	if input == nil {
		return
	}
	ctx := c.Request.Context()
	tenantID := types.CallerFromContext(ctx).TenantID
	if !types.IsSystemAdminFromContext(ctx) {
		if err := middleware.ValidateDSHWorkspaceIssuer(tenantID, input.Connection.DSHIssuer); err != nil {
			// An existing registration can retain its namespace during key
			// rotation, including registrations assigned by a platform admin.
			state, readErr := h.connections.State(ctx, tenantID)
			if readErr != nil {
				recordDSHConnectionError(c, readErr)
				return
			}
			if state.Connection == nil || state.Connection.DSHIssuer != input.Connection.DSHIssuer {
				recordDSHConnectionError(c, err)
				return
			}
		}
	}
	state, err := h.connections.SaveConnection(ctx, tenantID, *input.Revision, *input.Connection)
	respondDSHState(c, state, err)
}

func (h *DSHConnectionHandler) SetActivation(c *gin.Context) {
	var input struct {
		Revision *uint64 `json:"revision"`
		Enabled  *bool   `json:"enabled"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 1024))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil || input.Revision == nil || input.Enabled == nil || decoder.Decode(new(any)) != io.EOF {
		c.Error(apperrors.NewValidationError("expected an object containing only revision and enabled"))
		return
	}
	ctx := c.Request.Context()
	state, err := h.connections.SetActivation(ctx, types.CallerFromContext(ctx).TenantID, *input.Revision, *input.Enabled)
	respondDSHState(c, state, err)
}

func (h *DSHConnectionHandler) SaveMappings(c *gin.Context) {
	var input struct {
		Revision *uint64                  `json:"revision"`
		Mappings []types.DSHMemberMapping `json:"mappings"`
	}
	if err := c.ShouldBindJSON(&input); err != nil || input.Revision == nil || input.Mappings == nil {
		c.Error(apperrors.NewValidationError("expected revision and mappings"))
		return
	}
	ctx := c.Request.Context()
	state, err := h.connections.SaveMappings(ctx, types.CallerFromContext(ctx).TenantID, *input.Revision, input.Mappings)
	respondDSHState(c, state, err)
}

func respondDSHState(c *gin.Context, state *types.DSHConnectionState, err error) {
	if err != nil {
		recordDSHConnectionError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": state})
}

func recordDSHConnectionError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, types.ErrInvalidDSHConnection):
		c.Error(apperrors.NewValidationError(err.Error()))
	case errors.Is(err, types.ErrDSHConnectionConflict):
		c.Error(apperrors.NewConflictError(err.Error()))
	default:
		logger.ErrorWithFields(c.Request.Context(), err, nil)
		c.Error(apperrors.NewInternalServerError("unable to manage DSH enterprise login"))
	}
}
