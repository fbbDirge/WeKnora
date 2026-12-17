package handler

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	apperrors "github.com/Tencent/WeKnora/internal/errors"
	"github.com/Tencent/WeKnora/internal/types"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
)

// Platform administrators assign an issuer to a named workspace. This API only
// exposes the connection and the number of mappings affected by a replacement.
type DSHRegistryHandler struct {
	connections interfaces.DSHConnectionRepository
	tenants     interfaces.TenantService
}

func NewDSHRegistryHandler(connections interfaces.DSHConnectionRepository, tenants interfaces.TenantService) *DSHRegistryHandler {
	return &DSHRegistryHandler{connections: connections, tenants: tenants}
}

func (h *DSHRegistryHandler) RequireWebAdmin(c *gin.Context) {
	ctx := c.Request.Context()
	if !isDirectWebSession(ctx) || !types.IsSystemAdminFromContext(ctx) || types.CallerFromContext(ctx).UserID == "" {
		c.Error(apperrors.NewForbiddenError("an interactive system administrator is required"))
		c.Abort()
		return
	}
	c.Next()
}

func (h *DSHRegistryHandler) Workspaces(c *gin.Context) {
	keyword := strings.TrimSpace(c.Query("keyword"))
	id, err := strconv.ParseUint(keyword, 10, 64)
	if err == nil && id > 0 {
		keyword = ""
	} else {
		id = 0
	}
	tenants, _, err := h.tenants.SearchTenants(c.Request.Context(), keyword, id, 1, 50)
	if err != nil {
		recordDSHConnectionError(c, err)
		return
	}
	type workspace struct {
		ID   uint64 `json:"id"`
		Name string `json:"name"`
	}
	items := make([]workspace, 0, len(tenants))
	for _, tenant := range tenants {
		items = append(items, workspace{tenant.ID, tenant.Name})
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": items})
}

func (h *DSHRegistryHandler) workspaceID(c *gin.Context) (uint64, bool) {
	id, ok := parseTenantIDFromPath(c)
	if !ok {
		return 0, false
	}
	found, err := h.tenants.GetTenantsByIDs(c.Request.Context(), []uint64{id})
	if err != nil {
		recordDSHConnectionError(c, err)
		return 0, false
	}
	if found[id] == nil {
		c.Error(apperrors.NewNotFoundError("workspace not found"))
		return 0, false
	}
	return id, true
}

func (h *DSHRegistryHandler) Get(c *gin.Context) {
	id, ok := h.workspaceID(c)
	if !ok {
		return
	}
	state, err := h.connections.State(c.Request.Context(), id)
	respondDSHRegistration(c, state, err)
}

func (h *DSHRegistryHandler) Save(c *gin.Context) {
	id, ok := h.workspaceID(c)
	if !ok {
		return
	}
	input := readDSHConnectionInput(c)
	if input == nil {
		return
	}
	state, err := h.connections.SaveConnection(c.Request.Context(), id, *input.Revision, *input.Connection)
	respondDSHRegistration(c, state, err)
}

func respondDSHRegistration(c *gin.Context, state *types.DSHConnectionState, err error) {
	if err != nil {
		recordDSHConnectionError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": gin.H{
		"revision": state.Revision, "connection": state.Connection, "mapping_count": len(state.Mappings),
	}})
}
