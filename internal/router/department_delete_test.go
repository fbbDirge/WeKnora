package router

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Tencent/WeKnora/internal/config"
	"github.com/Tencent/WeKnora/internal/handler"
	"github.com/Tencent/WeKnora/internal/middleware"
	"github.com/Tencent/WeKnora/internal/types"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestDepartmentDocumentDeletion(t *testing.T) {
	admin := map[string]types.OrgMemberRole{"kb": types.OrgRoleAdmin}
	editor := map[string]types.OrgMemberRole{"kb": types.OrgRoleEditor}
	viewer := map[string]types.OrgMemberRole{"kb": types.OrgRoleViewer}
	ingest := &types.TenantAPIKeyScope{BoundUserID: "employee", Capabilities: types.StringArray{"ingest"}, KnowledgeBaseIDs: types.StringArray{"kb"}}
	retrieve := &types.TenantAPIKeyScope{BoundUserID: "employee", Capabilities: types.StringArray{"retrieve"}}
	other := &types.TenantAPIKeyScope{BoundUserID: "employee", FullAccess: true, KnowledgeBaseIDs: types.StringArray{"other"}}
	for _, tc := range []struct {
		name       string
		role       types.TenantRole
		workspace  uint64
		department map[string]types.OrgMemberRole
		key        *types.TenantAPIKeyScope
		doc        string
		single     int
		batch      int
		reparse    int
		clearKB    int
	}{
		{"department admin", types.TenantRoleContributor, 7, admin, nil, "doc", 200, 200, 200, 200},
		{"department editor", types.TenantRoleContributor, 7, editor, nil, "doc", 200, 200, 200, 403},
		{"department viewer", types.TenantRoleContributor, 7, viewer, nil, "doc", 403, 403, 403, 403},
		{"workspace viewer", types.TenantRoleViewer, 7, editor, nil, "doc", 403, 403, 403, 403},
		{"no department grants", types.TenantRoleContributor, 7, nil, nil, "doc", 403, 403, 403, 403},
		{"missing KB grant", types.TenantRoleContributor, 7, map[string]types.OrgMemberRole{}, nil, "doc", 403, 403, 403, 403},
		{"another workspace", types.TenantRoleContributor, 8, editor, nil, "doc", 403, 403, 403, 403},
		{"other KB document", types.TenantRoleContributor, 7, editor, nil, "foreign", 403, 400, 200, 403},
		{"scoped ingest key", types.TenantRoleContributor, 7, editor, ingest, "doc", 200, 200, 200, 403},
		{"retrieve-only key", types.TenantRoleContributor, 7, editor, retrieve, "doc", 403, 403, 403, 403},
		{"key excludes KB", types.TenantRoleContributor, 7, editor, other, "doc", 403, 403, 403, 403},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := &config.Config{Tenant: &config.TenantConfig{}}
			kg, kb, queue := &reparseRouteKnowledge{}, &reparseRouteKB{}, &reparseRouteQueue{}
			h := handler.NewKnowledgeHandler(cfg, kg, kb, nil, nil, nil, nil, nil, queue, nil, nil)
			guards := &rbacGuards{cfg: cfg, kbService: kb, knowledgeService: kg, knowledgeKBCreator: h.KBCreatorLookupFromKnowledgeID}
			r := gin.New()
			r.Use(middleware.ErrorHandler(), func(c *gin.Context) {
				c.Set(types.TenantIDContextKey.String(), tc.workspace)
				ctx := types.WithCaller(c.Request.Context(), types.Caller{TenantID: tc.workspace, UserID: "employee", Role: tc.role})
				ctx = types.WithDepartmentKBScope(ctx, tc.department)
				if tc.key != nil {
					ctx = types.WithTenantAPIKeyScope(ctx, *tc.key)
				}
				c.Request = c.Request.WithContext(types.WithExecutionTenant(ctx, tc.workspace))
				c.Next()
			}, guards.ensureAPIKeyAuthorizer().Middleware())
			RegisterKnowledgeRoutes(r.Group("/api/v1"), h, guards)
			for _, op := range []struct {
				method, path, body string
				want               int
			}{
				{http.MethodDelete, "/knowledge/" + tc.doc, "", tc.single},
				{http.MethodPost, "/knowledge/batch-delete", `{"kb_id":"kb","ids":["other-doc","` + tc.doc + `"]}`, tc.batch},
				{http.MethodPost, "/knowledge/doc/reparse", "", tc.reparse},
				{http.MethodDelete, "/knowledge-bases/kb/knowledge", "", tc.clearKB},
			} {
				queue.tasks = nil
				req := httptest.NewRequest(op.method, "/api/v1"+op.path, strings.NewReader(op.body))
				req.Header.Set("Content-Type", "application/json")
				rec := httptest.NewRecorder()
				r.ServeHTTP(rec, req)
				require.Equal(t, op.want, rec.Code, "%s %s: %s", op.method, op.path, rec.Body)
				if op.want != 200 || strings.HasSuffix(op.path, "/reparse") {
					if op.want != 200 {
						require.Empty(t, queue.tasks)
					}
					continue
				}
				if op.path == "/knowledge-bases/kb/knowledge" {
					require.Len(t, queue.tasks, 1)
					continue
				}
				require.Len(t, queue.tasks, 1)
				var payload types.KnowledgeListDeletePayload
				require.NoError(t, json.Unmarshal(queue.tasks[0].Payload(), &payload))
				require.Equal(t, "kb", payload.KnowledgeBaseID)
				require.Equal(t, uint64(7), payload.TenantID)
				require.Contains(t, payload.KnowledgeIDs, tc.doc)
			}
		})
	}
}
