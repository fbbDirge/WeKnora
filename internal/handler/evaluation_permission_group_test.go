package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
)

type groupTestEvaluation struct {
	interfaces.EvaluationService
}

func (groupTestEvaluation) EvaluationResult(context.Context, string) (*types.EvaluationDetail, error) {
	return &types.EvaluationDetail{Task: &types.EvaluationTask{SourceKnowledgeBaseID: "finance"}}, nil
}

func TestEvaluationResultRequiresSourceKBAccess(t *testing.T) {
	r := gin.New()
	r.Use(errorCapture())
	r.GET("/evaluation", NewEvaluationHandler(groupTestEvaluation{}).GetEvaluationResult)
	for _, tc := range []struct {
		permissions map[string]types.OrgMemberRole
		status      int
	}{
		{nil, http.StatusOK},
		{map[string]types.OrgMemberRole{"finance": types.OrgRoleViewer}, http.StatusOK},
		{map[string]types.OrgMemberRole{"sales": types.OrgRoleEditor}, http.StatusForbidden},
		{map[string]types.OrgMemberRole{}, http.StatusForbidden},
	} {
		req := httptest.NewRequest(http.MethodGet, "/evaluation?task_id=task", nil)
		req = req.WithContext(types.WithDepartmentKBScope(req.Context(), tc.permissions))
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		require.Equal(t, tc.status, rec.Code)
	}
}
