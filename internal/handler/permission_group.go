package handler

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/Tencent/WeKnora/internal/config"
	apperrors "github.com/Tencent/WeKnora/internal/errors"
	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/middleware"
	"github.com/Tencent/WeKnora/internal/types"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
)

type PermissionGroupHandler struct {
	groups  interfaces.PermissionGroupRepository
	members interfaces.TenantMemberService
	cfg     *config.Config
}

func NewPermissionGroupHandler(groups interfaces.PermissionGroupRepository, members interfaces.TenantMemberService, cfg *config.Config) *PermissionGroupHandler {
	return &PermissionGroupHandler{groups: groups, members: members, cfg: cfg}
}

// RequireAdmin checks the live membership even when the workspace's legacy
// RBAC rollout is in logging mode. A fallback admin role is insufficient to
// reconfigure everyone else's access.
func (h *PermissionGroupHandler) RequireAdmin(c *gin.Context) {
	ctx := c.Request.Context()
	caller := types.CallerFromContext(ctx)
	if types.PrincipalAuthSourceFromContext(ctx) != types.AuthSourceWeb || caller.TenantID == 0 || caller.UserID == "" {
		c.Abort()
		c.Error(apperrors.NewForbiddenError("workspace administrator required"))
		return
	}
	tenantID, ok := parseTenantIDFromPath(c)
	if !ok {
		c.Abort()
		return
	}
	if tenantID != caller.TenantID {
		c.Abort()
		c.Error(apperrors.NewForbiddenError("active workspace must match the requested workspace"))
		return
	}
	user, _ := ctx.Value(types.UserContextKey).(*types.User)
	if user != nil && user.TenantID != caller.TenantID && middleware.IsCrossTenantSuperuser(ctx, h.cfg) {
		c.Next()
		return
	}
	member, err := h.members.GetMembership(ctx, caller.UserID, caller.TenantID)
	if err != nil {
		c.Abort()
		recordPermissionGroupError(c, err)
		return
	}
	if member == nil || member.Status != types.TenantMemberStatusActive || !member.Role.HasPermission(types.TenantRoleAdmin) {
		c.Abort()
		c.Error(apperrors.NewForbiddenError("workspace administrator required"))
		return
	}
	c.Next()
}

func (h *PermissionGroupHandler) List(c *gin.Context) {
	ctx := c.Request.Context()
	groups, err := h.groups.List(ctx, types.CallerFromContext(ctx).TenantID)
	if err != nil {
		recordPermissionGroupError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": groups})
}

func (h *PermissionGroupHandler) GetOverview(c *gin.Context) {
	ctx := c.Request.Context()
	overview, err := h.groups.GetOverview(ctx, types.CallerFromContext(ctx).TenantID)
	if err != nil {
		recordPermissionGroupError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": overview})
}

func (h *PermissionGroupHandler) SetPolicy(c *gin.Context) {
	var input struct {
		IsolationEnabled *bool `json:"isolation_enabled"`
	}
	if err := c.ShouldBindJSON(&input); err != nil || input.IsolationEnabled == nil {
		c.Error(apperrors.NewValidationError("expected isolation_enabled boolean"))
		return
	}
	ctx := c.Request.Context()
	policy, err := h.groups.SetPolicy(ctx, types.CallerFromContext(ctx).TenantID, *input.IsolationEnabled)
	if err != nil {
		recordPermissionGroupError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": policy})
}

func (h *PermissionGroupHandler) SaveKnowledgeBasePolicy(c *gin.Context) {
	var input types.KnowledgeBasePermissionInput
	if err := c.ShouldBindJSON(&input); err != nil || input.GroupGrants == nil || input.MemberGrants == nil {
		c.Error(apperrors.NewValidationError("expected default_permission, group_grants and member_grants"))
		return
	}
	ctx := c.Request.Context()
	policy, err := h.groups.SaveKnowledgeBasePolicy(ctx, types.CallerFromContext(ctx).TenantID, c.Param("kb_id"), input)
	if err != nil {
		recordPermissionGroupError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": policy})
}

func (h *PermissionGroupHandler) SetKnowledgeBaseDefaultPermission(c *gin.Context) {
	var input struct {
		DefaultPermission string `json:"default_permission"`
	}
	if err := c.ShouldBindJSON(&input); err != nil {
		c.Error(apperrors.NewValidationError("expected default_permission"))
		return
	}
	ctx := c.Request.Context()
	if err := h.groups.SetKnowledgeBaseDefaultPermission(ctx, types.CallerFromContext(ctx).TenantID, c.Param("kb_id"), input.DefaultPermission); err != nil {
		recordPermissionGroupError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true})
}

func (h *PermissionGroupHandler) SetMemberGroups(c *gin.Context) {
	var input struct {
		GroupIDs []string `json:"group_ids"`
	}
	if err := c.ShouldBindJSON(&input); err != nil || input.GroupIDs == nil {
		c.Error(apperrors.NewValidationError("expected group_ids array"))
		return
	}
	ctx := c.Request.Context()
	if err := h.groups.SetMemberGroups(ctx, types.CallerFromContext(ctx).TenantID, c.Param("user_id"), input.GroupIDs); err != nil {
		recordPermissionGroupError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true})
}

func (h *PermissionGroupHandler) Save(c *gin.Context) {
	ctx := c.Request.Context()
	tenantID := types.CallerFromContext(ctx).TenantID
	var input types.PermissionGroupInput
	if err := c.ShouldBindJSON(&input); err != nil || input.MemberIDs == nil || input.KnowledgeBases == nil {
		c.Error(apperrors.NewValidationError("expected name, member_ids and knowledge_bases"))
		return
	}
	var (
		group  *types.PermissionGroup
		err    error
		status = http.StatusOK
	)
	if c.Request.Method == http.MethodPost {
		group, err = h.groups.Create(ctx, tenantID, input)
		status = http.StatusCreated
	} else {
		group, err = h.groups.Update(ctx, tenantID, c.Param("group_id"), input)
	}
	if err != nil {
		recordPermissionGroupError(c, err)
		return
	}
	c.JSON(status, gin.H{"success": true, "data": group})
}

func (h *PermissionGroupHandler) Delete(c *gin.Context) {
	ctx := c.Request.Context()
	if err := h.groups.Delete(ctx, types.CallerFromContext(ctx).TenantID, c.Param("group_id")); err != nil {
		recordPermissionGroupError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true})
}

func recordPermissionGroupError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, types.ErrPermissionGroupNotFound):
		c.Error(apperrors.NewNotFoundError(err.Error()))
	case errors.Is(err, types.ErrInvalidPermissionGroup):
		c.Error(apperrors.NewValidationError(err.Error()))
	case errors.Is(err, types.ErrPermissionGroupNameTaken):
		c.Error(apperrors.NewConflictError(err.Error()))
	default:
		logger.ErrorWithFields(c.Request.Context(), err, nil)
		c.Error(apperrors.NewInternalServerError("unable to manage workspace permission groups"))
	}
}
