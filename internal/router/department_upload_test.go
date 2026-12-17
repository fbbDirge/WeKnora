package router

import (
	"bytes"
	"context"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Tencent/WeKnora/internal/application/access"
	"github.com/Tencent/WeKnora/internal/config"
	"github.com/Tencent/WeKnora/internal/handler"
	"github.com/Tencent/WeKnora/internal/middleware"
	"github.com/Tencent/WeKnora/internal/types"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

type departmentUploadService struct {
	interfaces.KnowledgeService
}

func (*departmentUploadService) CreateKnowledgeFromFile(ctx context.Context, kbID string, file *multipart.FileHeader,
	_ map[string]string, _ *bool, _ string, _ []string, _ string, _ *types.KnowledgeProcessOverrides,
) (*types.Knowledge, error) {
	if err := access.RequireKBWrite(ctx, &types.KnowledgeBase{ID: kbID, TenantID: 7}); err != nil {
		return nil, err
	}
	return &types.Knowledge{ID: "uploaded", KnowledgeBaseID: kbID, FileName: file.Filename}, nil
}

func (*departmentUploadService) CreateKnowledgeFolder(ctx context.Context, kbID, path string) error {
	return access.RequireKBWrite(ctx, &types.KnowledgeBase{ID: kbID, TenantID: 7})
}

func (*departmentUploadService) RenameKnowledgeFolder(ctx context.Context, kbID, oldPath, newPath string) (int64, error) {
	if err := access.RequireKBWrite(ctx, &types.KnowledgeBase{ID: kbID, TenantID: 7}); err != nil {
		return 0, err
	}
	return 1, nil
}

func (*departmentUploadService) ReparseKnowledge(ctx context.Context, id string, _ *types.KnowledgeProcessOverrides) (*types.Knowledge, error) {
	return &types.Knowledge{ID: id, KnowledgeBaseID: "kb", TenantID: 7}, nil
}

func (*departmentUploadService) GetKnowledgeByIDOnly(_ context.Context, id string) (*types.Knowledge, error) {
	return &types.Knowledge{ID: id, KnowledgeBaseID: "kb", TenantID: 7}, nil
}

func TestDepartmentUploadRoute(t *testing.T) {
	for _, tc := range []struct {
		name       string
		role       types.TenantRole
		permission types.OrgMemberRole
		path       string
		status     int
	}{
		{"editor creates folder in a colleague's KB", types.TenantRoleContributor, types.OrgRoleEditor, "kb/knowledge/folders", 201},
		{"read grant cannot create folder", types.TenantRoleContributor, types.OrgRoleViewer, "kb/knowledge/folders", 403},
		{"viewer cannot create folder", types.TenantRoleViewer, types.OrgRoleEditor, "kb/knowledge/folders", 403},
		{"other department cannot create folder", types.TenantRoleContributor, types.OrgRoleEditor, "other/knowledge/folders", 403},
		{"contributor can upload to a colleague's KB", types.TenantRoleContributor, types.OrgRoleEditor, "kb/knowledge/file", 200},
		{"read grant cannot upload", types.TenantRoleContributor, types.OrgRoleViewer, "kb/knowledge/file", 403},
		{"viewer cannot upload", types.TenantRoleViewer, types.OrgRoleEditor, "kb/knowledge/file", 403},
		{"other department KB", types.TenantRoleContributor, types.OrgRoleEditor, "other/knowledge/file", 403},
		{"editor can reparse documents in granted KB", types.TenantRoleContributor, types.OrgRoleEditor, "kb/knowledge/doc/reparse", 200},
		{"viewer grant cannot reparse documents", types.TenantRoleContributor, types.OrgRoleViewer, "kb/knowledge/doc/reparse", 403},
		{"workspace viewer cannot reparse documents", types.TenantRoleViewer, types.OrgRoleEditor, "kb/knowledge/doc/reparse", 403},
		{"other department cannot reparse documents", types.TenantRoleContributor, types.OrgRoleEditor, "other/knowledge/doc/reparse", 403},
	} {
		t.Run(tc.name, func(t *testing.T) {
			testDepartmentUpload(t, tc.role, tc.permission, tc.path, tc.status, nil)
		})
	}
}

func TestBoundKeyDepartmentUploadRoute(t *testing.T) {
	ingest := types.TenantAPIKeyScope{BoundUserID: "colleague", Capabilities: types.StringArray{"ingest"}, KnowledgeBaseIDs: types.StringArray{"kb"}}
	read := types.TenantAPIKeyScope{BoundUserID: "colleague", Capabilities: types.StringArray{"retrieve"}}
	full := types.TenantAPIKeyScope{BoundUserID: "colleague", FullAccess: true}
	for _, tc := range []struct {
		name       string
		key        types.TenantAPIKeyScope
		role       types.TenantRole
		permission types.OrgMemberRole
		path       string
		status     int
	}{
		{"editor key creates folder within KB scope", ingest, types.TenantRoleContributor, types.OrgRoleEditor, "kb/knowledge/folders", 201},
		{"retrieve-only key cannot create folders", read, types.TenantRoleContributor, types.OrgRoleEditor, "kb/knowledge/folders", 403},
		{"editor key cannot create folders outside its scope", ingest, types.TenantRoleContributor, types.OrgRoleEditor, "other/knowledge/folders", 403},
		{"full-access key retains department read ceiling", full, types.TenantRoleContributor, types.OrgRoleViewer, "kb/knowledge/folders", 403},
		{"editor uploads within both grants", ingest, types.TenantRoleContributor, types.OrgRoleEditor, "kb/knowledge/file", 200},
		{"retrieve key cannot upload", read, types.TenantRoleContributor, types.OrgRoleEditor, "kb/knowledge/file", 403},
		{"department restricts full-access key", full, types.TenantRoleContributor, types.OrgRoleEditor, "other/knowledge/file", 403},
		{"read-only member cannot upload", full, types.TenantRoleViewer, types.OrgRoleEditor, "kb/knowledge/file", 403},
		{"read-only KB cannot upload", full, types.TenantRoleContributor, types.OrgRoleViewer, "kb/knowledge/file", 403},
		{"department editor can reparse within ingest key scope", ingest, types.TenantRoleContributor, types.OrgRoleEditor, "kb/knowledge/doc/reparse", 200},
		{"retrieve-only key cannot reparse", read, types.TenantRoleContributor, types.OrgRoleEditor, "kb/knowledge/doc/reparse", 403},
	} {
		t.Run(tc.name, func(t *testing.T) { testDepartmentUpload(t, tc.role, tc.permission, tc.path, tc.status, &tc.key) })
	}
}

func testDepartmentUpload(t *testing.T, role types.TenantRole, permission types.OrgMemberRole, path string, status int, key *types.TenantAPIKeyScope) {
	t.Helper()
	enabled := false
	cfg := &config.Config{Tenant: &config.TenantConfig{EnableRBAC: &enabled}}
	kb, kg := &reparseRouteKB{}, &departmentUploadService{}
	h := handler.NewKnowledgeHandler(cfg, kg, kb, nil, nil, nil, nil, nil, nil, nil, nil)
	guards := &rbacGuards{cfg: cfg, kbService: kb, kbCreator: func(*gin.Context) (string, error) { return "user", nil }}
	r := gin.New()
	r.Use(middleware.ErrorHandler(), func(c *gin.Context) {
		ctx := types.WithCaller(c.Request.Context(), types.Caller{TenantID: 7, UserID: "colleague", Role: role})
		ctx = types.WithDepartmentKBScope(ctx, map[string]types.OrgMemberRole{"kb": permission})
		if key != nil {
			ctx = types.WithTenantAPIKeyScope(ctx, *key)
		}
		c.Request = c.Request.WithContext(types.WithExecutionTenant(ctx, 7))
		c.Next()
	}, guards.ensureAPIKeyAuthorizer().Middleware())
	RegisterKnowledgeRoutes(r.Group("/api/v1"), h, guards)
	var body bytes.Buffer
	contentType := "application/json"
	if strings.HasSuffix(path, "/folders") {
		body.WriteString(`{"folder_path":"team/empty"}`)
	} else if strings.HasSuffix(path, "/reparse") {
		body.WriteString(`{}`)
	} else {
		form := multipart.NewWriter(&body)
		f, err := form.CreateFormFile("file", "notes.txt")
		require.NoError(t, err)
		_, err = f.Write([]byte("department notes"))
		require.NoError(t, err)
		require.NoError(t, form.Close())
		contentType = form.FormDataContentType()
	}
	req := httptest.NewRequest(http.MethodPost, "/api/v1/knowledge-bases/"+path, &body)
	req.Header.Set("Content-Type", contentType)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	require.Equal(t, status, rec.Code, rec.Body.String())
	if status == http.StatusCreated {
		require.JSONEq(t, `{"success":true,"data":{"folder_path":"team/empty"}}`, rec.Body.String())
	}
	if status == http.StatusOK && strings.HasSuffix(path, "/file") {
		require.Contains(t, rec.Body.String(), "uploaded")
	}
}
